import { draftCache, exportPreset, importPreset, profile, profileText, signature } from './drafts.js';
import { renderCapabilities } from './capabilities.js';
import { createHistory } from './history.js';

const token = location.pathname.split('/')[2];
const base = `/panel/${encodeURIComponent(token || '')}`;
const $ = id => document.getElementById(id);
let state = null;
let draft = null;
let busy = false;
let fetching = false;
let kind = 'skill';
let pane = 'profile';
let conflict = false;
let saveMessage = '';
let renderTimer;
let receiptPending = false;
let lastReceipt = '';
let error = '';
let cache = null;
let generation = 0;
let recovering = false;
const panes = ['profile', 'capabilities', 'versions'];

const dirty = () => Boolean(state && draft && signature(draft) !== signature(state.config));
const hasOverrides = config => Boolean(config?.persona || config?.background || Object.keys(config?.overrides || {}).length);
const element = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};

async function request(path, method = 'GET', body) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  try {
    const response = await fetch(base + path, {
      method, credentials: 'omit', cache: 'no-store', signal: controller.signal,
      headers: { 'Content-Type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) })
    });
    const result = await response.json().catch(() => null);
    if (!response.ok) {
      const failure = new Error(typeof result?.error === 'string' ? result.error : result?.error?.message || result?.message || `请求失败（${response.status}）`);
      failure.status = response.status;
      throw failure;
    }
    return result;
  } finally { clearTimeout(timer); }
}

function validState(next) {
  return Boolean(next && next.thread && typeof next.thread.id === 'string' && next.config && Number.isInteger(next.config.revision) && Array.isArray(next.catalog));
}

function accept(next, { recover = false } = {}) {
  if (!validState(next)) throw new Error('宿主返回了无法识别的配置，请重新连接。');
  if (state && state.thread.id !== next.thread.id) throw new Error('任务标识发生变化。为避免写入其他任务，请重新打开正确的任务面板。');
  if (!cache) {
    cache = draftCache(next.thread);
    // A new standalone library is the primary workspace. Attached task
    // cards still start as a single line so they never crowd the chat.
    if (next.thread.kind === 'library') {
      $('expand').setAttribute('aria-expanded', 'true');
      $('card-content').hidden = false;
    }
  }
  const unsaved = recover ? cache.read() : null;
  state = next;
  // A restarted service needs a fresh page receipt even if the layout is unchanged.
  if (next.integration?.mount?.status === 'waiting') lastReceipt = '';
  draft = profile(next.config);
  conflict = false;
  error = '';
  if (unsaved && signature(next.config) !== signature(unsaved.value)) {
    draft = unsaved.value;
    if (next.config.revision !== unsaved.base) {
      conflict = true;
      error = '本页草稿基于旧版本，已保留。请先备份草稿或载入最新配置。';
    }
    saveMessage = '已找回草稿';
    recovering = true;
  } else {
    cache.write(null, null);
    recovering = false;
  }
  render(true);
  scheduleReceipt();
}

function fail(caught) {
  conflict ||= caught?.status === 409;
  error = conflict ? '版本已更新，草稿已保留。' : caught?.name === 'AbortError' ? '连接超时，草稿已保留。' : caught?.message || '连接中断，草稿已保留。';
  if (conflict) render(false);
  else { renderError(); renderActions(); }
}

const history = createHistory({ $, element, current: () => state, request, dirty, locked: () => busy || conflict, change, fail });

async function refresh({ discardDraft = false } = {}) {
  if (fetching || busy || ((conflict || history.editing()) && !discardDraft)) return;
  if (discardDraft) history.cancel();
  const ticket = ++generation;
  fetching = true;
  try {
    const next = await request('/api/state?view=compact');
    if (ticket !== generation || busy || history.editing()) return;
    if (!validState(next)) throw new Error('服务响应异常，请重新连接。');
    if (state && next.thread.id !== state.thread.id) throw new Error('任务标识发生变化，已保留当前草稿。');
    const externalChange = state && state.config.revision !== next.config.revision;
    if (dirty() && !discardDraft && externalChange) throw Object.assign(new Error('版本冲突'), { status: 409 });
    if (!state || discardDraft || externalChange) {
      saveMessage = '';
      accept(next, { recover: !state });
      if (pane === 'versions') await history.load();
    } else {
      const needsRender = error || JSON.stringify(next) !== JSON.stringify(state);
      state = next;
      error = '';
      if (needsRender) render(false);
      if (next.integration?.mount?.status === 'waiting') { lastReceipt = ''; scheduleReceipt(); }
    }
  } catch (caught) { if (ticket === generation) fail(caught); }
  finally { fetching = false; renderError(); }
}

function changed() {
  saveMessage = '';
  recovering = false;
  if (!conflict) cache?.write(state.config.revision, dirty() ? draft : null);
}

function capabilities() {
  const focused = document.activeElement?.dataset.capabilityId;
  renderCapabilities({ state, draft, busy: busy || conflict, kind, $, element, update(id, mode) {
    if (!draft || busy || conflict) return;
    if (mode) draft.overrides[id] = mode;
    else delete draft.overrides[id];
    changed(); render(false);
  } });
  if (focused) [...$('capability-list').querySelectorAll('.switch')]
    .find(button => button.dataset.capabilityId === focused)?.focus({ preventScroll: true });
}

function renderIntegration() {
  $('integration-status').replaceChildren();
  [['context', '人设与背景'], ['capabilities', '能力控制'], ['mount', '面板挂载']].forEach(([key, name]) => {
    const value = state?.integration?.[key];
    const dt = element('dt', '', name);
    const dd = element('dd', '', value?.label || '尚未确认');
    dd.dataset.status = ['applied', 'active', 'supported', 'connected', 'verified'].includes(value?.status) ? 'ok' : 'warning';
    $('integration-status').append(dt, dd);
  });
  $('notice').textContent = state?.notice || '';
  if (state?.usage) {
    const { inputTokens, cachedInputTokens, outputTokens } = state.usage;
    const format = value => value.toLocaleString('zh-CN');
    $('integration-status').append(element('dt', '', '上次用量'),
      element('dd', '', `输入 ${format(inputTokens)} · 缓存 ${format(cachedInputTokens)} · 输出 ${format(outputTokens)} tokens`));
  }
  $('notice').hidden = !state?.notice;
}

function renderError() {
  $('error-banner').hidden = !error;
  $('error-message').textContent = error;
  $('reconnect').hidden = conflict;
  $('reload').hidden = !conflict;
  $('download-draft').hidden = !dirty();
  $('connection').textContent = error ? '连接需处理' : state ? '本地服务已连接' : '连接中';
  $('connection').dataset.connected = String(Boolean(state && !error));
}

function renderActions() {
  const changed = dirty();
  $('persona').disabled = !state || busy || conflict;
  $('background').disabled = !state || busy || conflict;
  $('apply').disabled = !state || busy || !changed || conflict;
  $('apply').textContent = busy ? '保存中…' : '保存';
  $('cancel').disabled = !changed || busy || conflict;
  $('export').disabled = !state || busy;
  $('import').disabled = !state || busy || changed || conflict || history.editing();
  $('copy-profile').disabled = !state || busy || !(draft?.persona || draft?.background);
  const count = [...(draft?.persona || '')].length + [...(draft?.background || '')].length;
  $('profile-length').textContent = count + ' 字符 · ' + Object.keys(draft?.overrides || {}).length + ' 项开关';
  $('apply').hidden = pane === 'versions' && !changed;
  $('reset').title = changed ? '清空本页草稿，保存后生效' : '将默认配置放入草稿';
  $('reset').disabled = !state || busy || conflict || !hasOverrides(draft);
  $('summary').textContent = changed ? '未保存' : !state ? '连接中' : hasOverrides(state.config) ? `v${state.config.revision}` : '默认';
  $('summary').dataset.dirty = String(changed);
  $('save-status').dataset.dirty = String(changed);
  const status = state?.integration?.[pane === 'profile' ? 'context' : 'capabilities']?.status;
  const labels = { 'not-connected': '未接通', connected: pane === 'profile' ? '后续轮次应用' : '控制已接通', accepted: '宿主已接受', 'catalog-observed': '执行未确认', 'catalog-stale': '目录已过期', 'catalog-partial': '部分状态未知', 'pending-reload': '等待重载', 'partially-prepared': '部分已准备', error: pane === 'profile' ? '接入异常' : '能力控制暂不可用' };
  const saved = changed ? (recovering ? '已找回草稿' : '未保存') : saveMessage || (hasOverrides(state?.config) ? `已保存 v${state.config.revision}` : '沿用默认');
  const liveStatus = state?.thread.kind === 'library' ? '仅存本地' : status === 'registered' ? '执行校验已注册' : labels[status] || '状态未确认';
  $('save-status').textContent = state ? `${saved} · ${liveStatus}` : '连接中';
}

function render(updateInputs) {
  if (state) {
    const library = state.thread.kind === 'library';
    $('heading').textContent = library ? '本地预设库' : '任务配置';
    $('scope-title').textContent = library ? '个人协作预设' : state.thread.title || '当前任务';
    $('scope-status').textContent = library ? '本地' : state.live ? '宿主在线' : '未接通';
    $('scope-status').dataset.live = String(Boolean(state.live));
    $('profile-help').textContent = library ? '保存后可从任务卡片的共享版本中选用，也可复制为文字。'
      : state.live ? '仅对当前任务生效。留空时沿用 Codex 默认设置。' : '已连接本地面板。接入 Codex 前，可复制下方说明到对话中。';
    $('versions-help').textContent = library ? '选择并预览一个版本，只恢复到本地预设库。' : '同一主机和账户下共享。恢复只改变当前任务。';
    $('client-version').textContent = 'ThreadBrief ' + state.version;
    $('task-title').textContent = state.thread.title || '当前任务';
    $('task-title').title = `任务 ${state.thread.id}${state.thread.hostId ? ` · ${state.thread.hostId}` : ''}`;
    $('version').textContent = `v${state.config.revision}`;
    document.title = `${state.thread.title || '当前任务'} · 任务配置`;
  }
  if (updateInputs && draft) {
    $('persona').value = draft.persona;
    $('background').value = draft.background;
  }
  renderActions();
  if (pane === 'capabilities') capabilities();
  if (pane === 'versions') history.render();
  renderIntegration(); renderError();
}

async function change(path, body, message, method = 'POST') {
  if (!state || busy || conflict) return false;
  ++generation;
  busy = true; render(false);
  try {
    const next = await request(path + '?view=compact', method, body);
    accept(next);
    saveMessage = message || '已保存 v' + state.config.revision;
    return true;
  } catch (caught) { fail(caught); return false; }
  finally { busy = false; render(false); }
}

async function apply() {
  if (!state || busy || !dirty() || conflict) return;
  const saved = await change('/api/config', { expectedRevision: state.config.revision, ...profile(draft) }, '', 'PUT');
  if (saved && pane === 'versions') history.load();
}

function activatePane(next, focus = false) {
  if (pane !== next && !dirty()) saveMessage = '';
  if (pane === 'versions' && pane !== next && !conflict && !history.renaming()) history.cancel();
  pane = next;
  panes.forEach(name => {
    const active = name === pane;
    $(`tab-${name}`).setAttribute('aria-selected', String(active));
    $(`tab-${name}`).tabIndex = active ? 0 : -1;
    $(`${name}-pane`).hidden = !active;
  });
  if (pane === 'versions') {
    if (history.editing()) history.render();
    else history.load();
  }
  if (pane === 'capabilities') capabilities();
  if (focus) $(`tab-${pane}`).focus();
  renderActions();
  scheduleReceipt();
}

function activateKind(next, focus = false) {
  kind = next;
  $('capability-search').value = '';
  $('capability-list').scrollTop = 0;
  document.querySelectorAll('[data-kind]').forEach(button => {
    const active = button.dataset.kind === kind;
    button.setAttribute('aria-selected', String(active)); button.tabIndex = active ? 0 : -1;
  });
  capabilities();
  if (focus) $(`category-${kind}`).focus();
  scheduleReceipt();
}

function keyboardTabs(event, options, current, activate) {
  let index = options.indexOf(current);
  if (event.key === 'ArrowRight') index = (index + 1) % options.length;
  else if (event.key === 'ArrowLeft') index = (index + options.length - 1) % options.length;
  else if (event.key === 'Home') index = 0;
  else if (event.key === 'End') index = options.length - 1;
  else return;
  event.preventDefault(); activate(options[index], true);
}

async function reportVisible() {
  if (!state || receiptPending) return;
  const bounds = document.querySelector('.panel').getBoundingClientRect();
  const receipt = { width: Math.round(bounds.width), height: Math.round(bounds.height), visibility: document.visibilityState };
  const key = JSON.stringify(receipt);
  if (key === lastReceipt) return;
  receiptPending = true;
  try { await request('/api/visible', 'POST', receipt); lastReceipt = key; }
  catch { /* Visibility acknowledgement is independent from config delivery. */ }
  finally { receiptPending = false; }
}

function scheduleReceipt() { clearTimeout(renderTimer); renderTimer = setTimeout(reportVisible, 150); }

$('expand').addEventListener('click', () => {
  const expanded = $('expand').getAttribute('aria-expanded') !== 'true';
  $('expand').setAttribute('aria-expanded', String(expanded));
  $('card-content').hidden = !expanded;
  if (expanded) refresh();
  scheduleReceipt();
});
panes.forEach(name => $('tab-' + name).addEventListener('click', () => activatePane(name)));
document.querySelector('.tabs').addEventListener('keydown', event => keyboardTabs(event, panes, pane, activatePane));
$('categories').addEventListener('keydown', event => keyboardTabs(event, ['skill', 'mcp', 'plugin', 'app'], kind, activateKind));
document.querySelectorAll('[data-kind]').forEach(button => button.addEventListener('click', () => activateKind(button.dataset.kind)));
['persona', 'background'].forEach(name => $(name).addEventListener('input', () => {
  if (!draft) return;
  draft[name] = $(name).value; changed(); renderActions(); renderError();
}));
$('reset').addEventListener('click', () => { if (draft && !busy && !conflict) { draft = profile(null); changed(); render(true); } });
$('cancel').addEventListener('click', () => { if (state && !busy) { draft = profile(state.config); changed(); render(true); } });
$('apply').addEventListener('click', apply);
$('reconnect').addEventListener('click', () => refresh());
$('reload').addEventListener('click', () => refresh({ discardDraft: true }));
$('download-draft').addEventListener('click', () => exportPreset(draft));
$('export').addEventListener('click', () => exportPreset(draft));
$('import').addEventListener('click', () => $('preset-file').click());
$('preset-file').addEventListener('change', async event => {
  const file = event.target.files[0];
  event.target.value = '';
  if (!state || !file || busy || dirty()) return;
  try {
    const next = await importPreset(file);
    if (busy || dirty() || conflict) throw new Error('请先保存或取消已有草稿');
    draft = next; changed(); activatePane('profile'); render(true);
    $('save-status').textContent = '已导入草稿，请核对后保存';
  } catch (caught) { fail(caught); }
});
$('copy-profile').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(profileText(draft));
    $('save-status').textContent = '已复制人设与背景';
  } catch { fail(new Error('未获得剪贴板权限，请在文本框内手动复制。')); }
});
$('capability-search').addEventListener('input', () => { $('capability-list').scrollTop = 0; capabilities(); });
$('only-changed').addEventListener('click', event => {
  const button = event.currentTarget;
  button.setAttribute('aria-pressed', String(button.getAttribute('aria-pressed') !== 'true'));
  capabilities();
});
document.addEventListener('keydown', event => {
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's' && !event.isComposing) {
    event.preventDefault();
    if (!history.editing()) apply();
  }
});
document.addEventListener('visibilitychange', () => {
  scheduleReceipt();
  if (document.visibilityState === 'visible') refresh();
});
window.addEventListener('resize', scheduleReceipt);
new ResizeObserver(scheduleReceipt).observe(document.querySelector('.panel'));
window.addEventListener('beforeunload', event => { if (dirty()) { event.preventDefault(); event.returnValue = ''; } });
render(false);
refresh();
function poll() {
  const expanded = !$('card-content').hidden;
  if (document.visibilityState === 'visible' && !busy) refresh();
  setTimeout(poll, expanded ? 5000 : 20000);
}
setTimeout(poll, 5000);
