# Changelog

## 0.4.0

### Added

- A standalone preset library, private task directory and project-local skill for reopening a card in the calling Codex task.
- A Windows setup entry point, launcher checks, a local status command and authenticated panel shutdown.
- Tab-local draft recovery, preset import and export, profile copy, search, change filters and restore previews.
- Validated backups, clean restores with new card URLs, a Codex contract fixture and a source archive builder.
- English and Chinese usage guides, screenshots and MIT licensing.

### Changed

- Task cards keep their own configuration. The shared library uses a compact, incrementally updated index with legacy import and protected active versions.
- Turn preparation preserves accepted client context, keeps preference text stable across switch-only edits and validates child task scope.
- Catalog queries run in the background with separate per-category recovery. Unmapped apps cannot be toggled as verified tools.
- The Windows launcher handles non-ASCII installation paths, detached output streams and moved installations.

### Upgrade

Back up the original folder before upgrading from 0.3.x. Preserve its local state, rerun desktop setup when needed and follow the [migration guide](docs/operations.md). Keep one writer version per installation.

## 0.3.3

- Per-task request scheduling, cancellation handling and background catalog work.
- Shared task versions and illustrated bilingual guides.
