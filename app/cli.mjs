#!/usr/bin/env node
import { fork, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { access, open } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { durableWrite, withMutex } from './lib/storage-io.mjs';
import { isThreadId, openThreadBindings } from './lib/thread-bindings.mjs';
import { belongsToInstallation, ensureBinding, existingPanel, localPanel, parsePort, probe, readJSON, runtimePaths, sign, stopPanel, validateBinding } from './lib/runtime.mjs';
import { version } from './lib/version.mjs';

const root = dirname(fileURLToPath(import.meta.url));
const paths = runtimePaths(root);
const usage = `ThreadBrief ${version}   |   Node.js 22+
  node app/cli.mjs start [--thread UUID] [--port 6300] [--no-open]
  node app/cli.mjs doctor [--json]
  node app/cli.mjs cards [--no-open]
  node app/cli.mjs here [--json]         (from a Codex task shell)
  node app/cli.mjs stop
  node app/cli.mjs init [--host ID --account ID] [--thread UUID] [--title TEXT]

start uses this installation's binding. First boot creates a local preset library.
--thread opens a scoped card without changing the primary binding or any Codex settings.
doctor never prints private panel URLs. Keep the URL from start private.`;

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

async function launch({ port, thread, title }, directory = false) {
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

async function openBrowser(url) {
  const [program, ...args] = process.platform === 'win32'
    ? [join(process.env.SystemRoot, 'System32', 'rundll32.exe'), 'url.dll,FileProtocolHandler', url]
    : [process.platform === 'darwin' ? 'open' : 'xdg-open', url];
  if (process.platform === 'linux' && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) return;
  const child = spawn(program, args, { windowsHide: true, stdio: 'ignore', detached: true });
  child.on('error', () => console.error('Open the local URL above in your browser.'));
  child.unref();
}

async function fileDigest(file) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

async function doctor() {
  const binding = await readJSON(paths.bindingFile);
  if (binding !== undefined) validateBinding(binding);
  const metadata = await readJSON(paths.metadataFile, { disposable: true });
  const running = belongsToInstallation(metadata, paths) && await probe(metadata);
  const result = {
    version, node: process.version, binding: binding ? binding.kind || 'thread' : 'first run',
    panel: !running ? 'stopped' : binding && await existingPanel(metadata, paths, binding) ? 'running' : 'restart required',
    adapter: process.platform === 'win32' ? 'not configured' : 'Windows desktop only',
  };
  const adapter = join(root, 'native-adapter');
  try {
    const config = await readJSON(join(adapter, 'runtime-config.json'));
    if (config === undefined) return result;
    if (!binding || config.currentThreadBinding !== paths.bindingFile || config.panelMetadataFile !== paths.metadataFile
        || config.nativeEvidenceDirectory !== paths.nativeEvidenceDirectory || config.evidenceDirectory !== paths.bridgeDirectory
        || config.dataDirectory !== join(root, 'data')) throw new Error('moved install');
    for (const file of [config.nodeExecutable, config.desktopExecutable]) await access(file);
    if (await fileDigest(join(adapter, 'threadbrief-codex.exe')) !== config.bridgeSha256) throw new Error('unverified bridge');
    const digest = await fileDigest(config.realCodexExecutable);
    const verified = (await readJSON(join(adapter, 'verified-cli.json'))).find(item => item.sha256 === digest);
    if (!verified || digest !== config.realCodexSha256.toLowerCase()) throw new Error('unverified CLI');
    result.adapter = `files verified (CLI ${verified.version}). Host connection is checked per card.`;
  } catch { result.adapter = 'needs repair. Run app/Configure-ThreadBrief.ps1 -Repair on Windows.'; }
  return result;
}

async function main() {
  const { positionals, values } = parseArgs({ allowPositionals: true, options: {
    port: { type: 'string' }, thread: { type: 'string' }, title: { type: 'string' }, host: { type: 'string' }, account: { type: 'string' },
    receipt: { type: 'string' },
    'no-open': { type: 'boolean' }, json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' }, version: { type: 'boolean', short: 'v' },
  } });
  if (values.version) return console.log(version);
  if (values.help || positionals[0] === 'help') return console.log(usage);
  if (Number(process.versions.node.split('.')[0]) < 22) throw new Error('Install Node.js 22 or newer.');
  const action = positionals[0] || 'start';
  const allowed = { start: ['thread', 'title', 'port', 'no-open', 'receipt'], here: ['port', 'title'], cards: ['port', 'no-open'], init: ['host', 'account', 'thread', 'title'], stop: [], doctor: [] };
  if (positionals.length > 1 || !Object.hasOwn(allowed, action)) throw new Error(usage);
  for (const key of Object.keys(values)) {
    if (key !== 'json' && !allowed[action].includes(key)) throw new Error(`Unsupported flag --${key} for ${action}`);
    if (typeof values[key] === 'string' && !values[key].trim()) throw new Error(`Missing value for --${key}`);
  }
  if (action === 'here') {
    if (!isThreadId(process.env.CODEX_THREAD_ID)) throw new Error('No Codex task ID in this shell. Use cards to reopen a registered task.');
    values.thread = process.env.CODEX_THREAD_ID;
    values['no-open'] = true;
  }
  if (['start', 'cards', 'here'].includes(action)) {
    if (values.title && !values.thread) throw new Error('--title requires --thread.');
    if (values.receipt) {
      if (!/^[0-9a-f]{32}$/.test(values.receipt)) throw new Error('Invalid launch receipt ID');
      const file = join(paths.runtime, 'launch-' + values.receipt + '.json');
      const result = await launch(values).catch(error => ({ error: error.message }));
      await durableWrite(file, result, { immutable: true });
      if (result.error) process.exitCode = 1;
      return;
    }
    const result = await launch(values, action === 'cards');
    console.log(values.json ? JSON.stringify(result) : result.url);
    if (!values['no-open'] && !values.json) await openBrowser(result.url);
    return;
  }
  let result;
  if (action === 'init') {
    result = await withMutex(paths.lock, async () => {
      if (await readJSON(paths.bindingFile) !== undefined) throw new Error('This installation already has a binding. Existing data is unchanged.');
      const binding = await ensureBinding(paths.bindingFile, { hostId: values.host, accountScope: values.account, threadId: values.thread, title: values.title });
      return { initialized: binding.kind || 'thread' };
    });
  } else if (action === 'stop') {
    result = await withMutex(paths.lock, async () => ({ stopped: await stopPanel(await readJSON(paths.metadataFile, { disposable: true }), paths) }));
  } else result = await doctor();
  console.log(values.json ? JSON.stringify(result) : Object.entries(result).map(([key, value]) => `${key.padEnd(12)} ${value}`).join('\n'));
}

main().catch(error => { console.error(`ThreadBrief: ${error.message}`); process.exitCode = 1; });
