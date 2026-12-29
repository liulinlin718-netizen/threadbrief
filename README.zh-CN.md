# ThreadBrief

[English](README.md) · [安装与恢复](docs/operations.md) · [工作原理](docs/architecture.md) · [MIT 许可](LICENSE)

**给每条 Codex 线程留一张独立的协作卡片。** 把人设、项目背景和能力选择放在对话旁边。下次回到这条任务时可以继续使用，也能把好用的配置带到其他任务，无需修改 Codex 全局设置。

例如，同一个仓库里，一条线程负责写代码，另一条线程只审查回归风险。你可以只在审查线程里开启代码审阅技能。新任务仍沿用 Codex 默认行为，单纯打开卡片不会写入任务配置。

<table>
  <tr><th>人设与背景</th><th>能力开关</th><th>共享版本</th></tr>
  <tr>
    <td valign="top"><img src="docs/images/card-profile.png" width="300" alt="人设、项目背景和复制协作说明按钮"></td>
    <td valign="top"><img src="docs/images/card-capabilities.png" width="300" alt="技能开关、搜索、筛选和恢复默认"></td>
    <td valign="top"><img src="docs/images/card-history.png" width="300" alt="共享版本的重命名与删除操作"></td>
  </tr>
</table>

上图由[实际运行的卡片界面](app/scripts/capture-readme.cjs)截取，使用公开示例数据。任务卡片默认折叠为 42 像素高，展开后最宽 380 像素。

<img src="docs/images/card-collapsed.png" width="340" alt="沿用默认配置的折叠卡片">

## 第一次使用

准备 **Node.js 22 或更高版本**，将[源码 ZIP](https://github.com/liulinlin718-netizen/threadbrief/archive/refs/heads/codex/public-release.zip) 解压到可写的本地目录。Windows 用户双击 **`Start-Panel.cmd`** 即可。也可以使用命令行启动。

```sh
git clone https://github.com/liulinlin718-netizen/threadbrief.git
cd threadbrief
npm start
```

日常使用无需安装依赖。首次启动会打开本地预设库，无需查找线程 ID 或登录 Codex。浏览器没有自动打开时，使用命令行显示的私有地址。

1. 在 **人设** 中写下协作偏好，例如“只审查本次改动，按严重程度排序，每个问题附文件名和行号”。在 **背景** 中补充项目目标和限制。
2. 点 **保存**，或按 Ctrl/Cmd+S。独立使用时，点 **复制协作说明** 即可将文字粘贴到任意对话。
3. 打开 **共享版本**，点 **···** 为配置命名。进入另一张卡片后，先预览差异，再确认恢复。

## 在 Codex 中使用

| 需要做什么 | 使用入口 | 生效范围 |
| --- | --- | --- |
| 编辑或复用预设 | `npm start` 或 `Start-Panel.cmd` | 打开预设库或安装时绑定的卡片，配置保存在本机 |
| 找回已打开的任务 | `npm run cards` 或 `Start-Cards.cmd` | 按任务名或 ID 搜索当前安装中已登记的卡片 |
| 给当前对话打开卡片 | 在 Codex 任务终端运行 `npm run here` | 根据 `CODEX_THREAD_ID` 输出当前线程的私有链接，保留原来的主卡片 |
| 让配置参与后续轮次 | [可选 Windows 桌面接入](docs/operations.md) | 从匹配的任务读取配置，宿主支持时请求在右侧打开该线程的卡片 |

**想直接在对话里叫出卡片**，可以在 ThreadBrief 源码目录运行 `node scripts/link-skill.mjs "你的项目路径"`，只为指定项目关联[打开卡片的技能](integrations/threadbrief-card/SKILL.md)。在该项目中请 Codex “用 `$threadbrief-card` 打开当前任务卡片”。技能会核对当前线程身份，功能限于打开面板。移除链接用 `node scripts/link-skill.mjs --remove "你的项目路径"`。

### 可选 Windows 桌面接入

适用于 Windows x64，需要 Windows PowerShell 5.1、.NET Framework C# 编译器和[已验证的 Codex CLI 构建](app/native-adapter/verified-cli.json)。

1. 双击 **`Setup-ThreadBrief.cmd`**，构建并检查本地桥接程序。已有 Codex 会话会继续运行。
2. 在合适的时候完全退出 Codex。双击 **`Start-ThreadBrief.cmd`**，再打开或恢复一条任务。尚未配置桥接时，这个入口会打开本地面板。
3. 展开 **连接与更多操作** 查看状态。显示 **未接通** 时，配置仅保存在本机。宿主返回“已排队”后，还需要等页面加载。若侧栏没有出现，可用 `Start-Cards.cmd` 找回卡片。

桥接只用于这个入口新启动的进程。退出后从原来的 Codex 图标启动，即可恢复常规用法。ThreadBrief 是独立开源项目，使用 Codex 右侧浏览器面板，自动打开依赖宿主提供的工具。

## 开关如何生效

- **人设与背景** 按用户偏好传入当前任务。普通轮次使用稳定的上下文片段，受支持的内部子任务使用按任务核对身份的提示钩子。已有高优先级指令和权限仍然有效。
- **Skills** 默认由 Codex 按需使用。蓝色开关表示后续受支持轮次自动加入。关闭后停止自动追加，保留已有历史和用户的明确调用。
- **MCP 和插件** 控制当前任务中已接入的工具调用。关闭父插件会暂停其受管子项，重新打开时保留原先选择。
- **应用** 需要宿主提供可核对的工具映射，缺少映射时开关不可用。开启开关不会增加权限或代替登录。

卡片分别显示已保存的选择、宿主接收情况和执行校验状态。开关用于工作流管理，不能用作安全隔离。有关工具覆盖范围和缓存的说明见[工作原理](docs/architecture.md)。

## 版本与隐私

- 每次保存只更新当前任务。同一安装目录、主机和账户标识下的任务共享版本库，内容相同的预设会合并。恢复时若内容变化，会在目标任务追加一次修订。重命名和删除对共享列表生效，仍被任务使用的版本受保护。
- 共享版本包含人设、背景和能力选择。默认账户标识是本地约定，不会自动识别登录账号切换。不同用户或需要隔离的项目请使用独立安装目录。
- 配置和备份以明文保存在本机。请妥善保存卡片地址、私有 JSON 和导出预设。删除版本会从列表移除该项，已有任务的修订记录仍保留。
- **连接与更多操作** 支持导入草稿、导出预设和恢复默认。恢复默认需保存后生效。整库迁移和恢复步骤见[操作指南](docs/operations.md)。

```sh
npm run doctor
npm run backup
npm stop
```

## 参与开发

```sh
npm test
npm ci --ignore-scripts
npx playwright install chromium
npm run test:browser
```

[贡献指南](CONTRIBUTING.md)提供隔离测试、真实 Codex CLI 验证和打包方法。另见[版本记录](CHANGELOG.md)、[安全说明](SECURITY.md)及 [MIT 许可证](LICENSE)。
