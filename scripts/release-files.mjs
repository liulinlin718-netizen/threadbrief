// Only reviewable source and public examples belong in a release. Verify
// Git blobs, so ignored runtime files cannot accidentally become inputs.
const roots = new Set([
  '.gitattributes', '.gitignore', 'README.md', 'README.zh-CN.md', 'LICENSE', 'CHANGELOG.md',
  'CONTRIBUTING.md', 'SECURITY.md', 'package.json', 'package-lock.json',
  'Start-Cards.cmd', 'Start-Panel.cmd', 'Start-ThreadBrief.cmd', 'Setup-ThreadBrief.cmd',
  'app/README.md', 'app/package.json', 'app/current-thread.example.json',
  'app/Configure-ThreadBrief.ps1', 'app/Start-Panel.ps1', 'app/Start-ThreadBrief-Codex.ps1',
  'app/server.mjs', 'app/cli.mjs', 'app/native-adapter/Build-Bridge.ps1',
  'app/native-adapter/CliBridge.cs', 'app/native-adapter/verified-cli.json',
  'app/scripts/capture-readme.cjs', 'app/scripts/verify-codex.mjs', 'app/tests/verify-browser.cjs',
  'scripts/package.mjs', 'scripts/release-files.mjs', 'scripts/link-skill.mjs', 'scripts/benchmark.mjs', 'scripts/backup.mjs',
  'integrations/threadbrief-card/SKILL.md', 'integrations/threadbrief-card/agents/openai.yaml',
  'integrations/threadbrief-card/scripts/open.mjs', 'docs/architecture.md', 'docs/operations.md',
  '.github/workflows/ci.yml', '.github/PULL_REQUEST_TEMPLATE.md', '.github/ISSUE_TEMPLATE/bug.yml',
]);
const category = [
  /^app\/lib\/[a-z0-9-]+\.mjs$/,
  /^app\/native-adapter\/[a-z0-9-]+(?:\.test)?\.mjs$/,
  /^app\/tests\/[a-z0-9-]+\.test\.mjs$/,
  /^app\/public\/[a-z0-9-]+\.(?:css|js|html)$/,
  /^docs\/images\/card-(?:profile|capabilities|history|collapsed)\.png$/,
];

export function checkReleasePath(file, mode) {
  if (!['100644', '100755'].includes(mode)
    || (!roots.has(file) && !category.some(pattern => pattern.test(file)))
    || /(?:^|[-.\/])(?:probe|capture|diagnostic|private|secret|backup)(?:[.-]|$)/i.test(file)
      && !['app/lib/diagnostic-json.mjs', 'app/tests/diagnostic-json.test.mjs',
        'app/scripts/capture-readme.cjs', 'app/native-adapter/native-mount-probe.mjs',
        'scripts/backup.mjs', 'app/tests/backup.test.mjs'].includes(file)) {
    throw new Error('Review unrecognized release path or mode: ' + file);
  }
}

export function checkReleaseContent(file, bytes) {
  if (bytes.length > 2_000_000) throw new Error('Oversize source file: ' + file);
  if (file.endsWith('.png')) {
    if (bytes.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') throw new Error('Invalid screenshot: ' + file);
    return;
  }
  const source = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  const privateContent = [
    /https?:\/\/127\.0\.0\.1:\d+\/(?:panel|cards)\/[a-zA-Z0-9_-]{32}/,
    /(?:github_pat_|gh[pousr]_|sk-(?:proj-)?)[A-Za-z0-9_-]{28,}/,
    /-----BEGIN (?:[A-Z]+ )?PRIVATE KEY-----/,
    /(?:^|[\s"'])Bearer +[A-Za-z0-9._-]{32,}/i,
  ];
  if (source.includes('\0') || privateContent.some(pattern => pattern.test(source))) {
    throw new Error('Check for sensitive or unexpected content in ' + file);
  }
  if (/\.(?:ps1|cmd)$/.test(file) && /[^\x00-\x7F]/.test(source)) {
    throw new Error('Keep Windows launchers readable on every system code page: ' + file);
  }
}

export function checkReleaseMetadata(file, manifest, version) {
  // npm lockfile v3 puts license and engine metadata under the root package.
  const root = file === 'package-lock.json' ? manifest.packages?.[''] : manifest;
  if (manifest.version !== version || root?.version !== version || root.license !== 'MIT' || root.engines?.node !== '>=22') {
    throw new Error('Release metadata mismatch in ' + file);
  }
}

export function checkRequiredFiles(paths) {
  for (const file of ['LICENSE', 'package.json', 'package-lock.json', 'app/cli.mjs', 'app/server.mjs',
    'README.md', 'README.zh-CN.md', 'Start-Panel.cmd', 'Start-ThreadBrief.cmd', 'Start-Cards.cmd', 'Setup-ThreadBrief.cmd',
    'app/public/index.html', 'app/lib/launcher.mjs', 'app/native-adapter/verified-cli.json', 'scripts/link-skill.mjs',
    'integrations/threadbrief-card/SKILL.md', 'integrations/threadbrief-card/scripts/open.mjs', 'docs/images/card-profile.png']) {
    if (!paths.has(file)) throw new Error('Missing release file: ' + file);
  }
}
