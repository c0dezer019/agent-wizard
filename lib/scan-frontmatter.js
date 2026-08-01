"use strict";

const { stripQuotes } = require("./util");

// ---------------------------------------------------------------------------
// Claude Code agent frontmatter parsing — split out from lib/scan.js so
// lib/provider.js can depend on it without a scan.js <-> provider.js import
// cycle (scan.js needs `provider` for dir listing; provider.js needs this
// for CLAUDE_PROVIDER.parseAgentFile).
// ---------------------------------------------------------------------------

function parseFrontmatter(content) {
  const m = content.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!m) return { name: null, description: "", body: content };
  const [, fmBlock, body] = m;
  const fm = {};
  for (const line of fmBlock.split(/\r?\n/)) {
    const kv = line.match(/^([A-Za-z_][A-Za-z0-9_-]*):\s?(.*)$/);
    if (kv) fm[kv[1]] = stripQuotes(kv[2].trim());
  }
  return { name: fm.name || null, description: fm.description || "", body };
}

module.exports = { parseFrontmatter };
