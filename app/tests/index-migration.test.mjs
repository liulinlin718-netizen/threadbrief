import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ThreadStore } from '../lib/store.mjs';
import { digest } from '../lib/storage-io.mjs';

const scope = { hostId: 'local', accountScope: 'A', threadId: 'one' };
const child = { ...scope, threadId: 'two' };
const profile = persona => ({ persona, background: '', overrides: {} });

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'threadbrief-index-'));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5 }));
  const store = new ThreadStore(root);
  return { root, store, paths: store.shared.paths(scope) };
}

async function legacy(paths, entries) {
  const body = { version: 1, authority: paths.authority, nextRevision: entries.length + 1, historyRevision: 8, entries };
  await mkdir(paths.directory, { recursive: true });
  const text = JSON.stringify({ ...body, hash: digest(body) });
  await writeFile(paths.legacy, text);
  return text;
}

test('imports v1 histories over 2 MB without copying prompts into the index or changing old files', async t => {
  const { store, paths } = await fixture(t);
  const entries = [];
  for (let i = 1; i <= 32; i++) {
    const value = { ...profile(`Role ${i}`), background: '示例'.repeat(12000) };
    await store.save(scope, { expectedRevision: i - 1, ...value });
    entries.push({ revision: i, profileHash: digest(value), profile: value,
      ...(i === 2 ? { name: '名称保留' } : {}), ...(i === 4 ? { deleted: true } : {}) });
  }
  const text = await legacy(paths, entries);
  assert.ok(Buffer.byteLength(text) > 2_000_000);
  const view = await store.sharedVersionHistory(child);
  assert.equal(view.historyRevision, 8);
  assert.equal(view.history.length, 31);
  assert.equal(view.history[1].name, '名称保留');
  assert.equal(view.history[3].revision, 5);
  assert.equal(view.history.at(-1).activeThreadCount, 1);
  assert.deepEqual(await store.previewSharedVersion(child, 2), entries[1].profile);
  await assert.rejects(store.previewSharedVersion(child, 4), { code: 'REVISION_NOT_FOUND' });
  assert.equal((await store.get(child)).revision, 0);
  const restored = await store.restoreSharedVersion(child, { expectedRevision: 0, targetRevision: 2 });
  assert.equal(restored.persona, 'Role 2');
  assert.ok((await stat(paths.file)).size < 12000);
  assert.doesNotMatch(await readFile(paths.file, 'utf8'), /Role |示例|background|overrides/);
  assert.equal(await readFile(paths.legacy, 'utf8'), text);
});

test('child turns retain reset and stopped skill intent across legacy revisions without a full read after editing', async t => {
  const { store } = await fixture(t);
  const directory = store._paths(scope).directory;
  await mkdir(directory, { recursive: true });
  const body = { version: 1, scope, revision: 1, ...profile('A'), overrides: { 'skill:old': 'on' }, previousHash: null };
  const file = join(directory, 'r0000000000000001.json');
  const content = JSON.stringify({ ...body, hash: digest(body) });
  await writeFile(file, content);
  const first = await store.getForChild(scope);
  assert.deepEqual(first.history, { hadText: true, skills: ['skill:old'] });
  for (let i = 1; i < 5; i++) await store.save(scope, { expectedRevision: i, ...profile(''),
    overrides: i % 2 ? { 'skill:extra': 'on' } : {} });
  const childRead = new ThreadStore(store.dataDirectory);
  childRead._records = () => assert.fail('unexpected full chain read');
  const current = await childRead.getForChild(scope);
  assert.deepEqual(current.profile, { ...profile(''), revision: 5 });
  assert.deepEqual(current.history, { hadText: true, skills: ['skill:extra', 'skill:old'] });
  assert.deepEqual(await store.get(scope), current.profile);
  assert.equal(await readFile(file, 'utf8'), content);
  assert.equal((await childRead.getForChild(child)).profile.revision, 0);
});

test('retains orphaned v1 snapshots and validates checksums on demand', async t => {
  const { paths, store } = await fixture(t);
  const value = profile('orphaned');
  await legacy(paths, [{ revision: 1, profile: value, profileHash: digest(value), name: 'Saved' }]);
  assert.deepEqual(await store.previewSharedVersion(scope, 1), value);
  await writeFile(paths.legacy, '{"version":1}');
  await assert.rejects(store.previewSharedVersion(scope, 1), { code: 'CORRUPT_STORE' });
  assert.equal((await store.sharedVersionHistory(scope)).history[0].name, 'Saved');
});

test('a second process can update the active profile while only the modified task is re-indexed', async t => {
  const { root, store, paths } = await fixture(t);
  const other = new ThreadStore(root);
  await store.save(scope, { expectedRevision: 0, ...profile('A') });
  await other.save(child, { expectedRevision: 0, ...profile('B') });
  assert.equal((await store.sharedVersionHistory(scope)).history.length, 2);
  const reads = [];
  const read = store._records.bind(store);
  store._records = async (task, checkpoint) => {
    reads.push([task.scope.threadId, checkpoint?.revision]);
    return read(task, checkpoint);
  };
  await store.sharedVersionHistory(scope);
  assert.deepEqual(reads, []);
  await other.save(child, { expectedRevision: 1, ...profile('C') });
  assert.equal((await store.sharedVersionHistory(scope)).history.length, 3);
  assert.deepEqual(reads, [['two', 1]]);
  await store.shared.mark(paths, store._paths(child)); // crash before publication
  assert.equal((await store.sharedVersionHistory(scope)).history.length, 3);
  assert.deepEqual(await readdir(paths.lock), []);
  assert.equal((await store.get(scope)).persona, 'A');
  assert.equal((await store.get(child)).persona, 'C');
});

test('read-only history views notice equal-length renames, reject corruption and never expose cached objects', async t => {
  const { root, store, paths } = await fixture(t);
  const other = new ThreadStore(root);
  await store.save(scope, { expectedRevision: 0, ...profile('First') });
  const edit = { expectedRevision: 1, targetRevision: 1 };
  await store.renameSharedVersion(scope, { ...edit, expectedHistoryRevision: 0, name: 'Alpha' });
  const first = await store.sharedVersionHistory(scope);
  first.history[0].name = 'Untrusted client edit';
  assert.equal((await store.sharedVersionHistory(scope)).history[0].name, 'Alpha');
  const size = (await stat(paths.file)).size;
  await other.renameSharedVersion(scope, { ...edit, expectedHistoryRevision: 1, name: 'Delta' });
  assert.equal((await stat(paths.file)).size, size);
  assert.equal((await store.sharedVersionHistory(scope)).history[0].name, 'Delta');
  await writeFile(paths.file, (await readFile(paths.file, 'utf8')).replace('Delta', 'Other'));
  await assert.rejects(store.sharedVersionHistory(scope), { code: 'CORRUPT_STORE' });
  assert.equal((await store.get(scope)).persona, 'First');
});

test('missing shared source cannot restore a fabricated version or expose another authority', async t => {
  const { store, paths } = await fixture(t);
  await store.save(scope, { expectedRevision: 0, ...profile('account A') });
  const foreign = { ...child, accountScope: 'B' };
  await store.save(foreign, { expectedRevision: 0, ...profile('account B') });
  await store.sharedVersionHistory(scope);
  const { hash, ...body } = JSON.parse(await readFile(paths.file, 'utf8'));
  body.entries[0].source = digest(foreign);
  await writeFile(paths.file, JSON.stringify({ ...body, hash: digest(body) }));
  await assert.rejects(store.previewSharedVersion(scope, 1), { code: 'CORRUPT_STORE' });
  assert.equal((await store.get(scope)).persona, 'account A');
});

test('a new explicit save can reintroduce a deleted preset without restoring its old title', async t => {
  const { store } = await fixture(t);
  await store.save(scope, { expectedRevision: 0, ...profile('A') });
  await store.save(scope, { expectedRevision: 1, ...profile('B') });
  await store.renameSharedVersion(scope, { expectedRevision: 2, expectedHistoryRevision: 0, targetRevision: 1, name: 'First' });
  await store.deleteSharedVersion(scope, { expectedRevision: 2, expectedHistoryRevision: 1, targetRevision: 1 });
  await store.save(child, { expectedRevision: 0, ...profile('A') });
  const view = await store.sharedVersionHistory(child);
  assert.deepEqual(view.history.find(v => v.current), { current: true, revision: 1, activeThreadCount: 1 });
  assert.equal(view.historyRevision, 3);
});

test('ordinary reads verify the two newest records while audit still verifies the full immutable chain', async t => {
  const { store } = await fixture(t);
  for (let i = 0; i < 6; i++) await store.save(scope, { expectedRevision: i, ...profile(String(i)) });
  const read = store._record.bind(store);
  const numbers = [];
  store._record = (p, n) => { numbers.push(n); return read(p, n); };
  assert.equal((await store.get(scope)).revision, 6);
  assert.deepEqual(numbers, [6, 5]);
  const first = join(store._paths(scope).directory, 'r0000000000000001.json');
  await writeFile(first, '{}');
  await assert.rejects(store.history(scope), { code: 'CORRUPT_STORE' });
  await assert.rejects(store.save(scope, { expectedRevision: 6, ...profile('later') }), { code: 'CORRUPT_STORE' });
});
