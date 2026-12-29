# Security and privacy

ThreadBrief runs on a trusted local machine. Use the latest reviewed source and keep the installation writable only by users you trust. Do not expose its loopback listener through a public proxy, tunnel or shared workspace.

## Reporting a problem

Use **Security → Report a vulnerability** on GitHub when private reporting is available. If the option is absent, open an issue requesting a private contact channel. Keep reproduction details, access links and real data out of public issues. Include the affected version, platform and a sanitized description of impact in your private report.

## Data boundaries

- Card URLs and the directory URL grant access. Keep them private. Anyone with a valid card link can view its configuration and the shared version library for the same namespace.
- The local host/account labels do not authenticate a person. Use separate installations for different users or accounts. Other software with access to the same local files can read or change those files.
- Cards, backups and exported presets contain plaintext. Avoid storing credentials in a role or background. Shared history and task records can retain earlier text after a visible version is deleted. Browser drafts may persist across reloads in the same tab.
- With desktop integration enabled, selected preferences and skill content can enter model requests. A skill can contain untrusted instructions. Inspect its source before selecting it. Restoring a preset may reselect capabilities.
- Use Codex permissions, sandbox settings and service-side access rules independently. Hook and tool coverage varies by host and version. A task switch cannot revoke credentials or undo an action already executed.
- If an access link is disclosed, stop the local panel, close any active bridge and use the [clean restore process](docs/operations.md) to issue new links. Review the stored preferences. If credentials appeared in text, rotate them with their provider.

## 安全与隐私

请仅在可信本机运行。面板地址和目录地址都是私有访问凭据，切勿公开或经隧道转发。能访问一张卡片的人也能预览同一命名空间的共享版本。不同账号请使用不同安装目录。任务配置、历史、预设和备份含明文，删除列表项仍会保留已有修订。开启桥接后，选中的人设与技能内容可能随请求发送给模型。请独立管理宿主权限与沙箱。

如需报告安全问题，优先使用 GitHub 仓库的私密漏洞报告功能。若功能未开启，请在公开问题中只请求私下联系渠道。请勿上传真实任务内容、卡片链接、日志或凭据。
