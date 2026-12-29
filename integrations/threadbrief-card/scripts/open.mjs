import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { isThreadId } from '../../../app/lib/thread-bindings.mjs';
import { localPanel } from '../../../app/lib/runtime.mjs';

async function openCurrent() {
  const threadId = process.env.CODEX_THREAD_ID;
  if (!isThreadId(threadId)) throw new Error('No Codex task ID in this shell. Run npm run cards in the ThreadBrief installation.');
  const entry = fileURLToPath(new URL('../../../app/cli.mjs', import.meta.url));
  const { stdout } = await promisify(execFile)(process.execPath, [entry, 'here', '--json'], { windowsHide: true, timeout: 30000 });
  const result = JSON.parse(stdout);
  if (!localPanel(result)) throw new Error('Invalid local card URL');
  const response = await fetch(result.url + '/api/identity', { redirect: 'error', signal: AbortSignal.timeout(3000) });
  if (!response.ok || (await response.json()).id !== threadId) throw new Error('Card identity did not match this task.');
  console.log(JSON.stringify({ url: result.url }));
}
openCurrent().catch(error => {
  console.error('ThreadBrief: ' + (error.cmd ? 'Cannot launch this card. Run npm run doctor from the installation.' : error.message));
  process.exitCode = 1;
});
