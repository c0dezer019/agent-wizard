# Handoff

## 2026-12-29: local (per-project) teams — done, uncommitted

Details in `CHANGELOG.md`.

### Decisions
- Scope is `team.projectRoot` in the global `<configHome>/agent-wizard/teams.json`, not a file in the repo: refs store absolute paths.
- Never filter inside `loadTeams`; every flow saves the full list back.
- Local orchestrator must be a project agent, so a project roster is never written into a user agent.

### Verified
- `npm test` (69 pass).
- Claude mode in a pty, temp `HOME`: local team from a bookmark project (pick orchestrator and member, create a member via manual template); same-named local team in the launch project via promote (plain copy); reassign moved the roster block; delete removed only that team and its block.
- Found by that run: promote's plain copy kept the source's `name`. Fixed (`renameAgentRaw`).
- Not driven by hand: rename, promote with auto-draft or interactive finish, Codex and `agy` modes.

### Open / suggestions
- Existing global teams that mix in project agents (e.g. "Coding" with `mushx` agents) stay global; no UI to change a team's scope.
- Renaming or moving a project folder hides its local teams.

## 2026-12-26: Antigravity (`agy`) support — done, uncommitted

Design: `docs/superpowers/specs/2026-12-26-antigravity-support-design.md`. Changes: `CHANGELOG.md`.

### Findings (`agy` 1.6.4)
- Loads `<root>/.agents/agents/<name>.md` and `<name>/agent.md` (launch-tested with `-p`). User's own testing found nested does nothing; we create flat only. Does not load `<name>/SKILL.md`.
- Global agents: `~/.gemini/config/agents/`. `~/.agents/agents/` was `unknown agent` from another cwd.
- Untrusted folders list no agents. Test with `--settings '{"trustedWorkspaces":["<dir>"]}'`.
- `--agent` matches the frontmatter `name`. No preset session ID, no system-prompt flag.
- No `tools` key = small read-only set.
- `history.jsonl` gets a row with `conversationId`, `workspace` (= launch cwd) on the first prompt; `-p` runs add none.

### Verified
- `npm test` (61 pass).
- Real `agy` in a pty: "+ New agent" with Skip and with the interactive `-i` finish; `-p` drafts; launch (including from a subfolder) logged by the watcher ~1s after the first prompt; resume kept conversation and agent.
- TUI under a temp `HOME`: `b` and `p` in all three modes, mode persisted across relaunch, glob bookmark listed in Antigravity mode.
- Not run against `agy`: promote-to-lead, team roster.
- Test tip: `--settings` replaces the saved trust list, and `agy` treats text plus immediate Enter as a paste.

### Open / known issues
- Two `agy` launches in one folder can swap agent names (same as Codex).
- Plugin tab for `agy` plugins not done.
- `ANTIGRAVITY_PROVIDER` uses `~/.gemini` with no env override.
- `mush/mushx/.agents/agents/` (user's project, untouched) has empty folders beside the flat files.

## 2026-12-08: sessions not saved to Sessions tab — done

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

## 2026-12-07: recommended agents missed `kotlin-engineer` — done

- Root cause: Gradle projects were tagged `java` only (`lib/detect.js`).
- Fix and details: see `CHANGELOG.md` (this project's recent-changes file). Tests in `lib/detect.test.js`.
- `stackTags` is set in `scanAll` (`lib/scan.js`).

### Unrelated fix
- `lib/scan.js` had a literal NUL byte, so git/grep treated it as binary. Replaced with the `\0` escape.

### Open / known issues
- Detection looks at the cwd root and `app/` only. Android modules under other names, with no version catalog or root plugin block, are missed. Starting in a subfolder of a project is also missed.
- Matching is plain keyword overlap, comments in manifests included. The recommended list is alphabetical, not ranked.
- Previous entry (2026-12-02, resume passes `--agent`; removed from the tree in 171a27b) is in git history.
