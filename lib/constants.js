"use strict";

// ---------------------------------------------------------------------------
// Shared constants
// ---------------------------------------------------------------------------

const TABS = ["project", "user", "plugin", "sessions", "teams"];

// Codex mode has no plugin-marketplace concept — hide that tab. Kept as a
// separate list rather than filtering TABS by provider.hasPlugins at every
// call site, since render.js/agent-wizard.js index into it positionally.
const CODEX_TABS = TABS.filter((t) => t !== "plugin");

function tabsFor(provider) {
  return provider && provider.hasPlugins === false ? CODEX_TABS : TABS;
}

const BUILTIN_NAMES = new Set([
  "general-purpose",
  "Explore",
  "Plan",
  "statusline-setup",
  "claude-code-guide",
  "claude",
]);

const MIN_DESC_WIDTH = 10;
const MAX_NAME_WIDTH = 32;
const MAX_SOURCE_WIDTH = 30;

module.exports = {
  TABS,
  CODEX_TABS,
  tabsFor,
  BUILTIN_NAMES,
  MIN_DESC_WIDTH,
  MAX_NAME_WIDTH,
  MAX_SOURCE_WIDTH,
};
