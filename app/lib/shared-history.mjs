import { lstat, readdir } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { canonical, digest, durableWrite, ensureDirectory, error, isRecord, regularBytes, regularJSON, removeFile, withMutex } from './storage-io.mjs';
import { EMPTY, checkExpected, checkHistoryExpected, copy, normalizeProfile, normalizeScope, normalizeVersionName, revision } from './profile.mjs';

// Only names, checksums and immutable revision pointers are stored here.
// The original v1 history and every per-task record remain untouched.
const INDEX_LIMIT = 64 * 1024 * 1024;
const READ_CACHE_LIMIT = 4 * 1024 * 1024;
const dirty = name => /^[a-f0-9]{64}\.dirty$/u.test(name);
const MAX_ENTRIES = 100_000;
const isHash = value => typeof value === 'string' && /^[a-f0-9]{64}$/u.test(value);
const positive = value => Number.isSafeInteger(value) && value > 0;
const corrupt = () => error('CORRUPT_STORE', 'Shared version index failed validation');
const missing = () => error('REVISION_NOT_FOUND', '此共享版本不存在或已删除');

export class SharedHistory {
  #lastView;
  constructor(store) { this.store = store; }

  paths(scope) {
    const normalized = normalizeScope(scope);
    const authority = { hostId: normalized.hostId, accountScope: normalized.accountScope };
    const id = digest({ version: 1, authority, namespace: 'shared-version-history' });
    const directory = join(this.store.dataDirectory, '.shared', id);
    return { scope: normalized, authority, directory, file: join(directory, 'index-v2.json'),
      legacy: join(directory, 'history.json'), lock: join(this.store.dataDirectory, '.locks', `shared-${id}`) };
  }

  // Commit order is always namespace -> thread. Mark the task *before*
  // publishing its revision, so a crash cannot leave a silently stale index.
  async change(paths, operation) {
    const shared = this.paths(paths.scope);
    return withMutex(shared.lock, () => withMutex(paths.lock, async () => {
      await this.mark(shared, paths);
      return operation();
    }));
  }

  async mark(shared, paths) {
    const marker = join(shared.lock, basename(paths.directory) + '.dirty');
    await durableWrite(marker, { version: 1 });
  }

  async readLegacy(paths) {
    let value;
    try { value = await regularJSON(paths.legacy, INDEX_LIMIT); }
    catch (err) {
      if (err.code === 'ENOENT') return { version: 1, authority: paths.authority, nextRevision: 1, historyRevision: 0, entries: [] };
      throw err;
    }
    try {
      if (!isRecord(value) || value.version !== 1 || canonical(value.authority) !== canonical(paths.authority)
        || !Number.isSafeInteger(value.nextRevision) || value.nextRevision < 1
        || !Number.isSafeInteger(value.historyRevision) || value.historyRevision < 0
        || !Array.isArray(value.entries) || value.entries.length > MAX_ENTRIES) throw new Error('Invalid shared history');
      let expectedRevision = 1;
      const keys = new Set();
      for (const entry of value.entries) {
        if (!isRecord(entry) || entry.revision !== expectedRevision++ || typeof entry.profileHash !== 'string'
          || entry.profileHash.length !== 64 || keys.has(entry.profileHash)
          || (entry.deleted !== undefined && entry.deleted !== true)
          || (entry.name !== undefined && (!entry.name || normalizeVersionName(entry.name) !== entry.name))) {
          throw new Error('Invalid shared version entry');
        }
        const profile = normalizeProfile(entry.profile);
        if (canonical(profile) !== canonical(entry.profile) || digest(profile) !== entry.profileHash) throw new Error('Invalid shared version profile');
        keys.add(entry.profileHash);
      }
      if (value.nextRevision !== expectedRevision) throw new Error('Invalid shared version counter');
      const { hash, ...body } = value;
      if (typeof hash !== 'string' || digest(body) !== hash) throw new Error('Shared history checksum mismatch');
      return copy(body);
    } catch (err) { throw error('CORRUPT_STORE', 'Shared version history failed validation', { cause: err }); }
  }


  async readIndex(paths, { readOnly = false } = {}) {
    let bytes;
    try { bytes = await regularBytes(paths.file, INDEX_LIMIT); }
    catch (err) { if (err.code === 'ENOENT') return null; throw err; }
    // Recheck exact bytes. mtime and size alone cannot detect a same-size
    // rename from another process on a coarse filesystem. Writers always
    // parse a fresh copy, so they cannot mutate an in-flight list view.
    if (readOnly && this.#lastView?.file === paths.file && this.#lastView.bytes.equals(bytes)) return this.#lastView.index;
    let value;
    try { value = JSON.parse(bytes.toString('utf8')); } catch { throw corrupt(); }
    if (!isRecord(value)) throw corrupt();
    const { hash, ...body } = value;
    if (body.version !== 2 || canonical(body.authority) !== canonical(paths.authority)
      || !Number.isSafeInteger(body.historyRevision) || body.historyRevision < 0 || !isRecord(body.heads)
      || !Array.isArray(body.entries) || body.entries.length > MAX_ENTRIES || hash !== digest(body)) throw corrupt();
    const seen = new Set();
    for (const [i, entry] of body.entries.entries()) {
      if (!isRecord(entry) || entry.revision !== i + 1 || !isHash(entry.profileHash) || seen.has(entry.profileHash)
        || !(entry.legacy === true || (isHash(entry.source) && positive(entry.record)))
        || (entry.deleted !== undefined && entry.deleted !== true)
        || (entry.name !== undefined && (!entry.name || normalizeVersionName(entry.name) !== entry.name))) throw corrupt();
      seen.add(entry.profileHash);
    }
    for (const [id, head] of Object.entries(body.heads)) {
      if (!isHash(id) || !isRecord(head) || !positive(head.revision) || !isHash(head.hash) || !seen.has(head.profileHash)) throw corrupt();
    }
    if (readOnly && bytes.length <= READ_CACHE_LIMIT) this.#lastView = { file: paths.file, bytes, index: body };
    return body;
  }

  async publish(paths, body) {
    const value = { ...body, hash: digest(body) };
    if (body.entries.length > MAX_ENTRIES || Buffer.byteLength(canonical(value)) + 1 > INDEX_LIMIT) {
      throw error('HISTORY_LIMIT', '共享历史容量已满，当前任务配置仍可使用');
    }
    await ensureDirectory(paths.directory);
    await durableWrite(paths.file, value);
  }

  async taskPaths(paths, id) {
    const folder = join(this.store.dataDirectory, id);
    const stat = await lstat(folder);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw corrupt();
    const first = await regularJSON(join(folder, 'r0000000000000001.json'));
    const scope = normalizeScope(first.scope);
    if (scope.hostId !== paths.authority.hostId || scope.accountScope !== paths.authority.accountScope) return null;
    const task = this.store._paths(scope);
    if (task.directory !== folder) throw corrupt();
    return task;
  }

  async sync(paths) {
    let index = await this.readIndex(paths);
    const markers = (await readdir(paths.lock)).filter(dirty);
    if (index && !markers.length) return index;
    const primary = basename(this.store._paths(paths.scope).directory);
    const ids = index ? markers.map(marker => marker.slice(0, 64)) : (await readdir(this.store.dataDirectory)).filter(isHash);
    ids.sort((a, b) => a === primary ? -1 : b === primary ? 1 : a.localeCompare(b));
    if (!index) {
      const legacy = await this.readLegacy(paths);
      index = { version: 2, authority: paths.authority, historyRevision: legacy.historyRevision, heads: {},
        entries: legacy.entries.map(({ profile, ...entry }) => ({ ...entry, legacy: true })) };
    }
    const byHash = new Map(index.entries.map(entry => [entry.profileHash, entry]));
    for (const id of ids) {
      let task;
      try { task = await this.taskPaths(paths, id); }
      catch (err) {
        // A failed first commit may have left only a dirty marker. A known
        // head disappearing must never unlock deletion of an active profile.
        if (index.heads[id] || (id === primary && err.code !== 'ENOENT')) throw err;
        continue;
      }
      if (!task) continue;
      const previous = index.heads[id];
      const metadata = await this.store._versionMetadata(task);
      const records = await this.store._records(task, previous);
      for (const record of records) {
        const shown = metadata.entries[record.revision];
        if (shown?.deleted) continue;
        const profileHash = digest(normalizeProfile(record));
        let entry = byHash.get(profileHash);
        if (!entry) {
          entry = { revision: index.entries.length + 1, profileHash, source: id, record: record.revision,
            ...(shown?.name ? { name: shown.name } : {}) };
          index.entries.push(entry);
          byHash.set(profileHash, entry);
        } else if (entry.legacy) {
          delete entry.legacy;
          entry.source = id;
          entry.record = record.revision;
        }
        if (record === records.at(-1)) {
          // Typing the same profile again explicitly makes it current.
          if (entry.deleted) { delete entry.deleted; delete entry.name; index.historyRevision++; }
          index.heads[id] = { revision: record.revision, hash: record.hash, profileHash };
        }
      }
    }
    if (index.entries.length) await this.publish(paths, index);
    // A leftover marker causes harmless rechecking after a crash.
    for (const name of markers) await removeFile(join(paths.lock, name));
    return index;
  }

  view(paths, index) {
    const current = index.heads[basename(this.store._paths(paths.scope).directory)]?.profileHash;
    const active = new Map();
    for (const head of Object.values(index.heads)) active.set(head.profileHash, (active.get(head.profileHash) ?? 0) + 1);
    return { historyRevision: index.historyRevision, history: index.entries.filter(entry => !entry.deleted).map(entry => ({
      revision: entry.revision, ...(entry.name ? { name: entry.name } : {}),
      current: entry.profileHash === current, activeThreadCount: active.get(entry.profileHash) || 0,
    })) };
  }

  async list(scope) {
    const paths = this.paths(scope);
    try { await lstat(this.store.dataDirectory); }
    catch (err) { if (err.code === 'ENOENT') return { historyRevision: 0, history: [] }; throw err; }
    // Look for markers before reading the atomically published index. A
    // concurrent save after this point may be observed by the next refresh.
    // All mutations and previews still synchronize against the latest heads.
    try {
      if (!(await readdir(paths.lock)).some(dirty)) {
        const snapshot = await this.readIndex(paths, { readOnly: true });
        if (snapshot) return this.view(paths, snapshot);
      }
    } catch (err) { if (err.code !== 'ENOENT') throw err; }
    return withMutex(paths.lock, async () => this.view(paths, await this.sync(paths)));
  }

  async edit(scope, input, operation) {
    if (!isRecord(input)) throw error('VALIDATION_ERROR', 'version input is required');
    const expected = revision(input.expectedRevision);
    const expectedHistory = revision(input.expectedHistoryRevision, 'expectedHistoryRevision');
    const target = revision(input.targetRevision, 'targetRevision');
    const name = operation === 'rename' ? normalizeVersionName(input.name) : undefined;
    const paths = this.paths(scope);
    return withMutex(paths.lock, async () => {
      const index = await this.sync(paths);
      checkExpected(await this.store.get(scope), expected);
      checkHistoryExpected(index, expectedHistory);
      const entry = index.entries[target - 1];
      if (!entry || entry.deleted) throw missing();
      if (operation === 'delete') {
        if (Object.values(index.heads).some(head => head.profileHash === entry.profileHash)) {
          throw error('VALIDATION_ERROR', '此版本仍被任务使用，请先让相关任务切换到其他版本');
        }
        entry.deleted = true;
      } else if ((entry.name || '') === name) return this.view(paths, index);
      else if (name) entry.name = name;
      else delete entry.name;
      if (index.historyRevision >= Number.MAX_SAFE_INTEGER) throw error('VALIDATION_ERROR', 'History counter exhausted');
      index.historyRevision++;
      await this.publish(paths, index);
      return this.view(paths, index);
    });
  }

  async resolve(paths, target) {
    const entry = (await this.sync(paths)).entries[target - 1];
    if (!entry || entry.deleted) throw missing();
    let profile;
    if (entry.legacy) profile = (await this.readLegacy(paths)).entries[entry.revision - 1]?.profile;
    else {
      const task = await this.taskPaths(paths, entry.source);
      if (!task) throw corrupt();
      profile = normalizeProfile(await this.store._record(task, entry.record));
    }
    if (!profile || digest(profile) !== entry.profileHash) throw corrupt();
    return profile;
  }

  async preview(scope, target) {
    const paths = this.paths(scope);
    return withMutex(paths.lock, () => this.resolve(paths, revision(target, 'targetRevision')));
  }

  async restore(scope, input) {
    if (!isRecord(input)) throw error('VALIDATION_ERROR', 'rollback input is required');
    const expected = revision(input.expectedRevision);
    const target = revision(input.targetRevision, 'targetRevision');
    if (target === 0) return this.store.save(scope, { expectedRevision: expected, persona: '', background: '', overrides: {} });
    const paths = this.paths(scope);
    return withMutex(paths.lock, async () => {
      const profile = await this.resolve(paths, target);
      const task = this.store._paths(scope);
      return withMutex(task.lock, async () => {
        const records = await this.store._records(task);
        checkExpected(records.at(-1) ?? EMPTY(), expected);
        await this.mark(paths, task);
        return this.store._commit(task, records, profile);
      });
    });
  }
}
