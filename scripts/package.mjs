import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile, writeFile, mkdir, lstat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { version } from '../app/lib/version.mjs';
import { checkReleaseContent, checkReleasePath, checkReleaseMetadata, checkRequiredFiles } from './release-files.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const git = (...args) => execFileSync('git', args, {
  cwd: root, windowsHide: true, maxBuffer: 48 * 1024 * 1024,
  // Git writes local DOS timestamps into ZIP headers. Scope UTC to the child.
  env: { ...process.env, TZ: 'UTC0' },
});
const line = (...args) => git(...args).toString('utf8').trim();

function scan(ref) {
  const files = new Map();
  for (const entry of line('ls-tree', '-rz', ref).split('\0').filter(Boolean)) {
    const [mode, type, hash, file] = entry.split(/[ \t]/);
    if (type !== 'blob' || !file || entry !== mode + ' ' + type + ' ' + hash + '\t' + file) {
      throw new Error('Unexpected entry in Git tree');
    }
    checkReleasePath(file, mode);
    files.set(file, hash);
  }
  checkRequiredFiles(files);
  // One cat-file invocation keeps preflight fast on Windows.
  const hashes = [...files.values()];
  const blobs = execFileSync('git', ['cat-file', '--batch'], {
    cwd: root, input: hashes.join('\n') + '\n', windowsHide: true, maxBuffer: 48 * 1024 * 1024,
  });
  let offset = 0;
  for (const [file, hash] of files) {
    const end = blobs.indexOf(10, offset);
    const header = blobs.toString('ascii', offset, end);
    const size = Number(header.split(' ')[2]);
    if (!Number.isSafeInteger(size) || size < 0 || header !== hash + ' blob ' + size || end + size >= blobs.length) {
      throw new Error('Missing Git blob for ' + file);
    }
    const content = blobs.subarray(end + 1, end + 1 + size);
    checkReleaseContent(file, content);
    if (['app/package.json', 'package.json', 'package-lock.json'].includes(file)) {
      const manifest = JSON.parse(content.toString());
      checkReleaseMetadata(file, manifest, version);
    }
    offset = end + size + 2;
  }
  if (offset !== blobs.length) throw new Error('Incomplete Git blob scan');
  return files.size;
}

async function release() {
  const check = process.argv[2] === '--check-index';
  if (process.argv.length > (check ? 3 : 2)) throw new Error('Usage: node scripts/package.mjs [--check-index]');
  if (resolve(line('rev-parse', '--show-toplevel')) !== resolve(root)) throw new Error('Package from the project Git checkout.');
  if (!check && line('status', '--porcelain', '--untracked-files=normal')) {
    throw new Error('Commit the reviewed working tree before packaging, or use --check-index to scan staged files.');
  }
  const ref = check ? line('write-tree') : line('rev-parse', '--verify', 'HEAD');
  const files = scan(ref);
  if (check) return console.log(JSON.stringify({ checked: files, tree: ref }));
  const destination = join(root, 'dist');
  await mkdir(destination, { recursive: true });
  if (!(await lstat(destination)).isDirectory()) throw new Error('dist must be a local directory');
  const name = 'threadbrief-' + version;
  const zip = name + '.zip';
  // Honor explicit CRLF rules for Windows entry points and use LF elsewhere.
  const archive = git('-c', 'core.autocrlf=false', '-c', 'core.eol=lf',
    'archive', '--format=zip', '--prefix=' + name + '/', ref);
  const sha256 = createHash('sha256').update(archive).digest('hex');
  // Do not truncate an existing file reached through a symbolic/hard link.
  for (const [file, data] of [[zip, archive], [zip + '.sha256', Buffer.from(sha256 + '  ' + zip + '\n')]]) {
    const path = join(destination, file);
    try { await writeFile(path, data, { flag: 'wx' }); }
    catch (error) {
      if (error.code !== 'EEXIST') throw error;
      if (!(await lstat(path)).isFile() || !(await readFile(path)).equals(data)) {
        throw new Error('Different file already exists. Move it aside before packaging: dist/' + file);
      }
    }
  }
  console.log(JSON.stringify({ version, commit: ref, files, archive: 'dist/' + zip, sha256 }));
}

release().catch(error => { console.error('Packaging failed: ' + error.message); process.exitCode = 1; });
