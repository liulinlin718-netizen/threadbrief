import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile, mkdir, access } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { backup, restore } from '../../scripts/backup.mjs';
import { ensureBinding, runtimePaths } from '../lib/runtime.mjs';
import { openThreadBindings } from '../lib/thread-bindings.mjs';
import { ThreadStore } from '../lib/store.mjs';
import { digest } from '../lib/storage-io.mjs';
import { readAcceptedReceipt, writeAcceptedReceipt } from '../native-adapter/receipt-ledger.mjs';

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'threadbrief-backup-'));
  t.after(async () => {
    assert.ok(dirname(root) === resolve(tmpdir()) && basename(root).startsWith('threadbrief-backup-'));
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  });
  const source = join(root, 'from');
  const dest = join(root, 'to');
  const file = join(root, 'private.json');
  await mkdir(source);
  await mkdir(dest);
  const paths = runtimePaths(source);
  const binding = await ensureBinding(paths.bindingFile);
  const registry = await openThreadBindings({ directory: paths.registryDirectory, binding });
  const current = await registry.register(binding);
  const sibling = { ...binding, threadId: randomUUID(), title: 'Sibling' };
  const card = await registry.register(sibling);
  const store = new ThreadStore(join(source, 'data'));
  await store.save(sibling, { persona: '审阅', background: 'Example', overrides: { 'skill:a': 'on' }, expectedRevision: 0 });
  await store.save(sibling, { persona: '审阅', background: '', overrides: {}, expectedRevision: 1 });
  await store.save(binding, { persona: 'Writer', background: '', overrides: {}, expectedRevision: 0 });
  const other = { ...sibling, accountScope: 'elsewhere' };
  await store.save(other, { persona: 'other-account-private-text', background: '', overrides: {}, expectedRevision: 0 });
  await store.renameSharedVersion(binding, { targetRevision: 1, expectedRevision: 1, expectedHistoryRevision: 0, name: 'Named' });
  const receipt = {
    type: 'threadbrief.app-server-accepted', version: 1, status: 'app-server-accepted', evidence: 'turn/start.result',
    scope: store._paths(sibling).scope, mode: 'overlay', revision: 2, requestId: 'sample',
    turnId: 'example', compiledHash: 'e'.repeat(64),
  };
  await writeAcceptedReceipt(join(paths.bridgeDirectory, 'receipts'), receipt);
  await writeFile(paths.metadataFile, JSON.stringify({ secret: 'private-server-key' }));
  return { source, dest, file, store, binding, sibling, card, current, receipt };
}

test('portable backup preserves task scope, names, history and last receipts but rotates all private links', async t => {
  const { source, dest, file, store, binding, sibling, card, current, receipt } = await fixture(t);
  const counts = await backup(source, file);
  assert.deepEqual(counts, { cards: 2, tasks: 2, versions: 3 });
  const text = await readFile(file, 'utf8');
  for (const term of [card.token, current.token, 'other-account-private-text', 'private-server-key', 'registry.key']) {
    assert.ok(!text.includes(term));
  }
  await assert.rejects(backup(source, file), { code: 'EEXIST' });
  await restore(dest, file);
  const paths = runtimePaths(dest);
  assert.deepEqual(JSON.parse(await readFile(paths.bindingFile, 'utf8')), binding);
  const registry = await openThreadBindings({ directory: paths.registryDirectory, binding });
  const cards = (await registry.list()).records;
  assert.equal(cards.length, 2);
  assert.equal(cards.find(item => item.title === 'Sibling').threadId, sibling.threadId);
  assert.equal(await registry.lookup(card.token), null);
  const recovered = new ThreadStore(join(dest, 'data'));
  for (const scope of [binding, sibling]) {
    assert.deepEqual(await recovered.history(scope), await store.history(scope));
    assert.deepEqual(await recovered.sharedVersionHistory(scope), await store.sharedVersionHistory(scope));
  }
  assert.deepEqual(await readAcceptedReceipt(join(paths.bridgeDirectory, 'receipts'), receipt.scope), receipt);
  await assert.rejects(restore(dest, file), /fresh/);
  assert.deepEqual(await recovered.history(sibling), await store.history(sibling));
});

test('failed backup validation leaves the target unbound and never writes arbitrary paths', async t => {
  const { source, dest, file } = await fixture(t);
  await backup(source, file);
  const data = JSON.parse(await readFile(file, 'utf8'));
  data.tasks[0].records[0].persona = 'tampered';
  await writeFile(file, JSON.stringify(data));
  await assert.rejects(restore(dest, file), /damaged/);
  const { checksum, ...body } = data;
  await writeFile(file, JSON.stringify({ ...body, checksum: digest(body) }));
  await assert.rejects(restore(dest, file), /validation/);
  for (const target of ['data', 'current-thread.json', '.runtime/thread-bindings']) {
    await assert.rejects(access(join(dest, target)), { code: 'ENOENT' });
  }
});
