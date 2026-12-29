import { readdir, lstat } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { canonical, digest, durableWrite, ensureDirectory, error, isRecord, regularJSON, withMutex } from './storage-io.mjs';
import { EMPTY, checkExpected, checkHistoryExpected, copy, normalizeObservation, normalizeProfile, normalizeScope, normalizeVersionName, preferenceHistory, revision, snapshot } from './profile.mjs';
import { SharedHistory } from './shared-history.mjs';

const revisionName = number => `r${String(number).padStart(16, '0')}.json`;

/** Per-host, per-account, per-thread local configuration. No Codex RPC is performed. */
export class ThreadStore {
  constructor(dataDirectory) {
    if (typeof dataDirectory !== 'string' || !dataDirectory.trim()) throw error('VALIDATION_ERROR', 'dataDirectory is required');
    this.dataDirectory = resolve(dataDirectory);
    this.shared = new SharedHistory(this);
  }

  _paths(scope) {
    const normalized = normalizeScope(scope);
    const id = digest(normalized);
    return { scope: normalized, directory: join(this.dataDirectory, id), lock: join(this.dataDirectory, '.locks', id) };
  }

  async _files(paths) {
    let names;
    try {
      const stat = await lstat(paths.directory);
      if (!stat.isDirectory() || stat.isSymbolicLink()) throw error('CORRUPT_STORE', 'Unexpected thread directory type');
      names = await readdir(paths.directory);
    } catch (err) { if (err.code === 'ENOENT') return []; throw err; }
    const files = names.filter(name => /^r.*\.json$/u.test(name)).sort();
    for (const [index, name] of files.entries()) {
      if (name !== revisionName(index + 1)) throw error('CORRUPT_STORE', 'Missing or unexpected revision file');
    }
    return files;
  }

  async _record(paths, number) {
    try {
      const value = await regularJSON(join(paths.directory, revisionName(number)));
      if (!isRecord(value) || value.version !== 1 || value.revision !== number
        || canonical(value.scope) !== canonical(paths.scope)
        || (number === 1 ? value.previousHash !== null : !/^[a-f0-9]{64}$/.test(value.previousHash))) throw new Error('Invalid revision metadata');
      const normalized = normalizeProfile(value);
      if (canonical(normalized) !== canonical({ persona: value.persona, background: value.background, overrides: value.overrides })) throw new Error('Noncanonical profile');
      const { hash, ...body } = value;
      if (typeof hash !== 'string' || digest(body) !== hash) throw new Error('Revision checksum mismatch');
      return value;
    } catch (err) { throw error('CORRUPT_STORE', 'Persisted revision failed validation', { cause: err }); }
  }

  async _records(paths, checkpoint) {
    const files = await this._files(paths);
    const records = [];
    if (checkpoint && (checkpoint.revision > files.length || (await this._record(paths, checkpoint.revision)).hash !== checkpoint.hash)) {
      throw error('CORRUPT_STORE', 'Indexed revision changed or is missing');
    }
    let previousHash = checkpoint?.hash ?? null;
    for (let number = (checkpoint?.revision || 0) + 1; number <= files.length; number++) {
      const value = await this._record(paths, number);
      if (value.previousHash !== previousHash) throw error('CORRUPT_STORE', 'Broken revision chain');
      previousHash = value.hash;
      records.push(value);
    }
    return records;
  }

  // The critical path verifies the directory sequence and the current record
  // on every read. Audit, edits and migrations validate the entire chain.
  async _head(paths) {
    const files = await this._files(paths);
    if (!files.length) return null;
    const head = await this._record(paths, files.length);
    if (files.length > 1 && (await this._record(paths, files.length - 1)).hash !== head.previousHash) {
      throw error('CORRUPT_STORE', 'Broken revision chain');
    }
    return head;
  }

  async get(scope) {
    const head = await this._head(this._paths(scope));
    return head ? snapshot(head) : EMPTY();
  }

  async getForChild(scope) {
    const paths = this._paths(scope);
    const head = await this._head(paths);
    if (!head) return { profile: EMPTY(), history: preferenceHistory([]) };
    // Pre-0.4 records are immutable. Read their full chain only until the
    // next edit publishes the summary with a checksummed task revision.
    let history = head.preferenceHistory;
    if (!history) history = preferenceHistory((await this._records(paths)).slice(0, head.revision));
    if (typeof history.hadText !== 'boolean' || !Array.isArray(history.skills)
        || history.skills.some(id => typeof id !== 'string' || !id.startsWith('skill:') || id.length > 256)) {
      throw error('CORRUPT_STORE', 'Invalid child preference summary');
    }
    return { profile: snapshot(head), history };
  }

  async history(scope) { return (await this._records(this._paths(scope))).map(snapshot); }

  async _versionMetadata(paths) {
    let value;
    try { value = await regularJSON(join(paths.directory, 'history-metadata.json')); }
    catch (err) { if (err.code === 'ENOENT') return { historyRevision: 0, entries: {} }; throw err; }
    try {
      if (!isRecord(value) || value.version !== 1 || canonical(value.scope) !== canonical(paths.scope)
        || !Number.isSafeInteger(value.historyRevision) || value.historyRevision < 1 || !isRecord(value.entries)) {
        throw new Error('Invalid version metadata');
      }
      const { hash, ...body } = value;
      if (digest(body) !== hash) throw new Error('Version metadata checksum mismatch');
      for (const [key, entry] of Object.entries(value.entries)) {
        if (!/^[1-9]\d*$/u.test(key) || !Number.isSafeInteger(Number(key)) || !isRecord(entry)
          || Object.keys(entry).some(field => !['name', 'deleted'].includes(field))
          || (!Object.hasOwn(entry, 'name') && !Object.hasOwn(entry, 'deleted'))
          || (Object.hasOwn(entry, 'deleted') && entry.deleted !== true)
          || (Object.hasOwn(entry, 'name') && (!entry.name || normalizeVersionName(entry.name) !== entry.name))) {
          throw new Error('Invalid version entry');
        }
      }
      return copy({ historyRevision: value.historyRevision, entries: value.entries });
    } catch (err) { throw error('CORRUPT_STORE', 'Persisted version metadata failed validation', { cause: err }); }
  }

  _versionHistory(records, metadata) {
    for (const [key, entry] of Object.entries(metadata.entries)) {
      if (Number(key) > records.length || (entry.deleted && Number(key) === records.length)) {
        throw error('CORRUPT_STORE', 'Version metadata refers to a missing or active deleted revision');
      }
    }
    return {
      historyRevision: metadata.historyRevision,
      history: records.filter(record => !metadata.entries[record.revision]?.deleted)
        .map(record => ({ revision: record.revision, ...(metadata.entries[record.revision]?.name ? { name: metadata.entries[record.revision].name } : {}) })),
    };
  }

  async versionHistory(scope) {
    const paths = this._paths(scope);
    // Read metadata first: revisions can only be appended, so each referenced
    // immutable record is guaranteed to exist when the chain is read next.
    const metadata = await this._versionMetadata(paths);
    return this._versionHistory(await this._records(paths), metadata);
  }

  async _changeVersion(scope, input, operation) {
    const paths = this._paths(scope);
    if (!isRecord(input)) throw error('VALIDATION_ERROR', 'version input is required');
    const expected = revision(input.expectedRevision);
    const expectedHistory = revision(input.expectedHistoryRevision, 'expectedHistoryRevision');
    const target = revision(input.targetRevision, 'targetRevision');
    const name = operation === 'rename' ? normalizeVersionName(input.name) : undefined;
    const validate = (records, metadata) => {
      checkExpected(records.at(-1) ?? EMPTY(), expected);
      checkHistoryExpected(metadata, expectedHistory);
      this._versionHistory(records, metadata);
      if (target === 0 || target > records.length || metadata.entries[target]?.deleted) {
        throw error('REVISION_NOT_FOUND', '此版本不存在或已删除');
      }
      if (operation === 'delete' && target === records.length) {
        throw error('VALIDATION_ERROR', '当前版本正在使用，请先恢复其他版本，再删除此版本');
      }
    };
    const initialMetadata = await this._versionMetadata(paths);
    const initialRecords = await this._records(paths);
    validate(initialRecords, initialMetadata);
    if (operation === 'rename' && (initialMetadata.entries[target]?.name ?? '') === name) {
      return this._versionHistory(initialRecords, initialMetadata);
    }
    return this.shared.change(paths, async () => {
      const records = await this._records(paths);
      const metadata = await this._versionMetadata(paths);
      validate(records, metadata);
      if (metadata.historyRevision === Number.MAX_SAFE_INTEGER) throw error('VALIDATION_ERROR', 'Version metadata counter exhausted');
      const entries = copy(metadata.entries);
      if (operation === 'delete') entries[target] = { ...entries[target], deleted: true };
      else if (name) entries[target] = { name };
      else delete entries[target];
      const body = { version: 1, scope: paths.scope, historyRevision: metadata.historyRevision + 1, entries };
      await durableWrite(join(paths.directory, 'history-metadata.json'), { ...body, hash: digest(body) });
      return this._versionHistory(records, body);
    });
  }

  async renameVersion(scope, input) { return this._changeVersion(scope, input, 'rename'); }

  async deleteVersion(scope, input) { return this._changeVersion(scope, input, 'delete'); }

  async sharedVersionHistory(scope) { return this.shared.list(scope); }
  async previewSharedVersion(scope, target) { return this.shared.preview(scope, target); }
  async renameSharedVersion(scope, input) { return this.shared.edit(scope, input, 'rename'); }
  async deleteSharedVersion(scope, input) { return this.shared.edit(scope, input, 'delete'); }
  async restoreSharedVersion(scope, input) { return this.shared.restore(scope, input); }

  async _commit(paths, records, profile) {
    const previous = records.at(-1);
    const current = previous ? snapshot(previous) : EMPTY();
    if (canonical(profile) === canonical({ persona: current.persona, background: current.background, overrides: current.overrides })) return current;
    if (current.revision === Number.MAX_SAFE_INTEGER) throw error('VALIDATION_ERROR', 'Revision counter exhausted');
    await ensureDirectory(paths.directory);
    const body = { version: 1, scope: paths.scope, revision: current.revision + 1, ...profile, previousHash: previous?.hash ?? null };
    const history = preferenceHistory([...records, profile]);
    if (Buffer.byteLength(JSON.stringify(history)) <= 128_000) body.preferenceHistory = history;
    const record = { ...body, hash: digest(body) };
    await durableWrite(join(paths.directory, revisionName(record.revision)), record, { immutable: true });
    return snapshot(record);
  }

  async save(scope, input) {
    const paths = this._paths(scope);
    if (!isRecord(input)) throw error('VALIDATION_ERROR', 'save input is required');
    const expected = revision(input.expectedRevision);
    const profile = normalizeProfile(input);
    // An equal save can linearize at this read: it requires no directories or lock.
    const initial = await this._records(paths);
    const current = initial.length ? snapshot(initial.at(-1)) : EMPTY();
    checkExpected(current, expected);
    if (canonical(profile) === canonical({ persona: current.persona, background: current.background, overrides: current.overrides })) return current;
    return this.shared.change(paths, async () => {
      const records = await this._records(paths);
      checkExpected(records.at(-1) ?? EMPTY(), expected);
      return this._commit(paths, records, profile);
    });
  }

  async rollback(scope, input) {
    const paths = this._paths(scope);
    if (!isRecord(input)) throw error('VALIDATION_ERROR', 'rollback input is required');
    const expected = revision(input.expectedRevision);
    const target = revision(input.targetRevision, 'targetRevision');
    const select = (records, metadata) => {
      checkExpected(records.at(-1) ?? EMPTY(), expected);
      this._versionHistory(records, metadata);
      if (target > records.length || metadata.entries[target]?.deleted) throw error('REVISION_NOT_FOUND', '此版本不存在或已删除');
      return target === 0 ? EMPTY() : snapshot(records[target - 1]);
    };
    const initialMetadata = await this._versionMetadata(paths);
    const initial = await this._records(paths);
    const selected = select(initial, initialMetadata);
    const current = initial.at(-1) ?? EMPTY();
    const profileOf = item => ({ persona: item.persona, background: item.background, overrides: item.overrides });
    if (canonical(profileOf(selected)) === canonical(profileOf(current))) return snapshot(current);
    // Selection and publication share the metadata mutex. A deleted version
    // cannot be restored using a selection read before its deletion committed.
    return this.shared.change(paths, async () => {
      const records = await this._records(paths);
      const chosen = select(records, await this._versionMetadata(paths));
      return this._commit(paths, records, profileOf(chosen));
    });
  }

  async _observations(paths) {
    let value;
    try { value = await regularJSON(join(paths.directory, 'observations.json')); }
    catch (err) { if (err.code === 'ENOENT') return []; throw err; }
    try {
      if (!isRecord(value) || value.version !== 1 || canonical(value.scope) !== canonical(paths.scope)
        || !Array.isArray(value.observations) || value.observations.length > 100) throw new Error('Invalid observations');
      const { hash, ...body } = value;
      if (digest(body) !== hash) throw new Error('Observation checksum mismatch');
      const observations = value.observations.map(normalizeObservation);
      if (canonical(observations) !== canonical(value.observations)) throw new Error('Noncanonical observations');
      return copy(observations);
    } catch (err) { throw error('CORRUPT_STORE', 'Persisted observations failed validation', { cause: err }); }
  }

  async observations(scope) { return this._observations(this._paths(scope)); }

  async recordObservation(scope, observation) {
    const paths = this._paths(scope);
    const normalized = normalizeObservation(observation);
    return withMutex(paths.lock, async () => {
      const observations = [...await this._observations(paths), normalized].slice(-100);
      await ensureDirectory(paths.directory);
      const body = { version: 1, scope: paths.scope, observations };
      await durableWrite(join(paths.directory, 'observations.json'), { ...body, hash: digest(body) });
      return copy(normalized);
    });
  }
}
