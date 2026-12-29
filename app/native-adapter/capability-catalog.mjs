import { mapAppTools } from './app-tool-mapping.mjs';
import { mcpCapabilityId } from './mcp-policy.mjs';
import { createHash } from 'node:crypto';

const identity = value => createHash('sha256').update(value).digest('hex').slice(0, 24);
const text = (value, limit = 256) => typeof value === 'string' && value.length > 0 && value.length <= limit
  && value === value.trim() && !/[\u0000-\u001f\u007f]/u.test(value);
const preference = { available: true, effective: null, control: 'preference-only' };
const array = value => {
  if (!Array.isArray(value)) throw new TypeError('Malformed catalog response');
  return value;
};
const label = (...choices) => choices.find(value => text(value, 300));
const matchScope = (a, b) => ['threadId', 'accountScope', 'hostId'].every(k => a?.[k] && a[k] === b?.[k]);

function readServers(servers) {
  return array(servers).map(server => {
    if (!text(server?.name, 512) || (server.pluginId && !text(server.pluginId))) throw new TypeError('Invalid server');
    return {
      ...preference, id: mcpCapabilityId(server.name, server.pluginId || ''), name: server.name, kind: 'mcp',
      defaultEnabled: server.runtimeStatus !== 'disabled',
      effective: server.runtimeStatus === 'connected' ? true : server.runtimeStatus === 'disabled' ? false : null,
      source: '当前任务 MCP 运行目录',
      reason: server.pluginId === 'codex-app-tools@openai-bundled' && server.name === 'codex_app'
        ? '关闭后无法自动挂载卡片，已打开的卡片仍可保存' : '选择仅用于当前任务，执行校验状态见连接详情',
      ...(server.pluginId ? { parentId: `plugin:${server.pluginId}` } : {}),
      configMapping: server.pluginId
        ? { kind: 'plugin-mcp-server', pluginKey: server.pluginId, serverName: server.name, pluginServerName: server.name }
        : { kind: 'mcp-server', serverName: server.name },
    };
  });
}

function readSkills(value) {
  if (array(value.data).some(group => group.errors?.length)) throw new TypeError('Incomplete skills response');
  return array(value.data).flatMap(group => array(group.skills).map(skill => {
    if (!text(skill?.path, 4096) || !text(skill.name, 512)) throw new TypeError('Invalid skill');
    const normalized = skill.path.replaceAll('\\', '/');
    const key = skill.pluginId ? `plugin:${skill.pluginId};skill:${skill.name}` : `path:${normalized.toLowerCase()}`;
    return {
      ...preference, id: `skill:${identity(key)}`, name: label(skill.interface?.displayName, skill.name), kind: 'skill',
      defaultEnabled: skill.enabled === true, available: skill.enabled === true, source: '当前任务工作目录的 Skills 配置',
      reason: skill.enabled ? '开启后加入本任务后续输入，关闭后停止追加，已有历史保留' : '宿主未启用这项技能，无法在此任务中自动加入',
      ...(skill.pluginId ? { parentId: `plugin:${skill.pluginId}` } : {}),
      configMapping: { kind: 'skill', path: skill.path, skillName: skill.name },
    };
  }));
}

function readPlugins(value) {
  if (value.marketplaceLoadErrors?.length) throw new TypeError('Incomplete plugin response');
  return array(value.marketplaces).flatMap(marketplace => array(marketplace.plugins)
    .filter(plugin => plugin?.installed === true).map(plugin => {
      if (!text(plugin.id)) throw new TypeError('Invalid plugin');
      return {
        ...preference, id: `plugin:${plugin.id}`, name: label(plugin.interface?.displayName, plugin.name, plugin.id), kind: 'plugin',
        defaultEnabled: plugin.enabled === true, source: '当前任务工作目录的已安装插件',
        reason: plugin.id === 'codex-app-tools@openai-bundled'
          ? '关闭后无法自动挂载卡片，已打开的卡片仍可保存' : '控制已接入的技能与 MCP 子项，其他入口由宿主管理',
        configMapping: { kind: 'plugin', pluginKey: plugin.id },
      };
    }));
}

function readApps(value, servers) {
  const apps = array(value.apps);
  const mappings = new Map(mapAppTools({ servers, apps }).mappings.map(item => [item.appId, item]));
  return apps.map(app => {
    if (!text(app?.id)) throw new TypeError('Invalid app');
    const mapped = mappings.get(app.id);
    return {
      ...preference, id: `app:${app.id}`, name: label(app.name, app.runtimeName, app.id), kind: 'app',
      defaultEnabled: app.enabled === true,
      effective: typeof app.enabled === 'boolean' && typeof app.callable === 'boolean' ? app.enabled && app.callable : null,
      source: '当前任务的已安装应用',
      reason: mapped ? '根据宿主提供的应用标识和工具映射校验' : '宿主尚未提供可核对的应用工具映射',
      ...(mapped ? { toolBindings: mapped.toolBindings } : {}),
      configMapping: { kind: 'app', appId: app.id },
    };
  });
}

function unique(items) {
  const seen = new Map();
  for (const item of items) {
    if (!text(item.id) || !text(item.name, 300) || item.parentId && !text(item.parentId)) throw new TypeError('Invalid catalog item');
    if (seen.has(item.id) && JSON.stringify(seen.get(item.id)) !== JSON.stringify(item)) throw new TypeError('Ambiguous capability');
    seen.set(item.id, item);
  }
  return [...seen.values()];
}

export const failureKinds = { skills: 'skill', plugins: 'plugin', apps: 'app', mcp: 'mcp' };

// Read categories independently. A failed query is distinct from a successful
// empty result. Only same-scope stale entries can survive a partial refresh.
export async function readCapabilityCatalog({ rpc, scope, cwd, servers, previous, force = true, skillsOnly = false }) {
  const calls = [
    ['skills', 'skills/list', { cwds: [cwd], forceReload: force }, readSkills],
    ['plugins', 'plugin/installed', { cwds: [cwd] }, readPlugins],
    ['apps', 'app/installed', { threadId: scope.threadId, forceRefresh: force }, value => readApps(value, servers ?? [])],
    ['mcp', null, null, () => readServers(servers)],
  ];
  if (skillsOnly) calls.length = 1;
  const results = await Promise.allSettled(calls.map(async ([, method, params, convert]) => {
    if (!method) return unique(convert());
    const response = await rpc.call(method, params);
    if (!response?.result || response.error) throw new TypeError('Catalog unavailable');
    return unique(convert(response.result));
  }));
  const failures = [], items = [];
  for (const [index, result] of results.entries()) {
    const name = calls[index][0];
    if (result.status === 'fulfilled') items.push(...result.value);
    else {
      failures.push(name);
      if (matchScope(previous?.scope, scope)) {
        items.push(...previous.items.filter(item => item.kind === failureKinds[name]).map(item => ({ ...item, effective: null })));
      }
    }
  }
  if (failures.includes('mcp') && !failures.includes('apps')) failures.push('apps');
  // Cap the snapshot at the evidence format's limit. Preserve one category's
  // failure explicitly instead of discarding all successful reads.
  if (items.length > 512) {
    const names = Object.keys(failureKinds);
    for (const entry of items.slice(512)) {
      const name = names.find(key => failureKinds[key] === entry.kind);
      if (!failures.includes(name)) failures.push(name);
    }
    items.length = 512;
  }
  for (const item of items) if (item.kind === 'plugin') item.childIds = items.filter(child => child.parentId === item.id).map(child => child.id);
  return { scope, items, failures };
}
