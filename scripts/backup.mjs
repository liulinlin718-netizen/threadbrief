// Offline, single-namespace migration. The archive contains private text.
// Recreate registry tokens and omit the host's configuration and diagnostics.
import { lstat, mkdir, mkdtemp, readdir, rename, rm } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { ThreadStore } from '../app/lib/store.mjs';
import { digest, durableWrite, ensureDirectory, regularJSON, withMutex } from '../app/lib/storage-io.mjs';
import { normalizeProfile, normalizeScope } from '../app/lib/profile.mjs';
import { readJSON, runtimePaths, selectRegistry, validateBinding } from '../app/lib/runtime.mjs';
import { isThreadId, openThreadBindings } from '../app/lib/thread-bindings.mjs';
import { readAcceptedReceipt, writeAcceptedReceipt } from '../app/native-adapter/receipt-ledger.mjs';

const LIMIT = 128 * 1024 * 1024;
const app = fileURLToPath(new URL('../app', import.meta.url));
async function exists(file) {
  try { await lstat(file); return true; }
  catch (error) { if (error.code === 'ENOENT') return false; throw error; }
}

function cleanBinding(value) {
  const scope = normalizeScope(validateBinding(value));
  return { ...scope, title: value.title || '', ...(value.kind === 'library' ? { kind: 'library' } : {}) };
}

async function capture(root) {
  const paths = runtimePaths(root);
  const binding = cleanBinding(await readJSON(paths.bindingFile));
  const store = new ThreadStore(join(root, 'data'));
  const shared = store.shared.paths(binding);
  const directory = await selectRegistry(paths.registryDirectory, binding);
  const cards = [];
  if (await exists(join(directory, 'authority.json'))) {
    const registry = await openThreadBindings({ directory, binding });
    const { records, skipped } = await registry.list();
    if (skipped) throw new Error('Some card bindings failed validation. Keep the original directory and repair it first.');
    for (const { threadId, title } of records) cards.push({ threadId, title });
  }
  const tasks = [];
  const receipts = join(paths.bridgeDirectory, 'receipts');
  // Capture validated, immutable task records and shared metadata together.
  // Copy only the newest accepted context receipt needed for a future reset.
  return withMutex(shared.lock, async () => {
    const index = await store.shared.sync(shared);
    const legacy = await store.shared.readLegacy(shared);
    for (const id of (await readdir(store.dataDirectory)).filter(value => /^[a-f0-9]{64}$/.test(value)).sort()) {
      const first = join(store.dataDirectory, id, 'r0000000000000001.json');
      if (!await exists(first)) {
        if (index.heads[id] || (await readdir(join(store.dataDirectory, id))).some(name => /^r.*\.json$/.test(name))) {
          throw new Error('Incomplete revision chain. Repair the original directory first.');
        }
        continue;
      }
      const task = await store.shared.taskPaths(shared, id);
      if (!task) continue;
      if (!isThreadId(task.scope.threadId)) throw new Error('Invalid task ID');
      const records = await store._records(task);
      const metadata = await store._versionMetadata(task);
      store._versionHistory(records, metadata);
      const receipt = await readAcceptedReceipt(receipts, task.scope);
      if (receipt && receipt.revision > records.length) throw new Error('Receipt refers to an unknown revision');
      tasks.push({ threadId: task.scope.threadId, records, metadata, receipt });
    }
    checkReferences({ tasks, legacy, index, binding });
    return { format: 'threadbrief-backup', version: 1, binding, cards, tasks, legacy, index };
  });
}

function checkReferences({ tasks, legacy, index, binding }) {
  const byId = new Map();
  for (const task of tasks) {
    const id = digest({ ...normalizeScope(binding), threadId: task.threadId });
    const last = task.records.at(-1);
    const head = index.heads[id];
    if (!last || !head || byId.has(id) || head.hash !== last.hash || head.revision !== last.revision
      || head.profileHash !== digest(normalizeProfile(last))) throw new Error('Invalid archive task head');
    byId.set(id, task.records);
  }
  if (byId.size !== Object.keys(index.heads).length) throw new Error('Missing task data');
  for (const entry of index.entries) {
    const source = entry.legacy ? legacy.entries[entry.revision - 1]?.profile : byId.get(entry.source)?.[entry.record - 1];
    if (!source || digest(normalizeProfile(source)) !== entry.profileHash) throw new Error('Missing history source');
  }
}

export async function backup(root, output) {
  const value = await capture(root);
  const body = { ...value, checksum: digest(value) };
  if (Buffer.byteLength(JSON.stringify(body)) + 1 > LIMIT) throw new Error('Backup exceeds 128 MiB. Keep the original directory.');
  await ensureDirectory(dirname(output));
  await durableWrite(output, body, { immutable: true });
  return { cards: value.cards.length, tasks: value.tasks.length, versions: value.index.entries.filter(x => !x.deleted).length };
}

async function prepare(root, body) {
  const binding = cleanBinding(body.binding);
  const paths = runtimePaths(root);
  const store = new ThreadStore(join(root, 'data'));
  const shared = store.shared.paths(binding);
  const registry = await openThreadBindings({ directory: paths.registryDirectory, binding });
  await registry.register(binding);
  const cards = new Set();
  for (const { threadId, title } of body.cards) {
    if (cards.has(threadId)) throw new Error('Duplicate card in backup');
    cards.add(threadId);
    await registry.register({ threadId, title });
  }
  for (const { threadId, records, metadata, receipt } of body.tasks) {
    if (!isThreadId(threadId) || !Array.isArray(records) || !records.length) throw new Error('Invalid task in backup');
    const task = store._paths({ ...binding, threadId });
    if (!cards.has(threadId) && threadId !== binding.threadId) await registry.register({ threadId });
    await ensureDirectory(task.directory);
    for (const [i, record] of records.entries()) {
      const file = join(task.directory, 'r' + String(i + 1).padStart(16, '0') + '.json');
      await durableWrite(file, record, { immutable: true });
    }
    if (metadata.historyRevision) {
      const state = { version: 1, scope: task.scope, historyRevision: metadata.historyRevision, entries: metadata.entries };
      await durableWrite(join(task.directory, 'history-metadata.json'), { ...state, hash: digest(state) }, { immutable: true });
    }
    if (receipt) {
      if (digest(receipt.scope) !== digest(task.scope) || receipt.revision > records.length) throw new Error('Invalid receipt scope');
      await writeAcceptedReceipt(join(paths.bridgeDirectory, 'receipts'), receipt);
    }
    await store.versionHistory(task.scope);
  }
  await ensureDirectory(shared.directory);
  const { legacy, index } = body;
  if (legacy.entries.length) await durableWrite(shared.legacy, { ...legacy, hash: digest(legacy) }, { immutable: true });
  await store.shared.publish(shared, index);
  await store.shared.readIndex(shared);
  await store.shared.readLegacy(shared);
  checkReferences(body);
  return binding;
}

export async function restore(root, source) {
  const { checksum, ...body } = await regularJSON(source, LIMIT);
  if (body.format !== 'threadbrief-backup' || body.version !== 1 || checksum !== digest(body)) {
    throw new Error('Unsupported or damaged backup');
  }
  const paths = runtimePaths(root);
  const targets = [join(root, 'data'), paths.registryDirectory, join(paths.bridgeDirectory, 'receipts')];
  return withMutex(paths.lock, async () => {
    for (const file of [...targets, paths.metadataFile, paths.bindingFile, join(root, 'native-adapter', 'runtime-config.json')]) {
      if (await exists(file)) throw new Error('Restore only into a fresh ThreadBrief installation before first launch.');
    }
    const temporary = await mkdtemp(join(paths.runtime, 'restore-'));
    const moved = [];
    try {
      const binding = await prepare(temporary, body);
      const pending = runtimePaths(temporary);
      const staged = [join(temporary, 'data'), pending.registryDirectory, join(pending.bridgeDirectory, 'receipts')];
      for (const [i, dest] of targets.entries()) {
        if (!await exists(staged[i])) continue;
        await ensureDirectory(dirname(dest));
        await rename(staged[i], dest);
        moved.push([dest, staged[i]]);
      }
      await durableWrite(paths.bindingFile, binding, { immutable: true });
      return { tasks: body.tasks.length, cards: body.cards.length };
    } catch (error) {
      for (const [dest, src] of moved.reverse()) await rename(dest, src);
      throw error;
    } finally {
      if (dirname(temporary) === paths.runtime && basename(temporary).startsWith('restore-')) {
        await rm(temporary, { recursive: true, force: true, maxRetries: 5 });
      }
    }
  });
}

async function run([action, file, ...rest]) {
  if (rest.length || !['create', 'restore'].includes(action) || (action === 'restore' && !file)) {
    throw new Error('Usage: npm run backup -- [FILE] or npm run restore -- FILE');
  }
  const path = file ? resolve(file) : join(app, '.runtime', 'backups', 'threadbrief-' + Date.now() + '.private.json');
  if (action === 'create') {
    const result = await backup(app, path);
    console.log('Private backup written to', path, result);
  } else console.log('Restored. Launch the panel to open your cards with new private URLs.', await restore(app, path));
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  run(process.argv.slice(2)).catch(error => { console.error('ThreadBrief: ' + error.message); process.exitCode = 1; });
}
