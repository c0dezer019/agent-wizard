"use strict";

const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");

const { withTempHome, mkTempDir, writeAgentFile } = require("./test-helpers");
const { ANTIGRAVITY_PROVIDER: agy, getProvider, nextProvider, CLAUDE_PROVIDER, CODEX_PROVIDER } = require("./provider");
const { listAgentFiles, loadAgentFile, scanAll, resolveBookmarkEntries } = require("./scan");
const { parseFrontmatter } = require("./scan-frontmatter");
const { loadMode, saveMode } = require("./config");
const { removeAgentFile } = require("./actions");
const { rowsFor } = require("./render");

test("agent directories", () => {
  const t = withTempHome();
  try {
    assert.strictEqual(agy.projectAgentsDir("/p"), path.join("/p", ".agents", "agents"));
    assert.strictEqual(agy.userAgentsDir(), path.join(t.home, ".gemini", "config", "agents"));
  } finally {
    t.restore();
  }
});

test("run, resume, draft and interactive arguments", () => {
  assert.deepStrictEqual(agy.runArgs("a"), { cmd: "agy", args: ["--agent", "a"] });
  assert.deepStrictEqual(agy.resumeArgs("id1", "a"), ["--resume=id1", "--agent", "a"]);
  assert.deepStrictEqual(agy.resumeArgs("id1"), ["--resume=id1"]);
  assert.deepStrictEqual(agy.generateInvocation("do", { systemPromptText: "sys" }).args, ["-p", "sys\n\ndo"]);
  assert.deepStrictEqual(agy.interactiveInvocation("do", {}).args, ["-i", "do"]);
});

test("provider lookup and mode cycle", () => {
  assert.strictEqual(getProvider("antigravity"), agy);
  assert.strictEqual(nextProvider(CLAUDE_PROVIDER), CODEX_PROVIDER);
  assert.strictEqual(nextProvider(CODEX_PROVIDER), agy);
  assert.strictEqual(nextProvider(agy), CLAUDE_PROVIDER);
  const t = withTempHome();
  try {
    saveMode("antigravity");
    assert.strictEqual(loadMode(), "antigravity");
  } finally {
    t.restore();
  }
});

test("manual template has tools and round-trips name and description", () => {
  const raw = agy.buildManualTemplate("rev", "Use when: reviewing code", "be kind");
  assert.ok(agy.looksLikeAgentFile(raw));
  assert.match(raw, /^tools: \[read_file, /m);
  assert.match(raw, /be kind/);
  const parsed = agy.parseAgentFile(raw);
  assert.strictEqual(parsed.name, "rev");
  assert.strictEqual(parsed.description, "Use when: reviewing code");
});

test("folded and literal block descriptions are read", () => {
  for (const marker of [">-", ">", "|", "|-"]) {
    const fm = parseFrontmatter(`---\nname: a\ndescription: ${marker}\n  first line\n  second line\nmodel: inherit\n---\nbody\n`);
    assert.strictEqual(fm.description, "first line second line", marker);
    assert.strictEqual(fm.name, "a");
  }
});

test("flat and nested agents are listed; other nested markdown is not", () => {
  const dir = mkTempDir();
  const flat = writeAgentFile(dir, "flat", {});
  writeAgentFile(path.join(dir, "nest"), "agent", { name: "nested-one" });
  writeAgentFile(path.join(dir, "other"), "notes", {});
  const files = listAgentFiles(dir, agy);
  assert.deepStrictEqual(files, [flat, path.join(dir, "nest", "agent.md")]);
  assert.strictEqual(loadAgentFile(files[1], agy).name, "nested-one");
  assert.deepStrictEqual(listAgentFiles(dir, CLAUDE_PROVIDER), [flat]);
});

test("deleting a nested agent keeps a folder with other files", () => {
  const dir = mkTempDir();
  const alone = writeAgentFile(path.join(dir, "alone"), "agent", {});
  const rich = writeAgentFile(path.join(dir, "rich"), "agent", {});
  writeAgentFile(path.join(dir, "rich", "references"), "r", {});
  removeAgentFile(alone, agy);
  removeAgentFile(rich, agy);
  assert.ok(!fs.existsSync(path.join(dir, "alone")));
  assert.ok(!fs.existsSync(rich));
  assert.ok(fs.existsSync(path.join(dir, "rich", "references", "r.md")));
});

test("scanAll reads project agents and has no plugin scope", () => {
  const t = withTempHome();
  try {
    const root = mkTempDir();
    writeAgentFile(agy.projectAgentsDir(root), "p1", {});
    const data = scanAll(root, agy.projectAgentsDir(root), { bookmarks: [], trackedPluginAgents: [] }, agy);
    assert.deepStrictEqual(data.project.agents.map((a) => a.name), ["p1"]);
    assert.deepStrictEqual(data.plugin.agents, []);
  } finally {
    t.restore();
  }
});

test("glob bookmarks match the active provider's agent folder", () => {
  const base = mkTempDir();
  writeAgentFile(path.join(base, "c", ".claude", "agents"), "a", {});
  writeAgentFile(path.join(base, "g", ".agents", "agents"), "a", {});
  const roots = (p) => resolveBookmarkEntries([`${base}/*`], p).map((e) => path.basename(e.root));
  assert.deepStrictEqual(roots(agy), ["g"]);
  assert.deepStrictEqual(roots(CLAUDE_PROVIDER), ["c"]);
});

test("conversation ids come from history.jsonl", () => {
  const t = withTempHome();
  try {
    const file = path.join(t.home, ".gemini", "antigravity-cli", "history.jsonl");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const row = (timestamp, conversationId, display, extra = {}) =>
      JSON.stringify({ display, timestamp, workspace: "/w", conversationId, ...extra });
    fs.writeFileSync(
      file,
      [
        row(100, "old", "old first"),
        row(200, undefined, "/agents", { type: "slash_command" }),
        row(210, "new", "/agents", { type: "slash_command" }),
        row(220, "new", "hello there"),
        row(230, "later", "second launch"),
        row(300, "old", "old again"),
        "{half",
      ].join("\n"),
    );
    assert.strictEqual(agy.detectNewSessionId("/w", 150), "new");
    assert.strictEqual(agy.detectSessionId("/w", 150), "old");
    assert.strictEqual(agy.detectNewSessionId("/elsewhere", 0), null);
    assert.strictEqual(agy.readSessionSummary("/w", "new"), "hello there");
    assert.strictEqual(agy.readSessionSummary("/w", "nope"), null);
  } finally {
    t.restore();
  }
});

test("bookmarks view lists glob matches for the active provider", () => {
  const base = mkTempDir();
  writeAgentFile(path.join(base, "c", ".claude", "agents"), "a", {});
  writeAgentFile(path.join(base, "g", ".agents", "agents"), "a", {});
  const cfg = { bookmarks: [`${base}/*`] };
  const roots = (...p) =>
    rowsFor({}, "project", "bookmarks", cfg, ...p)
      .filter((r) => r.kind === "bookmark")
      .map((r) => path.basename(r.root));
  assert.deepStrictEqual(roots(agy), ["g"]);
  assert.deepStrictEqual(roots(), ["c"]);
});
