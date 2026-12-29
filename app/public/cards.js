const $ = id => document.getElementById(id);
let entries = [], skipped = 0;

function render() {
  const term = $('query').value.trim().toLowerCase();
  const matching = entries.filter(card => [card.id, card.title].some(field => field.toLowerCase().includes(term)));
  $('result').textContent = (matching.length ? matching.length + ' 张卡片' : '无匹配任务')
    + (skipped ? ' · 跳过 ' + skipped + ' 条未通过校验的记录' : '');
  $('cards').replaceChildren();
  for (const card of matching) {
    if (!/^\/panel\/[a-zA-Z0-9_-]{32}$/.test(card.href)) continue;
    const link = document.createElement('a');
    link.href = card.href;
    const label = document.createElement('span');
    label.textContent = card.title || '未命名任务';
    const hint = document.createElement('small');
    hint.textContent = card.library ? '本地预设库' : (card.primary ? '初始绑定 · ' : '') + card.id;
    link.append(label, hint);
    $('cards').append(link);
  }
}
async function load() {
  $('refresh').disabled = true;
  try {
    const response = await fetch(location.pathname + '/list', { credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(12000) });
    if (!response.ok) throw new Error();
    const data = await response.json();
    entries = data.cards.sort((a, b) => Number(b.primary) - Number(a.primary));
    skipped = data.skipped;
    render();
  } catch {
    entries = [];
    $('cards').replaceChildren();
    $('result').textContent = '无法加载，请重新运行 Start-Cards.cmd 或 npm run cards。';
  } finally { $('refresh').disabled = false; }
}
$('query').addEventListener('input', render);
$('refresh').addEventListener('click', load);
load();
