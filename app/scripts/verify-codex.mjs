// Opt-in end-to-end check using a real app-server and a loopback Responses
// fixture. There is no need to start, sign into or quit the desktop app.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { copyFile, cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { createPanelService } from '../lib/panel-service.mjs';
import { readJSON } from '../lib/runtime.mjs';

const app = dirname(dirname(fileURLToPath(import.meta.url)));
const adapter = join(app, 'native-adapter');
const { values } = parseArgs({ options: { cli: { type: 'string' }, sha256: { type: 'string' }, shim: { type: 'boolean' } } });
const config = await readJSON(join(adapter, 'runtime-config.json'));
const binary = values.cli || config?.realCodexExecutable;
if (!binary) throw new Error('Configure the desktop adapter first or pass --cli PATH to a verified executable.');
const hash = createHash('sha256');
for await (const chunk of createReadStream(binary)) hash.update(chunk);
const digest = hash.digest('hex');
const verified = (await readJSON(join(adapter, 'verified-cli.json'))).find(item => item.sha256 === digest);
if (!verified && (!values.cli || values.sha256?.toLowerCase() !== digest)) {
  throw new Error('No matching verified CLI. For a maintainer contract test, specify --cli and its independently checked --sha256. This does not change the launcher allowlist.');
}
const root = await mkdtemp(join(tmpdir(), 'threadbrief-contract-'));
const home = join(root, 'home');
const cwd = join(root, 'workspace');
const native = join(root, 'app', 'native-adapter');
const authority = { hostId: 'contract-host', accountScope: 'synthetic-account' };
const fixture = { ...authority, threadId: randomUUID(), kind: 'library', title: 'Fixture' };
const marker = label => label + '-' + randomUUID();
const persona = marker('persona'), background = marker('background'), skillBody = marker('skill'), host = marker('host');
const skillName = 'threadbrief-contract';
const captured = [];
let unexpectedAuth = false;
const provider = createServer(async (request, response) => {
  try {
    if (request.method !== 'POST' || !request.url.split('?')[0].endsWith('/responses')) { response.writeHead(404); response.end('{}'); return; }
    if (request.headers.authorization) { unexpectedAuth = true; response.writeHead(401); response.end('{}'); return; }
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    captured.push(body);
    const item = { type: 'message', id: 'msg_' + captured.length, role: 'assistant', status: 'completed',
      content: [{ type: 'output_text', text: 'Local fixture completed.', annotations: [] }] };
    const result = { id: 'resp_' + captured.length, object: 'response', status: 'completed', model: body.model, output: [item],
      usage: { input_tokens: 20, input_tokens_details: { cached_tokens: 8 }, output_tokens: 2, total_tokens: 22 } };
    response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
    for (const event of [{ type: 'response.created', response: { ...result, status: 'in_progress', output: [] } },
      { type: 'response.output_item.added', output_index: 0, item }, { type: 'response.output_item.done', output_index: 0, item },
      { type: 'response.completed', response: result }]) response.write('data: ' + JSON.stringify(event) + '\n\n');
    response.end();
  } catch { response.writeHead(500); response.end('{}'); }
});

async function until(check, description) {
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    const result = await check();
    if (result) return result;
    await delay(60);
  }
  throw new Error(`Timed out: ${description}`);
}

function connect(child) {
  const pending = new Map(), completed = new Map();
  let nextId = 0;
  const rejectAll = () => {
    for (const entry of pending.values()) { clearTimeout(entry.timer); entry.reject(new Error('Backend closed')); }
    pending.clear();
  };
  child.on('error', rejectAll);
  child.on('close', rejectAll);
  child.stdin.on('error', rejectAll);
  child.stderr.resume();
  const send = frame => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...frame }) + '\n');
  createInterface({ input: child.stdout }).on('line', line => {
    const frame = JSON.parse(line);
    if (frame.method === 'turn/completed') completed.set(frame.params.turn.id, frame.params.turn.status);
    if (frame.method && frame.id !== undefined) {
      send({ id: frame.id, error: { code: -32601, message: 'Unhandled fixture request' } });
      return;
    }
    const entry = pending.get(frame.id);
    if (!entry) return;
    clearTimeout(entry.timer);
    pending.delete(frame.id);
    if (frame.error) entry.reject(new Error(`${entry.method} failed: ${frame.error.data?.code || frame.error.code}`));
    else entry.resolve(frame.result);
  });
  const call = (method, params) => new Promise((resolve, reject) => {
    const id = ++nextId;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(method + ' timed out')); }, 30000);
    pending.set(id, { method, resolve, reject, timer });
    send({ method, params, id });
  });
  return { call, send, async turn(threadId, extra) {
    const before = captured.length;
    const { turn } = await call('turn/start', { threadId, input: [{ type: 'text', text: 'Finish this local test without tools.' }], ...extra });
    assert.equal(await until(() => completed.get(turn.id), 'turn completion'), 'completed');
    assert.equal(captured.length, before + 1);
    const request = captured.at(-1);
    const input = JSON.stringify(request.input);
    return { input, tools: createHash('sha256').update(JSON.stringify(request.tools || [])).digest('hex'),
      occurrences: token => input.split(token).length - 1 };
  } };
}

async function exercise() {
  await mkdir(cwd);
  await mkdir(join(home, 'skills', skillName), { recursive: true });
  await writeFile(join(home, 'skills', skillName, 'SKILL.md'), `---\nname: ${skillName}\ndescription: Inert local test.\n---\n${skillBody}\nNo tools or side effects.\n`);
  const original = 'web_search = "disabled"\n';
  await writeFile(join(home, 'config.toml'), original);
  await cp(join(app, 'lib'), join(root, 'app', 'lib'), { recursive: true });
  await cp(adapter, native, { recursive: true, filter: source => source === adapter || dirname(source) === adapter && source.endsWith('.mjs') && !source.endsWith('.test.mjs') });
  if (values.shim) await copyFile(join(adapter, 'threadbrief-codex.exe'), join(native, 'threadbrief-codex.exe'));
  const runtime = {
    currentThreadBinding: join(root, 'binding.json'), panelMetadataFile: join(root, 'panel.json'), dataDirectory: join(root, 'data'),
    evidenceDirectory: join(root, 'bridge'), nativeEvidenceDirectory: join(root, 'evidence'),
    automaticPanelMount: true, mcpExecutionGateway: true, toolPolicyHooks: true,
    realCodexExecutable: resolve(binary), realCodexSha256: digest, nodeExecutable: process.execPath,
  };
  await writeFile(runtime.currentThreadBinding, JSON.stringify(fixture));
  await writeFile(join(native, 'runtime-config.json'), JSON.stringify(runtime));
  panel = await createPanelService({ binding: fixture, registryDirectory: join(root, 'registry'), dataDirectory: runtime.dataDirectory,
    bridgeDirectory: runtime.evidenceDirectory, nativeEvidenceDirectory: runtime.nativeEvidenceDirectory });
  await writeFile(runtime.panelMetadataFile, JSON.stringify({ ...authority, url: panel.url, registryDirectory: panel.registry.directory }));
  await new Promise((resolve, reject) => { provider.once('error', reject); provider.listen(0, '127.0.0.1', resolve); });
  const env = Object.fromEntries(['SystemRoot', 'WINDIR', 'SystemDrive', 'ComSpec', 'PATH', 'PATHEXT', 'TEMP', 'TMP']
    .filter(key => process.env[key]).map(key => [key, process.env[key]]));
  Object.assign(env, { CODEX_HOME: home, HOME: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home,
    NO_COLOR: '1', THREADBRIEF_LAUNCH_KIND: 'desktop-threadbrief' });
  child = spawn(values.shim ? join(native, 'threadbrief-codex.exe') : process.execPath,
    [...(values.shim ? [] : [join(native, 'proxy.mjs')]), 'app-server'], { cwd, env, windowsHide: true });
  closed = new Promise(resolve => child.once('close', resolve));
  const rpc = connect(child);
  await rpc.call('initialize', { clientInfo: { name: 'threadbrief_contract', version: '1' }, capabilities: { experimentalApi: true } });
  rpc.send({ method: 'initialized' });
  const start = async () => {
    const { thread } = await rpc.call('thread/start', {
      ephemeral: true, cwd, model: 'gpt-5.5', modelProvider: 'fixture', sandbox: 'read-only', approvalPolicy: 'never',
      config: { 'model_providers.fixture': { name: 'Loopback fixture', base_url: `http://127.0.0.1:${provider.address().port}/v1`,
        wire_api: 'responses', requires_openai_auth: false, supports_websockets: false },
        'features.apps': false, 'features.plugins': false, 'features.code_mode': false },
    });
    const record = await panel.registry.register({ threadId: thread.id });
    const base = panel.origin + '/panel/' + record.token + '/api/';
    const call = async (route, body) => {
      const response = await fetch(base + route, body ? { method: route === 'config' ? 'PUT' : 'POST',
        headers: { 'Content-Type': 'application/json', Origin: panel.origin }, body: JSON.stringify(body) } : {});
      assert.ok(response.ok, `Panel ${route} HTTP ${response.status}`);
      return response.json();
    };
    return { id: thread.id, call, state: () => call('state?view=compact'), turn: extra => rpc.turn(thread.id, extra) };
  };
  const a = await start(), b = await start();
  const skill = await until(async () => (await a.state()).catalog.find(item => item.name === skillName), 'host skill inventory');
  assert.ok(skill.available);
  const initial = await a.turn({ additionalContext: { editor: { kind: 'application', value: host } } });
  assert.ok(initial.input.includes(host));
  assert.doesNotMatch(initial.input, /threadbrief\.user-preferences/u);
  await a.call('config', { expectedRevision: 0, persona, background, overrides: { [skill.id]: 'on' } });
  const enabled = await a.turn();
  assert.equal(enabled.occurrences(persona), 1);
  assert.equal(enabled.occurrences(background), 1);
  assert.equal(enabled.occurrences(skillBody), 1);
  assert.equal(enabled.occurrences(host), 1);
  assert.equal(enabled.tools, initial.tools);
  assert.ok(!enabled.input.includes(authority.accountScope));
  const other = await b.turn();
  assert.ok([persona, background, skillBody, host].every(token => !other.input.includes(token)));
  assert.equal((await b.state()).config.revision, 0);
  await a.call('config', { expectedRevision: 1, persona, background, overrides: { [skill.id]: 'off' } });
  const stopped = await a.turn({ additionalContext: null });
  assert.equal(stopped.occurrences(skillBody), enabled.occurrences(skillBody));
  assert.equal(stopped.occurrences(persona), 1);
  assert.equal(stopped.occurrences(host), 1);
  assert.equal(stopped.tools, initial.tools);
  const history = await b.call('history');
  assert.equal(history.history.length, 2);
  const restored = await b.call('rollback', { expectedRevision: 0, targetRevision: history.history[0].revision });
  assert.equal(restored.config.persona, persona);
  assert.equal((await a.state()).config.overrides[skill.id], 'off');
  await a.call('config', { expectedRevision: 2, persona: '', background: '', overrides: {} });
  const reset = await a.turn({ additionalContext: {} });
  assert.match(reset.input, /Stop using earlier ThreadBrief/u);
  const plain = await a.turn();
  assert.equal(plain.occurrences('Stop using earlier ThreadBrief'), reset.occurrences('Stop using earlier ThreadBrief'));
  assert.equal(await readFile(join(home, 'config.toml'), 'utf8'), original);
  assert.equal(unexpectedAuth, false);
  const last = await until(async () => (await a.state()).usage, 'usage notification');
  assert.equal(last.cachedInputTokens, 8);
  console.log(JSON.stringify({ passed: true, cli: verified?.version || 'candidate', transport: values.shim ? 'shim' : 'node',
    fixtureRequests: captured.length, stableToolSchemas: true, siblingIsolated: true, fixtureCacheCounter: last.cachedInputTokens,
    repeatedProfileOccurrences: stopped.occurrences(persona), untouchedHome: true, provider: 'loopback' }));
}

let panel, child, closed;
try { await exercise(); }
finally {
  if (child) {
    child.stdin.end();
    const timer = setTimeout(() => child.kill(), 5000);
    await closed;
    clearTimeout(timer);
  }
  if (panel) await panel.close();
  provider.closeAllConnections();
  await new Promise(resolve => provider.close(resolve));
  assert.ok(resolve(root).startsWith(resolve(tmpdir()) + sep) && basename(root).startsWith('threadbrief-contract-'));
  await rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 });
}
