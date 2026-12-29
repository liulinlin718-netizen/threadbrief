import { fork } from 'node:child_process';
import { open } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { withMutex } from './storage-io.mjs';
import { isThreadId, openThreadBindings } from './thread-bindings.mjs';
import { ensureBinding, existingPanel, localPanel, parsePort, probe, readJSON, runtimePaths, sign, stopPanel } from './runtime.mjs';
import { version } from './version.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const paths = runtimePaths(root);

async function boot(port, fallback) {
  const log = await open(join(paths.runtime, 'server.stderr.log'), 'a', 0o600);
  try {
    const child = fork(join(root, 'server.mjs'), [
      '--binding', paths.bindingFile, '--port', String(port), ...(fallback ? ['--fallback-port'] : []),
      '--native-evidence', paths.nativeEvidenceDirectory, '--bridge-directory', paths.bridgeDirectory,
    ], { cwd: root, detached: true, windowsHide: true, execArgv: [], stdio: ['ignore', 'ignore', log.fd, 'ipc'] });
    try {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          child.kill();
          reject(new Error('Panel startup timed out. See app/.runtime/server.stderr.log.'));
        }, 15_000);
        const finish = fn => value => { clearTimeout(timer); fn(value); };
        child.once('error', finish(reject));
        child.once('exit', finish(code => reject(new Error(`Panel exited (${code}). See app/.runtime/server.stderr.log.`))));
        child.once('message', finish(message => message.ready ? resolve() : reject(new Error(message.error || 'Panel startup failed'))));
      });
      const metadata = await readJSON(paths.metadataFile);
      if (metadata?.pid !== child.pid || !await probe(metadata)) {
        child.kill();
        throw new Error('Panel did not pass its local identity check.');
      }
      return metadata;
    } finally {
      if (child.connected) child.disconnect();
      child.unref();
    }
  } finally { await log.close(); }
}

export async function launch({ port, thread, title }, directory = false) {
  const requested = parsePort(port);
  if (thread && !isThreadId(thread)) throw new TypeError('Pass a valid --thread UUID.');
  return withMutex(paths.lock, async () => {
    const binding = await ensureBinding(paths.bindingFile);
    const previous = await readJSON(paths.metadataFile, { disposable: true });
    const reusable = (port === undefined || !requested || localPanel(previous)?.port === String(requested))
      && await existingPanel(previous, paths, binding);
    if (!reusable && previous) await stopPanel(previous, paths);
    const metadata = reusable ? previous : await boot(requested, port === undefined);
    let url = metadata.url;
    let kind = metadata.kind;
    if (directory) {
      kind = 'directory';
      url = localPanel(metadata).origin + '/cards/' + sign(metadata.secret, 'directory');
    }
    if (thread && thread !== binding.threadId) {
      const registry = await openThreadBindings({ directory: metadata.registryDirectory, binding });
      const card = await registry.register({ threadId: thread, title });
      url = `${localPanel(metadata).origin}/panel/${card.token}`;
      kind = 'thread';
    }
    return { version, kind, url, reused: Boolean(reusable) };
  });
}
