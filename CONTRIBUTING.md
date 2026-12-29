# Contributing to ThreadBrief

Start with the [architecture](docs/architecture.md) and [operations guide](docs/operations.md). Keep changes focused on one user-visible outcome and describe what happens to an existing installation. Questions and pull requests in English or Chinese are welcome.

## Local checks

Use Node.js 22 or newer. Run commands at the repository root. The local service and Node test suite use platform modules. Playwright is a development dependency for browser tests and screenshots.

```sh
npm test
npm ci --ignore-scripts
npx playwright install chromium
npm run test:browser
npm run screenshots
npm run bench
```

- The Node suite uses temporary directories. Windows-only tests skip elsewhere. The local installation preflight and compiled transport tests require their corresponding Windows files.
- The browser suite starts a new local server and uses disposable data. Set `CHROMIUM_PATH` to test a specific Chromium executable. The report is in `app/output/browser-check/`.
- Screenshots come from the production panel with synthetic data. Review `app/output/playwright/readme/` before copying the four PNG files to `docs/images/`. Never capture a real card for a public fixture.
- The benchmark creates 20 tasks with 50 revisions each, measures cold and warm paths, and removes its fixture. Compare multiple runs on the same machine. It measures local latency and payload sizes.

## Optional Codex contract

After [Windows setup](docs/operations.md), run the following from a test checkout.

```sh
npm run test:codex
npm run test:codex -- --shim
```

`node app/scripts/verify-codex.mjs --cli PATH` also works with an allowlisted CLI. This test creates a separate home, runs an actual app-server with a local Responses fixture and exercises two tasks. It checks retained context, skill changes, task isolation, shared restore, reset and stable tool schemas. The usage counter comes from the fixture. Signed-in apps and desktop tab visibility require separate observation.

Treat a new CLI as a compatibility change. Verify its origin and digest independently. A maintainer can exercise a candidate in isolation with `--cli PATH --sha256 DIGEST`. This leaves the launcher's compatibility list unchanged. Before editing [verified-cli.json](app/native-adapter/verified-cli.json), review protocol schemas, exercise the native transport and child hooks, and confirm the setup and rollback paths on the target platform.

## Review checklist

1. Reproduce the change with synthetic data. Include a second, unrelated task in isolation tests.
2. Verify the unedited turn, an edited turn and a reset. Check cancellation, reconnects and delayed responses when changing the relay.
3. Preserve previous task records, version names and deletion markers. Test legacy migration if a schema changes.
4. Keep global Codex settings, existing user hooks, permissions and unrelated projects intact.
5. Use ASCII sources for Windows PowerShell 5.1 and batch launchers. Write machine JSON in UTF-8. Check non-ASCII paths and spaces.
6. Update both project guides when usage changes. Omit personal paths, real thread IDs, private URLs, local configuration, credentials and logs from commits.

## Packaging

Keep root and app manifests, the lockfile, [runtime version](app/lib/version.mjs) and changelog in sync. Review the complete staged diff. `node scripts/package.mjs --check-index` scans the staged tree. Review new public file types before extending [the release file policy](scripts/release-files.mjs).

After committing a clean Git checkout, `npm run package` produces a ZIP and SHA-256 file in `dist/` from the committed tree. Extract the archive to a separate folder and test startup, backup, restore and shutdown without installing dependencies. Keep the previous version and a separate private backup until the upgrade is verified.

The packager uses UTC for ZIP timestamps and LF for text unless `.gitattributes` specifies otherwise. Windows launchers keep CRLF. CI repeats the build with different timezone and Git settings. A different existing file causes the build to stop. Keep each ZIP with its own checksum, since GitHub's automatic source download uses a different archive layout.

## 中文贡献说明

在项目根目录运行上述检查。Node 测试使用临时数据，浏览器测试和截图需要 Playwright。Windows 桥接和宿主测试请使用独立安装副本。每次涉及任务隔离的改动都要包含未修改的对照线程，并确认不写全局配置。界面变化需更新双语说明和示例截图。提交前检查暂存区，排除私有数据、地址、日志和本机产物。
