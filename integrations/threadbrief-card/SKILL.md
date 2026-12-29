---
name: threadbrief-card
description: Open or reopen the ThreadBrief task card in the current Codex conversation when the user requests their task card, thread-specific persona or capability panel.
---

# Open the current task card

Use the local Node.js helper at `scripts/open.mjs` relative to this skill. Capture its single JSON result privately. It reads the current shell's `CODEX_THREAD_ID`, starts this installation's loopback service if needed, and verifies the returned task identity. It does not read conversation history.

When the Codex app's `open_in_codex` tool is available, pass the returned `url` as a browser target with placement `right` in the current conversation. Omit `threadId`. Keep the URL out of logs, commits and external messages. If the app tool is unavailable, offer the local link privately to the user.

If the helper reports no task ID, use `npm run cards` from the ThreadBrief installation to let the user choose a registered card. Never guess a thread from recent activity. Report a queued opening accurately. Opening a card does not activate the desktop adapter, change a profile or grant tool permissions.
