import { lstat, mkdir, realpath, symlink, unlink } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

async function linkSkill() {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { remove: { type: 'boolean' } } });
  if (positionals.length !== 1 || !positionals[0].trim()) throw new Error('Usage: node scripts/link-skill.mjs [--remove] PROJECT_DIRECTORY');
  const project = await realpath(resolve(positionals[0]));
  if (!(await lstat(project)).isDirectory()) throw new Error('Expected an existing project directory.');
  const source = await realpath(fileURLToPath(new URL('../integrations/threadbrief-card', import.meta.url)));
  let folder = project;
  for (const name of ['.agents', 'skills']) {
    folder = join(folder, name);
    if (!values.remove) await mkdir(folder).catch(error => { if (error.code !== 'EEXIST') throw error; });
    const stat = await lstat(folder);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('Skill folder must be a real directory inside the project.');
  }
  const target = join(folder, 'threadbrief-card');
  const existing = await lstat(target).catch(error => { if (error.code !== 'ENOENT') throw error; });
  if (existing && (!existing.isSymbolicLink() || await realpath(target) !== source)) throw new Error('An unrelated skill already exists. Nothing was changed.');
  if (values.remove) {
    if (existing) await unlink(target);
    console.log('Project link removed. Original skill and card data retained.');
  } else {
    if (!existing) await symlink(source, target, process.platform === 'win32' ? 'junction' : 'dir');
    console.log('ThreadBrief card skill linked in ' + project);
  }
}
linkSkill().catch(error => { console.error(error.message); process.exitCode = 1; });
