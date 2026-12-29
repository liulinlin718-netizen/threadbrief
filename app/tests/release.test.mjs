import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, access } from 'node:fs/promises';
import { checkReleaseContent, checkReleasePath, checkReleaseMetadata, checkRequiredFiles } from '../../scripts/release-files.mjs';
import { version } from '../lib/version.mjs';

const root = new URL('../../', import.meta.url);
const read = file => readFile(new URL(file, root), 'utf8');

test('distributions exclude local state, secrets, unreviewed binaries and links', () => {
  for (const file of [
    'app/current-thread.json', 'app/.runtime/server.json', 'app/data/state.json',
    'app/native-adapter/runtime-config.json', 'app/native-adapter/threadbrief-codex.exe',
    'app/native-adapter/extra-probe.mjs', 'app/scripts/probe.mjs', 'app/lib/.env',
    'app/node_modules/sample.js', '../README.md', 'docs/images/personal.png', 'scripts/test.txt',
  ]) assert.throws(() => checkReleasePath(file, '100644'), /unrecognized/);
  assert.throws(() => checkReleasePath('README.md', '120000'), /unrecognized/);
  assert.throws(() => checkRequiredFiles(new Set(['LICENSE'])), /Missing/);
  checkReleasePath('docs/images/card-profile.png', '100644');
  for (const text of [
    'http://127.0.0.1:6150/panel/' + 'f'.repeat(32), 'http://127.0.0.1:6555/cards/' + 'F'.repeat(64),
    'Bearer ' + 'b'.repeat(50), 'ghp_' + 'p'.repeat(40), 'sk-proj-' + 'k'.repeat(60),
    '-----BEGIN ' + 'PRIVATE KEY-----',
  ]) assert.throws(() => checkReleaseContent('README.md', Buffer.from(text)), /sensitive/);
  assert.throws(() => checkReleaseContent('Start-Panel.cmd', Buffer.from('中文')), /code page/);
  assert.throws(() => checkReleaseContent('card-profile.png', Buffer.from('PNG')), /screenshot/);
});

test('distribution metadata agrees with the CLI and production start needs no installed modules', async () => {
  const manifest = JSON.parse(await read('package.json'));
  const lock = JSON.parse(await read('package-lock.json'));
  checkReleaseMetadata('package.json', manifest, version);
  checkReleaseMetadata('app/package.json', JSON.parse(await read('app/package.json')), version);
  checkReleaseMetadata('package-lock.json', lock, version);
  const bad = structuredClone(lock);
  delete bad.packages[''].license;
  assert.throws(() => checkReleaseMetadata('package-lock.json', bad, version), /metadata/);
  assert.throws(() => checkReleaseMetadata('package-lock.json', { ...lock, version: '0.0.0' }, version), /metadata/);
  assert.equal(lock.version, version);
  assert.equal(lock.packages[''].license, 'MIT');
  assert.deepEqual(lock.packages[''].devDependencies, manifest.devDependencies);
  assert.equal(manifest.dependencies, undefined);
  assert.match(await read('LICENSE'), /MIT License/u);
  for (const file of Object.values(manifest.scripts).map(command => /^node ([a-z-]+\/[a-z0-9./-]+)/.exec(command)?.[1]).filter(Boolean)) {
    await access(new URL(file, root));
  }
});

test('both landing pages reference real product screenshots and resolve local links', async () => {
  for (const path of ['README.md', 'README.zh-CN.md']) {
    const page = await read(path);
    assert.ok(page.includes('docs/images/card-profile.png'));
    assert.ok(page.includes('docs/images/card-capabilities.png'));
    assert.ok(page.includes('docs/images/card-history.png'));
    const links = page.matchAll(/(?:\]\(|(?:src|href)=")([^")\s]+)/gu);
    for (const [, target] of links) {
      if (/^(?:https?:|#|mailto:)/u.test(target)) continue;
      assert.ok(!target.startsWith('/') && !target.includes('..'), 'Use repository-relative links');
      await access(new URL(target.split('#')[0], root));
    }
  }
});
