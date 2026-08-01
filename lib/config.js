"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");

const { CLAUDE_PROVIDER } = require("./provider");

// ---------------------------------------------------------------------------
// Persistent config (bookmarks, tracked plugin agents). Claude and Codex
// each get their own config.json under their own provider.configHome() —
// bookmarks/tracked-agents don't cross over between the two tools.
// ---------------------------------------------------------------------------

function configFile(provider = CLAUDE_PROVIDER) {
  return path.join(provider.configHome(), "agent-wizard", "config.json");
}

// Small shared file (always under ~/.claude/agent-wizard/, regardless of
// provider) that remembers which provider was last active, so agent-wizard
// reopens in the same mode across launches even though Claude/Codex configs
// themselves stay fully separate.
function modeFile() {
  return path.join(os.homedir(), ".claude", "agent-wizard", "mode.json");
}

function loadMode() {
  try {
    const raw = fs.readFileSync(modeFile(), "utf8");
    const data = JSON.parse(raw);
    return data.mode === "codex" ? "codex" : "claude";
  } catch {
    return "claude";
  }
}

function saveMode(mode) {
  const file = modeFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ mode }, null, 2) + "\n", "utf8");
}

function loadConfig(provider = CLAUDE_PROVIDER) {
  try {
    const raw = fs.readFileSync(configFile(provider), "utf8");
    const data = JSON.parse(raw);
    const bookmarks = Array.isArray(data.bookmarks)
      ? data.bookmarks
          .filter(
            (b) =>
              typeof b === "string" ||
              (b && typeof b === "object" && typeof b.glob === "string"),
          )
          .map((b) =>
            typeof b === "string"
              ? b
              : { glob: b.glob, exclude: Array.isArray(b.exclude) ? b.exclude : [] },
          )
      : [];
    const trackedPluginAgents = Array.isArray(data.trackedPluginAgents)
      ? data.trackedPluginAgents.filter((p) => typeof p === "string")
      : [];
    return { bookmarks, trackedPluginAgents };
  } catch {
    return { bookmarks: [], trackedPluginAgents: [] };
  }
}

function saveConfig(cfg, provider = CLAUDE_PROVIDER) {
  const file = configFile(provider);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(
    file,
    JSON.stringify(
      {
        bookmarks: cfg.bookmarks,
        trackedPluginAgents: cfg.trackedPluginAgents,
      },
      null,
      2,
    ) + "\n",
    "utf8",
  );
}

module.exports = { configFile, loadConfig, saveConfig, loadMode, saveMode, modeFile };
