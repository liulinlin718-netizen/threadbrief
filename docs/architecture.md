# How ThreadBrief works

[English overview](../README.md) · [中文介绍](../README.zh-CN.md) · [Operations / 安装与恢复](operations.md)

## Task identity

A card is keyed by **host ID, local account namespace and thread UUID**. The local launcher creates a random UUID for a standalone library. The optional adapter obtains task IDs from the app-server lifecycle. The project skill uses the calling shell's task ID and checks the card identity before opening the URL. No component selects a task by inspecting the user's most recent message.

```mermaid
flowchart LR
  A[Codex desktop] <-->|stdio| B[Optional Windows adapter]
  B <-->|JSONL| C[Codex app-server]
  B -->|registered task| D[Local card directory]
  B -->|observations| E[Local panel service]
  F[Browser card] <-->|loopback| E
  E --> D
  E <-->|edit or preview| G[Task revisions and shared index]
  B -->|read selected task| G
```

The panel uses a random URL per card, authenticated local registration records and a separate directory URL. Only trusted local code registers tasks. The browser cannot select a new task by posting an ID. A card can preview shared versions from its namespace. Keep the URLs private, particularly the directory link.

## What changes on a turn

1. The optional Windows launcher resolves the local adapter and verified CLI. It sets an executable override only for the new process. Other CLI transports pass through without the stdio message transformation.
2. The adapter observes task starts, resumes, forks and supported child events. It registers a card, then requests the host's right browser panel only if the matching native tool is present and the task allows it. A delayed tool can be retried on a later catalog refresh. Successful requests are deduplicated per active task and adapter process.
3. An unchanged, default card adds no user-preference fragment or skill to the turn. A configured ordinary task adds a stable user preference in `additionalContext`. The adapter preserves accepted client fragments within the connection. Explicit replacement or clearing by the client takes precedence. A source collision stops the affected request.
4. When the user clears an accepted profile, the bridge sends a reset on the next supported turn. It does not erase history or reverse previous tool actions. A failed receipt write is retried before preparing the next turn for the same task.
5. An internal child prompt can bypass the ordinary `turn/start` path. The child hook correlates the event to a task and turn receipt before reading the matching child card. Required skill text is read from a fresh, same-task catalog and framed as user data. Child skill inclusion is bounded to 16 skills, 128 KiB per file and 512 KiB in total. A child profile does not change its parent's stored preferences.

A default card preserves ordinary turn input. The optional adapter itself still registers session hooks when supported, observes lifecycle messages, performs local I/O and reads host catalogs. Use standalone mode for a workflow with no adapter in the host process.

## Capability catalog and controls

| Category | Source | Meaning of an override |
| --- | --- | --- |
| Skills | `skills/list` for the task working directory | Add a supported native skill to subsequent ordinary turns or include selected text on scoped internal child prompts. Off stops automatic inclusion. |
| MCP | `mcpServerStatus/list` for the task | Check supported calls against task preferences before dispatch. |
| Plugins | `plugin/installed` for the task working directory | Pause managed skill and MCP children while retaining their individual choices. |
| Apps | `app/installed` plus verified `codex_apps` tool metadata | Permit a per-app switch only when the host identifies the tool owner. |

The adapter performs catalog reads in the background. The heartbeat checks active tasks. When an MCP server finishes starting, the adapter groups notifications for the same task over 350 ms and schedules at most one extra refresh every two seconds. If the desktop tool appeared late, the card can open without another message. Closing a task cancels its pending refresh.

A failed category can keep previous same-task entries marked as unknown. A successful empty result clears the category. A stale skill is never read as a fresh file. Catalog snapshots support up to 512 items. An oversized result marks the affected categories incomplete.

The adapter adds its own verified hooks only where compatible with host settings. Existing conflicting definitions or disabled hook state can limit coverage. Supported paths can use a process-local MCP gateway or task resume settings when the hook path is unavailable. Direct host actions, alternate transports, built-in tools, manual calls to skills and unsupported plugin entry points can remain outside these controls. A missing or ambiguous mapping may prevent a call in the edited task. Use the host's own permission and sandbox controls for security.

## Cache and evidence

Catalog responses, UI state and local revision labels stay out of the preference text. New fragments omit account and thread identifiers. A switch-only edit keeps an unchanged profile stable. The adapter avoids rewriting tool definitions for per-call checks. Stabilizing the input helps preserve reusable prefixes. Provider policy, skill content, client context, tool sets, model changes and compaction can affect cache reuse.

The card reports numerical token usage only when the host supplies it. A queued mount acknowledges scheduling, a page receipt confirms loading, and an accepted turn confirms app-server acceptance. None guarantees a model's behavior or a specific cache hit rate.

## Local storage

Task edits use expected revision checks and immutable, checksummed records. An unchanged save creates no revision. Read paths check the revision sequence and latest link. Full audits and edits verify the chain. The child path reads a small history summary for reset and stopped-skill behavior. Older records remain readable.

The shared index retains version numbers, labels and references to the source records. An old history file remains intact after migration. Writers mark a task before appending a revision. Index recovery can replay these markers after a crash. Shared metadata has its own conflict counter. History refresh compares the exact stored bytes before reusing a previously validated list. Previews load one profile on demand. An active version is protected across tasks.

The data store assumes coherent local disk semantics, including hard links and atomic rename. Access control comes from the operating system and trusted local processes. Checksum validation detects inconsistent records and does not encrypt them.

## 中文要点

- **线程隔离** 使用主机、本地账户标识和线程 UUID。默认卡片不向普通对话追加人设或技能。可选桥接仍会注册受支持的会话钩子、读取目录和写入本地状态。只需要预设时可单独使用面板。
- **自动挂载** 依赖宿主提供对应工具。已排队、页面已加载、配置已接收和工具校验已运行分别对应不同证据。未打开侧栏时可以通过任务目录或项目技能重新打开。
- **子任务** 按当前子任务与轮次核对回执。内部子任务可以走提示钩子，普通任务使用上下文片段。清空配置后保留对话历史。关闭技能只停止自动追加。
- **目录与控制** 后台按类别读取当前宿主。失败时标记状态未知，成功返回空列表时清除该类。身份不明的应用无法单独开关。宿主权限、工具实现和钩子兼容性决定实际范围，卡片不能替代安全策略。
- **缓存** 人设片段保持稳定，目录和版本号留在本地。卡片只显示宿主提供的用量，无法保证命中率。模型、工具集、压缩及实际输入变化都会影响复用。
- **历史** 每个任务独立保存，不同任务可在同一账户标识下预览共享版本。重命名和删除修改共享列表，恢复只写入发起任务。配置以明文保存在本机，迁移方法见[操作指南](operations.md)。
