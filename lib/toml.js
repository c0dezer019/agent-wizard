"use strict";

// ---------------------------------------------------------------------------
// Minimal TOML reader/writer restricted to the 3 keys Codex agent files use
// (name, description, developer_instructions). Not a general TOML parser —
// deliberately narrow so it needs no dependency. Handles the two string
// forms real ~/.codex/agents/*.toml files use: '''literal''' and
// """basic""" (single-line "..." too, for name/description).
// ---------------------------------------------------------------------------

// Matches `key = """...."""`, `key = '''....'''`, or `key = "one line"` at
// the start of a line. Multi-line bodies are captured non-greedily up to the
// matching close delimiter.
function makeKeyRegex(key) {
  const k = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(
    `^${k}\\s*=\\s*(?:'''([\\s\\S]*?)'''|"""([\\s\\S]*?)"""|"((?:[^"\\\\]|\\\\.)*)")`,
    "m",
  );
}

function unescapeBasicString(s) {
  return s
    .replace(/\\n/g, "\n")
    .replace(/\\t/g, "\t")
    .replace(/\\"/g, '"')
    .replace(/\\\\/g, "\\");
}

function extractField(raw, key) {
  const m = raw.match(makeKeyRegex(key));
  if (!m) return null;
  if (m[1] !== undefined) return m[1]; // '''literal''' — verbatim, no escaping
  if (m[2] !== undefined) return unescapeBasicString(m[2]); // """basic"""
  return unescapeBasicString(m[3]); // "one line"
}

function parseCodexAgentToml(raw) {
  const name = extractField(raw, "name");
  const description = extractField(raw, "description");
  const developer_instructions = extractField(raw, "developer_instructions");
  return {
    name: name === null ? null : name.trim(),
    description: description === null ? "" : description,
    developer_instructions: developer_instructions === null ? "" : developer_instructions,
  };
}

function escapeBasicString(s) {
  return s.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

// Emits `key = '''...'''` (preferred, no escaping needed) unless the content
// itself contains a `'''` run, in which case falls back to an escaped
// `"""..."""` block.
function serializeMultilineField(key, value) {
  const text = value || "";
  if (!text.includes("'''")) {
    return `${key} = '''${text}'''`;
  }
  return `${key} = """${escapeBasicString(text)}"""`;
}

function serializeLineField(key, value) {
  return `${key} = "${escapeBasicString(value || "")}"`;
}

function buildCodexAgentToml({ name, description, developer_instructions }) {
  return (
    [
      serializeLineField("name", name),
      serializeMultilineField("description", description),
      serializeMultilineField("developer_instructions", developer_instructions),
    ].join("\n") + "\n"
  );
}

function looksLikeCodexAgentFile(text) {
  return /^\s*name\s*=/.test(text || "");
}

module.exports = {
  parseCodexAgentToml,
  buildCodexAgentToml,
  looksLikeCodexAgentFile,
};
