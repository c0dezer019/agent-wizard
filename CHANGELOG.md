# Changelog

Detailed engineering log (what changed, why, measured impact). The short
user-facing summary lives in `RELEASE_NOTES.md`, which also feeds the TUI
header.

## 2026-12-29 — Local (per-project) teams

### Problem
Teams had no scope: every team showed everywhere, and "Create new agent" /
"Promote" in the team builder always wrote User-scope agents, so a team made
of a project's agents could not be built.

### Change
- Optional `projectRoot` per team in `teams.json`; none means global, so
  existing teams are unchanged. `lib/teams.js` (`teamsForProject`),
  `lib/scan.js`, `lib/actions.js`, `lib/render.js`, `agent-wizard.js`.
- "+ New team" asks project or global. Local teams: project-only
  orchestrator, project + user members, new/promoted agents land in the project.
- Create and rename refuse a name already used by a team visible in the current
  project. A global team can still share a name with another project's local team.
- Tests: `lib/teams.test.js`.

### Unrelated bug fixed
In a bookmark project, the team flows passed the launch cwd with the
bookmark's agents dir (`teamCtx` in `agent-wizard.js`). The picker labelled
bookmark agents "(cwd)", listed them twice and dropped the real cwd's agents.

### Unrelated bug fixed
Promote-to-lead's plain copy kept the source agent's `name`, leaving two agents
with one name and recording the source's name as orchestrator. The copy now
carries the new name (`renameAgentRaw` in `lib/actions.js`).

## 2026-12-26 — Antigravity (`agy`) support

### Change
- Third provider mode (`p` cycles Claude → Codex → Antigravity; `--agy`).
  `lib/provider.js`, new `lib/antigravity-sessions.js`, three
  `*.antigravity.md` prompts, `lib/antigravity.test.js`.
- Project agents `.agents/agents/<name>.md`, user agents
  `~/.gemini/config/agents/`. `<name>/agent.md` is listed, never created.
  `lib/scan.js`, `lib/actions.js` (duplicate check, copy, delete).
- Mode persistence, footer, help and hotkeys handle three providers.
  `lib/config.js`, `lib/render.js`, `lib/help.js`, `agent-wizard.js`.
- Docs: `README.md`, `CLAUDE.md`, `RELEASE_NOTES.md`, design and plan under
  `docs/superpowers/`.

### Why not `<name>/SKILL.md` or `~/.agents/agents/`
`agy` 1.6.4 answered `unknown agent` for both (global case: run from another
folder).

### Unrelated fixes
- Glob bookmarks only matched projects containing `.claude/agents`, also in
  Codex mode. They now check the active provider's folder (`lib/bg-scan.js`,
  `lib/scan.js`, `lib/render.js`).
- A block-scalar `description: >-` in frontmatter was shown as `>-`
  (`lib/scan-frontmatter.js`).

## 2026-12-08 — Sessions missing from the Sessions tab

### Symptom
Recent sessions launched from the wizard did not appear in the list.

### Root cause
The record was written only after `spawnSync` returned. Closing the terminal
(SIGHUP) or rebooting kills the wizard inside that call, so nothing was saved.
A session still running was not listed either.

### Change
- Claude launches get a preset ID (`--session-id`) and are logged before the
  spawn. Resumes are logged before the spawn for both providers.
- After exit, a launch with no transcript is removed from the log, and a new
  ID (from `/clear`) is added. An already-logged ID seen at that point is left
  alone, so another session in the same folder keeps its agent name.
- Codex has no preset-ID flag, so a detached helper (`lib/session-watch.js`)
  polls for the new session and logs it while Codex runs. "New" means the
  UUIDv7 session ID was created after launch, so an older session still being
  written in the same folder is not picked. No Codex config or hooks are
  touched.
- `sessions.json` is now written to a temp file and renamed, because there are
  two writers and a half-written file would read as an empty log.
- Codex session lookup honors `CODEX_HOME`.
- Files: `lib/actions.js`, `lib/provider.js`, `lib/session-log.js`,
  `lib/sessions.js`, `lib/codex-sessions.js`, `lib/session-watch.js`,
  `lib/session-launch.test.js`, `README.md`, `RELEASE_NOTES.md`.

## 2026-12-07 — Unrelated fix: `lib/scan.js` was treated as binary

A literal NUL byte in the dedupe key string made git and grep treat the file
as binary (no diffs, skipped by searches). Now written as the `"\0"` escape;
same runtime value.

## 2026-12-07 — Recommended agents: Kotlin/Android and other mobile stacks

### Symptom
In a Kotlin/Android project, `kotlin-engineer` was not listed under
`recommended agents:`.

### Root cause
`detectStackTags` tagged any Gradle project `java` only and never read the
build files. The agent's tags are `kotlin` and `android`.

### Changes
- `lib/detect.js`: keyword-match Gradle build/settings files (root and
  `app/`), `gradle/libs.versions.toml` and `pom.xml`. Detect `pubspec.yaml`,
  `Package.swift`, `*.xcodeproj`/`*.xcworkspace`, and the `react-native`
  dependency.
- `lib/detect.js`: agents named `*flutter*`/`*react-native*` are recommended
  only when that framework is detected, so they don't show up in native
  Android/iOS projects (or, for React Native, plain React web projects).
- `lib/detect.test.js`: new.
- `README.md`, `RELEASE_NOTES.md`: updated.

## 2026-12-07 — Performance: scrolling overshoot and slow first search

### Symptoms
- Holding an arrow key and releasing it, the selection kept moving for
  seconds afterwards.
- Opening search (`/`) for the first time was slow. Later opens were faster.

### Root causes (measured)
1. **A full disk rescan on every keypress.** `listLoop` called `scanAll()`
   before every frame, arrow keys included. That meant about 1,346 `readdir`s
   (mostly walking `~/.claude/plugins/marketplaces` to find `agents/` dirs) and
   126 file reads per key. Under disk contention a single plugin walk measured
   **14.9 s**. Key-repeat events queued during the stall, then replayed one
   full rescan + redraw each. That replay is the overshoot.
2. **Glob bookmark expansion on every search open and every bookmarks-view
   redraw.** A `~/code/**` bookmark walks about 1,320 dirs and stats each one
   for `.claude/agents`. `rowsFor` ran twice per frame, so the bookmarks view
   paid it twice: about 4,000 `readdir`s per arrow key. A cold dentry cache is
   why the *first* search open was the slow one.
3. **Session previews read whole transcripts.** Claude's preview read the
   entire `.jsonl` (about 1 MB here) to look at 40 lines. Codex's preview
   re-walked `~/.codex/sessions` and fully read *every* rollout file until it
   found a match, once per listed session. That came to 96.6 MB read per
   rescan here (1.2 GB tree).
4. **Regex compilation in a render loop.** `matchKeywords` compiled about 80
   RegExps per call, and the User tab called it once per agent per redraw over
   multi-KB descriptions (3.7 ms/frame).

### Changes
- `agent-wizard.js`
  - The scan result is reused across navigation-only keys (↑ ↓ ← → and
    resize). Any other key rescans as before.
  - Frames are skipped while more keys are already queued, so a held key
    stops the moment it's released.
  - `rows` is passed into `renderList` instead of being computed twice.
  - Background walks are prewarmed at startup and when the provider changes.
  - When a background walk finishes, the screen repaints only if the main
    loop itself is waiting for a key. A synthetic repaint key never reaches a
    prompt, viewer or confirm screen, where it could be read as an answer.
    `searchFlow` is gated the same way.
- `lib/bg-scan.js` (new): an opt-in, stale-while-revalidate cache (30 s TTL)
  for the plugin-dir walk and glob-bookmark expansion.
  - Refreshes run in a `worker_thread` using the *same* synchronous walker
    code, so the main thread never blocks on them.
  - Listeners are notified only when a result actually changed.
  - Only the interactive TUI enables it (`bgScan.enable()` in `main`). Tests
    and library callers keep the old always-fresh synchronous behavior.
- `lib/scan.js`
  - `scanAll`, `buildSearchIndex` and `resolveBookmarkEntries` read walks
    through `bg-scan`.
  - `findPluginAgentDirs` skips `.git` directories.
- `lib/actions.js` (`searchFlow`)
  - Frames are skipped while keys are queued.
  - The index is rebuilt and repainted when a background walk lands, instead
    of blocking.
- `lib/keys.js`: new `hasPendingKeys()`.
- `lib/render.js`: `renderList` takes optional precomputed `rows`.
- `lib/util.js`: new `readFileHead` / `readHeadLines`. They do bounded
  chunked reads and return exactly the same lines as a full
  read + split + filter + slice.
- `lib/sessions.js`: previews read only the head of the transcript. Non-null
  previews are memoized per session, bounded by the session log's 300
  records.
- `lib/codex-sessions.js`
  - `readSessionMeta` reads only up to the first newline.
  - A sessionId → rollout-path index means a rollout file is opened at most
    once per run.
  - Previews read only the head of the file.
- `lib/detect.js`
  - Keyword/stem RegExps are compiled once and memoized. The keyword lists
    are constant, so the cache is bounded.
  - Per-agent stack tags are memoized in a `WeakMap`, verified against the
    current name and description.
- `lib/perf.test.js` (new): checks that each fast path matches the path it
  replaced:
  - worker walk vs. sync walk, for plugin dirs and glob bookmarks
  - head reader vs. full read, including multibyte characters split across
    chunks, CRLF line endings, and lines larger than a chunk
  - regex cache stability

### Results
Same machine, same session, old (`HEAD`) vs. new, Claude mode. 49 user
agents, 56 plugin agents, 9 sessions, a `~/Documents/c0de_box/**` bookmark.
The disk was under heavy background I/O pressure (PSI `some` 18–90%), so
milliseconds are noisy. I/O counts are the stable metric.

| Per keypress                          | Before                            | After                              |
|---------------------------------------|-----------------------------------|------------------------------------|
| ↑/↓ on Project/Plugin/Sessions tab    | 49–57 ms, 1,346 readdir, 126 reads | 0.06–0.3 ms, 0 I/O                |
| ↑/↓ on User tab                       | 69 ms, 1,346 readdir, 126 reads    | ~1.5 ms, 0 I/O                    |
| ↑/↓ in bookmarks view                 | 250–840 ms, 3,986 readdir          | cached, 0 readdir once warm       |
| Any other key (full rescan)           | 62 ms, 1,346 readdir               | 14 ms, 18 readdir                 |
| Open search (index build)             | 69 ms, 1,323 readdir               | 0.4 ms, 3 readdir                 |
| Codex mode, any key                   | 672 ms, **96.6 MB read**           | arrows: 0 I/O; rescan 7 ms / 0.3 MB |

Real TUI under a pty, 60 ↓ presses at about 33 Hz (simulated key repeat) on
the User tab: before, the screen **kept moving for 5.68 s after release**.
After: **0.02 s**.

Correctness:
- `npm test` passes: 36 tests, 30 existing plus 6 new.
- The search index, resolved bookmark roots and session preview labels hash
  identically between the old and new code, in both Claude and Codex mode.

### Tradeoffs and caveats
- **Staleness.**
  - Files changed by other programs while you're only scrolling show up on
    the next non-arrow key, not on the arrow press itself.
  - The plugin-dir list and glob-bookmark expansion can be up to about 30 s
    stale. A background refresh then repaints if anything changed.
  - Agent *file contents* are still re-read on every rescan.
- **Startup.** The first frame can show `Plugin (0)` (and search can lack
  glob-bookmark entries) until the background walk finishes. The screen
  repaints automatically when it does.
- **Memory.**
  - Memoized session previews: bounded by the session log.
  - Codex rollout index: one path per rollout file.
  - Regex caches: bounded by constant keyword lists.
  - Agent tag memo: weak, so it doesn't outlive the scan.
- **`.git` skip.** `findPluginAgentDirs` no longer descends into `.git` dirs.
  That's about 9% of the walk, and no agent dir can live there.
