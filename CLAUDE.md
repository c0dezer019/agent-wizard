# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Commands

```bash
node agent-wizard.js          # run the TUI directly (no build step)
npm test                      # runs `node --test lib/*.test.js`
node --test lib/scan.test.js  # run a single test file
node --test lib/actions.test.js --test-name-pattern="<name>"  # run a single test case
lsagents --version            # derived semver (see lib/version.js), no TTY needed
lsagents --update             # git pull in this checkout
```

No lint/build/typecheck config — plain Node, no npm dependencies (only built-in `fs`/`path`/`os`/`readline`/`child_process`). `package.json` has no `dependencies`.

## Architecture

**Entry point:** `agent-wizard.js` — a single `listLoop()` state machine that owns terminal raw-mode input, redraws the whole screen on every keypress (no diffing/virtual DOM), and dispatches to `lib/actions.js` flows for anything beyond simple navigation. All business logic lives in `lib/`; the entry file is wiring + the main input loop.

**Provider abstraction (`lib/provider.js`)** is the central seam: everything that differs between managing Claude Code agents (`.claude/agents/*.md`, frontmatter+markdown, `claude` CLI) and Codex agents (`.codex/agents/*.toml`, `name`/`description`/`developer_instructions` keys, `codex` CLI) goes through a `provider` object (`CLAUDE_PROVIDER` / `CODEX_PROVIDER` / `ANTIGRAVITY_PROVIDER`; Antigravity is `agy`, `.agents/agents/*.md`, user agents in `~/.gemini/config/agents/`). Every scan/action/render function that touches agent files takes a `provider` argument instead of hardcoding `.claude`/`.md`/`claude`; default is `CLAUDE_PROVIDER` so existing call sites/tests keep working. Codex has no `--agent` flag, so its "launch as this agent" equivalent seeds the interactive prompt asking Codex to adopt that persona instead. Codex mode also hides the Plugin tab (`lib/constants.js`'s `CODEX_TABS`/`tabsFor`) since there's no plugin-marketplace concept there.

**Tabs / scopes** (`TABS` in `lib/constants.js`): Project, User, Plugin, Sessions, Teams. Each has its own selection/scroll state tracked by `stateKey()` in `agent-wizard.js`. Key source-to-scope mapping:
- Project: `<cwd>/.claude/agents/`, plus a bookmarks list (`~/.claude/agent-wizard/config.json`) of other project folders — `lib/config.js`.
- User: `~/.claude/agents/`, merged with "tracked" plugin agents (pointer-only, never copied) and split into `team leads:` / `recommended agents:` / `others:` sections via `lib/detect.js` (stack detection from manifest files + `roleContextScore`/`seniorityScore` heuristics also used by the team builder).
- Plugin: `~/.claude/plugins/marketplaces/**/agents/*.md`, read-only except for tracking.
- Teams: `~/.claude/agent-wizard/teams.json`, managed by `lib/teams.js` (pure create/rename/delete/set-orchestrator/add-member/remove-member mutators). A team with `projectRoot` is local to that project: filter for display/name checks with `teamsForProject`, but always pass the full list to `saveTeams`. An assigned team gets a managed HTML-comment-delimited block appended to the orchestrator's agent file, rewritten in place on any team change.
- Sessions: agent-wizard's own launch/resume log (`~/.claude/agent-wizard/sessions.json`, `lib/session-log.js`), scoped to whichever project is active; `lib/sessions.js`/`lib/codex-sessions.js` recover the real session ID from Claude Code's/Codex's own storage (`~/.claude/projects/<encoded-path>/`) — the only thing read from there.

**Other key modules:**
- `lib/scan.js` / `lib/scan-frontmatter.js` — discovers and parses agent files across all scopes, dedupes, builds/filters the cross-scope search index (`/` key).
- `lib/actions.js` — the bulk of flows/mutations (create, edit, delete, copy, search, team builder screens); largest file, most tests live in `lib/actions.test.js`.
- `lib/render.js` — list layout, column widths, header box (reads `RELEASE_NOTES.md`'s first 4 lines at startup).
- `lib/image.js` — inline-image protocol detection (iTerm2/Kitty) for the header logo and the decorative "spell" popup during agent creation; `AGENT_WIZARD_NO_LOGO=1` forces fallback.
- `lib/keys.js` — raw-mode input handling, alt-screen enter/exit.
- `lib/version.js` — derives semver from git log conventional-commit prefixes (no tag/package.json version to read); appends `-dev` if the tree is dirty.
- `lib/detect.js` — stack detection + agent-ranking heuristics, shared by the User tab's recommended/others split and the team builder's orchestrator/seniority pickers.
- `lib/toml.js` — minimal TOML read/write for Codex agent files.
- `add_agent.md` / `finish_agent_interactive.md` / `promote_to_lead.md` (and `.codex.md` / `.antigravity.md` counterparts) — system prompts shelled out to via `claude -p`/interactive `claude`/`codex` for the three agent-authoring flows (auto-draft, interactive finish, promote-to-lead).

When adding a feature that touches agent files, decide early whether it needs to work identically for both providers — if so, route it through the `provider` object rather than branching on file extension/CLI name inline.
