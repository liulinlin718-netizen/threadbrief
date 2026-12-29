# ThreadBrief panel

[English](../README.md) · [简体中文](../README.zh-CN.md) · [Operations / 使用与恢复](../docs/operations.md)

Run `npm start` in this folder to open the local panel. For backups, packaging and the optional desktop setup start in the [repository root](../README.md).

| Entry | Responsibility |
| --- | --- |
| [cli.mjs](cli.mjs) | Start, reuse, diagnose or shut down this installation |
| [server.mjs](server.mjs) and [panel service](lib/panel-service.mjs) | Loopback HTTP and scoped card API |
| [public](public) | Production card and directory, no frontend build |
| [store](lib/store.mjs) and [shared history](lib/shared-history.mjs) | Per-task revisions, shared index and conflict checks |
| [native adapter](native-adapter) | Optional Windows transport, live catalog and scoped hooks |
| [contract test](scripts/verify-codex.mjs) | Verified CLI with a disposable local Responses fixture |

从这个目录运行 `npm start` 可打开本地面板。备份、打包和 Windows 配置命令请从项目根目录运行。不要将 `current-thread.json`、`data/`、`.runtime/`、编译产物或运行日志提交到仓库。
