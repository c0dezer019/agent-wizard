"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");

const { parseFrontmatter } = require("./scan-frontmatter");
const { parseCodexAgentToml, buildCodexAgentToml, looksLikeCodexAgentFile } = require("./toml");
const claudeSessions = require("./sessions");
const codexSessions = require("./codex-sessions");
const antigravitySessions = require("./antigravity-sessions");

// ---------------------------------------------------------------------------
// Provider abstraction: everything that differs between managing Claude Code
// agents (.claude/agents/*.md, frontmatter+markdown, `claude` CLI) and Codex
// agents (.codex/agents/*.toml, `name`/`description`/`developer_instructions`
// keys, `codex` CLI). Every scan/action/render function that used to
// hardcode ".claude"/".md"/"claude" takes a `provider` argument instead —
// default is CLAUDE_PROVIDER so existing call sites/tests keep working.
//
// Codex has no `--agent` flag (confirmed via `codex --help`/`codex exec
// --help`) — the working equivalent is seeding the initial prompt of an
// interactive session with a mention of the agent's name and asking Codex
// to adopt that persona for the rest of the session. `codex exec` (alias
// `e`) also has no `--system-prompt-file`, so generateInvocation prepends
// the system prompt into the prompt text instead of passing it as a
// separate flag.
// ---------------------------------------------------------------------------

function seedAgentPrompt(name) {
  return `Use ${name} for the remainder of this session.`;
}

// Both providers' generateInvocation/interactiveInvocation take the same
// `{ systemPromptText, systemPromptFile }` options shape — Claude passes
// whichever it got straight through as a CLI flag; Codex has no
// --system-prompt-file equivalent, so it reads the file (if given) and
// prepends its text ahead of the prompt instead.
function resolveSystemPromptText({ systemPromptText, systemPromptFile } = {}) {
  if (systemPromptFile) {
    try {
      return fs.readFileSync(systemPromptFile, "utf8");
    } catch {
      return systemPromptText || "";
    }
  }
  return systemPromptText || "";
}

function combinePrompt(systemPromptText, promptText) {
  return systemPromptText ? `${systemPromptText}\n\n${promptText}` : promptText;
}

const CLAUDE_PROVIDER = {
  id: "claude",
  cli: "claude",
  ext: ".md",
  label: "Claude",

  configHome() {
    return path.join(os.homedir(), ".claude");
  },
  userAgentsDir() {
    return path.join(this.configHome(), "agents");
  },
  projectAgentsDir(root) {
    return path.join(root, ".claude", "agents");
  },

  parseAgentFile(raw) {
    const fm = parseFrontmatter(raw);
    return { name: fm.name, description: fm.description, body: fm.body };
  },
  buildManualTemplate(name, description, guidelines) {
    const guidelinesBlock = guidelines
      ? `\n\n## Guidelines\n\n${guidelines}\n`
      : "";
    return `---
name: ${name}
description: ${description || "TODO: describe when Claude should delegate to this agent"}
# tools: Read, Grep, Glob   # omit this line to inherit all tools
# model: sonnet             # omit this line to inherit the session model
---

TODO: write the system prompt / instructions for this agent here.${guidelinesBlock}
`;
  },
  looksLikeAgentFile(text) {
    return (text || "").startsWith("---");
  },

  // Managed team-roster block lives directly in the file text for markdown
  // agents — extract/apply are identity ops, the regex logic in
  // lib/actions.js (upsertManagedBlock/stripManagedBlock) operates on raw
  // file text unchanged.
  extractManagedText(raw) {
    return raw;
  },
  applyManagedText(raw, newText) {
    return newText;
  },

  hasPlugins: true,
  builtinNames: require("./constants").BUILTIN_NAMES,

  detectSessionId: claudeSessions.detectSessionId,
  hasTranscript: claudeSessions.hasTranscript,
  readSessionSummary: claudeSessions.readSessionSummary,

  runArgs(name, sessionId) {
    const args = ["--agent", name];
    if (sessionId) args.push("--session-id", sessionId);
    return { cmd: "claude", args };
  },
  // Lets a launch be logged before it runs (see lib/actions.js).
  supportsPresetSessionId: true,
  resumeArgs(sessionId, agentOverride) {
    const args = ["--resume", sessionId];
    if (typeof agentOverride === "string") args.push("--agent", agentOverride);
    return args;
  },
  supportsResumeAgentOverride: true,

  generateInvocation(promptText, sysOpts) {
    const { systemPromptText, systemPromptFile } = sysOpts || {};
    const args = ["-p", promptText, "--tools", ""];
    if (systemPromptFile) args.push("--system-prompt-file", systemPromptFile);
    else if (systemPromptText) args.push("--system-prompt", systemPromptText);
    return { cmd: "claude", args };
  },
  interactiveInvocation(promptText, sysOpts) {
    const { systemPromptFile } = sysOpts || {};
    const args = systemPromptFile
      ? ["--system-prompt-file", systemPromptFile, promptText]
      : [promptText];
    return { cmd: "claude", args };
  },

  palette: {
    accent: "#FF7A00", // max orange (header border/accent)
    success: "#3FB950",
    warning: "#D29922",
    error: "#F85149",
    muted: "#8B949E",
  },
};

const CODEX_PROVIDER = {
  id: "codex",
  cli: "codex",
  ext: ".toml",
  label: "Codex",

  configHome() {
    return path.join(os.homedir(), ".codex");
  },
  userAgentsDir() {
    return path.join(this.configHome(), "agents");
  },
  projectAgentsDir(root) {
    return path.join(root, ".codex", "agents");
  },

  parseAgentFile(raw) {
    const toml = parseCodexAgentToml(raw);
    return {
      name: toml.name,
      description: toml.description,
      body: toml.developer_instructions,
    };
  },
  buildManualTemplate(name, description, guidelines) {
    const instructions = [
      "TODO: write this agent's developer instructions here.",
      guidelines ? `\n## Guidelines\n\n${guidelines}` : "",
    ].join("");
    return buildCodexAgentToml({
      name,
      description: description || "TODO: describe this agent",
      developer_instructions: instructions,
    });
  },
  looksLikeAgentFile(text) {
    return looksLikeCodexAgentFile(text);
  },

  // Managed team-roster block for a Codex agent lives inside the
  // developer_instructions TOML string value, not as bare top-level text
  // (arbitrary comment lines there would break the TOML). extract/apply
  // round-trip through the existing 3-key parser/serializer, preserving
  // name/description untouched.
  extractManagedText(raw) {
    return parseCodexAgentToml(raw).developer_instructions || "";
  },
  applyManagedText(raw, newText) {
    const parsed = parseCodexAgentToml(raw);
    return buildCodexAgentToml({ ...parsed, developer_instructions: newText });
  },

  hasPlugins: false,
  builtinNames: new Set(),

  detectSessionId: codexSessions.detectSessionId,
  detectNewSessionId: codexSessions.detectNewSessionId,
  readSessionSummary: codexSessions.readSessionSummary,

  runArgs(name) {
    return { cmd: "codex", args: [seedAgentPrompt(name)] };
  },
  supportsPresetSessionId: false,
  resumeArgs(sessionId /*, agentOverride — unsupported, see supportsResumeAgentOverride */) {
    return ["resume", sessionId];
  },
  supportsResumeAgentOverride: false,

  generateInvocation(promptText, sysOpts) {
    const systemPromptText = resolveSystemPromptText(sysOpts);
    return { cmd: "codex", args: ["exec", combinePrompt(systemPromptText, promptText)] };
  },
  interactiveInvocation(promptText, sysOpts) {
    const systemPromptText = resolveSystemPromptText(sysOpts);
    return { cmd: "codex", args: [combinePrompt(systemPromptText, promptText)] };
  },

  palette: {
    accent: "#0057FF", // deep electric blue (header border/accent)
    success: "#3FB950",
    warning: "#D29922",
    error: "#F85149",
    muted: "#8B949E",
  },
};

// Antigravity (`agy`). Agent files are flat <name>.md; `agy` also loads
// <name>/agent.md, so those are listed (never created) — see `nestedFile`.
// It does not load <name>/SKILL.md. It has no system-prompt flag, so the
// system prompt is prepended to the prompt, as for Codex.
const ANTIGRAVITY_PROVIDER = {
  id: "antigravity",
  cli: "agy",
  ext: ".md",
  nestedFile: "agent.md",
  label: "Antigravity",

  // Where agent-wizard keeps its own files for this mode.
  configHome() {
    return path.join(os.homedir(), ".gemini");
  },
  userAgentsDir() {
    return path.join(this.configHome(), "config", "agents");
  },
  projectAgentsDir(root) {
    return path.join(root, ".agents", "agents");
  },

  parseAgentFile: CLAUDE_PROVIDER.parseAgentFile,
  // `tools` is written out because an agent without it only gets a small
  // read-only default set. The block scalar keeps any description valid YAML.
  buildManualTemplate(name, description, guidelines) {
    const guidelinesBlock = guidelines ? `\n## Guidelines\n\n${guidelines}\n` : "";
    return `---
name: ${name}
description: >-
  ${description || "TODO: describe when to use this agent"}
mainAgent: true
subagent: true
tools: [read_file, edit_file, write_file, run_command, manage_task, search_web]
---

TODO: write the system prompt / instructions for this agent here.
${guidelinesBlock}`;
  },
  looksLikeAgentFile: CLAUDE_PROVIDER.looksLikeAgentFile,
  extractManagedText: CLAUDE_PROVIDER.extractManagedText,
  applyManagedText: CLAUDE_PROVIDER.applyManagedText,

  hasPlugins: false,
  builtinNames: new Set(["self", "browser", "research"]),

  detectSessionId: antigravitySessions.detectSessionId,
  detectNewSessionId: antigravitySessions.detectNewSessionId,
  readSessionSummary: antigravitySessions.readSessionSummary,

  runArgs(name) {
    return { cmd: "agy", args: ["--agent", name] };
  },
  supportsPresetSessionId: false,
  resumeArgs(sessionId, agentOverride) {
    const args = [`--resume=${sessionId}`];
    if (typeof agentOverride === "string") args.push("--agent", agentOverride);
    return args;
  },
  supportsResumeAgentOverride: true,

  generateInvocation(promptText, sysOpts) {
    const systemPromptText = resolveSystemPromptText(sysOpts);
    return { cmd: "agy", args: ["-p", combinePrompt(systemPromptText, promptText)] };
  },
  interactiveInvocation(promptText, sysOpts) {
    const systemPromptText = resolveSystemPromptText(sysOpts);
    return { cmd: "agy", args: ["-i", combinePrompt(systemPromptText, promptText)] };
  },

  palette: {
    accent: "#8E75F0",
    success: "#3FB950",
    warning: "#D29922",
    error: "#F85149",
    muted: "#8B949E",
  },
};

const PROVIDERS = {
  claude: CLAUDE_PROVIDER,
  codex: CODEX_PROVIDER,
  antigravity: ANTIGRAVITY_PROVIDER,
};

function getProvider(id) {
  return PROVIDERS[id] || CLAUDE_PROVIDER;
}

// The `p` key cycles through the providers in PROVIDERS order.
function nextProvider(provider) {
  const all = Object.values(PROVIDERS);
  return all[(all.findIndex((x) => x.id === provider.id) + 1) % all.length];
}

// Fallback agent name for a file with no `name` of its own.
function agentBaseName(file, provider) {
  return provider.nestedFile && path.basename(file) === provider.nestedFile
    ? path.basename(path.dirname(file))
    : path.basename(file, provider.ext);
}

module.exports = {
  CLAUDE_PROVIDER,
  CODEX_PROVIDER,
  ANTIGRAVITY_PROVIDER,
  getProvider,
  nextProvider,
  agentBaseName,
  seedAgentPrompt,
};
