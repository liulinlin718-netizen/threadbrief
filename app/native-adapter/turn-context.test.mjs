import test from 'node:test';
import assert from 'node:assert/strict';
import { createTurnContext, isStdioAppServer, observedUsage } from './turn-context.mjs';
import { prepareTurn } from './request-overlay.mjs';
import { prepareSkillTurn } from './skill-turn.mjs';

const scope = { hostId: 'private-host', accountScope: 'private-account', threadId: 'test-thread' };
const host = { editor: { kind: 'application', value: 'editor document' } };
const request = (params = {}, method = 'turn/start') => ({ id: 1, method, params: { threadId: scope.threadId, input: [], ...params } });
const response = { result: { turn: { id: 'accepted' } } };
const prepare = (book, params, persona = 'Example') => prepareTurn({
  message: request(params), scopeForThread: () => scope, retainedContext: book.fragments(scope.threadId),
  store: { get: async () => ({ revision: 1, persona, background: '', overrides: {} }) },
});

test('new overlays preserve retained client sources and suppress private identifiers', async () => {
  const book = createTurnContext();
  const first = book.capture(request({ additionalContext: host }));
  book.accept(first, response);
  for (const params of [{}, { additionalContext: null }]) {
    const next = await prepare(book, params);
    assert.equal(next.message.params.additionalContext.editor, host.editor);
    assert.doesNotMatch(next.message.params.additionalContext.threadbrief.value, /private-host|private-account|test-thread/);
    assert.equal(next.message.params.additionalContext.threadbrief.kind, 'untrusted');
  }
  const cleared = await prepare(book, { additionalContext: {} });
  assert.deepEqual(Object.keys(cleared.message.params.additionalContext), ['threadbrief']);
  assert.equal((await prepare(book, {}, '')).changed, false);
  assert.equal(book.fragments('sibling'), undefined);
  book.close(scope.threadId);
  assert.equal(book.fragments(scope.threadId), undefined);
});

test('only accepted replacements win, including steer. Late replies cannot revive a closed card', () => {
  const book = createTurnContext();
  const earlier = book.capture(request({ additionalContext: host, disabledPluginIds: ['preserved'] }));
  const clear = book.capture(request({ additionalContext: {} }, 'turn/steer'));
  book.accept(clear, { result: { turnId: 'steer' } });
  book.accept(earlier, response);
  assert.deepEqual(book.fragments(scope.threadId), {});
  assert.deepEqual([...book.disabled(scope.threadId)], ['preserved']);
  assert.deepEqual([...book.disabled(scope.threadId, [])], []);
  const rejected = book.capture(request({ additionalContext: host, disabledPluginIds: [] }));
  book.accept(rejected, { error: { code: 42 } });
  book.accept(rejected, { result: { turn: { id: 'a', status: 'failed' } } });
  assert.deepEqual(book.fragments(scope.threadId), {});
  assert.deepEqual([...book.disabled(scope.threadId)], ['preserved']);
  book.close(scope.threadId);
  book.accept(rejected, response);
  assert.equal(book.fragments(scope.threadId), undefined);
  assert.equal(book.disabled(scope.threadId), undefined);
});

test('never auto-invokes a skill belonging to a host-disabled plugin or from a failed refresh', () => {
  const item = { kind: 'skill', id: 'skill:configured', parentId: 'plugin:owner', defaultEnabled: true,
    configMapping: { kind: 'skill', path: '/tools/SKILL.md', skillName: 'fixture' } };
  const catalog = { scope, items: [item] };
  const profile = { revision: 1, overrides: { 'skill:configured': 'on', 'plugin:owner': 'on' } };
  const message = request({ disabledPluginIds: ['owner'] });
  const plan = prepareSkillTurn({ message, catalog, scope, profile, disabledPluginIds: new Set(['owner']) });
  assert.equal(plan.message, message);
  assert.equal(plan.changed, false);
  const stale = prepareSkillTurn({ message: request(), catalog: { ...catalog, failures: ['skills'] }, scope, profile });
  assert.equal(stale.status, 'unsupported');
});

test('only an actual stdio app-server command uses the proxy', () => {
  for (const args of [['app-server'], ['app-server', '--stdio'], ['-c', 'a=1', 'app-server', '--listen', 'stdio://']]) {
    assert.equal(isStdioAppServer(args), true);
  }
  for (const args of [['--version'], ['exec', 'app-server'], ['app-server', '--listen=ws://127.0.0.1:1'],
    ['app-server', '--listen', 'unix://'], ['app-server', 'proxy'], ['app-server', 'daemon'],
    ['app-server', '--print-startup-config'], ['app-server', 'generate-ts'], ['app-server', '--startup-oauth']]) {
    assert.equal(isStdioAppServer(args), false, args.join(' '));
  }
});

test('usage has no synthesized counters or unexpected fields', () => {
  const last = { inputTokens: 900, outputTokens: 15, cachedInputTokens: 200 };
  assert.deepEqual(observedUsage({ tokenUsage: { last: { ...last, private: 'discard' } } }), last);
  assert.equal(observedUsage({ tokenUsage: { last: { ...last, cachedInputTokens: -1 } } }), null);
  assert.equal(observedUsage({}), null);
});
