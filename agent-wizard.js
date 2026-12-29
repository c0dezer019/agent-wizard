#!/usr/bin/env node
"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
const readline = require("readline");
const { spawnSync } = require("child_process");

const { TABS, tabsFor, BUILTIN_NAMES } = require("./lib/constants");
const { computeViewport, truncate, expandHome, isGlobPattern } = require("./lib/util");
const bgScan = require("./lib/bg-scan");
const { configFile, loadConfig, saveConfig, loadMode, saveMode } = require("./lib/config");
const {
  CLAUDE_PROVIDER,
  CODEX_PROVIDER,
  ANTIGRAVITY_PROVIDER,
  getProvider,
  nextProvider,
} = require("./lib/provider");
const {
  parseFrontmatter,
  loadAgentFile,
  findPluginAgentDirs,
  dedupeAgents,
  scanAll,
  buildSearchIndex,
  filterSearchIndex,
  excludeBookmarkMatch,
} = require("./lib/scan");
const { clearScreen } = require("./lib/theme");
const {
  setRaw,
  enterAltScreen,
  exitAltScreen,
  isInAltScreen,
  waitForKey,
  hasPendingKeys,
  triggerRepaint,
  resumeKeyCapture,
} = require("./lib/keys");
const { checkForUpdate, pruneStaleLocalTags } = require("./lib/update-notice");
const { computeVersion } = require("./lib/version");
const {
  detectImageProtocol,
  loadLogoBase64,
  loadSpellBase64,
} = require("./lib/image");
const {
  computeColumnWidths,
  listViewHeight,
  rowsFor,
  headerContentLines,
  renderList,
  getRecentReleaseNotes,
} = require("./lib/render");
const { showHelp, showHotkeys } = require("./lib/help");
const {
  runAgentSession,
  resumeSession,
  pickAgentAndResume,
  editAgent,
  deleteAgent,
  untrackPluginAgent,
  toggleTrackedPluginAgent,
  searchFlow,
  addProjectFolder,
  copyAgentFlow,
  viewFile,
  createFlow,
  buildManualTemplate,
  describeClaudeError,
  buildInteractivePrompt,
  buildTeamFlow,
  teamDetailFlow,
  deleteTeamFlow,
} = require("./lib/actions");

// ---------------------------------------------------------------------------
// Main loop
// ---------------------------------------------------------------------------

// Keys that only move the cursor / switch tabs — the scan result can't have
// changed, so they reuse it instead of re-walking the disk. Every other key
// (anything that can run an action, switch project/provider, etc.) rescans.
const NAV_ONLY_KEYS = new Set(["up", "down", "left", "right", "__resize__"]);

function stateKey(tabKey, projectMode) {
  if (tabKey !== "project") return tabKey;
  if (projectMode === "bookmarks") return "projectBookmarks";
  if (projectMode === "bookmark-project") return "projectBookmarkProject";
  return "project";
}

async function listLoop(initialProvider = CLAUDE_PROVIDER) {
  let cwd = process.cwd();
  let provider = initialProvider;
  let cfg = loadConfig(provider);
  const recentNotes = getRecentReleaseNotes(__dirname, 4);
  const version = computeVersion(__dirname);
  const protocol = detectImageProtocol();
  const logoBase64 = protocol ? loadLogoBase64(__dirname) : null;
  const imageLogo = logoBase64 ? { protocol, base64: logoBase64 } : null;
  const spellBase64 = protocol ? loadSpellBase64(__dirname) : null;
  let cwdAgentsDir = provider.projectAgentsDir(cwd);
  let selectedBookmarkRoot = null;
  let projectMode = "cwd";
  let tabIndex = 0;
  const selIndex = {
    project: 0,
    user: 0,
    plugin: 0,
    sessions: 0,
    teams: 0,
    projectBookmarks: 0,
    projectBookmarkProject: 0,
  };
  const scrollOffset = {
    project: 0,
    user: 0,
    plugin: 0,
    sessions: 0,
    teams: 0,
    projectBookmarks: 0,
    projectBookmarkProject: 0,
  };
  let status = "";
  // Last scanAll() result, reused across navigation-only keypresses.
  let data = null;
  let dataDirty = true;

  process.stdout.write(clearScreen());

  // Background walks (lib/bg-scan.js) for the plugin marketplace tree and
  // any glob bookmarks: start them now so neither the first frame nor the
  // first search open has to wait on them. When one lands with a changed
  // result, rescan + repaint.
  function prewarmScans() {
    const jobs = [];
    if (provider.hasPlugins) {
      // Same root scanAll()/buildSearchIndex() use (lib/scan.js).
      jobs.push({
        kind: "plugin-dirs",
        arg: path.join(os.homedir(), ".claude", "plugins", "marketplaces"),
      });
    }
    for (const entry of cfg.bookmarks || []) {
      const pattern = entry && typeof entry === "object" ? entry.glob : entry;
      if (typeof pattern === "string" && isGlobPattern(pattern))
        jobs.push({ kind: `bookmark-glob:${provider.id}`, arg: pattern });
    }
    bgScan.prewarm(jobs);
  }
  // Only poke the input loop when *this* loop is the one waiting for a key:
  // a synthetic key landing in a prompt/viewer/confirm screen could be read
  // as an answer. Otherwise dataDirty alone is enough — the next iteration
  // rescans once control comes back here.
  let waitingInMain = false;
  bgScan.onUpdate(() => {
    dataDirty = true;
    if (waitingInMain) triggerRepaint();
  });
  prewarmScans();

  function currentProjectAgentsDir() {
    if (projectMode === "bookmark-project" && selectedBookmarkRoot) {
      return provider.projectAgentsDir(selectedBookmarkRoot);
    }
    return cwdAgentsDir;
  }

  // The project directory an agent session should actually run in — cwd
  // normally, or the browsed bookmark project's root when in that mode.
  // Also what agent-wizard's own session log (Sessions tab) scopes to.
  function activeProjectRoot() {
    return path.dirname(path.dirname(currentProjectAgentsDir()));
  }

  function enterBookmarkProject(root) {
    if (root !== selectedBookmarkRoot) {
      selIndex.projectBookmarkProject = 0;
      scrollOffset.projectBookmarkProject = 0;
    }
    selectedBookmarkRoot = root;
    projectMode = "bookmark-project";
  }

  // Bundles what the team-builder flows (lib/actions.js) need to resolve
  // agent candidates and write orchestrator prompts — cwd/cwdAgentsDir/cfg
  // for buildSearchIndex, imageLogo/spellBase64 for the prompt widgets, the
  // active provider (Claude vs Codex — everything file-format/CLI-specific
  // downstream reads this), and the current scan `data` so a fresh "create
  // new agent" can target either project or user scope.
  function teamCtx(currentData) {
    return {
      cwd,
      cwdAgentsDir,
      projectRoot: activeProjectRoot(),
      cfg,
      imageLogo,
      spellBase64,
      provider,
      data: currentData,
    };
  }

  function jumpToProject(root) {
    try {
      process.chdir(root);
    } catch (err) {
      return `Failed to jump to ${root}: ${err.message}`;
    }
    cwd = process.cwd();
    cwdAgentsDir = provider.projectAgentsDir(cwd);
    selectedBookmarkRoot = null;
    projectMode = "cwd";
    selIndex.project = 0;
    scrollOffset.project = 0;
    return `Jumped to ${cwd}`;
  }

  // Switches provider mode at runtime. Config/bookmarks/teams/session
  // log are per-provider (see lib/config.js, lib/teams.js, lib/session-log.js)
  // so cfg is reloaded fresh; every tab's selection/scroll state resets to 0
  // rather than trying to carry over indices into what may be a
  // differently-shaped tab list (only Claude has a Plugin tab — see
  // lib/constants.js: tabsFor).
  function switchProvider(next) {
    provider = next;
    saveMode(provider.id);
    cfg = loadConfig(provider);
    cwdAgentsDir = provider.projectAgentsDir(cwd);
    selectedBookmarkRoot = null;
    projectMode = "cwd";
    tabIndex = 0;
    for (const k of Object.keys(selIndex)) selIndex[k] = 0;
    for (const k of Object.keys(scrollOffset)) scrollOffset[k] = 0;
    prewarmScans();
  }

  for (;;) {
    const tabs = tabsFor(provider);
    const tabKey = tabs[tabIndex];
    const sKey = stateKey(tabKey, projectMode);
    if (dataDirty || !data) {
      data = scanAll(cwd, currentProjectAgentsDir(), cfg, provider);
      dataDirty = false;
    }
    let rows = rowsFor(data, tabKey, projectMode, cfg, provider);
    if (selIndex[sKey] >= rows.length)
      selIndex[sKey] = Math.max(0, rows.length - 1);
    const viewHeight = listViewHeight(
      headerContentLines(data, recentNotes).length,
    );
    scrollOffset[sKey] = computeViewport(
      rows.length,
      selIndex[sKey],
      scrollOffset[sKey],
      viewHeight,
    );

    // Skip drawing while more keys are already queued (held arrow key
    // auto-repeat): only the final position is worth a frame, and not
    // drawing the in-between ones is what lets the cursor stop the moment
    // the key is released. status survives until a frame actually shows it.
    if (!hasPendingKeys()) {
      renderList(
        data,
        tabIndex,
        selIndex[sKey],
        scrollOffset[sKey],
        viewHeight,
        status,
        projectMode,
        cfg,
        recentNotes,
        imageLogo,
        version,
        provider,
        rows,
      );
      status = "";
    }

    setRaw(true);
    waitingInMain = true;
    const key = await waitForKey();
    waitingInMain = false;
    if (!NAV_ONLY_KEYS.has(key.name)) dataDirty = true;

    if ((key.ctrl && key.name === "c") || key.name === "q") return;
    else if (key.name === "left")
      tabIndex = (tabIndex + tabs.length - 1) % tabs.length;
    else if (key.name === "right") tabIndex = (tabIndex + 1) % tabs.length;
    else if (key.str === "p") switchProvider(nextProvider(provider));
    else if (key.name === "up") {
      let next = Math.max(0, selIndex[sKey] - 1);
      while (next > 0 && rows[next] && rows[next].kind === "section")
        next -= 1;
      selIndex[sKey] = next;
    } else if (key.name === "down") {
      let next = Math.min(rows.length - 1, selIndex[sKey] + 1);
      while (next < rows.length - 1 && rows[next] && rows[next].kind === "section")
        next += 1;
      selIndex[sKey] = next;
    }
    else if (
      key.name === "escape" &&
      tabKey === "project" &&
      projectMode === "bookmark-project"
    ) {
      projectMode = "bookmarks";
    } else if (key.name === "b" && tabKey === "project") {
      if (projectMode === "cwd") {
        projectMode = selectedBookmarkRoot ? "bookmark-project" : "bookmarks";
      } else if (projectMode === "bookmarks") {
        selectedBookmarkRoot = null;
        projectMode = "cwd";
      } else {
        projectMode = "cwd";
      }
    } else if (
      key.name === "d" &&
      tabKey === "project" &&
      projectMode === "bookmarks"
    ) {
      const row = rows[selIndex[sKey]];
      if (row && row.kind === "bookmark") {
        if (row.pattern) {
          excludeBookmarkMatch(cfg, row.pattern, row.root);
          status = `Removed ${row.root} from ${row.pattern}`;
        } else {
          cfg.bookmarks = cfg.bookmarks.filter((b) => b !== row.root);
          status = `Removed bookmark: ${row.root}`;
        }
        saveConfig(cfg, provider);
        if (row.root === selectedBookmarkRoot) selectedBookmarkRoot = null;
      }
    } else if (
      key.name === "g" &&
      tabKey === "project" &&
      projectMode === "bookmarks"
    ) {
      const row = rows[selIndex[sKey]];
      if (row && row.kind === "bookmark") status = jumpToProject(row.root);
    } else if (key.name === "return") {
      rows = rowsFor(data, tabKey, projectMode, cfg, provider);
      const row = rows[selIndex[sKey]];
      if (row) {
        if (tabKey === "sessions") {
          if (row.kind === "session") status = resumeSession(row, undefined, provider);
        } else if (tabKey === "project" && projectMode === "bookmarks") {
          if (row.kind === "add-bookmark") {
            const picked = await addProjectFolder(cwd, cfg, provider);
            if (picked && !picked.isGlob) enterBookmarkProject(picked.root);
          } else if (row.kind === "bookmark") {
            enterBookmarkProject(row.root);
          }
        } else if (tabKey === "teams") {
          if (row.kind === "new-team") status = await buildTeamFlow(teamCtx(data));
          else if (row.kind === "team")
            status = await teamDetailFlow(row.teamId, teamCtx(data));
        } else if (row.kind === "new") {
          status = (await createFlow(data, tabKey, imageLogo, spellBase64, provider)).note;
        } else if (!row.virtual) {
          status = runAgentSession(row, activeProjectRoot(), provider);
        }
      }
    } else if (key.str === "a" && tabKey === "sessions") {
      rows = rowsFor(data, tabKey, projectMode, cfg, provider);
      const row = rows[selIndex[sKey]];
      if (row && row.kind === "session")
        status = await pickAgentAndResume(row, data, provider);
    } else if (key.name === "v") {
      rows = rowsFor(data, tabKey, projectMode, cfg, provider);
      const row = rows[selIndex[sKey]];
      if (row && !row.virtual) await viewFile(row);
    } else if (key.name === "e" && data[tabKey].writable) {
      rows = rowsFor(data, tabKey, projectMode, cfg, provider);
      const row = rows[selIndex[sKey]];
      if (row && !row.virtual) status = await editAgent(row);
    } else if (key.name === "x" && data[tabKey].writable) {
      rows = rowsFor(data, tabKey, projectMode, cfg, provider);
      const row = rows[selIndex[sKey]];
      if (row && !row.virtual) {
        status = row.linked
          ? untrackPluginAgent(cfg, row, provider)
          : await deleteAgent(row, provider);
      }
    } else if (key.name === "x" && tabKey === "teams") {
      rows = rowsFor(data, tabKey, projectMode, cfg, provider);
      const row = rows[selIndex[sKey]];
      if (row && row.kind === "team")
        status = await deleteTeamFlow(row.teamId, teamCtx(data));
    } else if (
      key.name === "c" &&
      !(tabKey === "project" && projectMode === "bookmarks")
    ) {
      rows = rowsFor(data, tabKey, projectMode, cfg, provider);
      const row = rows[selIndex[sKey]];
      if (row && !row.virtual) status = await copyAgentFlow(row, cwd, cfg, provider);
    } else if (key.str === "u" && tabKey === "plugin") {
      rows = rowsFor(data, tabKey, projectMode, cfg, provider);
      const row = rows[selIndex[sKey]];
      if (row && !row.virtual) status = toggleTrackedPluginAgent(cfg, row, provider);
    } else if (key.str === "/") {
      await searchFlow(cwd, cwdAgentsDir, cfg, provider, data);
    } else if (key.str === "?") {
      await showHelp(provider);
    } else if (key.name === "h") {
      await showHotkeys(provider);
    }
  }
}

function runUpdate() {
  const repoDir = __dirname;
  if (!fs.existsSync(path.join(repoDir, ".git"))) {
    console.error(
      `error: ${repoDir} is not a git checkout (no .git found) — can't update.`,
    );
    process.exit(1);
  }
  console.log(`Updating agent-wizard in ${repoDir}...`);
  const branchRes = spawnSync(
    "git",
    ["-C", repoDir, "symbolic-ref", "--short", "HEAD"],
    { encoding: "utf8" },
  );
  const branch = branchRes.status === 0 ? branchRes.stdout.trim() : "";
  const fetchArgs = branch
    ? ["-C", repoDir, "fetch", "--tags", "origin", branch]
    : ["-C", repoDir, "fetch", "--tags"];
  const fetchRes = spawnSync("git", fetchArgs, { stdio: "inherit" });
  if (fetchRes.error) {
    console.error(`error: failed to run git: ${fetchRes.error.message}`);
    process.exit(1);
  }
  pruneStaleLocalTags(repoDir);
  const pullArgs = branch
    ? ["-C", repoDir, "pull", "origin", branch]
    : ["-C", repoDir, "pull"];
  const res = spawnSync("git", pullArgs, { stdio: "inherit" });
  if (res.error) {
    console.error(`error: failed to run git: ${res.error.message}`);
    process.exit(1);
  }
  process.exit(res.status ?? 0);
}

function checkWindowsTerminalRecommendation() {
  if (process.platform !== "win32") return Promise.resolve();
  if (process.env.AGENT_WIZARD_SKIP_TERM_CHECK) return Promise.resolve();
  const inWindowsTerminal = Boolean(process.env.WT_SESSION);
  const inWezTerm = process.env.TERM_PROGRAM === "WezTerm";
  if (inWindowsTerminal || inWezTerm) return Promise.resolve();

  console.log(
    [
      "",
      "agent-wizard works best in Windows Terminal (recommended) or WezTerm.",
      "You're running in a different console — the TUI will still work, but",
      "rendering may be inconsistent, and neither the logo image nor spell",
      "animation will show (Windows Terminal never renders these either;",
      "WezTerm is the only Windows terminal that supports both).",
      "",
      "  Windows Terminal: https://aka.ms/terminal",
      "  WezTerm:          https://wezterm.org",
      "",
      "Set AGENT_WIZARD_SKIP_TERM_CHECK=1 to silence this in future.",
      "",
      "Press any key to continue anyway...",
    ].join("\n"),
  );
  return new Promise((resolve) => {
    setRaw(true);
    process.stdin.once("data", () => {
      setRaw(false);
      resolve();
    });
  });
}

// CLI flags (--claude/--codex/--agy) pick the mode for this launch only — they
// don't overwrite the persisted mode.json (see lib/config.js: loadMode/
// saveMode), so the next plain launch still reopens in whatever mode was
// last active via the in-app 'p' toggle.
function initialProviderFromArgv(argv) {
  if (argv.includes("--codex")) return CODEX_PROVIDER;
  if (argv.includes("--claude")) return CLAUDE_PROVIDER;
  if (argv.includes("--agy") || argv.includes("--antigravity")) return ANTIGRAVITY_PROVIDER;
  return getProvider(loadMode());
}

async function main() {
  if (!process.stdin.isTTY) {
    console.error(
      "agent-wizard needs an interactive terminal (TTY). Run it directly, not piped.",
    );
    process.exit(1);
  }
  // Interactive session only: cache/background the slow directory walks.
  bgScan.enable();
  await checkWindowsTerminalRecommendation();
  checkForUpdate();
  readline.emitKeypressEvents(process.stdin);
  resumeKeyCapture();
  enterAltScreen();
  process.stdout.on("resize", () => {
    process.stdout.write(clearScreen());
    triggerRepaint();
  });
  try {
    await listLoop(initialProviderFromArgv(process.argv));
  } finally {
    process.stdout.removeListener("resize", triggerRepaint);
    exitAltScreen();
    setRaw(false);
  }
  process.exit(0);
}

process.on("exit", () => {
  try {
    setRaw(false);
    // eslint-disable-next-line no-empty
  } catch {}
  if (isInAltScreen()) process.stdout.write("\x1B[?25h\x1B[?1049l");
});

module.exports = {
  parseFrontmatter,
  loadAgentFile,
  findPluginAgentDirs,
  dedupeAgents,
  computeViewport,
  computeColumnWidths,
  truncate,
  scanAll,
  buildSearchIndex,
  filterSearchIndex,
  expandHome,
  configFile,
  loadConfig,
  saveConfig,
  BUILTIN_NAMES,
  buildManualTemplate,
  describeClaudeError,
  buildInteractivePrompt,
};

const USAGE = `Usage: lsagents [options]

Options:
  --claude       Launch in Claude mode (this run only)
  --codex        Launch in Codex mode (this run only)
  --agy          Launch in Antigravity mode (this run only; or --antigravity)
  --update       Update agent-wizard to the latest version
  -v, --version  Print the installed version
  -h, --help     Show this help message

Run with no options to launch the TUI in the last-used mode.`;

if (require.main === module) {
  if (process.argv.includes("--help") || process.argv.includes("-h")) {
    console.log(USAGE);
    process.exit(0);
  } else if (process.argv.includes("--version") || process.argv.includes("-v")) {
    console.log(computeVersion(__dirname) || "unknown (not a git checkout)");
    process.exit(0);
  } else if (process.argv.includes("--update")) {
    runUpdate();
  } else {
    main().catch((err) => {
      try {
        exitAltScreen();
        setRaw(false);
        // eslint-disable-next-line no-empty
      } catch {}
      console.error(err);
      process.exit(1);
    });
  }
}
