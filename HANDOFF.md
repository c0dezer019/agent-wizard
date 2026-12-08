# Handoff

## 2026-12-08: sessions not saved to Sessions tab — done, uncommitted

- Root cause: log written only after `spawnSync` returned; terminal close or reboot lost it. Details in `CHANGELOG.md`.
- Codex: detached `lib/session-watch.js` logs the new session mid-run. Verified with real `codex` 0.169 in a pty: logged about 11s after launch (startup prompt included), record survived SIGHUP, helper exited.
- Codex quirk: it can sit on "Hooks need review" before creating the session, hence no fixed watcher timeout.
- Verified: `npm test` (50 pass); real `claude -p --session-id` writes `<id>.jsonl`; record survives `kill -HUP` mid-launch. Not driven by hand in the interactive TUI.
- A wizard already running keeps the old code until restarted.
- User confirmed the trigger: PC crashed during a wizard-launched session.
- `saveSessionLog` now writes a temp file and renames it.

### Open / known issues
- Codex: two launches in one folder, where the second creates its session first, can swap or miss agent names. `/new` inside Codex is only logged at exit.
- Two writers saving at the same instant can drop one update (no file lock).
- `CODEX_PROVIDER.configHome()` still ignores `CODEX_HOME`; only session lookup honors it.
- Sessions lost before this fix were not backfilled (transcripts are still under `~/.claude/projects/`).
- Sessions started outside the wizard are not listed (by design).
- `/clear` then killing the terminal keeps only the pre-clear ID. Several `/clear`s in one run log only the first and last.
- A launch killed before its first message leaves a row with no preview that cannot be resumed.
- A session started by hand in the same folder, newest at exit, can still be logged under the launched agent.

## 2026-12-07: recommended agents missed `kotlin-engineer` — done, uncommitted

- Root cause: Gradle projects were tagged `java` only (`lib/detect.js`).
- Fix and details: see `CHANGELOG.md` (this project's recent-changes file). Tests in `lib/detect.test.js`.
- `stackTags` is set in `scanAll` (`lib/scan.js`).

### Unrelated fix
- `lib/scan.js` had a literal NUL byte, so git/grep treated it as binary. Replaced with the `\0` escape.

### Open / known issues
- Detection looks at the cwd root and `app/` only. Android modules under other names, with no version catalog or root plugin block, are missed. Starting in a subfolder of a project is also missed.
- Matching is plain keyword overlap, comments in manifests included. The recommended list is alphabetical, not ranked.
- Previous entry (2026-12-02, resume passes `--agent`; removed from the tree in 171a27b) is in git history.
