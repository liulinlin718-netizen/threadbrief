import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { cp, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { existingPanel, localPanel, parsePort, probe, runtimePaths, stopPanel } from '../lib/runtime.mjs';
import { version } from '../lib/version.mjs';

const run = promisify(execFile);
const app = dirname(dirname(fileURLToPath(import.meta.url)));
const json = async file => JSON.parse(await readFile(file, 'utf8'));
const get = async url => {
  const response = await fetch(url);
  assert.equal(response.status, 200);
  return response.json();
};
const state = url => get(url + '/api/state?view=compact');

async function fixture(t) {
  const temporary = await realpath(tmpdir());
  const root = await mkdtemp(join(temporary, 'threadbrief-cli-'));
  const target = join(root, '卡片 app (test)');
  for (const file of ['server.mjs', 'cli.mjs', 'lib', 'public']) await cp(join(app, file), join(target, file), { recursive: true });
  const paths = runtimePaths(target);
  const thread = randomUUID();
  async function call(...args) {
    const { stdout, stderr } = await run(process.execPath, [join(target, 'cli.mjs'), ...args, '--json'], {
      cwd: root, encoding: 'utf8', env: { ...process.env, CODEX_THREAD_ID: thread }, windowsHide: true, timeout: 30000,
    });
    assert.equal(stderr, '');
    return JSON.parse(stdout);
  }
  t.after(async () => {
    try { await stopPanel(await json(paths.metadataFile), paths); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    assert.ok(dirname(root) === temporary && basename(root).startsWith('threadbrief-cli-'));
    await rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
  });
  return { root, target, paths, call, thread };
}

test('all entry points report the same release, engine and license', async () => {
  for (const file of [join(app, 'package.json'), join(app, '..', 'package.json')]) {
    const manifest = await json(file);
    assert.equal(manifest.version, version);
    assert.equal(manifest.license, 'MIT');
    assert.equal(manifest.engines.node, '>=22');
    assert.equal(manifest.dependencies, undefined);
  }
});

test('first boot needs no UUID, concurrent launchers reuse a single server, and here binds only the calling thread', async t => {
  const { paths, call, thread } = await fixture(t);
  const before = await call('doctor');
  assert.equal(before.binding, 'first run');
  await assert.rejects(readFile(paths.bindingFile), { code: 'ENOENT' });
  const launches = await Promise.all([call('start', '--port', '0'), call('start', '--port', '0'), call('start', '--port', '0')]);
  assert.equal(new Set(launches.map(item => item.url)).size, 1);
  assert.equal(launches.filter(item => !item.reused).length, 1);
  const { url } = launches[0];
  const initial = await state(url);
  assert.equal(initial.thread.kind, 'library');
  assert.equal(initial.live, false);
  assert.equal(initial.config.revision, 0);
  assert.ok(!('history' in initial));
  assert.notEqual(initial.thread.id, thread);
  const binding = await json(paths.bindingFile);
  const other = await call('here', '--title', 'Scoped');
  assert.equal((await state(other.url)).thread.id, thread);
  assert.equal(other.reused, true);
  assert.notEqual(other.url, url);
  assert.deepEqual(await json(paths.bindingFile), binding);
  const saved = await fetch(other.url + '/api/config?view=compact', {
    method: 'PUT', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ expectedRevision: 0, persona: 'Scoped to one task', background: '', overrides: {} }),
  });
  assert.equal(saved.status, 200);
  assert.equal((await state(url)).config.revision, 0);
  assert.equal((await get(url + '/api/history')).history.length, 1);
  const metadata = await json(paths.metadataFile);
  assert.ok(await existingPanel(metadata, paths, binding));
  assert.equal(await existingPanel({ ...metadata, version: 'old' }, paths, binding), false);
  const doctor = await call('doctor');
  assert.equal(doctor.panel, 'running');
  assert.doesNotMatch(JSON.stringify(doctor), /\/panel\/|\/cards\/|secret|Scoped/u);
  await assert.rejects(call('init', '--host', 'new'), /already has a binding/);
  await assert.rejects(call('start', '--thread', 'not-an-id'), /UUID/);
  assert.deepEqual(await call('stop'), { stopped: true });
  assert.equal(await probe(metadata), false);
  assert.deepEqual(await call('stop'), { stopped: false });
  const reopened = await call('here', '--port', '0');
  assert.equal(new URL(reopened.url).pathname, new URL(other.url).pathname);
  assert.equal((await state(reopened.url)).config.persona, 'Scoped to one task');
});

test('only the private directory URL lists signed same-account cards, never ordinary panel links', async t => {
  const { call, paths, thread } = await fixture(t);
  const index = await call('cards', '--port', '0');
  assert.equal(index.kind, 'directory');
  const sibling = await call('start', '--thread', thread, '--title', 'Recovery card');
  const data = await get(index.url + '/list');
  assert.equal(data.cards.length, 2);
  assert.equal(data.cards.find(item => item.id === thread).href, new URL(sibling.url).pathname);
  for (const path of [sibling.url + '/list', sibling.url + '/api/cards', index.url.replace(/.$/, 'Z') + '/list']) {
    assert.equal((await fetch(path)).status, 404);
  }
  const metadata = await json(paths.metadataFile);
  assert.equal((await fetch(new URL('/_manage/stop', index.url), { method: 'POST' })).status, 403);
  const badIndex = join(metadata.registryDirectory, 'threads', thread + '.json');
  await writeFile(badIndex, JSON.stringify({ payload: { title: 'forged' } }));
  const filtered = await get(index.url + '/list');
  assert.equal(filtered.skipped, 1);
  assert.equal(filtered.cards.length, 1);
  const primary = await json(paths.bindingFile);
  await writeFile(paths.bindingFile, JSON.stringify({ ...primary, accountScope: 'different' }));
  const next = await call('cards', '--port', '0');
  assert.equal(next.reused, false);
  const list = await get(next.url + '/list');
  assert.equal(list.cards.length, 1);
  assert.equal(list.skipped, 0);
  assert.notEqual(list.cards[0].href, filtered.cards[0].href);
  assert.equal((await fetch(new URL(new URL(sibling.url).pathname, next.url))).status, 404);
});

test('copying a live installation never grants its clone control over the original server', async t => {
  const original = await fixture(t);
  const copy = await fixture(t);
  const card = await original.call('start', '--port', '0');
  const metadata = await json(original.paths.metadataFile);
  await cp(original.paths.runtime, copy.paths.runtime, { recursive: true });
  await cp(original.paths.bindingFile, copy.paths.bindingFile);
  assert.equal((await copy.call('doctor')).panel, 'stopped');
  assert.deepEqual(await copy.call('stop'), { stopped: false });
  assert.equal(await probe({ ...metadata, bridgeDirectory: copy.paths.bridgeDirectory }), false);
  const second = await copy.call('start', '--port', '0');
  assert.notEqual(card.url, second.url);
  assert.equal(second.reused, false);
  assert.equal(await probe(metadata), true);
  assert.equal((await original.call('doctor')).panel, 'running');
});

test('a foreign listener never sees the panel token, shutdown proof or management key', async t => {
  const calls = [];
  const fake = createServer((req, res) => {
    calls.push({ path: req.url, method: req.method, headers: req.headers });
    res.setHeader('Content-Length', '64');
    res.end('0'.repeat(64));
  });
  await new Promise(resolve => fake.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => fake.close(resolve)));
  const token = 'z'.repeat(32), secret = 'f'.repeat(64);
  const metadata = { pid: process.pid, url: `http://127.0.0.1:${fake.address().port}/panel/${token}`, secret, version };
  const paths = runtimePaths(tmpdir());
  assert.equal(await stopPanel({ ...metadata, nativeEvidenceDirectory: paths.nativeEvidenceDirectory, bridgeDirectory: paths.bridgeDirectory }, paths), false);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, 'GET');
  for (const literal of [token, secret, 'x-threadbrief-proof']) assert.ok(!JSON.stringify(calls).includes(literal));
  for (const bad of ['https://localhost:12', 'http://[::1]:6300', 'http://user@127.0.0.1:6300', 'http://127.0.0.1:99999']) {
    assert.equal(localPanel({ url: bad + '/panel/' + token }), null);
  }
  for (const invalid of ['-1', '1e4', '1.0', '70000', '']) assert.throws(() => parsePort(invalid));
  assert.equal(parsePort(0), 0);
});

test('the optional project skill only opens the active task and never removes unrelated files', async t => {
  const { root, target, paths, call, thread } = await fixture(t);
  const home = dirname(target);
  const installed = join(home, 'app');
  const project = join(root, 'example project');
  await mkdir(project);
  await cp(target, installed, { recursive: true });
  await cp(join(app, '..', 'integrations'), join(home, 'integrations'), { recursive: true });
  const link = join(app, '..', 'scripts', 'link-skill.mjs');
  const directory = join(project, '.agents', 'skills', 'threadbrief-card');
  const open = join(directory, 'scripts', 'open.mjs');
  const invoke = async (args, id = thread) => run(process.execPath, args, {
    cwd: project, encoding: 'utf8', env: { ...process.env, CODEX_THREAD_ID: id }, timeout: 30000, windowsHide: true,
  });
  await invoke([link, project]);
  await invoke([link, project]);
  await assert.rejects(invoke([open], ''), /No Codex task ID/);
  // The project link targets the repository's own helper, so run a copy
  // of the linker from the fixture to keep all runtime data isolated.
  await invoke([link, '--remove', project]);
  await mkdir(join(home, 'scripts'));
  const fixtureLink = join(home, 'scripts', 'link-skill.mjs');
  await cp(link, fixtureLink);
  await invoke([fixtureLink, project]);
  try {
    const result = JSON.parse((await invoke([open])).stdout);
    assert.deepEqual(Object.keys(result), ['url']);
    const reopened = JSON.parse((await invoke([join(installed, 'cli.mjs'), 'here', '--json'])).stdout);
    assert.equal(reopened.reused, true);
    assert.equal(reopened.url, result.url);
    assert.equal((await state(result.url)).thread.id, thread);
    assert.equal((await state(result.url)).config.revision, 0);
  } finally {
    const stopped = await invoke([join(installed, 'cli.mjs'), 'stop', '--json']);
    assert.deepEqual(JSON.parse(stopped.stdout), { stopped: true });
  }
  await invoke([fixtureLink, '--remove', project]);
  await mkdir(directory);
  await writeFile(join(directory, 'untouched'), 'existing project file');
  await assert.rejects(invoke([fixtureLink, project]), /unrelated/);
  await assert.rejects(invoke([fixtureLink, '--remove', project]), /unrelated/);
  assert.equal(await readFile(join(directory, 'untouched'), 'utf8'), 'existing project file');
  await assert.rejects(readFile(paths.bindingFile), { code: 'ENOENT' });
  assert.equal((await call('doctor')).binding, 'first run');
});
