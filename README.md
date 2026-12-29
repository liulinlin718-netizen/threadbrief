# ThreadBrief

[简体中文](README.zh-CN.md) · [Windows setup and recovery](docs/operations.md) · [How it works](docs/architecture.md) · [MIT](LICENSE)

**Give each Codex task its own working instructions.** Keep a role, project background and tool preferences in a compact card beside the conversation. Reuse a good setup in another thread without changing your global Codex settings.

A review thread can focus on regressions and use a review skill. An implementation thread can work on the same repository with a different brief. A new task starts with the host's defaults. Opening its card leaves the task configuration untouched.

<table>
  <tr><th>Role and background</th><th>Capability switches</th><th>Shared versions</th></tr>
  <tr>
    <td valign="top"><img src="docs/images/card-profile.png" width="300" alt="ThreadBrief role and project background with a copy button"></td>
    <td valign="top"><img src="docs/images/card-capabilities.png" width="300" alt="Skill switches, search, filters and reset controls"></td>
    <td valign="top"><img src="docs/images/card-history.png" width="300" alt="Three named versions with rename and delete actions"></td>
  </tr>
</table>

These are [captures of the running panel](app/scripts/capture-readme.cjs) with example data. The interface is in Simplified Chinese. The task card opens as a 42 px bar and expands up to 380 px wide.

<img src="docs/images/card-collapsed.png" width="340" alt="Collapsed task card with the default profile">

## Get started

Use **Node.js 22 or newer** and a writable local folder. Download the [source ZIP](https://github.com/liulinlin718-netizen/threadbrief/archive/refs/heads/codex/public-release.zip) and extract it, or clone the repository. No dependency installation is needed for normal use.

```sh
git clone https://github.com/liulinlin718-netizen/threadbrief.git
cd threadbrief
npm start
```

On Windows you can double-click **`Start-Panel.cmd`** instead. A fresh installation opens a local preset library. No thread ID or Codex login is required. If the browser does not open, use the private URL printed by the launcher.

1. In **人设**, enter a role and background. For example, try “Review only the changed code. Give a file and line for each finding.”
2. Press **保存** or Ctrl/Cmd+S. Use **复制协作说明** to copy the text into any conversation.
3. Open **共享版本**, use **···** to name the preset, then preview it in another card before confirming a restore.

## Choose how to use the card

| Goal | Entry point | What happens |
| --- | --- | --- |
| Create or reuse a preset | `npm start` | Opens the local library or the installation's original card. Saving persists locally. |
| Find an existing card | `npm run cards` or `Start-Cards.cmd` | Opens a searchable directory of registered tasks in this installation. |
| Open the calling task | `npm run here` in a Codex task shell | Prints a private card link using `CODEX_THREAD_ID`. It leaves the primary binding alone. |
| Apply preferences to turns | [Optional Windows adapter](docs/operations.md) | Reads the matching task on supported turns and requests a right-side browser panel when the host tool is available. |

For a project-local shortcut, run `node scripts/link-skill.mjs "PATH_TO_PROJECT"` from the ThreadBrief checkout. In that project, ask Codex to use `$threadbrief-card` to open the current card. The [skill](integrations/threadbrief-card/SKILL.md) verifies the calling thread. It only opens the panel. Remove the link with `node scripts/link-skill.mjs --remove "PATH_TO_PROJECT"`.

### Optional Windows desktop integration

Use Windows x64, Windows PowerShell 5.1, the .NET Framework C# compiler and a [verified Codex CLI build](app/native-adapter/verified-cli.json).

1. Run **`Setup-ThreadBrief.cmd`** to build and check the local adapter. It leaves an existing Codex session running.
2. When convenient, fully exit Codex. Launch **`Start-ThreadBrief.cmd`**, then open or resume a task. An unconfigured launcher opens the local panel.
3. Check **连接与更多操作**. **未接通** means the card is local only. A queued request to open a sidebar does not confirm that the page is visible. Use `npm run cards` if the panel did not appear.

The adapter is scoped to the launched process. Start Codex normally after exiting to return to the standard launch path. ThreadBrief is an independent project. The sidebar is a browser panel and depends on the host's available tools.

## What the switches control

- **Role and background** are task-local user preferences. Supported ordinary turns receive a stable context fragment. Supported internal child turns use a scoped prompt hook. Existing instructions and permissions still apply.
- **Skills** starts with Codex's normal selection. Blue requests automatic inclusion on later supported turns. Turning it off stops further automatic additions. Earlier messages and explicit skill calls remain.
- **MCP and plugins** control supported tool calls in that task. A plugin switch can pause its managed children while preserving their choices.
- **Apps** require verified tool ownership. Unmapped switches are disabled. No switch grants authentication or extra permission.

A saved preference, a host acknowledgement and a tool invocation are different events. The card reports them separately. Treat these controls as workflow preferences, never as a security boundary. [Coverage and limitations](docs/architecture.md) explains fallback behavior and cache implications.

## Versions and privacy

- A save updates only the current task. The shared library groups identical profiles in the same installation, host and account namespace. A restore creates a local revision when the content changes. Renaming and deletion affect the shared list. An active version cannot be deleted.
- Shared versions include the role, background and selected capabilities. Use separate installations for different users or trust boundaries. The default namespace is local and does not detect account changes.
- Local data and backups contain plaintext. Keep card URLs, private JSON and exported presets out of public issues. Deleting a version hides it from the library and retains immutable task history.
- **连接与更多操作** includes draft import, export and reset. A reset takes effect on save. Full backups and clean restores are covered in the [operations guide](docs/operations.md).

```sh
npm run doctor
npm run backup
npm stop
```

## Development

```sh
npm test
npm ci --ignore-scripts
npx playwright install chromium
npm run test:browser
```

See [contributing](CONTRIBUTING.md) for fixture testing, a local Codex contract test and packaging. See the [changelog](CHANGELOG.md), [security guidance](SECURITY.md) and [MIT license](LICENSE).
