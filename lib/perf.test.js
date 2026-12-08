"use strict";

// Guards for the performance changes (see CHANGELOG.md): each fast path must
// return exactly what the slow path it replaced returned.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const { mkTempDir } = require("./test-helpers");
const { expandGlobDirs, isDir, readFileHead, readHeadLines } = require("./util");
const bgScan = require("./bg-scan");
const { findPluginAgentDirs } = require("./scan");
const { isRecommended, roleContextScore } = require("./detect");

function mkdirp(...parts) {
  const p = path.join(...parts);
  fs.mkdirSync(p, { recursive: true });
  return p;
}

function naiveHeadLines(filePath, maxLines) {
  const lines = fs.readFileSync(filePath, "utf8").split("\n").filter(Boolean);
  return maxLines ? lines.slice(0, maxLines) : lines;
}

test("bg-scan: worker result for bookmark-glob matches the old synchronous walk", async () => {
  const root = mkTempDir("aw-perf-glob-");
  mkdirp(root, "a", ".claude", "agents");
  mkdirp(root, "b", "nested", ".claude", "agents");
  mkdirp(root, "c", "no-agents-here");
  mkdirp(root, "node_modules", "x", ".claude", "agents"); // skipped by the glob walker
  const pattern = path.join(root, "**");

  const old = expandGlobDirs(pattern).filter((r) => isDir(path.join(r, ".claude", "agents")));
  assert.deepEqual(bgScan.compute("bookmark-glob", pattern), old);
  const viaWorker = await bgScan.refresh("bookmark-glob", pattern);
  assert.deepEqual(viaWorker, old);
  assert.deepEqual(
    old.map((r) => path.relative(root, r)).sort(),
    ["a", path.join("b", "nested")],
  );
});

test("bg-scan: worker result for plugin-dirs matches findPluginAgentDirs", async () => {
  const root = mkTempDir("aw-perf-plug-");
  mkdirp(root, "mkt", "plugins", "p1", "agents");
  mkdirp(root, "mkt", ".git", "objects", "ab");
  const viaWorker = await bgScan.refresh("plugin-dirs", root);
  assert.deepEqual(viaWorker, findPluginAgentDirs(root));
  assert.deepEqual(viaWorker, [path.join(root, "mkt", "plugins", "p1", "agents")]);
});

test("bg-scan: get() is a plain synchronous compute when not enabled", () => {
  assert.equal(bgScan.isEnabled(), false);
  const root = mkTempDir("aw-perf-get-");
  assert.deepEqual(bgScan.get("plugin-dirs", root), []);
  mkdirp(root, "x", "agents");
  // Not cached: a second call sees the new dir immediately.
  assert.deepEqual(bgScan.get("plugin-dirs", root), [path.join(root, "x", "agents")]);
});

test("readHeadLines: identical to full read+split+filter+slice", () => {
  const dir = mkTempDir("aw-perf-head-");
  const big = path.join(dir, "big.jsonl");
  // Lines larger than one 64KB chunk, blank lines, multibyte chars, CRLF.
  const lines = [];
  for (let i = 0; i < 120; i++) {
    lines.push(JSON.stringify({ i, pad: "é漢🙂".repeat(i % 7 === 0 ? 9000 : 3) }));
    if (i % 5 === 0) lines.push("");
    if (i % 11 === 0) lines.push("crlf\r");
  }
  fs.writeFileSync(big, lines.join("\n") + "\n");
  for (const n of [1, 2, 40, 60, 500, 0, undefined]) {
    assert.deepEqual(readHeadLines(big, n), naiveHeadLines(big, n), `maxLines=${n}`);
  }
  const noTrailingNewline = path.join(dir, "tail.jsonl");
  fs.writeFileSync(noTrailingNewline, "a\n\nb\nc");
  for (const n of [1, 2, 3, 4]) {
    assert.deepEqual(readHeadLines(noTrailingNewline, n), naiveHeadLines(noTrailingNewline, n));
  }
  assert.equal(readHeadLines(path.join(dir, "missing.jsonl"), 5), null);
});

test("readFileHead: multibyte chars split across tiny chunks decode intact", () => {
  const dir = mkTempDir("aw-perf-utf8-");
  const f = path.join(dir, "u.txt");
  const content = "漢字🙂é\nsecond line 🙂\nthird";
  fs.writeFileSync(f, content);
  const all = readFileHead(f, () => false, 3);
  assert.deepEqual(all, { text: content, eof: true });
  const firstLine = readFileHead(f, (t) => t.includes("\n"), 3);
  assert.equal(firstLine.eof, false);
  assert.ok(content.startsWith(firstLine.text));
  assert.ok(firstLine.text.includes("\n"));
});

test("detect: cached matchers give stable results across repeated calls", () => {
  const agent = { name: "react-architect-ts", description: "React and Docker expert, team lead" };
  const tags = new Set(["docker"]);
  const first = [isRecommended(agent, tags), roleContextScore(agent)];
  for (let i = 0; i < 5; i++) {
    assert.deepEqual([isRecommended(agent, tags), roleContextScore(agent)], first);
  }
  assert.equal(first[0], true);
  assert.equal(isRecommended({ name: "x", description: "golang" }, tags), false);
});
