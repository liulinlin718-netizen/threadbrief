import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPanelService } from './lib/panel-service.mjs';
import { durableWrite } from './lib/storage-io.mjs';
import { ensureBinding, parsePort, readJSON, runtimePaths, secret, selectRegistry, validateBinding } from './lib/runtime.mjs';
import { version } from './lib/version.mjs';

const root = path.dirname(fileURLToPath(import.meta.url));
const paths = runtimePaths(root);
const args = process.argv.slice(2);
const flag = name => { const index = args.indexOf(name); return index < 0 ? undefined : args[index + 1]; };
const binding = flag('--binding')
  ? validateBinding(await readJSON(path.resolve(flag('--binding')))) : await ensureBinding(paths.bindingFile);
await mkdir(paths.runtime, { recursive: true, mode: 0o700 });

// Tokens are recovered only from the authenticated registry. Never trust a
// URL in a stale metadata file when creating a new listener.
const registryDirectory = flag('--registry') ? path.resolve(flag('--registry')) : await selectRegistry(paths.registryDirectory, binding);
const nativeEvidenceDirectory = flag('--native-evidence') ? path.resolve(flag('--native-evidence')) : undefined;
const bridgeDirectory = flag('--bridge-directory') ? path.resolve(flag('--bridge-directory')) : undefined;
if (Boolean(nativeEvidenceDirectory) !== Boolean(bridgeDirectory)) throw new TypeError('--native-evidence and --bridge-directory must be provided together');
const managementSecret = secret();
const options = {
  binding, dataDirectory: path.join(root, 'data'), evidenceDirectory: paths.runtime, registryDirectory, managementSecret,
  nativeEvidenceDirectory, bridgeDirectory, port: parsePort(flag('--port')),
};
let service;
try {
  service = await createPanelService(options).catch(error => {
    if (error.code !== 'EADDRINUSE' || !args.includes('--fallback-port')) throw error;
    return createPanelService({ ...options, port: 0 });
  });
  const metadata = {
    version, pid: process.pid, url: service.url, secret: managementSecret, registryDirectory,
    ...(nativeEvidenceDirectory && { nativeEvidenceDirectory, bridgeDirectory }), kind: binding.kind || 'thread',
    threadId: binding.threadId, hostId: binding.hostId, accountScope: binding.accountScope, startedAt: new Date().toISOString(),
  };
  await durableWrite(paths.metadataFile, metadata);
  if (process.send) {
    process.send({ ready: true });
    process.disconnect();
  } else console.log(JSON.stringify({ service: 'ThreadBrief', url: service.url, threadId: binding.threadId }));
  for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => service.close());
} catch (error) {
  if (service) await service.close();
  if (!process.send) throw error;
  process.send({ error: error.message, code: error.code });
  process.disconnect();
  process.exitCode = 1;
}
