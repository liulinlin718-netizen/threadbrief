import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, open, rename, link, unlink, lstat } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const LOCK_TIMEOUT_MS = 15_000;
export function error(code, message, extra = {}) {
  return Object.assign(new Error(message), { code, ...extra });
}

export function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && [Object.prototype, null].includes(Object.getPrototypeOf(value));
}

export function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (isRecord(value)) return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
  return JSON.stringify(value);
}

export function digest(value) { return createHash('sha256').update(canonical(value)).digest('hex'); }

async function syncDirectory(path) {
  let handle;
  try { handle = await open(path, 'r'); await handle.sync(); }
  catch (err) {
    // Windows does not expose directory fsync through Node. File data is still fsynced.
    if (!['EISDIR', 'EPERM', 'EACCES', 'EINVAL', 'ENOTSUP'].includes(err.code)) throw err;
  } finally { await handle?.close(); }
}

export async function regularBytes(path, maxBytes = 2_000_000) {
  const stat = await windowsSharingRetry(() => lstat(path));
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > maxBytes) throw error('CORRUPT_STORE', 'Unexpected store file type or size');
  const data = await windowsSharingRetry(() => readFile(path));
  if (data.length > maxBytes) throw error('CORRUPT_STORE', 'File exceeded store size limit');
  return data;
}

export async function regularJSON(path, maxBytes = 2_000_000) {
  try { return JSON.parse((await regularBytes(path, maxBytes)).toString('utf8')); }
  catch (err) { if (err.code === 'ENOENT') throw err; throw error('CORRUPT_STORE', 'Cannot decode persisted store data', { cause: err }); }
}

export async function ensureDirectory(path) {
  await mkdir(path, { recursive: true, mode: 0o700 });
  const stat = await lstat(path);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw error('CORRUPT_STORE', 'Expected a real store directory');
}

async function windowsSharingRetry(operation) {
  const started = Date.now();
  let pause = 5;
  while (true) {
    try { return await operation(); }
    catch (err) {
      // A scanner can briefly hold a Windows handle without delete sharing.
      // Keep the original atomic operation; never unlink a rename destination.
      // Permanent access errors still surface, and data-validation errors are
      // never retried or converted into revision conflicts.
      if (process.platform !== 'win32' || !['EPERM', 'EACCES', 'EBUSY'].includes(err.code)
        || Date.now() - started >= 1000) throw err;
      await delay(pause);
      pause = Math.min(pause * 2, 50);
    }
  }
}

export async function removeFile(path) {
  await windowsSharingRetry(() => unlink(path)).catch(err => { if (err.code !== 'ENOENT') throw err; });
}

export async function durableWrite(path, value, { immutable = false } = {}) {
  const temp = `${path}.${process.pid}.${randomUUID()}.pending`;
  let handle;
  try {
    handle = await open(temp, 'wx', 0o600);
    await handle.writeFile(`${canonical(value)}\n`, 'utf8');
    await handle.sync();
    await handle.close();
    handle = undefined;
    // A hard link publishes an immutable revision atomically and refuses overwrite.
    // Mutable observations and lock tickets use atomic rename of a flushed file.
    if (immutable) await windowsSharingRetry(() => link(temp, path));
    else await windowsSharingRetry(() => rename(temp, path));
    await syncDirectory(resolve(path, '..'));
  } finally {
    await handle?.close();
    await removeFile(temp);
  }
}

function processAlive(pid) {
  try { process.kill(pid, 0); return true; }
  catch (err) { if (err.code === 'ESRCH') return false; if (err.code === 'EPERM') return true; throw err; }
}

// Queue this process's own writers before competing for the cross-process
// lock. Otherwise a burst of saves needlessly races its own ticket renames.
const localWriters = new Map();
export async function withMutex(directory, operation) {
  const key = resolve(directory);
  const previous = localWriters.get(key);
  let release;
  const current = new Promise(resolve => { release = resolve; });
  localWriters.set(key, current);
  try {
    await previous;
    return await withFileMutex(key, operation);
  } finally {
    if (localWriters.get(key) === current) localWriters.delete(key);
    release();
  }
}

/**
 * Local-file Lamport bakery mutex. Each contender owns a unique ticket path.
 * A dead process's ticket can be ignored without renaming another owner's lock.
 * Live processes are never displaced on an elapsed-time lease. PID reuse errs
 * toward LOCK_TIMEOUT, not takeover. Local coherent filesystem required; this
 * is deliberately not a distributed/network-filesystem lock.
 */
async function withFileMutex(directory, operation) {
  await ensureDirectory(directory);
  const token = `${process.pid}-${randomUUID()}`;
  const path = join(directory, `${token}.ticket.json`);
  const mine = { version: 1, pid: process.pid, token, number: null };
  const started = Date.now();
  async function tickets() {
    const result = [];
    for (const name of (await readdir(directory)).filter(name => name.endsWith('.ticket.json'))) {
      let value;
      try { value = await regularJSON(join(directory, name)); }
      catch (err) { if (err.code === 'ENOENT') continue; throw err; }
      if (!isRecord(value) || value.version !== 1 || !Number.isSafeInteger(value.pid) || value.pid <= 0
        || `${value.token}.ticket.json` !== name || !/^\d+-[0-9a-f-]{36}$/u.test(value.token)
        || !(value.number === null || (Number.isSafeInteger(value.number) && value.number > 0))) {
        throw error('CORRUPT_STORE', 'Invalid lock ticket; refusing unsafe takeover');
      }
      if (processAlive(value.pid)) result.push(value);
      else await removeFile(join(directory, name));
    }
    return result;
  }
  try {
    await durableWrite(path, mine);
    const current = await tickets();
    const highest = current.reduce((max, item) => Math.max(max, item.number ?? 0), 0);
    if (highest === Number.MAX_SAFE_INTEGER) throw error('LOCK_TIMEOUT', 'Lock ticket counter exhausted');
    mine.number = highest + 1;
    await durableWrite(path, mine);
    while (true) {
      const others = (await tickets()).filter(item => item.token !== token);
      const blocked = others.some(item => item.number === null || item.number < mine.number
        || (item.number === mine.number && item.token < token));
      if (!blocked) return await operation();
      if (Date.now() - started >= LOCK_TIMEOUT_MS) throw error('LOCK_TIMEOUT', 'Configuration is busy; no live lock was taken over');
      await delay(12 + Math.floor(Math.random() * 18));
    }
  } finally { await removeFile(path); }
}
