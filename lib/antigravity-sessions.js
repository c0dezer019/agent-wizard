"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");

const { truncate } = require("./util");

// ---------------------------------------------------------------------------
// Antigravity (`agy`) conversation lookup. `agy` appends one row per submitted
// prompt to history.jsonl: {display, timestamp (ms), workspace, conversationId,
// type?}. Some rows (slash commands before a conversation exists) have no
// conversationId. Same best-effort contract as lib/sessions.js.
// ---------------------------------------------------------------------------

function historyFile() {
  return path.join(os.homedir(), ".gemini", "antigravity-cli", "history.jsonl");
}

// Parsed rows, re-read only when the file changes: the Sessions tab asks for
// one preview per row on every rescan.
let cache = { key: null, rows: [] };

function readHistory() {
  const file = historyFile();
  let stat;
  try {
    stat = fs.statSync(file);
  } catch {
    return [];
  }
  const key = `${file}\0${stat.mtimeMs}\0${stat.size}`;
  if (cache.key === key) return cache.rows;
  const rows = [];
  try {
    for (const line of fs.readFileSync(file, "utf8").split("\n")) {
      try {
        const row = JSON.parse(line);
        if (row && row.conversationId) rows.push(row);
        // eslint-disable-next-line no-empty
      } catch {}
    }
  } catch {
    return [];
  }
  cache = { key, rows };
  return rows;
}

function rowsIn(root) {
  const target = path.resolve(root);
  return readHistory().filter((r) => r.workspace && path.resolve(r.workspace) === target);
}

// The conversation most recently typed into in `root` since `sinceMs`.
function detectSessionId(root, sinceMs) {
  let best = null;
  for (const r of rowsIn(root)) {
    if (r.timestamp >= sinceMs && (!best || r.timestamp >= best.timestamp)) best = r;
  }
  return best ? best.conversationId : null;
}

// The first conversation *started* in `root` at or after `sinceMs`; older ones
// that merely received another prompt don't count.
function detectNewSessionId(root, sinceMs) {
  const startedAt = new Map();
  for (const r of rowsIn(root)) {
    const known = startedAt.get(r.conversationId);
    if (known === undefined || r.timestamp < known) startedAt.set(r.conversationId, r.timestamp);
  }
  let best = null;
  for (const [id, at] of startedAt) {
    if (at >= sinceMs && (!best || at < best.at)) best = { id, at };
  }
  return best ? best.id : null;
}

function readSessionSummary(root, sessionId, maxChars = 80) {
  const row = rowsIn(root).find(
    (r) => r.conversationId === sessionId && r.type !== "slash_command" && r.display,
  );
  return row ? truncate(row.display.replace(/\s+/g, " ").trim(), maxChars) : null;
}

module.exports = { historyFile, detectSessionId, detectNewSessionId, readSessionSummary };
