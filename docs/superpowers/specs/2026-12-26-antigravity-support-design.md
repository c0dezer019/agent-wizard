# Antigravity (`agy`) support — design (approved 2026-12-26)

**Why:** manage Antigravity agents the same way as Claude and Codex ones.
**Goal:** third provider mode. **Non-goals:** Plugin tab for `agy` plugins; migrating existing agent files.

**Approaches:** (1) flat `<name>.md`, matching what `agy` loads — picked. (2) `<name>/SKILL.md` as first requested — `agy` does not load it.

- Project agents `<cwd>/.agents/agents/<name>.md`; User tab `~/.gemini/config/agents/`. Existing nested `<name>/agent.md` files are listed, never created.
- `p` cycles Claude → Codex → Antigravity; `--agy` flag. Tabs as in Codex.
- Launch `agy --agent <name>`; resume `agy --resume=<id> --agent <name>`; draft with `-p`, interactive with `-i`.
- New agents write `tools`. Sessions IDs from `~/.gemini/antigravity-cli/history.jsonl`.
