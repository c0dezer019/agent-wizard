![agent-wizard](assets/banner.png)

# agent-wizard

Terminal UI for managing Claude Code subagents (project, user, and plugin scopes). Plain Node script, no npm dependencies — uses only built-in `fs`/`path`/`os`/`readline`/`child_process`.

Real arrow-key/Enter navigation needs a program that owns the terminal directly, which Claude Code slash commands/skills can't do (they're just text expanded into the conversation). So this runs as a standalone script instead.

![agent-wizard screenshot](screenshot.svg)

Every screen opens with a header box — title on the top border, `cwd` on the bottom border, and the user agents dir plus up to the last 4 [`RELEASE_NOTES.md`](RELEASE_NOTES.md) entries (dates stripped, one bullet per line) in between, read once at startup. Same idea as Claude Code's own startup banner, just redrawn on every frame instead of shown once, since this TUI already repaints the whole screen on every keypress.

On terminals that speak iTerm2's or Kitty's inline-image protocol, that header box also draws the wizard from `assets/logo.png` on its left edge (content shifts right, divider in between), with the top border's "✦ Agent Wizard" title shifting right along with it so it no longer sits above the image. Falls back to the title back at the left edge and no image on terminals it doesn't recognize — narrow terminals, tmux/screen, or plain unrecognized `TERM`/`TERM_PROGRAM`. Set `AGENT_WIZARD_NO_LOGO=1` to force that fallback anywhere.

Same terminals also get the wizard mid-spell (`assets/spell.png`) popping up at a random spot on screen while you answer "+ New agent"'s questions — a new random spot each question, purely decorative.

## Providers: Claude Code, Codex, Antigravity

`p` cycles Claude → Codex → Antigravity and remembers the choice. `--claude`, `--codex` and `--agy` (or `--antigravity`) pick a mode for one run. Only Claude mode has a Plugin tab. The rest of this README describes Claude mode.

Antigravity (`agy`):

| | |
|---|---|
| Project agents | `<project>/.agents/agents/<name>.md` |
| User agents | `~/.gemini/config/agents/<name>.md` |
| Launch | `agy --agent <name>` |
| Resume | `agy --resume=<id> --agent <name>` |

- Existing `<name>/agent.md` agents are listed too; new ones are always flat files. `agy` does not load `<name>/SKILL.md`.
- `agy` loads project agents only in folders you have trusted.
- New agents get a `tools:` line, since without one `agy` grants only a small read-only set.
- Sessions appear in the Sessions tab once you send the first prompt. The ID and preview come from `~/.gemini/antigravity-cli/history.jsonl`; the wizard's own log is `~/.gemini/agent-wizard/sessions.json`.

## Install

**macOS/Linux:**

```bash
./install.sh
```

One script, works on both. Symlinks `agent-wizard.js` to `~/.local/bin/lsagents` (override with `INSTALL_DIR=/some/dir ./install.sh`). Add that dir to `PATH` if the installer warns it's missing (it points at `~/.zshrc` or `~/.bashrc`/`~/.bash_profile` depending on your `$SHELL`), then run `lsagents`.

**Windows (PowerShell):**

```powershell
.\install.ps1
```

Symlinks into `%USERPROFILE%\bin\lsagents.cmd` (override with `.\install.ps1 -InstallDir "C:\tools\bin"`). Real symlinks need Developer Mode or an elevated shell — without either, it falls back to a `lsagents.cmd` shim that calls `node` on the script directly, working the same either way. Add the install dir to `PATH` (`setx PATH "<dir>;%PATH%"`, then restart the terminal) if warned, then run `lsagents`.

Without installing, run directly:

```bash
node agent-wizard.js
# or, macOS/Linux only
chmod +x agent-wizard.js && ./agent-wizard.js
```

## Update

```bash
lsagents --update
```

Runs `git pull` in this checkout. Since the installed binary is a symlink (or, on Windows without Developer Mode/admin, a shim pointing straight at `agent-wizard.js` — see install.ps1), pulling is all that's needed; no need to re-run the installer. Equivalent to `git pull` directly from the `agent-wizard` directory. Doesn't require a TTY, so it works piped or scripted.

## Version

```bash
lsagents --version   # or -v
```

Prints an estimated semver and exits — no TTY needed. There's no `package.json`/tag to read a real version from, so it's *derived*: walk this checkout's git log oldest-to-newest and bump major/minor/patch by each commit's conventional-commit prefix (`feat` → minor, `fix`/`perf` → patch, a breaking `!` or `BREAKING CHANGE` → major once past `0.x`, minor while still `0.x`; everything else, e.g. `chore`/`docs`/`refactor`, doesn't bump). A `-dev` suffix is appended if the working tree has uncommitted changes. Same estimate shows in the header box title (`✦ Agent Wizard vX.Y.Z`) on the main screen. See `lib/version.js`.

> Renamed from `agents-wizard` (plural) on 2026-07-08 — filenames, the `~/.claude/agent-wizard/config.json` config path, and on-screen titles all changed. If your installed `lsagents` still points at a file called `agents-wizard.js`, re-run the installer after pulling; old bookmarks/tracked-agent config migrates automatically on first run.

## Controls

| Key | Action |
|---|---|
| `←` / `→` | switch tabs (Project / User / Plugin / Sessions / Teams) |
| `↑` / `↓` | move selection (scrolls to keep selection visible; section headers like `team leads:`/`recommended agents:`/`others:` are skipped over) |
| `Enter` | on an agent: launch it (`claude --agent <name>`, foreground); on "+ New agent": create one; in Project bookmarks mode: enter that project's agent list; on Sessions: resume it (`claude --resume <id> --agent <name>`, same agent it last used; no `--agent` if it had none); on Teams, "+ New team": build one; on a team: open its detail menu (reassign orchestrator, add/remove member, rename, regenerate prompt, delete) |
| `a` | (Sessions tab) resume the selected session under a different agent, or with none, instead of the default (same agent as before) |
| `v` | view selected agent's raw file (any tab, incl. Plugin) |
| `c` | copy selected agent's file into another project's `.claude/agents/` (any tab, incl. Plugin — not the bookmarks list itself). Pick cwd, a bookmark, or type a new path; confirms before overwriting a same-named file at the destination |
| `e` | edit selected agent with `$EDITOR` (Project/User only) |
| `x` | delete selected agent, after retyping its name to confirm (Project/User only). On a tracked plugin agent (shown in User), untracks instead — the plugin file itself is never touched. On the Teams tab, deletes the selected team (same retype-to-confirm) — never touches any agent file |
| `u` | (Plugin tab) track/untrack the selected agent into the User tab — see Scopes below |
| `b` | (Project tab) jump between cwd and bookmarks |
| `Esc` | (Project tab, inside a bookmark project) back to bookmarks list |
| `d` | (Project tab, bookmarks list) remove highlighted bookmark |
| `/` | search every scope at once (Project cwd + every bookmarked project + User + Plugin) by name, description, or project/plugin label; `Enter` launches a result, `Tab` opens a menu for it (Launch/View/Edit/Delete/Copy, or Launch/View/Track/Copy for an untracked plugin result) — no bare-letter or Ctrl hotkeys here, since letters are needed for typing the query and Ctrl combos like Ctrl+V are often claimed by the terminal/OS as Paste |
| `?` | help on writing a good agent (name/description/tools/model/system-prompt) |
| `h` | commands/hotkeys reference — full per-tab key list, since the footer only shows the essentials |
| `q` | quit (main list); back (menus/viewer/help) |

## Scopes

- **Project** — three states:
  - `cwd`: `<cwd>/.claude/agents/`, cwd captured once at startup (no walking up to parent dirs). Writable.
  - `bookmarks`: flat list of remembered project folders (`~/.claude/agent-wizard/config.json`). `d` removes a bookmark (non-destructive, no confirmation).
  - `bookmark-project`: one bookmarked project's agents, same writable list as cwd. `Esc` → bookmarks list, `b` → cwd.
  - `b` resumes whichever bookmark state you last left; backing all the way out forgets it, so the next `b` from cwd goes to the list.
- **User** — `~/.claude/agents/` (personal, all projects). Writable. Also shows any plugin agents you've "tracked" (see Plugin below), mixed into the same list — they're real rows here, with the same Enter/`v`/`e`/`x`. Any agent that orchestrates a team (assigned to a team's orchestrator slot, see Team builder below) gets pulled into its own `team leads:` section at the top of the list, one glance away instead of buried alphabetically. Below that, detects the cwd's stack (`package.json` deps, `requirements.txt`/`pyproject.toml`, `go.mod`, `Cargo.toml`, `Gemfile`, Gradle build files and version catalog, `pom.xml`, `pubspec.yaml`, `Package.swift`/`*.xcodeproj`, `Dockerfile`, etc. — see `lib/detect.js`) and, when both sides land non-empty, splits the remaining agents into a `recommended agents:` section (agent name/description matches a detected stack keyword; agents named for Flutter or React Native also need that framework detected) and an `others:` section beneath it. Falls back to a flat list (or just `others:`, once any `team leads:` section is showing) otherwise. Section headers are inert — `↑`/`↓` skip over them, no action key does anything on them.
- **Teams** — `~/.claude/agent-wizard/teams.json`. Named groups of agents with one orchestrator slot and a member roster — see Team builder below. Lists global teams plus the active project's local teams, tagged `[global]` / `[project]`. Writable (create/reassign/rename/delete); `v`/`e`/`c` don't apply here, there's no single file backing a team.
- **Plugin** — `~/.claude/plugins/marketplaces/**/agents/*.md`. All agents from plugins. Some plugins may include an agent with same name as another. Differentiated with a column that shows plugin it belongs to. Read-only in this tab (`e`/`x` do nothing here) — but `u` tracks/untracks the highlighted agent into the User tab (marked `★` here once tracked), for when you own that plugin/marketplace checkout and want to edit it directly. Tracking only remembers the file path (`~/.claude/agent-wizard/config.json`, `trackedPluginAgents`) — it does **not** copy the file into `~/.claude/agents/`, so editing a tracked agent from the User tab edits the plugin's real file in place. Only do this for a plugin you own or are developing; untracking (`x` on the linked row, or `u` again from the Plugin tab) just forgets the pointer and never touches the file.
- **Sessions** — past `claude` launches for whichever project is currently active (cwd, or the selected bookmark project), newest first. Backed by agent-wizard's own log (`~/.claude/agent-wizard/sessions.json`), written when it launches or resumes a session (before the session starts, so closing the terminal or rebooting doesn't lose it; a new Codex session is logged by a small background helper as soon as Codex creates it, a few seconds after its startup prompts). Sessions you start yourself outside agent-wizard aren't listed. It is not built by parsing Claude Code's transcripts, so the agent name shown is exactly what agent-wizard passed via `--agent`, never a guess. Each row shows relative time, that agent (or "no agent"), and the session ID. `Enter` resumes with `claude --resume <id> --agent <name>`, using the logged agent (no `--agent` if the session had none). `a` opens a picker to resume under a different agent instead, or with none (best effort: there's no documented CLI flag to force-clear an agent from a session that already had one). Read-only tab; `v`/`e`/`c`/`x` do nothing here. agent-wizard picks the ID for a new Claude launch itself (`--session-id`). The `.jsonl` filenames under `~/.claude/projects/<encoded-project-path>/` are checked after exit, to drop launches quit before the first message and to pick up the new ID after `/clear`; the first message is read for the row's preview.

## Creating an agent

"+ New agent" asks for role, seniority, and general tasks (not a raw description), drafts a trigger description via one tool-disabled `claude -p` call, then you choose how to finish the file. The tasks and guidelines questions are multi-line: `Enter` opens `$EDITOR`/`$VISUAL` (nano by default) on a temp file seeded with any prior answer — write as much as you want, save & close to continue; `#`-prefixed comment lines are stripped before that text gets sent to claude.

- **Auto-draft with `claude -p`** — a second tool-disabled call using `add_agent.md` (same directory) as system prompt, writing the complete file non-interactively.
- **Open interactive claude session** — a real interactive `claude` session in your terminal, full tool access, using `finish_agent_interactive.md` as system prompt.
- **Skip** — writes the manual template directly.

Falls back to the manual template if `claude` CLI is missing, the `-p` call fails, or an interactive session ends without writing the file. `$EDITOR` opens afterward either way, to review/adjust before it's final.

## Team builder

The Teams tab groups agents into named teams: one **orchestrator** slot plus a growing list of **members**. "+ New team" asks where the team should live and for a name, then walks you through assigning the orchestrator and adding members, all from the same picker used everywhere else in this tool (`+ Create new agent for this slot…` drops into the normal create flow; picking an existing agent assigns it).

- **Local or global.** A team is either global (shown everywhere) or local to the active project (cwd, or the bookmark project you're browsing). For a local team, the orchestrator must be one of that project's agents, members can be that project's or your user agents, and `+ Create new agent…` / `★ Promote…` write into the project's agents folder. Local teams are recorded in the same `teams.json` with a `projectRoot`, not inside the repo, so they aren't shared through git; moving the project folder hides them. In Claude and Codex modes there is no scope question when run from `$HOME`, where project and user agents are the same folder.
- **Orchestrator picker is ranked, not alphabetical.** It scores every candidate agent by how "lead/manager-shaped" its name and description read (`lib/detect.js`'s `roleContextScore` — stems like `lead`/`staff`/`coordinat`, words like `director`/`head`/`chief`, phrase bonuses like `engineering manager`; deliberately excludes `architect`/`manage`/`orchestrat` on their own, since those read as technical terms — "react-architect-ts", "build-master" — far more often than people-leadership) and defaults to only showing agents that score above zero. `Show all N agents…` is one keystroke away if nothing scores or you want to override the recommendation. Member assignment uses the same picker but alphabetical, unranked — any user/project agent is fair game.
- **★ Promote a senior/principal agent to lead…** — right there in the orchestrator picker, for when nothing existing reads as a lead yet. Ranks your agents by a separate seniority score (`senior`/`principal`/`staff`/`sr`) and lets you fork one: pick a name (defaults to `<source>-lead`), optionally give delegation guidance ("who should own what," "watch for X"), then either auto-draft (a tool-disabled `claude -p` call using `promote_to_lead.md` as system prompt — rewrites the body from "you implement/fix/review" into "you review, delegate, and set standards," keeping the original's domain expertise intact), finish interactively, or just copy the file to hand-edit yourself. Assigning the result as orchestrator wires it into the new team immediately.
- Warns before assigning an **existing** agent (one that already has its own job) as orchestrator, since the roster block below rewrites part of its file.
- Once a team has an orchestrator, its `.md` file gets a managed block appended (delimited by HTML comments keyed to the team's id, so a `-->` in the team name can't break it) listing the team and its members by name, instructing the orchestrator to delegate to them via the Task tool. Re-running "Regenerate orchestrator prompt" (or any add/remove/rename) rewrites just that block in place — nothing else in the file is touched. Skipped (with a note explaining why) if the orchestrator is a read-only plugin agent, its file can't be found, or it's a project agent from a project this session doesn't have open.
- A team's detail screen (Enter on a team row): reassign orchestrator, add/remove a member, rename the team, regenerate the orchestrator's prompt on demand, or delete the team (retype its name to confirm — deleting a team never deletes any agent file, it just strips that team's managed block back out of the former orchestrator's file).

## Files

- `agent-wizard.js` — the script
- `assets/logo.png` — small wizard-only crop drawn into the header box on terminals with inline-image support (see `agent-wizard.js`'s "Inline image logo" section)
- `assets/spell.png` — wizard mid-spell crop, popped up at a random spot during "+ New agent"'s questions on the same terminals
- `assets/banner.png` — full logo (wizard + wordmark), used at the top of this README
- `RELEASE_NOTES.md` — hand-maintained changelog; the TUI's header box reads its first 4 lines on startup. Add an entry here alongside any user-visible change
- `lib/version.js` — estimates semver from git log conventional-commit prefixes, backs `--version`/`-v` and the header box's version display
- `lib/detect.js` — detects cwd's stack from manifest files/deps, matches agent name/description against detected keywords, backs the User tab's `recommended agents:` / `others:` split; also scores agents for the team-builder orchestrator picker (`roleContextScore`) and the promote-to-lead seniority picker (`seniorityScore`)
- `lib/teams.js` — load/save/validate teams (`~/.claude/agent-wizard/teams.json`) and the pure create/rename/delete/set-orchestrator/add-member/remove-member mutators, backs the Teams tab
- `lib/session-log.js` — agent-wizard's own record of launched/resumed sessions (`~/.claude/agent-wizard/sessions.json`), backs the Sessions tab
- `lib/session-watch.js` — detached helper that logs a new Codex or Antigravity session while it is still running
- `lib/antigravity-sessions.js` — finds `agy` conversation IDs and previews in its `history.jsonl`
- `lib/sessions.js` — the one bit borrowed from Claude Code's own storage: locates `~/.claude/projects/<encoded-path>/` checks whether a session wrote a transcript, finds new session IDs (after `/clear`) from `.jsonl` filenames, and reads the preview line
- `install.sh` — macOS/Linux installer (symlinks into a bin dir on `PATH`)
- `install.ps1` — Windows installer (symlink, or shim fallback without Developer Mode/admin)
- `add_agent.md` — system prompt for the non-interactive auto-draft path
- `finish_agent_interactive.md` — system prompt for the interactive finish path
- `promote_to_lead.md` — system prompt for promote-to-lead's auto-draft path, rewrites an IC agent's body into a lead's
- `lsagents` — dev convenience shim (hardcoded path, not what `install.sh` produces)
