export function renderCapabilities({ state, draft, kind, busy, $, element, update }) {
  const catalog = state?.catalog || [];
  const byId = new Map(catalog.map(item => [item.id, item]));
  const parents = new Map(catalog.flatMap(item => (item.childIds || []).map(child => [child, item])));
  const parentOf = item => byId.get(item.parentId) ?? parents.get(item.id);

  function requested(item, seen = new Set()) {
    const mode = draft?.overrides[item.id] || 'inherit';
    if (seen.has(item.id)) return Boolean(item.defaultEnabled);
    seen.add(item.id);
    const parent = parentOf(item);
    if (parent && !requested(parent, seen)) return false;
    // Skill switches select automatic inclusion, not global discoverability.
    // A native-enabled Skill at inherit must not look like an explicit invoke.
    if (item.kind === 'skill') return mode === 'on';
    if (mode !== 'inherit') return mode === 'on';
    if (parent) {
      const parentMode = draft?.overrides[parent.id] || 'inherit';
      if (parentMode === 'on') return true;
    }
    return Boolean(item.defaultEnabled);
  }

  const scroll = $('capability-list').scrollTop;
  const list = $('capability-list');
  $('capability-help').textContent = {
    skill: '开启后自动加入后续轮次。默认由 Codex 按需使用。关闭后保留历史和你的明确调用。',
    mcp: '仅控制本任务中已接入的调用。开启不会增加权限，关闭无法撤回已执行的操作。',
    plugin: '统一控制已接入的技能与 MCP 子项。插件的其他入口仍以宿主支持范围为准。',
    app: '按应用控制当前任务。宿主未提供工具映射时无法单独开关，可恢复旧偏好的默认值。',
  }[kind];
  list.replaceChildren();
  list.setAttribute('aria-labelledby', `category-${kind}`);
  const query = $('capability-search').value.trim().toLowerCase();
  const onlyChanged = $('only-changed').getAttribute('aria-pressed') === 'true';
  const missing = Object.keys(draft?.overrides || {}).filter(id => !byId.has(id));
  const unlisted = $('unlisted');
  unlisted.hidden = !missing.length;
  unlisted.replaceChildren();
  if (missing.length) {
    unlisted.append(element('p', 'detail-note', '目录外的选择 · ' + missing.length));
    for (const id of missing) {
      const line = element('div', 'missing');
      const label = element('span', '', id);
      label.title = id;
      const clear = element('button', 'revert', '恢复默认');
      clear.type = 'button'; clear.disabled = busy;
      clear.setAttribute('aria-label', id + '：恢复默认');
      clear.addEventListener('click', () => update(id));
      line.append(label, element('span', '', draft.overrides[id] === 'on' ? '开' : '关'), clear);
      unlisted.append(line);
    }
  }
  document.querySelectorAll('[data-count]').forEach(node => {
    const count = catalog.filter(item => item.kind === node.dataset.count).length;
    node.textContent = count ? String(count) : '';
  });
  const items = catalog.filter(item => item.kind === kind && (!onlyChanged || draft?.overrides[item.id])
    && (!query || [item.name, item.id, parentOf(item)?.name].some(text => text?.toLowerCase().includes(query))));
  if (!items.length) {
    list.append(element('div', 'empty-state', !state ? '读取中…' : query || onlyChanged ? '没有符合条件的能力'
      : state.thread.kind === 'library' ? '本地预设库不连接工具。打开已接入的任务卡片即可查看实时目录。'
      : state.live ? '暂无此类目录' : '暂无此类目录。连接 Codex 后自动更新。'));
    return;
  }
  items.forEach((item, index) => {
    const mode = draft?.overrides[item.id] || 'inherit';
    const control = item.control || 'unavailable';
    const parent = parentOf(item);
    const parentOff = Boolean(parent && !requested(parent));
    const row = element('div', 'capability');
    const text = element('div', 'capability-copy');
    const label = element('div', 'capability-name', item.name || item.id);
    label.id = `capability-name-${index}`;
    text.append(label);
    const description = element('p', 'capability-description');
    description.id = `capability-description-${index}`;
    const itemDirty = mode !== (state?.config.overrides[item.id] || 'inherit');
    const stale = state?.live && (!state.catalogStatus?.fresh || state.catalogStatus?.failedKinds?.includes(item.kind));
    const unmapped = item.kind === 'app' && !item.mapped;
    const observed = stale ? '状态未知' : unmapped ? '缺少工具映射' : parentOff ? '插件已关闭' : itemDirty ? '待保存' : item.executionPolicy === 'error' ? '暂不可用' : !item.available || control === 'unavailable' ? '不可编辑'
      : item.inclusion === 'accepted' ? '已加入输入' : item.inclusion === 'next-turn' ? '下轮加入' : item.inclusion === 'stopped' ? '停止追加'
      : item.executionPolicy === 'observed' ? '执行校验已运行' : item.executionPolicy === 'registered' ? '执行校验已注册'
      : /读取失败/.test(item.reason || '') ? '读取失败' : /旧快照/.test(item.reason || '') ? '旧快照'
      : item.effective === true ? '观测开启' : item.effective === false ? '观测关闭' : '未确认';
    const selection = mode === 'inherit' ? '跟随 Codex'
      : item.kind === 'skill' ? mode === 'on' ? '本任务自动加入' : '停止自动加入'
      : item.kind === 'plugin' ? mode === 'on' ? '允许已接入能力' : '暂停已接入能力'
      : mode === 'on' ? '本任务允许调用' : '本任务请求阻止';
    description.textContent = `${selection} · ${observed}`;
    const detail = [item.name || item.id, item.reason, item.source && `来源：${item.source}`, parentOff && `所属插件“${parent.name || parent.id}”关闭；子项偏好仍保留`].filter(Boolean).join('\n');
    label.title = detail;
    const meta = element('div', 'capability-meta');
    meta.append(description);
    if (mode !== 'inherit') {
      const restore = element('button', 'revert', '恢复默认');
      restore.type = 'button'; restore.disabled = busy;
      restore.setAttribute('aria-label', `${item.name || item.id}：恢复默认`);
      restore.addEventListener('click', () => {
        update(item.id);
      });
      meta.append(restore);
    }
    text.append(meta);
    const toggle = element('button', 'switch');
    toggle.type = 'button'; toggle.setAttribute('role', 'switch');
    toggle.dataset.capabilityId = item.id;
    toggle.setAttribute('aria-checked', String(requested(item)));
    toggle.setAttribute('aria-labelledby', label.id);
    toggle.setAttribute('aria-describedby', `${description.id} capability-help`);
    toggle.title = detail;
    toggle.disabled = busy || !item.available || control === 'unavailable' || parentOff || unmapped
      || (stale && ['skill', 'app'].includes(item.kind));
    toggle.append(element('span', 'track'));
    toggle.addEventListener('click', () => {
      update(item.id, requested(item) ? 'off' : 'on');
    });
    row.append(text, toggle); list.append(row);
  });
  list.scrollTop = scroll;
}
