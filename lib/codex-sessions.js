"use strict";

const fs = require("fs");
const path = require("path");
const os = require("os");

const { truncate } = require("./util");

// ---------------------------------------------------------------------------
// Talks to Codex CLI's own transcript storage — the Codex-flavored sibling of
// lib/sessions.js (which does the same for Claude Code). Codex stores
// sessions as `rollout-*.jsonl` files under a date-partitioned tree
// (~/.codex/sessions/YYYY/MM/DD/), not one flat per-project directory like
// Claude Code, so finding "sessions for this cwd" means scanning that whole
// tree and reading each file's first line (a `session_meta` event carrying
// `payload.cwd` and `payload.session_id`).
//
// Best-effort only, same contract as lib/sessions.js: agent-wizard's own log
// (lib/session-log.js) is the source of truth for what it launched — this
// module is only used to (a) recover the session ID Codex assigned right
// after a spawn returns, and (b) read a one-line preview of the first user
// message, display-only.
// ---------------------------------------------------------------------------

function codexSessionsRoot() {
  return path.join(os.homedir(), ".codex", "sessions");
}

function walkRolloutFiles(dir, out) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const ent of entries) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) walkRolloutFiles(full, out);
    else if (ent.isFile() && ent.name.endsWith(".jsonl")) out.push(full);
  }
}

function listRolloutFiles() {
  const out = [];
  walkRolloutFiles(codexSessionsRoot(), out);
  return out;
}

// Reads just the first line of a rollout file — the session_meta event — and
// parses it. Returns null on any read/parse failure (partially-written file,
// permissions, etc.) rather than throwing.
function readSessionMeta(filePath) {
  let raw;
  try {
    raw = fs.readFileSync(filePath, "utf8");
  } catch {
    return null;
  }
  const firstLine = raw.slice(0, raw.indexOf("\n") === -1 ? raw.length : raw.indexOf("\n"));
  try {
    const entry = JSON.parse(firstLine);
    if (entry.type !== "session_meta") return null;
    return entry.payload || null;
  } catch {
    return null;
  }
}

// Best-effort: the newest rollout file under the sessions tree whose
// session_meta.cwd matches `root` and whose mtime >= sinceMs. Mirrors
// lib/sessions.js's detectSessionId.
function detectSessionId(root, sinceMs) {
  const target = path.resolve(root);
  let best = null;
  for (const filePath of listRolloutFiles()) {
    let mtimeMs = 0;
    try {
      mtimeMs = fs.statSync(filePath).mtimeMs;
    } catch {
      continue;
    }
    if (mtimeMs < sinceMs) continue;
    const meta = readSessionMeta(filePath);
    if (!meta || !meta.cwd || path.resolve(meta.cwd) !== target) continue;
    if (!best || mtimeMs > best.mtimeMs) {
      best = { sessionId: meta.session_id, mtimeMs };
    }
  }
  return best ? best.sessionId : null;
}

function findRolloutFileForSession(sessionId) {
  for (const filePath of listRolloutFiles()) {
    const meta = readSessionMeta(filePath);
    if (meta && meta.session_id === sessionId) return filePath;
  }
  return null;
}

function readJsonlEntries(filePath, maxLines) {
  let raw;
  try {
    raw = fs.readFileSync(filePath, "utf8");
  } catch {
    return [];
  }
  const lines = raw.split("\n").filter(Boolean);
  const slice = maxLines ? lines.slice(0, maxLines) : lines;
  const out = [];
  for (const line of slice) {
    try {
      out.push(JSON.parse(line));
      // eslint-disable-next-line no-empty
    } catch {}
  }
  return out;
}

// Best-effort: first user-authored message text (event_msg / user_message),
// for a one-line preview in the Sessions tab. Display-only.
function readSessionSummary(root, sessionId, maxChars = 80) {
  const filePath = findRolloutFileForSession(sessionId);
  if (!filePath) return null;
  const entries = readJsonlEntries(filePath, 60);
  for (const e of entries) {
    if (!e || e.type !== "event_msg" || !e.payload || e.payload.type !== "user_message") continue;
    const text = (e.payload.message || "").replace(/\s+/g, " ").trim();
    if (text) return truncate(text, maxChars);
  }
  return null;
}

module.exports = { codexSessionsRoot, detectSessionId, readSessionSummary };
