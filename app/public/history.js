// History loads on demand. Stale replies may never replace a newer search,
// an in-progress rename, or the confirmation for a different revision.
export function createHistory({ $, element, current, request, dirty, locked, change, fail }) {
  let items = [], total = 0, nextBefore = null, historyRevision = 0;
  let historyAction = null, generation = 0, loading = false, failure = '', searchTimer;
  async function load(more = false) {
    if (historyAction || !current()) return;
    const ticket = ++generation;
    const query = new URLSearchParams({ limit: '24', q: $('history-search').value.trim() });
    if (more && nextBefore) query.set('before', String(nextBefore));
    loading = true; failure = '';
    renderHistory();
    try {
      const data = await request('/api/history?' + query);
      if (ticket !== generation) return;
      if (more && data.historyRevision !== historyRevision) return load();
      items = more ? items.concat(data.history) : data.history;
      total = data.total;
      historyRevision = data.historyRevision;
      nextBefore = data.nextBefore;
    } catch { if (ticket === generation) failure = '共享历史暂不可用。当前任务仍可编辑，请稍后刷新。'; }
    finally {
      if (ticket === generation) { loading = false; renderHistory(); }
    }
  }

  async function preview(entry) {
    const pending = { revision: entry.revision, mode: 'preview', expectedRevision: current().config.revision, expectedHistoryRevision: historyRevision };
    historyAction = pending;
    renderHistory();
    try {
      const data = await request(`/api/history/${entry.revision}`);
      if (historyAction !== pending) return;
      pending.preview = data;
      renderHistory();
      $('history-list').querySelector('.history-editor')?.scrollIntoView({ block: 'nearest' });
    } catch (error) {
      if (historyAction !== pending) return;
      historyAction = null; fail(error); renderHistory();
    }
  }

  async function commit(action) {
    if (!historyAction || locked() || dirty()) return;
    const pending = { ...historyAction };
    const body = { expectedRevision: pending.expectedRevision, expectedHistoryRevision: pending.expectedHistoryRevision,
      targetRevision: pending.revision, ...(action === 'rename' ? { name: pending.value } : {}) };
    const saved = await change(action === 'restore' ? '/api/rollback' : '/api/history/' + action, body,
      action === 'rename' ? '版本名称已保存' : action === 'delete' ? '历史版本已删除' : '已恢复 v' + pending.revision);
    if (saved) { historyAction = null; await load(); }
  }

  function renderHistory() {
    const focused = document.activeElement;
    const selection = focused?.id === 'version-name' ? [focused.selectionStart, focused.selectionEnd] : null;
    const state = current();
    const history = items;
    $('history-refresh').disabled = loading || Boolean(historyAction) || locked();
    $('history-search').disabled = Boolean(historyAction) || locked();
    $('history-next').hidden = !nextBefore;
    $('history-next').disabled = loading || Boolean(historyAction) || locked();
    $('history-count').textContent = total ? `${total} 条` : '';
    const list = $('history-list');
    list.setAttribute('aria-busy', String(loading));
    list.replaceChildren();
    if (failure || !history.length) {
      list.append(element('p', 'history-note', failure || (loading ? '读取中…' : '暂无记录')));
      return;
    }
    if (dirty()) list.append(element('p', 'history-note', '先保存或取消草稿'));
    [...history].sort((a, b) => b.revision - a.revision).forEach(entry => {
      const item = element('div', 'history-item');
      item.dataset.revision = String(entry.revision);
      const row = element('div', 'history-row');
      const label = element('span', 'history-label', entry.name || `v${entry.revision}`);
      label.title = entry.name ? `${entry.name} · v${entry.revision}` : `v${entry.revision}`;
      row.append(label);
      if (entry.name) row.append(element('span', 'history-number', `v${entry.revision}`));
      const actions = element('div', 'history-actions');
      const disabled = dirty() || locked() || loading;
      if (entry.current) actions.append(element('span', 'history-current', '当前任务'));
      else {
        const restore = element('button', 'text-button', '恢复此版本');
        restore.type = 'button'; restore.disabled = disabled || Boolean(historyAction);
        restore.setAttribute('aria-label', `恢复版本 ${entry.revision}`);
        restore.addEventListener('click', () => preview(entry));
        actions.append(restore);
      }
      const more = element('button', 'history-more', '···');
      more.type = 'button'; more.disabled = disabled || historyAction?.mode === 'rename';
      more.setAttribute('aria-label', `管理版本 ${entry.revision}`);
      more.setAttribute('aria-expanded', String(historyAction?.revision === entry.revision));
      more.addEventListener('click', () => {
        historyAction = historyAction?.revision === entry.revision ? null : {
          revision: entry.revision, mode: 'menu', value: entry.name || '',
          expectedRevision: state.config.revision, expectedHistoryRevision: historyRevision
        };
        renderHistory();
      });
      actions.append(more); row.append(actions); item.append(row);
      if (historyAction?.revision === entry.revision) {
        const editor = element('div', 'history-editor');
        const addButton = (text, aria, callback, className = '') => {
          const button = element('button', className, text);
          button.type = 'button'; button.disabled = disabled;
          button.setAttribute('aria-label', aria); button.addEventListener('click', callback);
          editor.append(button); return button;
        };
        if (historyAction.mode === 'preview') {
          if (historyAction.preview) {
            const preview = historyAction.preview;
            const changes = new Set([...Object.keys(state.config.overrides), ...Object.keys(preview.overrides)]);
            const changed = [...changes].filter(id => state.config.overrides[id] !== preview.overrides[id]);
            const profileChanges = [['persona', '人设'], ['background', '背景']].filter(([key]) => state.config[key] !== preview[key]);
            editor.append(element('strong', 'history-confirm', '恢复到当前卡片'));
            for (const [key, label] of profileChanges) {
              editor.append(element('p', 'preview-text', label + ' · ' + (preview[key] || '清空')));
            }
            const names = new Map(state.catalog.map(entry => [entry.id, entry.name]));
            const labels = { on: '开启', off: '关闭', inherit: '跟随 Codex' };
            if (changed.length) {
              const details = element('details', 'preview-text');
              details.append(element('summary', '', '修改 ' + changed.length + ' 项能力'));
              for (const id of changed) details.append(element('p', '', (names.get(id) || id) + ' · ' + labels[preview.overrides[id] || 'inherit']));
              editor.append(details);
            }
            addButton('确认恢复', `确认恢复版本 ${entry.revision}`, () => commit('restore'));
          } else editor.append(element('p', 'history-confirm', '正在比较…'));
          addButton('取消', '取消版本操作', () => { historyAction = null; renderHistory(); });
        } else if (historyAction.mode === 'menu') {
          addButton('重命名', `重命名版本 ${entry.revision}`, () => {
            historyAction.mode = 'rename'; renderHistory(); $('version-name')?.focus();
          });
          const remove = addButton('删除', `删除版本 ${entry.revision}`, () => {
            historyAction.mode = 'delete'; renderHistory();
          }, 'danger');
          remove.disabled ||= Number(entry.activeThreadCount) > 0;
          if (Number(entry.activeThreadCount) > 0) remove.title = `此版本仍被 ${entry.activeThreadCount} 个任务使用，请先切换这些任务。`;
        } else if (historyAction.mode === 'rename') {
          const input = element('input', 'version-name');
          input.id = 'version-name'; input.type = 'text'; input.maxLength = 80;
          input.placeholder = `v${entry.revision}`; input.value = historyAction.value;
          input.setAttribute('aria-label', `版本 ${entry.revision} 的名称`); input.disabled = disabled;
          input.addEventListener('input', () => { historyAction.value = input.value; });
          input.addEventListener('keydown', event => {
            if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); commit('rename'); }
            if (event.key === 'Escape') { historyAction = null; renderHistory(); }
          });
          editor.append(input);
          addButton('保存', `保存版本 ${entry.revision} 名称`, () => commit('rename'));
          addButton('取消', '取消版本操作', () => { historyAction = null; renderHistory(); });
        } else {
          editor.append(element('p', 'history-confirm', '删除后将从历史列表移除，无法再恢复此版本。'));
          addButton('确认删除', `确认删除版本 ${entry.revision}`, () => commit('delete'), 'danger');
          addButton('取消', '取消版本操作', () => { historyAction = null; renderHistory(); });
        }
        item.append(editor);
      }
      list.append(item);
    });
    if (selection && $('version-name') && !locked()) {
      $('version-name').focus(); $('version-name').setSelectionRange(...selection);
    }
  }

  $('history-search').addEventListener('input', () => {
    clearTimeout(searchTimer);
    ++generation;
    loading = true;
    renderHistory();
    searchTimer = setTimeout(() => load(), 150);
  });
  $('history-next').addEventListener('click', () => load(true));
  $('history-refresh').addEventListener('click', () => load());
  return {
    load, render: renderHistory, editing: () => Boolean(historyAction),
    renaming: () => historyAction?.mode === 'rename',
    cancel: () => { historyAction = null; },
  };
}
