# Handoff

## 2026-12-02: resume now passes `--agent` — done, uncommitted

- Root cause: `resumeSession` (`lib/actions.js`) omitted `--agent` unless the user picked an override, assuming Claude Code restores the session's agent on `--resume`. User reports it does not.
- Fix: default resume re-passes the logged `agentName`. New pure helper `resumeInvocationArgs`; tests in `lib/resume.test.js`. Picker's first option now names the agent. README and `RELEASE_NOTES.md` (this project's recent-changes file) updated.
- Codex unchanged: `codex resume` has no agent flag.

### Open / known issues
- Not checked against a real `claude` session; only unit tests and a fake `claude` on PATH.
- Deleted/renamed logged agent: `claude -p ... --agent <missing>` exits 1 with `--agent '<name>' not found` (checked in `-p` mode only; interactive resume not checked). If interactive does the same, `Enter` fails for that session; `a` -> another agent works, `a` -> "no agent" passes no flag. `resumeSession` ignores exit status, so the error may vanish when the alt screen returns. Suggestion: fall back or show a status message.
- `docs/` has no resume text; nothing to update there.
- "No agent" choice cannot force-clear an agent Claude Code restores itself.
