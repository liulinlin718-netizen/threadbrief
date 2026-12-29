// Reproducible local fixture. No real cards, host calls or token usage.
import { performance } from 'node:perf_hooks';
import { mkdir, mkdtemp, rm, writeFile, stat } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { basename, dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import assert from 'node:assert/strict';
import { ThreadStore } from '../app/lib/store.mjs';
import { createPanelService } from '../app/lib/panel-service.mjs';
import { digest } from '../app/lib/storage-io.mjs';

const tasks = 20, revisions = 50, samples = 30;
const root = await mkdtemp(join(tmpdir(), 'threadbrief-bench-'));
const dataDirectory = join(root, 'data');
const store = new ThreadStore(dataDirectory);
const scope = { hostId: 'bench', accountScope: 'sample', threadId: randomUUID() };
const elapsed = async operation => {
  const begin = performance.now();
  await operation();
  return performance.now() - begin;
};
async function measure(operation) {
  await operation();
  const durations = [];
  for (let i = 0; i < samples; i++) durations.push(await elapsed(operation));
  durations.sort((a, b) => a - b);
  const percentile = n => Number(durations[Math.ceil(n * samples) - 1].toFixed(2));
  return { p50: percentile(0.50), p95: percentile(0.95) };
}

async function seed() {
  // Write synthetic immutable records directly so fsync for fixture setup
  // and timestamps from previous runs do not enter the measurements.
  for (let i = 0; i < tasks; i++) {
    const task = i === 0 ? scope : { ...scope, threadId: randomUUID() };
    const { directory } = store._paths(task);
    await mkdir(directory, { recursive: true });
    const records = [];
    let previousHash = null;
    for (let revision = 1; revision <= revisions; revision++) {
      const body = { version: 1, scope: task, revision, persona: 'Reviewer ' + i + '-' + revision,
        background: 'Example project. '.repeat(96), overrides: {}, previousHash,
        preferenceHistory: { hadText: true, skills: [] } };
      previousHash = digest(body);
      const name = 'r' + String(revision).padStart(16, '0') + '.json';
      records.push(writeFile(join(directory, name), JSON.stringify({ ...body, hash: previousHash })));
    }
    await Promise.all(records);
  }
}

let service;
try {
  await seed();
  service = await createPanelService({ binding: scope, dataDirectory });
  const read = async path => {
    const response = await fetch(service.url + path);
    assert.equal(response.status, 200);
    return response.json();
  };
  const compact = () => read('/api/state?view=compact');
  const history = () => read('/api/history?limit=24');
  const cold = await elapsed(async () => assert.equal((await history()).total, tasks * revisions));
  assert.ok(!('history' in await compact()));
  const result = {
    platform: process.platform, node: process.version, fixture: { tasks, revisionsPerTask: revisions, samples },
    indexBytes: (await stat(store.shared.paths(scope).file)).size,
    milliseconds: {
      coldHistory: Number(cold.toFixed(2)), readTask: await measure(() => store.get(scope)),
      readChild: await measure(() => store.getForChild(scope)), auditTask: await measure(() => store.history(scope)),
      compactHTTP: await measure(compact), historyPageHTTP: await measure(history),
    },
    responseBytes: {
      compact: Buffer.byteLength(JSON.stringify(await compact())),
      full: Buffer.byteLength(JSON.stringify(await read('/api/state'))),
    },
  };
  console.log(JSON.stringify(result, null, 2));
} finally {
  await service?.close();
  assert.ok(dirname(root) === resolve(tmpdir()) && basename(root).startsWith('threadbrief-bench-'));
  await rm(root, { recursive: true, force: true, maxRetries: 5 });
}
