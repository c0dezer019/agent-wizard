"use strict";

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { spawn, spawnSync } = require("child_process");

const {
  isDir,
  expandHome,
  wrapText,
  computeViewport,
  isGlobPattern,
  expandGlobDirs,
  truncate,
} = require("./util");
const { saveConfig } = require("./config");
const {
  buildSearchIndex,
  buildSearchIndexFromScan,
  filterSearchIndex,
  resolveBookmarkEntries,
} = require("./scan");
const { clearScreen } = require("./theme");
const {
  waitForKey,
  hasPendingKeys,
  triggerRepaint,
  setRaw,
  exitAltScreen,
  enterAltScreen,
  pauseKeyCapture,
  resumeKeyCapture,
  NON_TEXT_KEY_NAMES,
} = require("./keys");
const { pickSpellSlot } = require("./image");
const bgScan = require("./bg-scan");
const { renderSearch, renderViewer } = require("./render");
const { askLine, askMultiline, openEditor, pickOption, BACK } = require("./prompts");
const {
  loadSessionLog,
  upsertSessionRecord,
  removeSessionRecord,
} = require("./session-log");
const { rankOrchestratorCandidates, rankSeniorityCandidates } = require("./detect");
const { CLAUDE_PROVIDER, agentBaseName } = require("./provider");
const {
  loadTeams,
  saveTeams,
  createTeam,
  deleteTeam,
  renameTeam,
  setOrchestrator,
  addMember,
  removeMember,
  getTeam,
  teamByName,
  teamsForProject,
  makeAgentRef,
} = require("./teams");

const ADD_AGENT_PROMPT_FILE = path.join(__dirname, "..", "add_agent.md");
const ADD_AGENT_INTERACTIVE_PROMPT_FILE = path.join(
  __dirname,
  "..",
  "finish_agent_interactive.md",
);
const PROMOTE_PROMPT_FILE = path.join(__dirname, "..", "promote_to_lead.md");
// Every non-Claude provider has its own copy of each prompt: <name>.<id>.md.
function promptFile(provider, claudeFile) {
  return provider.id === "claude"
    ? claudeFile
    : claudeFile.replace(/\.md$/, `.${provider.id}.md`);
}

function autoDraftLabel(provider) {
  return `Auto-draft with ${provider.cli} ${provider.id === "codex" ? "exec" : "-p"}`;
}

// Path of an existing agent file called `name` in `dir`, or null.
function existingAgentFile(dir, name, provider) {
  const candidates = [path.join(dir, `${name}${provider.ext}`)];
  if (provider.nestedFile) candidates.push(path.join(dir, name, provider.nestedFile));
  return candidates.find((f) => fs.existsSync(f)) || null;
}

// Deletes an agent file, plus its own folder for the <name>/agent.md layout
// when nothing else (references/, ...) is left in it.
function removeAgentFile(file, provider = CLAUDE_PROVIDER) {
  fs.unlinkSync(file);
  const dir = path.dirname(file);
  if (path.basename(file) !== provider.nestedFile || path.basename(dir) === "agents") return;
  try {
    fs.rmdirSync(dir);
    // eslint-disable-next-line no-empty
  } catch {}
}

// ---------------------------------------------------------------------------
// Actions: view, edit, delete, track/copy, search, and agent creation
// ---------------------------------------------------------------------------

async function viewFile(agent) {
  let scroll = 0;
  for (;;) {
    const rows = process.stdout.rows || 24;
    const cols = process.stdout.columns || 80;
    const viewHeight = Math.max(3, rows - 5);
    const lines = wrapText(agent.raw, cols);
    scroll = Math.min(scroll, Math.max(0, lines.length - viewHeight));
    renderViewer(agent, lines, scroll, viewHeight);
    setRaw(true);
    const key = await waitForKey();
    if (key.name === "up") scroll = Math.max(0, scroll - 1);
    else if (key.name === "down")
      scroll = Math.min(Math.max(0, lines.length - viewHeight), scroll + 1);
    else if (key.name === "pageup") scroll = Math.max(0, scroll - viewHeight);
    else if (key.name === "pagedown")
      scroll = Math.min(
        Math.max(0, lines.length - viewHeight),
        scroll + viewHeight,
      );
    else if (key.name === "escape" || key.name === "q" || key.name === "return")
      return;
    else if (key.ctrl && key.name === "c") process.exit(0);
  }
}

// The Sessions tab is backed by agent-wizard's own log (lib/session-log.js).
// A record is written *before* the spawn whenever the ID is already known
// (resume, or a provider that accepts a preset ID): closing the terminal or
// rebooting kills the wizard inside spawnSync, so nothing after it runs.
//
// After the spawn returns, the newest transcript touched since `since` is
// checked as well. It differs from `knownId` after `/clear`. A fresh Codex
// launch has no preset ID, so a helper logs it while it runs.
function logExit(cwd, since, agentName, provider, knownId) {
  if (knownId) upsertSessionRecord({ sessionId: knownId, cwd, agentName }, provider);
  const detected = provider.detectSessionId(cwd, since);
  if (!detected || detected === knownId) return;
  // An already-logged ID here is likely another session running in the same
  // folder; leave its record (and agent name) alone.
  if (knownId && loadSessionLog(provider).some((s) => s.sessionId === detected)) return;
  upsertSessionRecord({ sessionId: detected, cwd, agentName }, provider);
}

// For a provider that can't preset an ID: log the session from a detached
// helper as soon as it appears (see lib/session-watch.js).
function startSessionWatcher(cwd, since, agentName, provider) {
  if (!provider.detectNewSessionId) return null;
  const watcher = spawn(
    process.execPath,
    [
      path.join(__dirname, "session-watch.js"),
      provider.id,
      cwd,
      String(since),
      agentName,
      String(process.pid),
    ],
    { detached: true, stdio: "ignore", windowsHide: true },
  );
  // Best effort: logExit still records the session if the helper can't run.
  watcher.on("error", () => {});
  watcher.unref();
  return watcher;
}

function runAgentSession(agent, cwd, provider = CLAUDE_PROVIDER) {
  exitAltScreen();
  setRaw(false);
  pauseKeyCapture();
  const sessionId = provider.supportsPresetSessionId ? crypto.randomUUID() : null;
  const { cmd, args } = provider.runArgs(agent.name, sessionId);
  const startLabel =
    provider.id === "codex"
      ? `Starting codex (using the "${agent.name}" agent persona for this session)`
      : `Starting ${provider.cli} --agent ${agent.name}`;
  process.stdout.write(
    `\n${startLabel} (exit the session normally to return to the wizard)...\n\n`,
  );

  const since = Date.now();
  if (sessionId) upsertSessionRecord({ sessionId, cwd, agentName: agent.name }, provider);
  const watcher = startSessionWatcher(cwd, since, agent.name, provider);
  const res = spawnSync(cmd, args, {
    stdio: "inherit",
    shell: process.platform === "win32",
    cwd,
  });
  if (watcher) watcher.kill();
  resumeKeyCapture();
  enterAltScreen();
  const started = sessionId && provider.hasTranscript(cwd, sessionId);
  if (sessionId && !started) removeSessionRecord(sessionId, provider);
  if (res.error)
    return `Could not launch "${cmd} ${args[0] || ""}": ${res.error.message}`;
  const knownId = started
    ? sessionId
    : provider.detectNewSessionId?.(cwd, since) || null;
  logExit(cwd, since, agent.name, provider, knownId);
  return "";
}

// Resumes a past session from agent-wizard's own log (lib/session-log.js).
// Mirrors runAgentSession's foreground-spawn pattern. `agentOverride` has
// three distinct states (Claude only — see provider.supportsResumeAgentOverride):
//   undefined -> "same as before": --agent <session.agentName> passed if the
//                log has one (Claude Code does not reliably restore it on
//                --resume by itself); the log's agentName is unchanged.
//   null      -> "no agent" chosen explicitly: no --agent passed (no
//                documented way to force-clear an agent Claude Code may
//                restore), but the log now records no agent.
//   string    -> override: --agent <name> passed, log records that name.
// Codex's `resume` subcommand has no per-session agent flag at all — resuming
// in Codex mode always just reopens the transcript, agentOverride is ignored.
function resumeAgentName(session, agentOverride) {
  return agentOverride === undefined ? session.agentName : agentOverride;
}

function resumeInvocationArgs(session, agentOverride, provider = CLAUDE_PROVIDER) {
  const agentName = resumeAgentName(session, agentOverride);
  return provider.resumeArgs(
    session.sessionId,
    provider.supportsResumeAgentOverride && agentName ? agentName : undefined,
  );
}

function resumeSession(session, agentOverride, provider = CLAUDE_PROVIDER) {
  exitAltScreen();
  setRaw(false);
  pauseKeyCapture();
  const agentName = resumeAgentName(session, agentOverride);
  const args = resumeInvocationArgs(session, agentOverride, provider);
  const label = `${provider.cli} ${args.join(" ")}`;
  process.stdout.write(`\nResuming (${label})...\n`);
  process.stdout.write(
    "(exit the session normally to return to the wizard)\n\n",
  );

  const since = Date.now();
  const record = { sessionId: session.sessionId, cwd: session.cwd };
  const previous = loadSessionLog(provider).find((s) => s.sessionId === session.sessionId);
  upsertSessionRecord({ ...record, agentName }, provider);
  const res = spawnSync(provider.cli, args, {
    stdio: "inherit",
    shell: process.platform === "win32",
    cwd: session.cwd,
  });
  resumeKeyCapture();
  enterAltScreen();
  if (res.error) {
    // Nothing ran, so don't keep an agent override that never applied.
    if (previous) upsertSessionRecord({ ...record, agentName: previous.agentName }, provider);
    return `Could not resume session ${session.sessionId}: ${res.error.message}`;
  }
  logExit(session.cwd, since, agentName, provider, session.sessionId);
  return "";
}

// Lets the user override which agent to resume a session under, instead of
// the default (same agent it last used). Pulls the combined agent list from
// whatever's already been scanned this tick (project + user only — plugin
// agents aren't directly runnable/relevant here). Codex has no per-session
// agent flag on resume (see provider.supportsResumeAgentOverride) — the
// picker doesn't apply there, so this just resumes directly.
async function pickAgentAndResume(session, data, provider = CLAUDE_PROVIDER) {
  if (!provider.supportsResumeAgentOverride) return resumeSession(session, undefined, provider);

  const seen = new Set();
  const names = [];
  for (const scope of [data.project, data.user]) {
    for (const agent of scope.agents) {
      if (!seen.has(agent.name)) {
        seen.add(agent.name);
        names.push(agent.name);
      }
    }
  }
  const SAME_AS_BEFORE = `Same as before (${session.agentName || "no agent"})`;
  const NO_AGENT = "(no agent — best effort, see below)";
  const options = [SAME_AS_BEFORE, NO_AGENT, ...names.sort()];
  const choice = await pickOption(
    `Resume ${session.sessionId.slice(0, 8)}… as which agent?`,
    [`Previously: ${session.agentName || "no agent"}`],
    options,
  );
  if (choice === null) return "Resume cancelled.";
  const agentOverride =
    choice === SAME_AS_BEFORE ? undefined : choice === NO_AGENT ? null : choice;
  return resumeSession(session, agentOverride, provider);
}

async function editAgent(agent) {
  const { editor, res } = openEditor(agent.file);
  if (res.error)
    return `Could not launch editor "${editor}": ${res.error.message}`;
  return `Edited ${path.basename(agent.file)} with ${editor}.`;
}

async function deleteAgent(agent, provider = CLAUDE_PROVIDER) {
  const typed = await askLine(
    `Type "${agent.name}" to confirm delete (anything else cancels): `,
  );
  if (typed !== agent.name) return "Delete cancelled.";
  removeAgentFile(agent.file, provider);
  return `Deleted ${path.basename(agent.file)}.`;
}

function untrackPluginAgent(cfg, agent, provider = CLAUDE_PROVIDER) {
  cfg.trackedPluginAgents = cfg.trackedPluginAgents.filter(
    (fp) => fp !== agent.file,
  );
  saveConfig(cfg, provider);
  return `Untracked ${agent.name} from User tab (plugin file itself untouched).`;
}

function trackPluginAgent(cfg, agent, provider = CLAUDE_PROVIDER) {
  if (!cfg.trackedPluginAgents.includes(agent.file))
    cfg.trackedPluginAgents.push(agent.file);
  saveConfig(cfg, provider);
  return `Tracked ${agent.name} into User tab — editing it there edits this plugin file directly (only do this for a plugin you own/are developing).`;
}

function toggleTrackedPluginAgent(cfg, agent, provider = CLAUDE_PROVIDER) {
  return cfg.trackedPluginAgents.includes(agent.file)
    ? untrackPluginAgent(cfg, agent, provider)
    : trackPluginAgent(cfg, agent, provider);
}

// `scanData` is the main list loop's most recent scanAll() result — reused
// to seed the index so opening search doesn't re-walk/re-parse the cwd
// project dir, user dir, and plugin marketplaces a second time right after
// the main loop just did exactly that (this was the source of the visible
// load-time lag). Only bookmarked project folders still need a fresh look,
// since scanAll only knows about the currently active project. Falls back to
// a full buildSearchIndex() if no scanData is passed (e.g. direct callers).
async function searchFlow(cwd, cwdAgentsDir, cfg, provider = CLAUDE_PROVIDER, scanData = null) {
  let query = "";
  let selIndex = 0;
  let scrollOffset = 0;
  let status = "";
  let index = scanData
    ? buildSearchIndexFromScan(scanData, cwd, cfg, provider)
    : buildSearchIndex(cwd, cwdAgentsDir, cfg, provider);
  // If a background walk (glob bookmarks / plugin dirs, lib/bg-scan.js) was
  // still running when search opened, the index above is missing its
  // entries — rebuild and repaint once it lands instead of blocking on it.
  // Repaint only while this loop itself is waiting for a key — never inject
  // a synthetic key into the Tab menu / viewer / confirm prompts it opens.
  let indexStale = false;
  let waitingInSearch = false;
  const offBgUpdate = bgScan.onUpdate(() => {
    indexStale = true;
    if (waitingInSearch) triggerRepaint();
  });
  try {
    for (;;) {
      if (indexStale) {
        indexStale = false;
        index = buildSearchIndex(cwd, cwdAgentsDir, cfg, provider);
      }
      const results = filterSearchIndex(index, query);
      if (selIndex >= results.length) selIndex = Math.max(0, results.length - 1);
      const termRows = process.stdout.rows || 24;
      const viewHeight = Math.max(3, termRows - (status ? 10 : 8));
      scrollOffset = computeViewport(
        results.length,
        selIndex,
        scrollOffset,
        viewHeight,
      );
      // Skip frames while more keys are queued (held arrow / fast typing).
      if (!hasPendingKeys()) {
        renderSearch(query, results, selIndex, scrollOffset, viewHeight, status);
        status = "";
      }

      setRaw(true);
      waitingInSearch = true;
      const key = await waitForKey();
      waitingInSearch = false;
      const row = results[selIndex];
      if (key.ctrl && key.name === "c") process.exit(0);
      else if (key.name === "escape") return;
      else if (key.name === "up") selIndex = Math.max(0, selIndex - 1);
      else if (key.name === "down")
        selIndex = Math.min(results.length - 1, selIndex + 1);
      else if (key.name === "return" || key.name === "enter") {
        if (row) status = runAgentSession(row, row.root || cwd, provider);
      } else if (key.name === "tab") {
        if (row) {
          const deleteLabel = row.linked ? "Untrack from User tab" : "Delete";
          const trackLabel = cfg.trackedPluginAgents.includes(row.file)
            ? "Untrack from User tab"
            : "Track into User tab";
          const copyLabel = "Copy to project…";
          const options = row.writable
            ? ["Launch", "View", "Edit", deleteLabel, copyLabel]
            : row.scopeKind === "plugin"
              ? ["Launch", "View", trackLabel, copyLabel]
              : ["Launch", "View", copyLabel];
          const choice = await pickOption(
            row.name,
            [`[${row.scopeKind}] ${row.label}`, row.description],
            options,
          );
          if (choice === "Launch") status = runAgentSession(row, row.root || cwd, provider);
          else if (choice === "View") await viewFile(row);
          else if (choice === "Edit") status = await editAgent(row);
          else if (choice === copyLabel)
            status = await copyAgentFlow(row, cwd, cfg, provider);
          else if (row.writable && choice === deleteLabel) {
            status = row.linked
              ? untrackPluginAgent(cfg, row, provider)
              : await deleteAgent(row, provider);
          } else if (row.scopeKind === "plugin" && choice === trackLabel) {
            status = toggleTrackedPluginAgent(cfg, row, provider);
          }
          if (choice !== "Launch" && choice !== "View") {
            index = buildSearchIndex(cwd, cwdAgentsDir, cfg, provider);
          }
        }
      } else if (key.name === "backspace") {
        query = query.slice(0, -1);
        selIndex = 0;
      } else if (
        key.str &&
        !key.ctrl &&
        !key.meta &&
        !NON_TEXT_KEY_NAMES.has(key.name) &&
        !key.str.startsWith("\x1B")
      ) {
        query += key.str;
        selIndex = 0;
      }
    }
  } finally {
    offBgUpdate();
  }
}

async function addProjectFolder(cwd, cfg, provider = CLAUDE_PROVIDER) {
  const typed = await askLine(
    "Path to project folder, or glob (~/folder/**, absolute or ~/…, blank = current directory): ",
  );
  const expanded = expandHome(typed);

  if (expanded && isGlobPattern(expanded)) {
    if (!cfg.bookmarks.includes(expanded)) {
      cfg.bookmarks.push(expanded);
      saveConfig(cfg, provider);
    }
    return { root: null, isGlob: true };
  }

  const root = path.resolve(expanded || cwd);
  if (!isDir(root)) {
    const confirm = await askLine(
      `"${root}" doesn't exist. Create it and add anyway? (y/N): `,
    );
    if (confirm.trim().toLowerCase() !== "y") return null;
    fs.mkdirSync(root, { recursive: true });
  }
  if (!cfg.bookmarks.includes(root)) {
    cfg.bookmarks.push(root);
    saveConfig(cfg, provider);
  }
  return { root, isGlob: false };
}

async function pickCopyTarget(cwd, cfg, provider = CLAUDE_PROVIDER) {
  const entries = resolveBookmarkEntries(cfg.bookmarks, provider);
  const roots = [cwd, ...entries.map((e) => e.root)];
  const options = [
    `${path.basename(cwd)} (cwd)`,
    ...entries.map((e) => (e.pattern ? `${e.root}  (from ${e.pattern})` : e.root)),
    "Type a path…",
  ];
  const choice = await pickOption("Copy to which project?", [], options);
  if (choice === null) return null;
  if (choice === "Type a path…") {
    const picked = await addProjectFolder(cwd, cfg, provider);
    if (!picked) return null;
    if (!picked.isGlob) return picked.root;
    const matched = resolveBookmarkEntries(cfg.bookmarks, provider).filter(
      (e) => e.pattern && !roots.includes(e.root),
    );
    if (matched.length === 0) return null;
    const subChoice = await pickOption(
      "Pattern added — copy to which matched project?",
      [],
      matched.map((e) => e.root),
    );
    return subChoice;
  }
  return roots[options.indexOf(choice)];
}

async function copyAgentFlow(agent, cwd, cfg, provider = CLAUDE_PROVIDER) {
  const targetRoot = await pickCopyTarget(cwd, cfg, provider);
  if (!targetRoot) return "Copy cancelled.";
  const targetDir = provider.projectAgentsDir(targetRoot);
  // Overwrite a same-named agent in place, whichever layout it uses.
  const targetFile =
    existingAgentFile(targetDir, agent.name, provider) ||
    path.join(targetDir, `${agent.name}${provider.ext}`);
  if (path.resolve(targetFile) === path.resolve(agent.file)) {
    return `"${agent.name}" is already at ${targetFile} — nothing to copy.`;
  }
  if (fs.existsSync(targetFile)) {
    const confirm = await askLine(
      `${targetFile} already exists. Overwrite? (y/N): `,
    );
    if (confirm.trim().toLowerCase() !== "y") return "Copy cancelled.";
  }
  const dirExisted = isDir(targetDir);
  fs.mkdirSync(targetDir, { recursive: true });
  fs.copyFileSync(agent.file, targetFile);
  let note = `Copied ${agent.name} to ${targetFile}.`;
  if (!dirExisted)
    note += ` New agents/ directory — restart ${provider.label} to pick it up.`;
  return note;
}

// Kept as a thin Claude-flavored wrapper — provider.buildManualTemplate(...)
// is the actual per-provider implementation (lib/provider.js); this name
// stays exported for backward compatibility with existing callers/tests.
function buildManualTemplate(name, description, guidelines) {
  return CLAUDE_PROVIDER.buildManualTemplate(name, description, guidelines);
}

function renderStatusScreen(label) {
  process.stdout.write(`${clearScreen()}\n${label}\n`);
}

function runClaudeGenerate(
  promptText,
  { systemPrompt, systemPromptFile, label } = {},
  provider = CLAUDE_PROVIDER,
) {
  renderStatusScreen(label || `Calling ${provider.cli}...`);
  const { cmd, args } = provider.generateInvocation(promptText, {
    systemPromptText: systemPrompt,
    systemPromptFile,
  });

  const res = spawnSync(cmd, args, {
    encoding: "utf8",
    timeout: 120000,
    shell: process.platform === "win32",
  });
  return res;
}

function describeClaudeError(res, provider = CLAUDE_PROVIDER) {
  if (res.error && res.error.code === "ENOENT")
    return `${provider.cli} CLI not found in PATH`;
  if (res.error) return res.error.message;
  if (res.signal === "SIGTERM") return `${provider.cli} timed out`;
  const stderr = (res.stderr || "").trim();
  return stderr
    ? stderr.split("\n").slice(0, 3).join(" ")
    : `${provider.cli} exited with status ${res.status}`;
}

function descriptionSystemPrompt(provider) {
  if (provider.id === "antigravity") {
    return (
      'You write a single-sentence "description" field for an Antigravity agent\'s frontmatter. ' +
      "This sentence is what decides when the agent is used, so phrase it as a concrete condition " +
      "for use. Output ONLY that one sentence — no quotes, no markdown, no preamble."
    );
  }
  return provider.id === "codex"
    ? 'You write a single-sentence "description" field for a Codex agent\'s TOML definition. ' +
        "This sentence documents when this agent persona should be used, so phrase it as a concrete " +
        "condition for use. Output ONLY that one sentence — no quotes, no markdown, no preamble."
    : 'You write a single-sentence "description" field for a Claude Code subagent\'s frontmatter. ' +
        "This sentence is the trigger Claude reads to decide when to delegate to the subagent, so phrase it " +
        "as a concrete condition for use. Output ONLY that one sentence — no quotes, no markdown, no preamble.";
}

async function generateDescription(role, seniority, tasks, provider = CLAUDE_PROVIDER) {
  const prompt = `Role: ${role}\nSeniority: ${seniority}\nGeneral tasks: ${tasks}`;
  const res = runClaudeGenerate(
    prompt,
    {
      systemPrompt: descriptionSystemPrompt(provider),
      label: `Asking ${provider.cli} to draft a description from your answers...`,
    },
    provider,
  );
  if (res.error || res.status !== 0)
    return { ok: false, error: describeClaudeError(res, provider) };
  const description = (res.stdout || "").trim();
  if (!description)
    return { ok: false, error: `${provider.cli} returned an empty description` };
  return { ok: true, description };
}

async function generateAgentFile(
  scopeDir,
  name,
  description,
  role,
  seniority,
  tasks,
  guidelines,
  provider = CLAUDE_PROVIDER,
) {
  const prompt = [
    `Directory: ${scopeDir}`,
    `Agent name: ${name}`,
    `Description: ${description}`,
    "",
    `Role: ${role}`,
    `Seniority: ${seniority}`,
    `General tasks: ${tasks}`,
    `Guidelines or restrictions: ${guidelines || "(none given)"}`,
  ].join("\n");
  const res = runClaudeGenerate(
    prompt,
    {
      systemPromptFile: promptFile(provider, ADD_AGENT_PROMPT_FILE),
      label: `Asking ${provider.cli} to draft the agent file...`,
    },
    provider,
  );
  if (res.error || res.status !== 0)
    return { ok: false, error: describeClaudeError(res, provider) };
  const content = (res.stdout || "").trim() + "\n";
  if (!provider.looksLikeAgentFile(content)) {
    return {
      ok: false,
      error: `${provider.cli}'s output didn't look like a valid agent file`,
    };
  }
  return { ok: true, content };
}

function runClaudeInteractive(promptText, systemPromptFile, provider = CLAUDE_PROVIDER) {
  exitAltScreen();
  setRaw(false);
  pauseKeyCapture();
  process.stdout.write(
    `\nStarting an interactive ${provider.cli} session to finish this agent together ` +
      "(exit the session normally, e.g. Ctrl+D, to return to the wizard)...\n\n",
  );

  const { cmd, args } = provider.interactiveInvocation(promptText, { systemPromptFile });
  const res = spawnSync(cmd, args, {
    stdio: "inherit",
    shell: process.platform === "win32",
  });
  resumeKeyCapture();
  enterAltScreen();
  return res;
}

function buildInteractivePrompt(
  target,
  name,
  description,
  role,
  seniority,
  tasks,
  guidelines,
) {
  return [
    `Target file path: ${target}`,
    `Agent name: ${name}`,
    `Description: ${description}`,
    "",
    `Role: ${role}`,
    `Seniority: ${seniority}`,
    `General tasks: ${tasks}`,
    `Guidelines or restrictions: ${guidelines || "(none given)"}`,
  ].join("\n");
}

// Re-reads the just-written file's frontmatter after the editor closes —
// $EDITOR was the last thing to touch it, and the user may have changed
// name/description there, so this is the only point the identity is
// authoritative. Returns null (not thrown) if the file is somehow gone.
function reloadCreatedAgent(target, scopeKind, provider = CLAUDE_PROVIDER) {
  try {
    const raw = fs.readFileSync(target, "utf8");
    const parsed = provider.parseAgentFile(raw);
    return {
      name: parsed.name || path.basename(target, provider.ext),
      file: target,
      scopeKind,
      description: parsed.description || "",
    };
  } catch {
    return null;
  }
}

async function manualCreateFallback(
  scopeDir,
  target,
  name,
  warning,
  imageLogo,
  spellBase64,
  scopeKind,
  provider = CLAUDE_PROVIDER,
) {
  const description = await askLine(
    `One-line description (this is the delegation trigger ${provider.label} reads): `,
    pickSpellSlot(imageLogo, spellBase64),
  );
  if (description === null) return { note: "Create cancelled.", created: null };
  const dirExisted = isDir(scopeDir);
  fs.mkdirSync(scopeDir, { recursive: true });
  fs.writeFileSync(target, provider.buildManualTemplate(name, description), "utf8");
  const { editor, res } = openEditor(target);
  let note = `${warning} Created ${target}.`;
  if (res.error)
    note += ` (Could not launch editor "${editor}": ${res.error.message})`;
  if (!dirExisted)
    note += ` New agents/ directory — restart ${provider.label} to pick it up.`;
  return { note, created: reloadCreatedAgent(target, scopeKind, provider) };
}

const CREATE_STEPS = ["name", "role", "seniority", "tasks", "guidelines"];
const CREATE_PROMPTS = {
  name: "New agent name (lowercase-hyphens, e.g. code-reviewer): ",
  role: 'Role — what should this agent be? (e.g. "code reviewer", "database migration specialist"): ',
  seniority: "Seniority / experience level? (e.g. junior, senior, principal): ",
  tasks: "General tasks it will perform (a sentence, list, or a few paragraphs):",
  guidelines:
    "Guidelines or restrictions? (optional — constraints, style, things to avoid):",
};
// tasks/guidelines get the multi-line $EDITOR-backed prompt instead of a
// single-line one — both can run long and benefit from real line editing.
const MULTILINE_STEPS = new Set(["tasks", "guidelines"]);

// Walks the text-input steps starting at `startIndex`, seeded with `seed`
// answers. Esc cancels the whole create flow immediately (returns null),
// from any step. Shift+Tab steps back to re-ask the previous one, prefilled
// with what was typed there before (a no-op on step 0, nothing before it).
async function collectCreateAnswers(spellSlot, seed, startIndex = 0) {
  const answers = { ...seed };
  let i = startIndex;
  while (i < CREATE_STEPS.length) {
    const step = CREATE_STEPS[i];
    const val = MULTILINE_STEPS.has(step)
      ? await askMultiline(CREATE_PROMPTS[step], spellSlot(), answers[step], step)
      : await askLine(CREATE_PROMPTS[step], spellSlot(), answers[step]);
    if (val === null) return null;
    if (val === BACK) {
      if (i > 0) i--;
      continue;
    }
    answers[step] = val;
    i++;
  }
  return answers;
}

// Returns { note, created }. `created` is `{name, file, scopeKind}` on any
// path that actually wrote a file (the normal finish, or the
// manualCreateFallback taken when the CLI is unreachable), and `null` on
// every cancel/validation return — callers that need to assign the new
// agent to a slot (see lib/teams.js flows) rely on that distinction.
async function createFlow(data, tabKey, imageLogo, spellBase64, provider = CLAUDE_PROVIDER) {
  const scopeKind = tabKey === "project" ? "project" : "user";
  const scopeDir = tabKey === "project" ? data.project.dir : provider.userAgentsDir();
  const spellSlot = () => pickSpellSlot(imageLogo, spellBase64); // fresh random spot per question, held fixed for that question's own redraws

  const AUTO_DRAFT = autoDraftLabel(provider);
  const INTERACTIVE = `Open interactive ${provider.cli} session`;
  const SKIP = "Skip — use manual template";

  let answers = {
    name: "",
    role: "",
    seniority: "",
    tasks: "",
    guidelines: "",
  };
  let name, role, seniority, tasks, guidelines, description, target;
  let finishChoice;

  answers = await collectCreateAnswers(spellSlot, answers, 0);
  if (!answers) return { note: "Create cancelled.", created: null }; // Esc: bail out, nothing written

  for (;;) {
    ({ name, role, seniority, tasks, guidelines } = answers);

    if (!name) return { note: "Create cancelled (empty name).", created: null };
    if (!/^[a-z][a-z0-9-]*$/.test(name)) {
      return {
        note: "Create cancelled: name must be lowercase letters/digits/hyphens, starting with a letter.",
        created: null,
      };
    }
    if (provider.builtinNames.has(name)) {
      return {
        note: `Create cancelled: "${name}" is a built-in agent name and can't be shadowed.`,
        created: null,
      };
    }
    target = path.join(scopeDir, `${name}${provider.ext}`);
    if (existingAgentFile(scopeDir, name, provider)) {
      return {
        note: `Create cancelled: ${existingAgentFile(scopeDir, name, provider)} already exists — use Edit instead.`,
        created: null,
      };
    }

    const descResult = await generateDescription(role, seniority, tasks, provider);
    if (!descResult.ok) {
      return manualCreateFallback(
        scopeDir,
        target,
        name,
        `Couldn't draft a description via ${provider.cli} (${descResult.error}).`,
        imageLogo,
        spellBase64,
        scopeKind,
        provider,
      );
    }
    description = descResult.description;

    finishChoice = await pickOption(
      `How should ${provider.cli} finish drafting this file?`,
      [`name: ${name}`, `description: "${description}"`],
      [AUTO_DRAFT, INTERACTIVE, SKIP],
      spellSlot(),
      true, // enableBack: Shift+Tab returns to the text steps
    );
    if (finishChoice === null) return { note: "Create cancelled.", created: null }; // Esc: cancel outright
    if (finishChoice === BACK) {
      // Shift+Tab on the finish menu: re-enter the text steps starting
      // from the last one (guidelines), prefilled with prior answers.
      answers = await collectCreateAnswers(
        spellSlot,
        answers,
        CREATE_STEPS.length - 1,
      );
      if (!answers) return { note: "Create cancelled.", created: null };
      continue;
    }
    break;
  }

  const dirExisted = isDir(scopeDir);
  fs.mkdirSync(scopeDir, { recursive: true });

  let note;
  if (finishChoice === INTERACTIVE) {
    const prompt = buildInteractivePrompt(
      target,
      name,
      description,
      role,
      seniority,
      tasks,
      guidelines,
    );
    runClaudeInteractive(
      prompt,
      promptFile(provider, ADD_AGENT_INTERACTIVE_PROMPT_FILE),
      provider,
    );
    if (fs.existsSync(target)) {
      note = `Created ${target} (finished interactively with ${provider.cli}).`;
    } else {
      fs.writeFileSync(
        target,
        provider.buildManualTemplate(name, description, guidelines),
        "utf8",
      );
      note = `Created ${target} with a manual template — the interactive session ended without writing the file.`;
    }
  } else if (finishChoice === AUTO_DRAFT) {
    const fileResult = await generateAgentFile(
      scopeDir,
      name,
      description,
      role,
      seniority,
      tasks,
      guidelines,
      provider,
    );
    if (fileResult.ok) {
      fs.writeFileSync(target, fileResult.content, "utf8");
      note = `Created ${target} (drafted by ${provider.cli} — description: "${description}").`;
    } else {
      fs.writeFileSync(
        target,
        provider.buildManualTemplate(name, description, guidelines),
        "utf8",
      );
      note = `Created ${target} with a manual template — ${provider.cli} couldn't draft the full file (${fileResult.error}).`;
    }
  } else {
    fs.writeFileSync(
      target,
      provider.buildManualTemplate(name, description, guidelines),
      "utf8",
    );
    note = `Created ${target} with a manual template.`;
  }

  const { editor, res } = openEditor(target);
  if (res.error)
    note += ` (Could not launch editor "${editor}": ${res.error.message})`;
  if (!dirExisted) {
    note += ` New agents/ directory — restart ${provider.label} to pick it up.`;
  }
  return { note, created: reloadCreatedAgent(target, scopeKind, provider) };
}

// ---------------------------------------------------------------------------
// Promote an agent to lead: fork a senior/principal IC agent into a lead
// version of itself — copy to a new file, then run an LLM rewrite pass on
// the copy (IC framing -> delegator framing). The original is never opened
// for write. Returns { note, created } — same contract as createFlow.
// ---------------------------------------------------------------------------

async function promoteRewrite(target, originalRaw, newName, guidance, provider = CLAUDE_PROVIDER) {
  const promptText = [
    `New agent name: ${newName}`,
    "",
    "Original agent file:",
    "```",
    originalRaw,
    "```",
    "",
    `Delegation guidance: ${guidance || "(none given)"}`,
  ].join("\n");
  const res = runClaudeGenerate(
    promptText,
    {
      systemPromptFile: promptFile(provider, PROMOTE_PROMPT_FILE),
      label: `Asking ${provider.cli} to rewrite this agent as a lead...`,
    },
    provider,
  );
  if (res.error || res.status !== 0)
    return { ok: false, error: describeClaudeError(res, provider) };
  const content = (res.stdout || "").trim() + "\n";
  if (!provider.looksLikeAgentFile(content)) {
    return {
      ok: false,
      error: `${provider.cli}'s output didn't look like a valid agent file`,
    };
  }
  return { ok: true, content };
}

// Gives a copied agent file its new name, so the copy doesn't answer to the
// source's name. A file with no name key is left alone (the filename is used).
function renameAgentRaw(raw, name, provider = CLAUDE_PROVIDER) {
  if (provider.ext === ".toml") return raw.replace(/^name\s*=.*$/m, `name = "${name}"`);
  return raw.replace(/^---\r?\n[\s\S]*?\r?\n---/, (frontmatter) =>
    frontmatter.replace(/^name:.*$/m, `name: ${name}`),
  );
}

async function promoteAgentToLead(ctx, teamRoot = null) {
  const { cwd, cwdAgentsDir, cfg, imageLogo, spellBase64, provider = CLAUDE_PROVIDER } = ctx;
  const spellSlot = () => pickSpellSlot(imageLogo, spellBase64);
  const scopeKind = teamRoot ? "project" : "user";
  const scopeDir = teamRoot ? provider.projectAgentsDir(teamRoot) : provider.userAgentsDir();

  // Global teams promote user agents only; a local team may also fork one of
  // its project's agents, and the lead is written into that project.
  const pool = buildAssignablePool(cwd, cwdAgentsDir, cfg, [], provider, { teamRoot }).filter(
    (a) => teamRoot || a.scopeKind === "user",
  );
  const candidates = rankSeniorityCandidates(pool).filter((c) => c.seniorityScore > 0);
  if (candidates.length === 0) {
    await pickOption(
      "No senior/principal agents found to promote.",
      [],
      ["Back — create a new agent instead"],
    );
    return { note: "", created: null };
  }

  const seen = new Map();
  const optionStrings = candidates.map((c) => {
    const oneLineDesc = truncate((c.description || "").replace(/\s+/g, " ").trim(), 80);
    const base = `${c.name}  — ${oneLineDesc}`;
    const dupeCount = seen.get(base) || 0;
    seen.set(base, dupeCount + 1);
    return dupeCount === 0 ? base : `${base}  (#${dupeCount + 1})`;
  });

  const original = await pickOption("Promote which agent to lead?", [], optionStrings, spellSlot());
  if (original === null) return { note: "", created: null };
  const source = candidates[optionStrings.indexOf(original)];
  if (!source) return { note: "", created: null };

  let name = `${source.name}-lead`;
  for (;;) {
    name = await askLine(
      "New lead agent name (lowercase-hyphens): ",
      spellSlot(),
      name,
    );
    if (name === null || name === BACK) return { note: "Promote cancelled.", created: null };
    if (!name) continue;
    if (!/^[a-z][a-z0-9-]*$/.test(name)) {
      const retry = await pickOption(
        "Name must be lowercase letters/digits/hyphens, starting with a letter.",
        [],
        ["Try a different name", "Cancel"],
      );
      if (retry !== "Try a different name") return { note: "Promote cancelled.", created: null };
      continue;
    }
    if (provider.builtinNames.has(name)) {
      const retry = await pickOption(
        `"${name}" is a built-in agent name and can't be shadowed.`,
        [],
        ["Try a different name", "Cancel"],
      );
      if (retry !== "Try a different name") return { note: "Promote cancelled.", created: null };
      continue;
    }
    const target = path.join(scopeDir, `${name}${provider.ext}`);
    if (existingAgentFile(scopeDir, name, provider)) {
      const retry = await pickOption(
        `${existingAgentFile(scopeDir, name, provider)} already exists.`,
        [],
        ["Try a different name", "Cancel"],
      );
      if (retry !== "Try a different name") return { note: "Promote cancelled.", created: null };
      continue;
    }
    break;
  }
  const target = path.join(scopeDir, `${name}${provider.ext}`);

  const guidance = await askMultiline(
    "How should this lead delegate? (optional — notes on what to watch for, who to hand work to):",
    spellSlot(),
    "",
    "promote-guidance",
  );
  // Esc or Shift+Tab both just skip guidance — there's no prior step to
  // return to here.
  const guidanceText = guidance === null || guidance === BACK ? "" : guidance;

  const dirExisted = isDir(scopeDir);
  fs.mkdirSync(scopeDir, { recursive: true });
  // Seed the copy with the original's raw content first — guarantees a file
  // exists even if the LLM rewrite step below fails.
  fs.writeFileSync(target, renameAgentRaw(source.raw || "", name, provider), "utf8");

  const AUTO_DRAFT = autoDraftLabel(provider);
  const INTERACTIVE = `Open interactive ${provider.cli} session`;
  const finishChoice = await pickOption(
    `How should ${provider.cli} finish rewriting this lead agent?`,
    [`name: ${name}`, `forked from: ${source.name}`],
    [AUTO_DRAFT, INTERACTIVE, "Skip — use the plain copy"],
    spellSlot(),
  );

  let note;
  if (finishChoice === null) {
    note = `Promote cancelled after copying — a plain copy of "${source.name}" was left at ${target}.`;
  } else if (finishChoice === INTERACTIVE) {
    const prompt = [
      `New agent name: ${name}`,
      `Target file path: ${target}`,
      "",
      "Original agent file:",
      "```",
      source.raw || "",
      "```",
      "",
      `Delegation guidance: ${guidanceText || "(none given)"}`,
    ].join("\n");
    runClaudeInteractive(
      prompt,
      promptFile(provider, PROMOTE_PROMPT_FILE),
      provider,
    );
    note = `Rewrote ${target} (finished interactively with ${provider.cli}), forked from "${source.name}".`;
  } else if (finishChoice === AUTO_DRAFT) {
    const result = await promoteRewrite(target, source.raw || "", name, guidanceText, provider);
    if (result.ok) {
      fs.writeFileSync(target, result.content, "utf8");
      note = `Rewrote ${target} as a lead (drafted by ${provider.cli}), forked from "${source.name}".`;
    } else {
      note = `Kept the plain copy at ${target} — ${provider.cli} couldn't draft the rewrite (${result.error}).`;
    }
  } else {
    note = `Copied "${source.name}" to ${target} — edit it by hand to reshape it into a lead.`;
  }

  if (finishChoice !== null) {
    const { editor, res } = openEditor(target);
    if (res.error)
      note += ` (Could not launch editor "${editor}": ${res.error.message})`;
  }
  if (!dirExisted) {
    note += ` New agents/ directory — restart ${provider.label} to pick it up.`;
  }
  return { note, created: reloadCreatedAgent(target, scopeKind, provider) };
}

// ---------------------------------------------------------------------------
// Team-builder: agent-reference resolution + orchestrator prompt generation.
//
// A team's orchestrator/members are stored as AgentRef {name, scopeKind,
// file, description} (lib/teams.js) — resolveRef checks whether that file
// still exists and still parses to the same name, so the roster can warn
// instead of silently going stale when an agent file moves or is renamed.
//
// The generated roster lives in the orchestrator's .md body as a managed
// block delimited by HTML comments keyed to the team id (never the team
// name, which could contain "-->"). Re-running regenerateOrchestratorPrompt
// replaces the block in place — the user's own prose above/below it, and the
// frontmatter, are never touched.
// ---------------------------------------------------------------------------

function resolveRef(ref, searchIndex, provider = CLAUDE_PROVIDER) {
  // Project-scope agents only ever enter the picker (assignAgentToSlot) when
  // their root is the current cwd or bookmarked (see buildSearchIndex) — a
  // team can be built from one machine/session and opened from another where
  // that root isn't accessible. Unlike user/plugin refs, don't trust a bare
  // fs.existsSync(ref.file): the file may still be sitting on disk yet be
  // outside this session's reach. Require it to still show up in *this*
  // session's search index before treating it as live.
  if (ref.scopeKind === "project") {
    const found = (searchIndex || []).find(
      (e) => e.scopeKind === "project" && e.file === ref.file,
    );
    if (!found) return { status: "inaccessible", agent: { ...ref } };
    const agent = {
      name: found.name,
      scopeKind: "project",
      file: found.file,
      description: found.description,
    };
    return { status: found.name === ref.name ? "ok" : "renamed", agent };
  }

  try {
    if (fs.existsSync(ref.file)) {
      const raw = fs.readFileSync(ref.file, "utf8");
      const parsed = provider.parseAgentFile(raw);
      const liveName = parsed.name || agentBaseName(ref.file, provider);
      const agent = {
        name: liveName,
        scopeKind: ref.scopeKind,
        file: ref.file,
        description: parsed.description || ref.description,
      };
      return { status: liveName === ref.name ? "ok" : "renamed", agent };
    }
  } catch {
    // fall through to the missing/moved handling below
  }
  const moved = (searchIndex || []).find(
    (e) => e.name === ref.name && e.scopeKind === ref.scopeKind,
  );
  if (moved) {
    return {
      status: "moved",
      agent: {
        name: moved.name,
        scopeKind: moved.scopeKind,
        file: moved.file,
        description: moved.description,
      },
    };
  }
  return { status: "missing", agent: { ...ref } };
}

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function managedBlockRegex(teamId) {
  const escId = escapeRegExp(teamId);
  return new RegExp(
    `<!-- agent-wizard:team-roster id=${escId} START -->[\\s\\S]*?<!-- agent-wizard:team-roster id=${escId} END -->\\n?`,
  );
}

// resolvedMembers: [{ ref, status, agent }] — pre-resolved by the caller via
// resolveRef, one entry per team.members ref. Missing/renamed members are
// omitted from the generated roster (the delegation prose would reference a
// name that no longer resolves) and instead reported back as warnings.
function buildRosterBlock(team, resolvedMembers) {
  const live = resolvedMembers.filter(
    (r) => r.status === "ok" || r.status === "moved",
  );
  const omitted = resolvedMembers.filter(
    (r) => r.status !== "ok" && r.status !== "moved",
  );

  const lines = [
    `<!-- agent-wizard:team-roster id=${team.id} START -->`,
    `## Team: ${team.name}`,
    "",
    "You lead these member agents. Delegate by name via the Task tool when a task matches one:",
    "",
  ];
  if (live.length === 0) {
    lines.push("(no members assigned yet)");
  } else {
    for (const r of live) {
      const desc = r.agent.description || "(no description)";
      const hint = (desc.split(/[.!?]/)[0] || desc).trim();
      lines.push(`- **${r.agent.name}** — ${desc} (delegate for: ${hint})`);
    }
  }
  lines.push(`<!-- agent-wizard:team-roster id=${team.id} END -->`);

  const warnings = omitted.map((r) => {
    const reason =
      r.status === "missing"
        ? "is missing"
        : r.status === "inaccessible"
          ? "isn't accessible from this session (project not cwd or bookmarked)"
          : "was renamed";
    return `member "${r.ref.name}" ${reason} — omitted from roster.`;
  });
  return { block: lines.join("\n") + "\n", warnings };
}

function upsertManagedBlock(rawText, teamId, block) {
  const re = managedBlockRegex(teamId);
  if (re.test(rawText)) return rawText.replace(re, block);
  const sep = rawText.endsWith("\n") ? "\n" : "\n\n";
  return rawText + sep + block;
}

function stripManagedBlock(rawText, teamId) {
  const re = managedBlockRegex(teamId);
  // Collapse whatever's left at EOF (including the blank-line separator
  // upsertManagedBlock inserted before the block) down to a single trailing
  // newline, so strip-after-upsert round-trips back to the original text.
  return rawText.replace(re, "").replace(/\n{2,}$/, "\n");
}

// IO wrapper: (re)writes the orchestrator's managed roster block. Returns a
// human-readable status/warning string — never throws; write failures (e.g.
// a read-only plugin file slipping past the scopeKind check) are caught and
// reported instead of crashing the flow that called this.
//
// The roster block's regex logic (managedBlockRegex/upsertManagedBlock)
// stays provider-agnostic — it operates on whatever text
// provider.extractManagedText(raw) hands back (the whole file for markdown
// agents, just the developer_instructions string for TOML ones), then
// provider.applyManagedText(raw, newText) writes it back into the right
// shape for that file format.
function regenerateOrchestratorPrompt(team, searchIndex, provider = CLAUDE_PROVIDER) {
  if (!team.orchestrator) return "No orchestrator assigned — prompt not generated.";
  if (team.orchestrator.scopeKind === "plugin") {
    return `Orchestrator "${team.orchestrator.name}" is a read-only plugin agent — roster not written.`;
  }
  const orchResolved = resolveRef(team.orchestrator, searchIndex, provider);
  if (orchResolved.status === "missing") {
    return `Orchestrator file not found at ${team.orchestrator.file} — roster not written.`;
  }
  if (orchResolved.status === "inaccessible") {
    return `Orchestrator "${team.orchestrator.name}" isn't accessible from this session (project not cwd or bookmarked) — roster not written.`;
  }
  const file = orchResolved.agent.file;
  const resolvedMembers = team.members.map((ref) => ({
    ref,
    ...resolveRef(ref, searchIndex, provider),
  }));
  const { block, warnings } = buildRosterBlock(team, resolvedMembers);
  try {
    const raw = fs.readFileSync(file, "utf8");
    const text = provider.extractManagedText(raw);
    const newText = upsertManagedBlock(text, team.id, block);
    fs.writeFileSync(file, provider.applyManagedText(raw, newText), "utf8");
  } catch (err) {
    return `Could not write orchestrator prompt to ${file}: ${err.message}`;
  }
  const renamedWarn =
    orchResolved.status === "renamed"
      ? ` Warning: orchestrator's name changed to "${orchResolved.agent.name}" — "${provider.cli} --agent ${team.orchestrator.name}" may no longer work.`
      : "";
  const memberWarn = warnings.length ? ` ${warnings.join(" ")}` : "";
  return `Updated orchestrator prompt for "${team.name}" in ${file}.${renamedWarn}${memberWarn}`.trim();
}

// Used when reassigning/deleting: removes this team's block from an agent
// file that used to be (or still is) an orchestrator, so a stale roster
// doesn't linger in a file that's no longer leading that team.
function stripOrchestratorPromptBlock(ref, teamId, searchIndex, provider = CLAUDE_PROVIDER) {
  if (!ref || ref.scopeKind === "plugin") return "";
  const resolved = resolveRef(ref, searchIndex, provider);
  if (resolved.status === "missing" || resolved.status === "inaccessible") return "";
  const file = resolved.agent.file;
  try {
    const raw = fs.readFileSync(file, "utf8");
    const text = provider.extractManagedText(raw);
    const stripped = stripManagedBlock(text, teamId);
    if (stripped !== text) fs.writeFileSync(file, provider.applyManagedText(raw, stripped), "utf8");
    return "";
  } catch (err) {
    return `Could not remove roster block from ${file}: ${err.message}`;
  }
}

// ---------------------------------------------------------------------------
// Team-builder: build/edit flows (own-loop sub-screens, like searchFlow).
// ---------------------------------------------------------------------------

// Fills one slot (the orchestrator, or a member) by letting the user pick an
// existing agent from any scope, or create a new one on the spot. Returns an
// AgentRef, or null on cancel.
//
// `rankByRole` ranks candidates by lib/detect.js's role-context score (used
// for the orchestrator slot only — members list alphabetically). Since
// pickOption returns the chosen *string* and two candidates can render
// identical labels (same basename in different scopes/bookmark roots),
// option strings are de-duplicated with a "(#n)" suffix and matched back to
// a candidate by array index, never by re-comparing the string.
// User-scope agents (~/.claude/agents + tracked plugin links, which
// buildSearchIndex already reports as scopeKind "user") plus project-scope
// agents from cwd and bookmarked project roots — buildSearchIndex only
// includes a project root's agents if that root is cwd or bookmarked and
// actually has a .claude/agents dir, so that's the gate. Read-only plugin
// agents are excluded — resolveRef/regenerateOrchestratorPrompt can't write
// a roster block into a file the tool doesn't own.
// A local team (`teamRoot` set) narrows that to the agents of its own
// project, plus user agents when `includeUser` — never another project's.
// Pure (besides the fs reads buildSearchIndex itself does) so it's testable
// without going through the interactive assignAgentToSlot picker.
function buildAssignablePool(
  cwd,
  cwdAgentsDir,
  cfg,
  excludeFiles = [],
  provider = CLAUDE_PROVIDER,
  { teamRoot = null, includeUser = true } = {},
) {
  return buildSearchIndex(cwd, cwdAgentsDir, cfg, provider).filter((a) => {
    if (excludeFiles.includes(a.file)) return false;
    if (a.scopeKind === "user") return !teamRoot || includeUser;
    if (a.scopeKind !== "project") return false;
    return !teamRoot || path.resolve(a.root) === path.resolve(teamRoot);
  });
}

async function assignAgentToSlot(slotLabel, opts) {
  const { rankByRole, excludeFiles = [], warnOnAssign = false, teamRoot = null, ctx } = opts;
  const { cwd, cwdAgentsDir, cfg, provider = CLAUDE_PROVIDER } = ctx;

  // A local team's orchestrator must live in the project: its roster is
  // written into that file, and a user agent would carry it everywhere.
  const pool = buildAssignablePool(cwd, cwdAgentsDir, cfg, excludeFiles, provider, {
    teamRoot,
    includeUser: !rankByRole,
  });
  const ranked = rankByRole
    ? rankOrchestratorCandidates(pool)
    : pool.slice().sort((a, b) => a.name.localeCompare(b.name));

  // For the orchestrator slot, default to only the agents that actually
  // read as lead/manager-shaped — showing every user agent defeats the
  // point of a recommender. "Show all" is one keystroke away for the case
  // where nothing scores (or the user wants to override the recommendation).
  const recommended = rankByRole ? ranked.filter((c) => c.roleScore > 0) : ranked;
  let showAll = !rankByRole || recommended.length === ranked.length;

  for (;;) {
    const candidates = showAll ? ranked : recommended;
    const seen = new Map();
    const optionStrings = candidates.map((c) => {
      // Descriptions can be multi-paragraph free text — collapse to one
      // line and cap length so a single candidate can't blow out the menu.
      const oneLineDesc = truncate((c.description || "").replace(/\s+/g, " ").trim(), 80);
      const scopeTag = c.scopeKind === "project" ? ` [${c.label}]` : "";
      const base = `${c.name}${scopeTag}  — ${oneLineDesc}`;
      const dupeCount = seen.get(base) || 0;
      seen.set(base, dupeCount + 1);
      return dupeCount === 0 ? base : `${base}  (#${dupeCount + 1})`;
    });

    const CREATE_NEW = "+ Create new agent for this slot…";
    // Orchestrator slot only — promoting doesn't make sense for a member
    // assignment, which never mutates the assigned agent's file.
    const PROMOTE = "★ Promote a senior/principal agent to lead…";
    const SHOW_ALL = `Show all ${ranked.length} agent${ranked.length === 1 ? "" : "s"}…`;
    const options = [
      CREATE_NEW,
      ...(rankByRole ? [PROMOTE] : []),
      ...(!showAll && ranked.length > recommended.length ? [SHOW_ALL] : []),
      ...optionStrings,
    ];
    const choice = await pickOption(
      `Assign ${slotLabel}`,
      candidates.length
        ? []
        : [showAll ? "(no other agents available yet)" : "(no agents read as lead/manager-shaped yet)"],
      options,
    );
    if (choice === null) return null;
    if (choice === CREATE_NEW) return createAgentForSlot(ctx, teamRoot);
    if (choice === PROMOTE) {
      const { created } = await promoteAgentToLead(ctx, teamRoot);
      if (created) return makeAgentRef(created);
      continue; // cancelled / empty pool / promote flow backed out
    }
    if (choice === SHOW_ALL) {
      showAll = true;
      continue;
    }
    const optionOffset = options.length - optionStrings.length;
    const candidate = candidates[options.indexOf(choice) - optionOffset];
    if (!candidate) return null;

    // Assigning an *existing* agent to a file-mutating slot (currently just
    // the orchestrator — see regenerateOrchestratorPrompt) writes into that
    // agent's own .md. Confirm before doing it to someone's file, same as
    // any other destructive-ish action in this tool; declining re-shows the
    // same picker instead of bailing out of the whole assignment.
    if (warnOnAssign) {
      const confirmChoice = await pickOption(
        `Assign "${candidate.name}" as ${slotLabel}?`,
        [
          `This will add/update a managed section in ${candidate.file}`,
          "to note it leads this team's members. Everything else in the",
          "file — its own prompt, frontmatter, hand-written prose — is",
          "left untouched, but the file itself will be modified.",
        ],
        ["Assign and update its file", "Cancel"],
      );
      if (confirmChoice !== "Assign and update its file") continue;
    }
    return makeAgentRef(candidate);
  }
}

async function createAgentForSlot(ctx, teamRoot = null) {
  const { data, imageLogo, spellBase64, provider = CLAUDE_PROVIDER } = ctx;
  // A global team gets a User-scope agent; a local team gets one in its
  // project's agents dir.
  const { created } = teamRoot
    ? await createFlow(
        { ...data, project: { ...data.project, dir: provider.projectAgentsDir(teamRoot) } },
        "project",
        imageLogo,
        spellBase64,
        provider,
      )
    : await createFlow(data, "user", imageLogo, spellBase64, provider);
  return created ? makeAgentRef(created) : null;
}

async function buildTeamFlow(ctx) {
  const { cwd, cwdAgentsDir, cfg, imageLogo, spellBase64, provider = CLAUDE_PROVIDER } = ctx;
  const spellSlot = () => pickSpellSlot(imageLogo, spellBase64);
  const projectRoot = ctx.projectRoot || cwd;

  // Not offered when the project's agents dir is the user one (run from $HOME).
  let teamRoot = null;
  if (provider.projectAgentsDir(projectRoot) !== provider.userAgentsDir()) {
    const LOCAL = `This project only (${path.basename(projectRoot)})`;
    const GLOBAL = "All projects (global)";
    const scope = await pickOption("Where should this team live?", [projectRoot], [LOCAL, GLOBAL]);
    if (scope === null) return "Create team cancelled.";
    if (scope === LOCAL) teamRoot = projectRoot;
  }

  let name;
  for (;;) {
    name = await askLine("Team name: ", spellSlot());
    if (name === null || name === BACK) return "Create team cancelled.";
    if (!name) continue;
    if (teamByName(teamsForProject(loadTeams(provider), projectRoot), name)) {
      const choice = await pickOption(
        `A team named "${name}" already exists.`,
        [],
        ["Try a different name", "Cancel"],
      );
      if (choice !== "Try a different name") return "Create team cancelled.";
      continue;
    }
    break;
  }

  let orchestrator = await assignAgentToSlot("orchestrator", {
    rankByRole: true,
    excludeFiles: [],
    warnOnAssign: true,
    teamRoot,
    ctx,
  });
  if (!orchestrator) {
    const choice = await pickOption(
      "No orchestrator assigned.",
      [],
      ["Save team without orchestrator", "Cancel team creation"],
    );
    if (choice !== "Save team without orchestrator") return "Create team cancelled.";
  }

  const members = [];
  for (;;) {
    const excludeFiles = [
      ...(orchestrator ? [orchestrator.file] : []),
      ...members.map((m) => m.file),
    ];
    const memberLines = members.length
      ? members.map((m) => `  - ${m.name} [${m.scopeKind}]`)
      : ["  (none yet)"];
    const DONE = "Done — save team";
    const choice = await pickOption("Roster:", memberLines, ["+ Add member", DONE]);
    if (choice === null || choice === DONE) break;
    const ref = await assignAgentToSlot("member", { rankByRole: false, excludeFiles, teamRoot, ctx });
    if (!ref) continue;
    if (members.some((m) => m.name === ref.name)) {
      const dupChoice = await pickOption(
        `A member named "${ref.name}" is already on this roster — delegation by name would be ambiguous.`,
        [],
        ["Add anyway", "Skip"],
      );
      if (dupChoice !== "Add anyway") continue;
    }
    members.push(ref);
  }

  let teams = createTeam(loadTeams(provider), name, teamRoot);
  // By position, not name: another project may have a team with this name.
  const team = teams[teams.length - 1];
  teams = setOrchestrator(teams, team.id, orchestrator);
  for (const m of members) teams = addMember(teams, team.id, m);
  saveTeams(teams, provider);

  const searchIndex = buildSearchIndex(cwd, cwdAgentsDir, cfg, provider);
  const promptNote = regenerateOrchestratorPrompt(getTeam(teams, team.id), searchIndex, provider);
  return `Created team "${name}" with ${members.length} member(s). ${promptNote}`.trim();
}

async function teamDetailFlow(teamId, ctx) {
  const { cwd, cwdAgentsDir, cfg, provider = CLAUDE_PROVIDER } = ctx;
  let note = "";
  for (;;) {
    let teams = loadTeams(provider);
    const team = getTeam(teams, teamId);
    if (!team) return "Team no longer exists.";
    const teamRoot = team.projectRoot || null;
    const searchIndex = buildSearchIndex(cwd, cwdAgentsDir, cfg, provider);
    const orchResolved = team.orchestrator ? resolveRef(team.orchestrator, searchIndex, provider) : null;
    const memberResolved = team.members.map((ref) => ({ ref, ...resolveRef(ref, searchIndex, provider) }));

    const orchLine = team.orchestrator
      ? `Orchestrator: ${team.orchestrator.name} [${team.orchestrator.scopeKind}]` +
        (orchResolved.status !== "ok" ? ` (${orchResolved.status})` : "")
      : "Orchestrator: (unassigned)";
    const memberLines = memberResolved.length
      ? memberResolved.map(
          (m) =>
            `  - ${m.ref.name} [${m.ref.scopeKind}]` +
            (m.status !== "ok" ? ` (${m.status})` : ""),
        )
      : ["  (no members)"];
    const scopeLine = teamRoot ? `Scope: project (${teamRoot})` : "Scope: global";
    const details = [scopeLine, orchLine, "Members:", ...memberLines];
    const subtitle = note ? [note, "", ...details] : details;
    note = "";

    const REASSIGN = "Reassign orchestrator";
    const ADD_MEMBER = "Add member";
    const REMOVE_MEMBER = "Remove member…";
    const RENAME = "Rename team";
    const REGEN = "Regenerate orchestrator prompt";
    const DELETE = "Delete team";
    const BACK_OPT = "Back";
    const choice = await pickOption(`Team: ${team.name}`, subtitle, [
      REASSIGN,
      ADD_MEMBER,
      REMOVE_MEMBER,
      RENAME,
      REGEN,
      DELETE,
      BACK_OPT,
    ]);
    if (choice === null || choice === BACK_OPT) return "";

    if (choice === REASSIGN) {
      const oldOrch = team.orchestrator;
      const excludeFiles = team.members.map((m) => m.file);
      const ref = await assignAgentToSlot("orchestrator", {
        rankByRole: true,
        excludeFiles,
        warnOnAssign: true,
        teamRoot,
        ctx,
      });
      if (ref) {
        if (oldOrch) stripOrchestratorPromptBlock(oldOrch, team.id, searchIndex, provider);
        teams = setOrchestrator(teams, team.id, ref);
        saveTeams(teams, provider);
        note = `Orchestrator reassigned. ${regenerateOrchestratorPrompt(getTeam(teams, team.id), buildSearchIndex(cwd, cwdAgentsDir, cfg, provider), provider)}`;
      } else {
        note = "Reassign cancelled.";
      }
    } else if (choice === ADD_MEMBER) {
      const excludeFiles = [
        ...(team.orchestrator ? [team.orchestrator.file] : []),
        ...team.members.map((m) => m.file),
      ];
      const ref = await assignAgentToSlot("member", { rankByRole: false, excludeFiles, teamRoot, ctx });
      if (ref) {
        teams = addMember(teams, team.id, ref);
        saveTeams(teams, provider);
        note = `Added ${ref.name}. ${regenerateOrchestratorPrompt(getTeam(teams, team.id), buildSearchIndex(cwd, cwdAgentsDir, cfg, provider), provider)}`;
      } else {
        note = "Add member cancelled.";
      }
    } else if (choice === REMOVE_MEMBER) {
      if (team.members.length === 0) {
        note = "No members to remove.";
        continue;
      }
      const memberOptions = team.members.map((m) => `${m.name} [${m.scopeKind}]`);
      const memberChoice = await pickOption("Remove which member?", [], memberOptions);
      if (memberChoice !== null) {
        const idx = memberOptions.indexOf(memberChoice);
        const removed = team.members[idx];
        teams = removeMember(teams, team.id, removed.file);
        saveTeams(teams, provider);
        note = `Removed ${removed.name}. ${regenerateOrchestratorPrompt(getTeam(teams, team.id), buildSearchIndex(cwd, cwdAgentsDir, cfg, provider), provider)}`;
      }
    } else if (choice === RENAME) {
      const newName = await askLine("New team name: ", undefined, team.name);
      if (newName === null || newName === BACK) {
        note = "Rename cancelled.";
      } else if (newName && newName !== team.name) {
        const clash = teamByName(teamsForProject(teams, ctx.projectRoot || cwd), newName);
        if (clash && clash.id !== team.id) {
          note = `A team named "${newName}" already exists — rename cancelled.`;
        } else {
          teams = renameTeam(teams, team.id, newName);
          saveTeams(teams, provider);
          note = `Renamed to "${newName}". ${regenerateOrchestratorPrompt(getTeam(teams, team.id), searchIndex, provider)}`.trim();
        }
      }
    } else if (choice === REGEN) {
      note = regenerateOrchestratorPrompt(team, searchIndex, provider);
    } else if (choice === DELETE) {
      const typed = await askLine(
        `Type "${team.name}" to confirm delete (anything else cancels): `,
      );
      if (typed === team.name) {
        if (team.orchestrator) stripOrchestratorPromptBlock(team.orchestrator, team.id, searchIndex, provider);
        saveTeams(deleteTeam(teams, team.id), provider);
        return `Deleted team "${team.name}".`;
      }
      note = "Delete cancelled.";
    }
  }
}

async function deleteTeamFlow(teamId, ctx) {
  const provider = ctx.provider || CLAUDE_PROVIDER;
  const teams = loadTeams(provider);
  const team = getTeam(teams, teamId);
  if (!team) return "Team no longer exists.";
  const typed = await askLine(
    `Type "${team.name}" to confirm delete (anything else cancels): `,
  );
  if (typed !== team.name) return "Delete cancelled.";
  if (team.orchestrator) {
    const searchIndex = buildSearchIndex(ctx.cwd, ctx.cwdAgentsDir, ctx.cfg, provider);
    stripOrchestratorPromptBlock(team.orchestrator, team.id, searchIndex, provider);
  }
  saveTeams(deleteTeam(teams, team.id), provider);
  return `Deleted team "${team.name}".`;
}

module.exports = {
  removeAgentFile,
  viewFile,
  runAgentSession,
  resumeSession,
  resumeInvocationArgs,
  pickAgentAndResume,
  editAgent,
  deleteAgent,
  untrackPluginAgent,
  trackPluginAgent,
  toggleTrackedPluginAgent,
  searchFlow,
  addProjectFolder,
  pickCopyTarget,
  copyAgentFlow,
  buildManualTemplate,
  renderStatusScreen,
  runClaudeGenerate,
  describeClaudeError,
  generateDescription,
  generateAgentFile,
  runClaudeInteractive,
  buildInteractivePrompt,
  manualCreateFallback,
  createFlow,
  promoteAgentToLead,
  resolveRef,
  buildRosterBlock,
  upsertManagedBlock,
  stripManagedBlock,
  regenerateOrchestratorPrompt,
  stripOrchestratorPromptBlock,
  buildAssignablePool,
  renameAgentRaw,
  assignAgentToSlot,
  buildTeamFlow,
  teamDetailFlow,
  deleteTeamFlow,
};
