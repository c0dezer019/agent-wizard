# Graph Report - .  (2026-08-08)

## Corpus Check
- Corpus is ~49,203 words - fits in a single context window. You may not need a graph.

## Summary
- 418 nodes · 1029 edges · 29 communities (24 shown, 5 thin omitted)
- Extraction: 84% EXTRACTED · 16% INFERRED · 0% AMBIGUOUS · INFERRED: 163 edges (avg confidence: 0.5)
- Token cost: 21,793 input · 2,231 output

## Community Hubs (Navigation)
- Agent Actions Core
- UI Rendering & Prompts
- Test Suite
- Agent Scanning & Sessions
- Key Input & Update Notices
- App Entry & Bootstrap
- Team Management
- Stack Detection
- Agent CRUD & Search
- Config & Provider Resolution
- Codex Session Reading
- Terminal Image Rendering
- Claude Session Reading
- Package Manifest
- Version Computation
- Install Script (sh)
- lsagents CLI
- Main Screen Asset
- Team Screen Asset
- Promote-to-Lead Design Doc

## God Nodes (most connected - your core abstractions)
1. `listLoop()` - 38 edges
2. `askLine()` - 21 edges
3. `teamDetailFlow()` - 19 edges
4. `setRaw()` - 19 edges
5. `renderList()` - 19 edges
6. `searchFlow()` - 18 edges
7. `createFlow()` - 17 edges
8. `buildSearchIndex()` - 17 edges
9. `buildTeamFlow()` - 16 edges
10. `clearScreen()` - 16 edges

## Surprising Connections (you probably didn't know these)
- `listLoop()` --calls--> `addProjectFolder()`  [EXTRACTED]
  agent-wizard.js → lib/actions.js
- `listLoop()` --calls--> `buildTeamFlow()`  [EXTRACTED]
  agent-wizard.js → lib/actions.js
- `listLoop()` --calls--> `copyAgentFlow()`  [EXTRACTED]
  agent-wizard.js → lib/actions.js
- `listLoop()` --calls--> `createFlow()`  [EXTRACTED]
  agent-wizard.js → lib/actions.js
- `listLoop()` --calls--> `deleteTeamFlow()`  [EXTRACTED]
  agent-wizard.js → lib/actions.js

## Import Cycles
- None detected.

## Communities (29 total, 5 thin omitted)

### Community 0 - "Agent Actions Core"
Cohesion: 0.06
Nodes (58): ADD_AGENT_INTERACTIVE_PROMPT_FILE, ADD_AGENT_INTERACTIVE_PROMPT_FILE_CODEX, ADD_AGENT_PROMPT_FILE, ADD_AGENT_PROMPT_FILE_CODEX, addProjectFolder(), { askLine, askMultiline, openEditor, pickOption, BACK }, assignAgentToSlot(), buildAssignablePool() (+50 more)

### Community 1 - "UI Rendering & Prompts"
Cohesion: 0.09
Nodes (55): viewFile(), { clearScreen, bold, dim }, hotkeyText(), showHelp(), showHotkeys(), { waitForKey, setRaw }, renderSpellEscape(), NON_TEXT_KEY_NAMES (+47 more)

### Community 2 - "Test Suite"
Cohesion: 0.06
Nodes (44): assert, { buildSearchIndex }, { CODEX_PROVIDER }, fs, path, {
  resolveRef,
  buildRosterBlock,
  regenerateOrchestratorPrompt,
  stripOrchestratorPromptBlock,
  buildAssignablePool,
}, test, withIsolation() (+36 more)

### Community 3 - "Agent Scanning & Sessions"
Cohesion: 0.08
Nodes (37): buildSearchIndex(), { CLAUDE_PROVIDER }, dedupeAgents(), { detectStackTags }, findPluginAgentDirs(), formatSessionRow(), parseFrontmatter(), { stripQuotes } (+29 more)

### Community 4 - "Key Input & Update Notices"
Cohesion: 0.14
Nodes (28): checkWindowsTerminalRecommendation(), main(), runUpdate(), logLaunch(), resumeSession(), runAgentSession(), runClaudeInteractive(), enterAltScreen() (+20 more)

### Community 5 - "App Entry & Bootstrap"
Cohesion: 0.09
Nodes (22): { checkForUpdate, pruneStaleLocalTags }, { CLAUDE_PROVIDER, CODEX_PROVIDER, getProvider }, { clearScreen }, {
  computeColumnWidths,
  listViewHeight,
  rowsFor,
  headerContentLines,
  renderList,
  getRecentReleaseNotes,
}, { computeVersion }, { computeViewport, truncate, expandHome }, { configFile, loadConfig, saveConfig, loadMode, saveMode }, {
  detectImageProtocol,
  loadLogoBase64,
  loadSpellBase64,
} (+14 more)

### Community 6 - "Team Management"
Cohesion: 0.21
Nodes (21): buildTeamFlow(), deleteTeamFlow(), teamDetailFlow(), addMember(), { CLAUDE_PROVIDER }, createTeam(), deleteTeam(), fs (+13 more)

### Community 7 - "Stack Detection"
Cohesion: 0.15
Nodes (21): agentStackTags(), detectStackTags(), fs, isRecommended(), isRecommendedOrchestrator(), LEAD_PHRASES, LEAD_STEMS, LEAD_WORDS (+13 more)

### Community 8 - "Agent CRUD & Search"
Cohesion: 0.19
Nodes (17): listLoop(), stateKey(), deleteAgent(), editAgent(), pickAgentAndResume(), searchFlow(), toggleTrackedPluginAgent(), trackPluginAgent() (+9 more)

### Community 9 - "Config & Provider Resolution"
Cohesion: 0.19
Nodes (12): initialProviderFromArgv(), { CLAUDE_PROVIDER }, configFile(), fs, loadConfig(), loadMode(), modeFile(), os (+4 more)

### Community 10 - "Codex Session Reading"
Cohesion: 0.26
Nodes (12): codexSessionsRoot(), detectSessionId(), findRolloutFileForSession(), fs, listRolloutFiles(), os, path, readJsonlEntries() (+4 more)

### Community 11 - "Terminal Image Rendering"
Cohesion: 0.19
Nodes (11): computeLogoGutter(), detectImageProtocol(), { ESC }, fs, itermImageEscape(), kittyImageEscape(), loadSpellBase64(), { MIN_DESC_WIDTH } (+3 more)

### Community 12 - "Claude Session Reading"
Cohesion: 0.26
Nodes (11): claudeProjectDir(), claudeProjectsRoot(), detectSessionId(), encodeProjectPath(), { expandHome, truncate }, fs, os, path (+3 more)

### Community 13 - "Package Manifest"
Cohesion: 0.17
Nodes (11): bin, lsagents, description, engines, node, license, main, name (+3 more)

### Community 14 - "Version Computation"
Cohesion: 0.29
Nodes (10): commitsSinceTag(), computeVersion(), computeVersionFromCommits(), fs, getCommits(), getLatestTag(), isWorkingTreeDirty(), parseConventionalHeader() (+2 more)

## Knowledge Gaps
- **154 isolated node(s):** `fs`, `path`, `readline`, `{ spawnSync }`, `{ TABS, tabsFor, BUILTIN_NAMES }` (+149 more)
  These have ≤1 connection - possible missing edges or undocumented components.
- **5 thin communities (<3 nodes) omitted from report** — run `graphify query` to explore isolated nodes.

## Suggested Questions
_Questions this graph is uniquely positioned to answer:_

- **Why does `truncate()` connect `UI Rendering & Prompts` to `Agent Actions Core`, `Agent Scanning & Sessions`, `App Entry & Bootstrap`, `Codex Session Reading`, `Claude Session Reading`?**
  _High betweenness centrality (0.031) - this node is a cross-community bridge._
- **Why does `buildSearchIndex()` connect `Agent Scanning & Sessions` to `Agent Actions Core`, `Test Suite`, `App Entry & Bootstrap`, `Team Management`, `Agent CRUD & Search`?**
  _High betweenness centrality (0.016) - this node is a cross-community bridge._
- **Why does `computeVersion()` connect `Version Computation` to `Agent CRUD & Search`, `App Entry & Bootstrap`?**
  _High betweenness centrality (0.012) - this node is a cross-community bridge._
- **What connects `fs`, `path`, `readline` to the rest of the system?**
  _154 weakly-connected nodes found - possible documentation gaps or missing edges._
- **Should `Agent Actions Core` be split into smaller, more focused modules?**
  _Cohesion score 0.06428988895382817 - nodes in this community are weakly interconnected._
- **Should `UI Rendering & Prompts` be split into smaller, more focused modules?**
  _Cohesion score 0.08591466978375219 - nodes in this community are weakly interconnected._
- **Should `Test Suite` be split into smaller, more focused modules?**
  _Cohesion score 0.059506531204644414 - nodes in this community are weakly interconnected._