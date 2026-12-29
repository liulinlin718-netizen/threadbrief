import test from 'node:test';
import assert from 'node:assert/strict';
import { readCapabilityCatalog } from './capability-catalog.mjs';
import { createAutomaticPanel } from './automatic-panel.mjs';

const scope = { hostId: 'local', accountScope: 'isolated', threadId: '11111111-2222-4333-8444-555555555555' };
const servers = [{ name: 'notes', runtimeStatus: 'connected' }];
const skill = { name: 'example', path: '/test/SKILL.md', enabled: true };
const values = {
  'skills/list': { data: [{ skills: [skill], errors: [] }] },
  'app/installed': { apps: [{ id: 'app-one', enabled: true, callable: true }] },
  'plugin/installed': { marketplaces: [{ plugins: [{ id: 'pkg', installed: true, enabled: true }] }] },
};
const catalog = (changes = {}, extra = {}) => readCapabilityCatalog({ scope, servers, cwd: '/example',
  rpc: { call: async method => ({ result: ({ ...values, ...changes })[method] }) }, ...extra });

test('failed categories retain only prior same-task entries, successful empty categories are cleared', async () => {
  const previous = await catalog();
  const partial = await catalog({ 'skills/list': { data: null }, 'plugin/installed': null, 'app/installed': { apps: [] } }, { previous });
  assert.deepEqual(partial.failures, ['skills', 'plugins']);
  assert.deepEqual(partial.items.map(v => v.kind).sort(), ['mcp', 'plugin', 'skill']);
  const foreign = await catalog({ 'skills/list': null }, { previous, scope: { ...scope, threadId: 'sibling' } });
  assert.ok(!foreign.items.some(v => v.kind === 'skill'));
  const failedServers = await catalog({}, { previous, servers: null });
  assert.equal(failedServers.items.find(v => v.kind === 'mcp').effective, null);
  assert.equal(failedServers.items.find(v => v.kind === 'skill').available, true);
  assert.deepEqual(failedServers.failures, ['mcp', 'apps']);
  const recovered = await catalog({}, { previous: failedServers });
  assert.deepEqual(recovered.failures, []);
  assert.equal(recovered.items.find(v => v.kind === 'mcp').effective, true);
});

test('a successful envelope containing skill or marketplace errors cannot silently replace valid entries', async () => {
  const previous = await catalog();
  const partial = await catalog({
    'skills/list': { data: [{ skills: [], errors: [{ message: 'fixture' }] }] },
    'plugin/installed': { marketplaces: [], marketplaceLoadErrors: [{ message: 'fixture' }] },
  }, { previous });
  assert.deepEqual(partial.failures, ['skills', 'plugins']);
  assert.equal(partial.items.length, previous.items.length);
  assert.ok(!JSON.stringify(partial).includes('fixture'));
});

test('identical duplicates are folded, conflicting identities fail one category, native disabled skills stay disabled', async () => {
  const skills = list => catalog({ 'skills/list': { data: [{ skills: list }] } });
  assert.equal((await skills([skill, skill])).items.filter(v => v.kind === 'skill').length, 1);
  assert.equal((await skills([{ ...skill, enabled: false }])).items.find(v => v.kind === 'skill').available, false);
  const bad = await skills([skill, { ...skill, name: 'collision' }]);
  assert.deepEqual(bad.failures, ['skills']);
  assert.ok(bad.items.some(v => v.kind === 'plugin'));
});

test('a closed thread cannot publish a late mount and a reopened thread can mount again', async () => {
  let release;
  const blocked = new Promise(resolve => { release = resolve; });
  const observed = [];
  let attempts = 0;
  const panel = createAutomaticPanel({
    panelOrigin: 'http://127.0.0.1:5000',
    registry: { register: async value => ({ ...value, token: 'a'.repeat(32) }) },
    rpc: { async call(method) {
      if (method === 'mcpServerStatus/list') {
        if (++attempts === 1) await blocked;
        return { result: { data: [{ name: 'codex_app', pluginId: 'codex-app-tools@openai-bundled', runtimeStatus: 'connected',
          tools: { open: { name: 'open_in_codex' } } }] } };
      }
      return { result: { structuredContent: { threadId: scope.threadId, status: 'opened' } } };
    } },
    onObservation: value => observed.push(value),
  });
  const first = panel.mount(scope);
  await new Promise(resolve => setImmediate(resolve));
  panel.close(scope.threadId);
  release();
  assert.equal((await first).reason, 'THREAD_CLOSED');
  assert.equal(observed.length, 0);
  assert.equal((await panel.mount(scope)).status, 'opened');
  panel.close(scope.threadId);
  assert.equal((await panel.mount(scope)).status, 'opened');
  assert.equal(attempts, 3);
});
