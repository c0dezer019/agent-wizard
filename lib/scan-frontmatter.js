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
  const lines = fmBlock.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const kv = lines[i].match(/^([A-Za-z_][A-Za-z0-9_-]*):\s?(.*)$/);
    if (!kv) continue;
    let value = kv[2].trim();
    // Block scalar (`>-`, `|`, ...): the value is the indented lines below,
    // joined into one line since it is only used for list and search rows.
    if (/^[>|][+-]?$/.test(value)) {
      const block = [];
      while (i + 1 < lines.length && /^(\s+|$)/.test(lines[i + 1])) block.push(lines[++i].trim());
      value = block.filter(Boolean).join(" ");
    }
    fm[kv[1]] = stripQuotes(value);
  }
  return { name: fm.name || null, description: fm.description || "", body };
}

module.exports = { parseFrontmatter };
