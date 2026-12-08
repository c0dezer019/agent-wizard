"use strict";

const fs = require("fs");
const path = require("path");
const os = require("os");

const { truncate, readFileHead, readHeadLines } = require("./util");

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
  const home = process.env.CODEX_HOME || path.join(os.homedir(), ".codex");
  return path.join(home, "sessions");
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
// Only reads up to the first newline: rollout files can be many MB, and
// this runs once per rollout file when locating a session.
function readSessionMeta(filePath) {
  const head = readFileHead(filePath, (t) => t.includes("\n"));
  if (!head) return null;
  const raw = head.text;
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

// The session created in `root` at or after `sinceMs` (the first one, if
// several). Unlike detectSessionId this ignores older sessions that are merely
// still being written: Codex IDs are UUIDv7, so each carries its creation time.
// Subagent threads are skipped.
function detectNewSessionId(root, sinceMs) {
  const target = path.resolve(root);
  let best = null;
  for (const filePath of listRolloutFiles()) {
    try {
      if (fs.statSync(filePath).mtimeMs < sinceMs) continue;
    } catch {
      continue;
    }
    const meta = readSessionMeta(filePath);
    if (!meta || !meta.session_id || !meta.cwd) continue;
    if (meta.thread_source === "subagent" || path.resolve(meta.cwd) !== target) continue;
    const createdAt = parseInt(meta.session_id.replace(/-/g, "").slice(0, 12), 16);
    if (createdAt < sinceMs) continue;
    if (!best || createdAt < best.createdAt) best = { sessionId: meta.session_id, createdAt };
  }
  return best ? best.sessionId : null;
}

// sessionId -> rollout path, filled in as files are read so the Sessions tab
// (one lookup per listed session, on every rescan) doesn't re-open every
// rollout under ~/.codex/sessions each time. Files whose meta parsed are
// never re-read; entries are verified to still exist before being trusted.
const rolloutBySession = new Map();
const indexedRollouts = new Set();

function findRolloutFileForSession(sessionId) {
  const known = rolloutBySession.get(sessionId);
  if (known) {
    try {
      if (fs.statSync(known).isFile()) return known;
      // eslint-disable-next-line no-empty
    } catch {}
    rolloutBySession.delete(sessionId);
    indexedRollouts.delete(known);
  }
  for (const filePath of listRolloutFiles()) {
    if (indexedRollouts.has(filePath)) continue;
    const meta = readSessionMeta(filePath);
    if (meta && meta.session_id) {
      indexedRollouts.add(filePath);
      if (!rolloutBySession.has(meta.session_id)) rolloutBySession.set(meta.session_id, filePath);
    }
    if (meta && meta.session_id === sessionId) return filePath;
  }
  return null;
}

function readJsonlEntries(filePath, maxLines) {
  const slice = readHeadLines(filePath, maxLines);
  if (!slice) return [];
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

module.exports = {
  codexSessionsRoot,
  detectSessionId,
  detectNewSessionId,
  readSessionSummary,
};
