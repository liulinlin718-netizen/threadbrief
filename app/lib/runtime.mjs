import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { durableWrite } from './storage-io.mjs';
import { isThreadId, openThreadBindings } from './thread-bindings.mjs';
import { version } from './version.mjs';

export const secret = () => randomBytes(32).toString('hex');
export const validSecret = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
export const sign = (key, ...fields) => createHmac('sha256', key).update(JSON.stringify(fields)).digest('hex');
export const verify = (actual, expected) => validSecret(actual) && timingSafeEqual(Buffer.from(actual), Buffer.from(expected));
export const sameScope = (a, b) => ['hostId', 'accountScope', 'threadId'].every(key => a?.[key] === b?.[key]);
export function runtimePaths(root) {
  const runtime = join(resolve(root), '.runtime');
  return {
    runtime, bindingFile: join(root, 'current-thread.json'), metadataFile: join(runtime, 'server.json'),
    nativeEvidenceDirectory: join(runtime, 'native-evidence'), bridgeDirectory: join(root, 'native-adapter', '.runtime'),
    registryDirectory: join(runtime, 'thread-bindings'), lock: join(runtime, 'launcher-lock'),
  };
}
export async function readJSON(file, { disposable = false } = {}) {
  try { return JSON.parse((await readFile(file, 'utf8')).replace(/^\uFEFF/u, '')); }
  catch (error) {
    if (error.code === 'ENOENT' || (disposable && error instanceof SyntaxError)) return undefined;
    if (error instanceof SyntaxError) throw new Error(`Invalid JSON in ${file}. Repair the file or restore a backup.`);
    throw error;
  }
}

export function validateBinding(binding) {
  if (!isThreadId(binding?.threadId)) throw new TypeError('Invalid thread UUID in current-thread.json.');
  for (const key of ['hostId', 'accountScope']) {
    const value = binding[key];
    if (typeof value !== 'string' || !value.trim() || value.length > 512 || /[\u0000-\u001f\u007f]/u.test(value))
      throw new TypeError(`Invalid ${key} in current-thread.json.`);
  }
  if (binding.title != null && (typeof binding.title !== 'string' || binding.title.length > 500 || /[\u0000-\u001f\u007f]/u.test(binding.title))) throw new TypeError('Invalid panel title.');
  return binding;
}

// No history scanning or implicit account guess. A library is a local draft
// holder under this installation's namespace, never a host task ID.
export async function ensureBinding(file, { hostId = 'local', accountScope = 'default', title, threadId, replace = false } = {}) {
  const existing = await readJSON(file);
  if (existing !== undefined && !replace) return validateBinding(existing);
  const binding = validateBinding({ hostId, accountScope, threadId: threadId ?? randomUUID(),
    title: title ?? (threadId ? 'ThreadBrief' : '本地预设库'), ...(!threadId ? { kind: 'library' } : {}) });
  await durableWrite(file, binding, { immutable: !replace });
  return binding;
}

export async function selectRegistry(directory, binding) {
  const prior = await readJSON(join(directory, 'authority.json'));
  if (prior !== undefined && (prior?.payload?.hostId !== binding.hostId || prior?.payload?.accountScope !== binding.accountScope)) {
    const id = sign('threadbrief-directory', binding.hostId, binding.accountScope);
    return join(directory, 'namespaces', id);
  }
  return directory;
}

export function parsePort(value = '6300') {
  if (!/^\d{1,5}$/u.test(String(value)) || Number(value) > 65535) throw new TypeError('Expected --port 0..65535');
  return Number(value);
}
export function localPanel(metadata) {
  if (typeof metadata?.url !== 'string' || !/^http:\/\/127\.0\.0\.1:\d{1,5}\/panel\/[A-Za-z0-9_-]{32}$/u.test(metadata.url)) return null;
  try { const url = new URL(metadata.url); return url.port && url.href === metadata.url ? url : null; }
  catch { return null; }
}

// Never send a card token or the management secret to an unverified listener.
// A recycled PID or another copy on the same port cannot satisfy this probe.
export async function probe(metadata) {
  const url = localPanel(metadata);
  if (!url || !validSecret(metadata.secret) || !Number.isSafeInteger(metadata.pid) || metadata.pid < 1) return false;
  const nonce = secret();
  try {
    const response = await fetch(`${url.origin}/_manage/probe?nonce=${nonce}`, {
      signal: AbortSignal.timeout(1500), redirect: 'error',
    });
    if (!response.ok || response.headers.get('content-length') !== '64') return false;
    return verify(await response.text(), sign(metadata.secret, 'probe', nonce, metadata.pid, metadata.version, url.href,
      metadata.hostId, metadata.accountScope, metadata.threadId, metadata.kind, metadata.registryDirectory,
      metadata.nativeEvidenceDirectory, metadata.bridgeDirectory));
  } catch { return false; }
}

// A directory may have been copied, including live credentials for the
// original instance. Never reuse or stop a service from another installation.
export function belongsToInstallation(metadata, paths) {
  return metadata?.nativeEvidenceDirectory === paths.nativeEvidenceDirectory
    && metadata?.bridgeDirectory === paths.bridgeDirectory;
}

export async function existingPanel(metadata, paths, binding) {
  if (metadata?.version !== version || !sameScope(metadata, binding) || metadata.kind !== (binding.kind || 'thread')
      || metadata.registryDirectory !== await selectRegistry(paths.registryDirectory, binding)
      || !belongsToInstallation(metadata, paths)
      || !await probe(metadata)) return false;
  const registry = await openThreadBindings({ directory: metadata.registryDirectory, binding });
  const record = await registry.lookup(localPanel(metadata).pathname.split('/')[2]);
  return sameScope(record, binding) && record.title === (binding.title ?? '');
}

export async function stopPanel(metadata, paths) {
  if (!belongsToInstallation(metadata, paths) || !await probe(metadata)) return false;
  const url = localPanel(metadata);
  const response = await fetch(`${url.origin}/_manage/stop`, {
    method: 'POST', headers: { 'x-threadbrief-proof': sign(metadata.secret, 'stop', metadata.pid) },
    signal: AbortSignal.timeout(3000), redirect: 'error',
  });
  if (response.status !== 204) throw new Error('Panel did not accept shutdown.');
  return true;
}
