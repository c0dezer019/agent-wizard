"use strict";

const fs = require("fs");
const path = require("path");

const { CLAUDE_PROVIDER } = require("./provider");

// ---------------------------------------------------------------------------
// agent-wizard's own record of sessions it launched: which agent (if any)
// was used, which project directory, and when. This is the "Sessions" tab's
// source of truth — unlike parsing the tool's internal transcript format,
// this is data agent-wizard itself wrote, so it can't drift out from under a
// Claude Code / Codex update. The one thing still borrowed from the tool
// itself is the session ID (see lib/sessions.js and lib/codex-sessions.js:
// detectSessionId), since that's needed to call `claude --resume <id>` /
// `codex resume <id>`.
//
// Claude and Codex each get their own log file under their own
// <provider.configHome()>/agent-wizard/ — separate bookmarks/teams/sessions
// per tool, same convention lib/config.js and lib/teams.js use.
// ---------------------------------------------------------------------------

const MAX_RECORDS = 300;

function sessionLogFile(provider = CLAUDE_PROVIDER) {
  return path.join(provider.configHome(), "agent-wizard", "sessions.json");
}

function isValidRecord(r) {
  return (
    r &&
    typeof r === "object" &&
    typeof r.sessionId === "string" &&
    typeof r.cwd === "string" &&
    typeof r.lastActiveAt === "number"
  );
}

function loadSessionLog(provider = CLAUDE_PROVIDER) {
  try {
    const raw = fs.readFileSync(sessionLogFile(provider), "utf8");
    const data = JSON.parse(raw);
    return Array.isArray(data.sessions) ? data.sessions.filter(isValidRecord) : [];
  } catch {
    return [];
  }
}

function saveSessionLog(sessions, provider = CLAUDE_PROVIDER) {
  const file = sessionLogFile(provider);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const trimmed = sessions
    .slice()
    .sort((a, b) => b.lastActiveAt - a.lastActiveAt)
    .slice(0, MAX_RECORDS);
  // Write-then-rename: a reader (or a crash) must never see a half-written
  // log, since loadSessionLog reads that as empty and the next save would
  // erase the history.
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ sessions: trimmed }, null, 2) + "\n", "utf8");
  fs.renameSync(tmp, file);
}

function removeSessionRecord(sessionId, provider = CLAUDE_PROVIDER) {
  saveSessionLog(
    loadSessionLog(provider).filter((s) => s.sessionId !== sessionId),
    provider,
  );
}

// Records that `sessionId` (in `cwd`, using `agentName` — null for none) is
// either new or just became active again. Called before a spawn when the ID is
// already known, and again after it returns.
function upsertSessionRecord({ sessionId, cwd, agentName }, provider = CLAUDE_PROVIDER) {
  const root = path.resolve(cwd);
  const sessions = loadSessionLog(provider);
  const now = Date.now();
  const idx = sessions.findIndex(
    (s) => s.sessionId === sessionId && path.resolve(s.cwd) === root,
  );
  if (idx === -1) {
    sessions.push({
      sessionId,
      cwd: root,
      agentName: agentName || null,
      startedAt: now,
      lastActiveAt: now,
    });
  } else {
    sessions[idx] = {
      ...sessions[idx],
      agentName: agentName || null,
      lastActiveAt: now,
    };
  }
  saveSessionLog(sessions, provider);
}

function sessionsForCwd(cwd, provider = CLAUDE_PROVIDER, limit = 100) {
  const root = path.resolve(cwd);
  return loadSessionLog(provider)
    .filter((s) => path.resolve(s.cwd) === root)
    .sort((a, b) => b.lastActiveAt - a.lastActiveAt)
    .slice(0, limit);
}

module.exports = {
  sessionLogFile,
  loadSessionLog,
  saveSessionLog,
  upsertSessionRecord,
  removeSessionRecord,
  sessionsForCwd,
};
