"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");

const {
  isDir,
  isGlobPattern,
  formatRelativeTime,
} = require("./util");
const { detectStackTags } = require("./detect");
const { sessionsForCwd } = require("./session-log");
const { teamsFile, loadTeams, teamsForProject } = require("./teams");
const { parseFrontmatter } = require("./scan-frontmatter");
const { CLAUDE_PROVIDER, agentBaseName } = require("./provider");
const bgScan = require("./bg-scan");

// ---------------------------------------------------------------------------
// Scanning + parsing (pure, no terminal I/O — testable headlessly)
// ---------------------------------------------------------------------------

// listMdFiles kept as a thin Claude-flavored alias of listAgentFiles for any
// external callers that still import it by the old name.
function listAgentFiles(dir, provider = CLAUDE_PROVIDER) {
  if (!isDir(dir)) return [];
  const files = [];
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.name.endsWith(provider.ext)) files.push(full);
    else if (provider.nestedFile && ent.isDirectory()) {
      const nested = path.join(full, provider.nestedFile);
      if (fs.existsSync(nested)) files.push(nested);
    }
  }
  return files.sort();
}
function listMdFiles(dir) {
  return listAgentFiles(dir, CLAUDE_PROVIDER);
}

function loadAgentFile(filePath, provider = CLAUDE_PROVIDER) {
  const raw = fs.readFileSync(filePath, "utf8");
  const parsed = provider.parseAgentFile(raw);
  const base = agentBaseName(filePath, provider);
  let mtimeMs = 0;
  try {
    mtimeMs = fs.statSync(filePath).mtimeMs;
    // eslint-disable-next-line no-empty
  } catch {}
  return {
    name: parsed.name || base,
    description: parsed.description || "(no description)",
    file: filePath,
    raw,
    mtimeMs,
  };
}

function findPluginAgentDirs(root, maxDepth = 6) {
  const found = [];
  function walk(dir, depth) {
    if (depth > maxDepth) return;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      // .git internals (objects/00..ff, refs, ...) never hold agent dirs.
      if (!ent.isDirectory() || ent.name === ".git") continue;
      const full = path.join(dir, ent.name);
      if (ent.name === "agents") {
        found.push(full);
      } else {
        walk(full, depth + 1);
      }
    }
  }
  walk(root, 0);
  return found;
}

function pluginSourceLabel(filePath, root) {
  const rel = path.relative(root, filePath);
  const segments = rel.split(path.sep);
  const agentsIdx = segments.lastIndexOf("agents");
  const sourceSegments =
    agentsIdx > 0 ? segments.slice(0, agentsIdx) : segments.slice(0, -1);
  return sourceSegments.join("/") || "(unknown)";
}

// ---------------------------------------------------------------------------
// Bookmarks (literal paths or glob patterns like ~/folder/**/)
// ---------------------------------------------------------------------------

function resolveBookmarkEntries(bookmarks, provider = CLAUDE_PROVIDER) {
  const out = [];
  const seen = new Set();
  for (const entry of bookmarks || []) {
    const isObj = entry && typeof entry === "object";
    const pattern = isObj ? entry.glob : entry;
    if (isGlobPattern(pattern)) {
      const exclude = new Set(
        (isObj && Array.isArray(entry.exclude) ? entry.exclude : []).map(
          (p) => path.resolve(p),
        ),
      );
      // Glob walk + agents-folder filter, cached/backgrounded in the TUI
      // (lib/bg-scan.js). undefined = first walk still running in the
      // background: show what we have; the UI repaints when it lands.
      for (const root of bgScan.get(`bookmark-glob:${provider.id}`, pattern) || []) {
        if (exclude.has(root)) continue;
        if (seen.has(root)) continue;
        seen.add(root);
        out.push({ root, pattern });
      }
    } else {
      const root = path.resolve(pattern);
      if (seen.has(root)) continue;
      seen.add(root);
      out.push({ root, pattern: null });
    }
  }
  return out;
}

function excludeBookmarkMatch(cfg, pattern, root) {
  const absRoot = path.resolve(root);
  cfg.bookmarks = cfg.bookmarks.map((entry) => {
    const isObj = entry && typeof entry === "object";
    const entryPattern = isObj ? entry.glob : entry;
    if (entryPattern !== pattern) return entry;
    const exclude = isObj && Array.isArray(entry.exclude) ? entry.exclude : [];
    if (exclude.some((p) => path.resolve(p) === absRoot)) {
      return isObj ? entry : { glob: pattern, exclude };
    }
    return { glob: pattern, exclude: [...exclude, absRoot] };
  });
}

function dedupeAgents(list) {
  const seen = new Map();
  for (const a of list) {
    const key = a.name + "\0" + a.raw;
    const existing = seen.get(key);
    if (!existing || a.mtimeMs > existing.mtimeMs) seen.set(key, a);
  }
  return Array.from(seen.values());
}

// Session rows render through the "virtual" row path (like bookmark rows) —
// `label` is the whole displayed line, no separate name/description columns.
// sessionId/agentName/cwd/timestamps come from agent-wizard's own log
// (lib/session-log.js), so agentName is authoritative (what agent-wizard
// actually passed via --agent), not a guess. The preview snippet is the one
// piece still read from Claude Code's own transcript (lib/sessions.js),
// best-effort and display-only — never used to identify the row.
function formatSessionRow(s, provider) {
  const rel = formatRelativeTime(s.lastActiveAt);
  const agentPart = s.agentName ? `[${s.agentName}]` : "[no agent]";
  const summary = provider.readSessionSummary(s.cwd, s.sessionId) || "(no preview available)";
  return {
    virtual: true,
    kind: "session",
    label: `${rel}   ${agentPart}   ${summary}`,
    sessionId: s.sessionId,
    agentName: s.agentName,
    cwd: s.cwd,
    mtimeMs: s.lastActiveAt,
  };
}

function scanAll(
  cwd,
  projectAgentsDir,
  cfg = { trackedPluginAgents: [] },
  provider = CLAUDE_PROVIDER,
) {
  const userDir = provider.userAgentsDir();
  const pluginMarketplacesRoot = path.join(
    os.homedir(),
    ".claude",
    "plugins",
    "marketplaces",
  );

  const project = listAgentFiles(projectAgentsDir, provider).map((f) =>
    loadAgentFile(f, provider),
  );
  const user = listAgentFiles(userDir, provider).map((f) => loadAgentFile(f, provider));

  // Plugin marketplaces are a Claude Code concept — Codex has no equivalent,
  // so a provider with hasPlugins:false gets an empty, read-only plugin
  // scope instead of scanning a directory that doesn't apply to it.
  let plugin = [];
  let linked = [];
  if (provider.hasPlugins) {
    const pluginRaw = (bgScan.get("plugin-dirs", pluginMarketplacesRoot) || [])
      .flatMap((dir) => listAgentFiles(dir, provider))
      .map((f) => ({
        ...loadAgentFile(f, provider),
        source: pluginSourceLabel(f, pluginMarketplacesRoot),
      }));
    plugin = dedupeAgents(pluginRaw).sort((a, b) => a.name.localeCompare(b.name));

    linked = (cfg.trackedPluginAgents || [])
      .filter((filePath) => {
        try {
          return fs.statSync(filePath).isFile();
        } catch {
          return false;
        }
      })
      .map((filePath) => ({
        ...loadAgentFile(filePath, provider),
        source: pluginSourceLabel(filePath, pluginMarketplacesRoot),
        linked: true,
      }));
  }

  // Sessions are scoped to whichever project directory is currently active
  // (cwd, or the selected bookmark project) — projectAgentsDir is always
  // <root>/<provider dir>/agents, so strip that back off to get <root>.
  const projectRoot = path.dirname(path.dirname(projectAgentsDir));
  const sessions = sessionsForCwd(projectRoot, provider).map((s) => formatSessionRow(s, provider));

  return {
    cwd,
    stackTags: detectStackTags(cwd),
    project: { dir: projectAgentsDir, agents: project, writable: true },
    user: { dir: userDir, agents: [...user, ...linked], writable: true },
    plugin: { dir: pluginMarketplacesRoot, agents: plugin, writable: false },
    sessions: { dir: projectRoot, agents: sessions, writable: false },
    teams: { dir: teamsFile(provider), teams: teamsForProject(loadTeams(provider), projectRoot), writable: false },
  };
}

function buildSearchIndex(cwd, cwdAgentsDir, cfg, provider = CLAUDE_PROVIDER) {
  const entries = [];

  function addProjectDir(dir, label, root) {
    for (const agent of listAgentFiles(dir, provider).map((f) => loadAgentFile(f, provider))) {
      entries.push({
        ...agent,
        scopeKind: "project",
        label,
        root,
        writable: true,
      });
    }
  }

  addProjectDir(cwdAgentsDir, `${path.basename(cwd)} (cwd)`, cwd);
  for (const { root } of resolveBookmarkEntries(cfg.bookmarks, provider)) {
    if (path.resolve(root) === path.resolve(cwd)) continue;
    addProjectDir(provider.projectAgentsDir(root), path.basename(root), root);
  }

  const userDir = provider.userAgentsDir();
  for (const agent of listAgentFiles(userDir, provider).map((f) => loadAgentFile(f, provider))) {
    entries.push({
      ...agent,
      scopeKind: "user",
      label: "User",
      root: null,
      writable: true,
    });
  }

  if (!provider.hasPlugins) return entries;

  const pluginMarketplacesRoot = path.join(
    os.homedir(),
    ".claude",
    "plugins",
    "marketplaces",
  );
  const pluginRaw = (bgScan.get("plugin-dirs", pluginMarketplacesRoot) || [])
    .flatMap((dir) => listAgentFiles(dir, provider))
    .map((f) => ({
      ...loadAgentFile(f, provider),
      source: pluginSourceLabel(f, pluginMarketplacesRoot),
    }));
  for (const agent of dedupeAgents(pluginRaw)) {
    entries.push({
      ...agent,
      scopeKind: "plugin",
      label: agent.source,
      root: null,
      writable: false,
    });
  }

  for (const filePath of cfg.trackedPluginAgents || []) {
    let isFile = false;
    try {
      isFile = fs.statSync(filePath).isFile();
    } catch {
      isFile = false;
    }
    if (!isFile) continue;
    const agent = loadAgentFile(filePath, provider);
    entries.push({
      ...agent,
      scopeKind: "user",
      label: `linked: ${pluginSourceLabel(filePath, pluginMarketplacesRoot)}`,
      root: null,
      writable: true,
      linked: true,
    });
  }

  return entries;
}

// Cheap variant of buildSearchIndex for opening the search screen: the main
// list loop already ran scanAll() this tick (cwd project agents, user agents
// incl. linked, plugin marketplace agents), so re-walking those same
// directories/parsing those same files again buys nothing but load-time lag.
// Only bookmarked project folders (not covered by scanAll, which only knows
// about the currently active project) still need a fresh, and cheap, look.
function buildSearchIndexFromScan(data, cwd, cfg, provider = CLAUDE_PROVIDER) {
  const entries = [];

  for (const agent of data.project.agents) {
    entries.push({
      ...agent,
      scopeKind: "project",
      label: `${path.basename(cwd)} (cwd)`,
      root: cwd,
      writable: true,
    });
  }

  for (const { root } of resolveBookmarkEntries(cfg.bookmarks, provider)) {
    if (path.resolve(root) === path.resolve(cwd)) continue;
    for (const agent of listAgentFiles(provider.projectAgentsDir(root), provider).map((f) =>
      loadAgentFile(f, provider),
    )) {
      entries.push({
        ...agent,
        scopeKind: "project",
        label: path.basename(root),
        root,
        writable: true,
      });
    }
  }

  const pluginMarketplacesRoot = path.join(
    os.homedir(),
    ".claude",
    "plugins",
    "marketplaces",
  );

  for (const agent of data.user.agents) {
    entries.push({
      ...agent,
      scopeKind: "user",
      label: agent.linked
        ? `linked: ${pluginSourceLabel(agent.file, pluginMarketplacesRoot)}`
        : "User",
      root: null,
      writable: true,
    });
  }

  if (!provider.hasPlugins) return entries;

  for (const agent of data.plugin.agents) {
    entries.push({
      ...agent,
      scopeKind: "plugin",
      label: agent.source,
      root: null,
      writable: false,
    });
  }

  return entries;
}

function filterSearchIndex(entries, query) {
  const q = query.trim().toLowerCase();
  if (!q) return entries;
  return entries.filter(
    (e) =>
      e.name.toLowerCase().includes(q) ||
      e.description.toLowerCase().includes(q) ||
      e.label.toLowerCase().includes(q),
  );
}

module.exports = {
  listMdFiles,
  listAgentFiles,
  parseFrontmatter,
  loadAgentFile,
  findPluginAgentDirs,
  pluginSourceLabel,
  dedupeAgents,
  resolveBookmarkEntries,
  excludeBookmarkMatch,
  scanAll,
  buildSearchIndex,
  buildSearchIndexFromScan,
  filterSearchIndex,
};
