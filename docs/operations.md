# Operations / 使用与恢复

[English overview](../README.md) · [中文介绍](../README.zh-CN.md) · [Architecture](architecture.md)

## 本地使用

在解压后的项目根目录运行命令。需要 Node.js 22 或更高版本、支持硬链接和原子重命名的本地可写文件系统。请将安装目录放在网盘同步范围之外。

| 入口 | 用途 |
| --- | --- |
| `Start-Panel.cmd` 或 `npm start` | 打开安装时绑定的主卡片。全新安装默认打开本地预设库 |
| `Start-Cards.cmd` 或 `npm run cards` | 打开任务目录，查找已登记的卡片 |
| `npm run here` | 在 Codex 任务终端输出该线程的链接，不切换主卡片 |
| `npm run doctor` | 查看版本、绑定、面板和桥接文件状态，输出中不包含面板链接 |
| `npm stop` | 只停止本安装目录启动并核验过的本地面板，不退出 Codex |

如果终端限制执行 `npm.ps1`，Windows 下可使用 `npm.cmd` 或直接运行 `node app/cli.mjs start`。首次运行可选用 `node app/cli.mjs init --host local --account work` 设置本地标识。这个命令拒绝改写已有绑定。请为不同账号使用不同目录。

## Windows 接入

1. 在已安装 Codex 桌面端的 Windows x64 电脑上双击 `Setup-ThreadBrief.cmd`。它在本地检查 Node、Codex、编译器和 CLI 摘要，并生成桥接程序。也可以运行以下两个命令。

```powershell
powershell.exe -NoProfile -File .\app\Configure-ThreadBrief.ps1
powershell.exe -NoProfile -File .\app\Start-ThreadBrief-Codex.ps1 -ValidateOnly
```

2. 看到 `validation` 为 `passed` 代表文件检查通过。若 `launchAllowed` 为 `false`，先查看原因。已有 Codex 在运行时，等当前工作结束再完全退出。
3. 双击 `Start-ThreadBrief.cmd`。打开或恢复一条任务。展开卡片的“连接与更多操作”，查看人设、工具和挂载状态。没有看到卡片时，打开 `Start-Cards.cmd` 或用项目技能 `$threadbrief-card`。
4. 在一条可丢弃的任务上保存简短人设，发送下一轮消息。确认卡片显示“宿主已接受”或相应的接收状态，再打开另一张卡片确认未继承设置。新卡片默认折叠。排队回执和本地保存都不能证明模型采纳了偏好。
5. 不使用桥接时，完全退出后按原方式打开 Codex。移动目录或 Codex 升级后，重新运行配置入口。遇到未知 CLI 时保留独立面板，等待验证兼容性。

启动器仅向新进程传递 `CODEX_CLI_PATH`。它不接管正在运行的桌面端。完整的项目技能链接和移除命令见[中文介绍](../README.zh-CN.md)。

当多个子任务一起启动时，Windows 创建钩子进程可能带来额外等待。ThreadBrief 的同步钩子最多等待 12 秒，完成后立即返回。若卡片报告钩子失败，请先核对宿主状态。工具开关无法替代 Codex 的权限和沙箱设置。只需要本地管理预设时，可使用 `Start-Panel.cmd` 避免加载钩子。

## 备份、升级与恢复

**升级前** 先结束使用桥接的会话，停止面板。下列命令每行分别执行。备份是明文私有文件，应另存到安全目录。已存在的备份不会被覆盖。

```sh
npm stop
npm run backup
```

命令会输出 `app/.runtime/backups/` 中的文件路径。也可以用 `npm run backup -- "../cards.private.json"` 指定新文件。单次备份上限为 128 MiB。命令只保留当前主机和本地账号下的绑定、任务记录、版本信息以及恢复上下文所需的最新接收回执。不会带走面板访问密钥、运行日志、Codex 登录信息或机器路径配置。预设本身、任务标题以及手工填入的敏感文字仍属于私有数据。

在**尚未启动或配置**的新版本目录运行以下命令，文件路径替换成实际备份路径。保留原目录，直到确认新目录完整。

```sh
npm run restore -- "../cards.private.json"
npm run cards
```

恢复会校验文件、任务修订链和版本引用，并生成新的私有链接。如果需要桌面接入，请在恢复后运行 `Setup-ThreadBrief.cmd`。从 0.3.x 迁移时，旧版没有备份命令，请先完整复制原安装目录，在副本中更新受版本控制的文件，保留 `app/data/`、`app/current-thread.json`、`app/.runtime/thread-bindings/` 和 `app/native-adapter/.runtime/receipts/`。首次打开共享版本时会创建新版索引。回退时使用旧目录和对应的原始数据，避免让新旧版本同时写入一个目录。

## Local commands

Run commands at the repository root. Use a writable local filesystem with atomic rename and hard links. Keep the installation outside synchronized or shared folders. On Windows use `npm.cmd` if PowerShell blocks the npm script.

```sh
node app/cli.mjs start --no-open
node app/cli.mjs cards --no-open
node app/cli.mjs here --json
node app/cli.mjs doctor --json
node app/cli.mjs stop
```

`here` requires a task shell with a valid `CODEX_THREAD_ID`. Use `node app/cli.mjs start --thread UUID` with a known real task UUID to open a different card. This does not change the primary binding. If port 6300 is busy, the default launcher selects a free loopback port. `--port 0` requests an available port on startup. Treat machine-readable output containing URLs as private.

A fresh installation can be named with `node app/cli.mjs init --host local --account work` before first launch. Existing bindings are protected. The account name is a local namespace. Use separate folders across accounts.

## Windows setup and troubleshooting

Synchronous hooks add process startup time, particularly with many concurrent Windows tasks. Each ThreadBrief hook returns when it finishes, with a 12-second timeout. If a hook fails, check the card's connection details before relying on its preferences. Use Codex permissions and sandbox settings for access control. Standalone mode runs without these hooks.

Run `Setup-ThreadBrief.cmd` or the two PowerShell commands above. Setup validates the installed desktop application, CLI allowlist and local bridge. `validation=passed` checks files. `launchAllowed=false` can simply mean that Codex is open. Finish your work, exit Codex completely, then use `Start-ThreadBrief.cmd`. Use the normal Codex icon after exiting to return to the ordinary launch path.

| Symptom | Action |
| --- | --- |
| Empty tool catalog or **未接通** | Check the card's connection details. The standalone library works offline. Verify the optional adapter before expecting live tools. |
| Card missing | Run `npm run cards`. If a task is absent, use `npm run here` in that task or resume it through the adapter. The sidebar requires the host's opening tool. |
| Unverified CLI or moved folder | Run setup again. Use standalone mode if the installed CLI has no matching verified digest. Keep the allowlist intact. |
| Old link after restart | Reopen from the directory. An imported backup has new secrets. A different port also changes the URL. |
| Conflicting draft | Export the draft first. Load the latest version, review differences, then import or reapply the intended changes. |
| Skill unavailable | Refresh the host catalog and remove outdated overrides in the card. Native permissions still apply. |
| History unavailable | Keep the original folder. Check disk access and restore a verified backup into a separate clean copy. Editing an intact task can continue independently of the shared list. |

## Backup and recovery

Finish active adapter work, stop the panel, and run `npm run backup`. Copy the printed private file to safe storage. Use `npm run backup -- "../cards.private.json"` to select a new destination. The 128 MiB backup contains plaintext task titles, preferences, records, shared metadata and the latest receipt per task in the active namespace. It omits access keys, machine-specific adapter configuration and runtime logs.

In a fresh checkout **before first launch or setup**, run `npm run restore -- "../cards.private.json"`. The tool validates the checksums, revision chains and history pointers. It refuses an initialized destination. URLs change after restore. Verify the directory via `npm run cards` and rerun Windows setup if desired.

For a 0.3.x upgrade, preserve the entire original folder first. Update the tracked files in a copy. Keep `app/current-thread.json`, `app/data/`, `app/.runtime/thread-bindings/` and `app/native-adapter/.runtime/receipts/`. The shared index imports legacy history on first access. Roll back by opening the original folder with its matching data. Never run two versions against the same writable store.
