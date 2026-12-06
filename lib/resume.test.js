"use strict";

const test = require("node:test");
const assert = require("node:assert");

const { resumeInvocationArgs } = require("./actions");
const { CLAUDE_PROVIDER, CODEX_PROVIDER } = require("./provider");

const session = { sessionId: "abc", agentName: "foo" };
const args = (s, override, provider = CLAUDE_PROVIDER) =>
  resumeInvocationArgs(s, override, provider);

test("default resume passes the last used agent", () => {
  assert.deepStrictEqual(args(session, undefined), ["--resume", "abc", "--agent", "foo"]);
});

test("default resume of a session with no agent passes no --agent", () => {
  assert.deepStrictEqual(args({ ...session, agentName: null }, undefined), ["--resume", "abc"]);
});

test("explicit no-agent choice passes no --agent", () => {
  assert.deepStrictEqual(args(session, null), ["--resume", "abc"]);
});

test("override replaces the last used agent", () => {
  assert.deepStrictEqual(args(session, "bar"), ["--resume", "abc", "--agent", "bar"]);
});

test("codex resume never takes an agent", () => {
  assert.deepStrictEqual(args(session, undefined, CODEX_PROVIDER), ["resume", "abc"]);
  assert.deepStrictEqual(args(session, "bar", CODEX_PROVIDER), ["resume", "abc"]);
});
