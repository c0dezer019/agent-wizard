"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");

const {
  withTempHome,
  mkTempDir,
  makeProjectWithAgent,
  makeCodexProjectWithAgent,
  writeAgentFile,
} = require("./test-helpers");
const teamsLib = require("./teams");
const { scanAll } = require("./scan");
const { buildAssignablePool } = require("./actions");
const { CLAUDE_PROVIDER, CODEX_PROVIDER } = require("./provider");

function withIsolation(fn) {
  return async () => {
    const th = withTempHome();
    try {
      await fn(th);
    } finally {
      th.restore();
    }
  };
}

const names = (list) => list.map((x) => x.name).sort();

test("a saved team with no projectRoot loads as global", withIsolation(() => {
  const legacy = { id: "t1", name: "Old", orchestrator: null, members: [], createdAt: 1, updatedAt: 1 };
  teamsLib.saveTeams([legacy]);
  assert.deepEqual(names(teamsLib.teamsForProject(teamsLib.loadTeams(), "/any")), ["Old"]);
}));

test("createTeam records projectRoot only for local teams", () => {
  const [global] = teamsLib.createTeam([], "g");
  const [local] = teamsLib.createTeam([], "l", "/p/a");
  assert.equal("projectRoot" in global, false);
  assert.equal(local.projectRoot, "/p/a");
  assert.equal(teamsLib.isValidTeam(local), true);
  assert.equal(teamsLib.isValidTeam({ ...local, projectRoot: 5 }), false);
});

test("scanAll lists global teams plus the active project's, and keeps the rest on disk", withIsolation(() => {
  const a = mkTempDir("aw-a-");
  const b = mkTempDir("aw-b-");
  let teams = teamsLib.createTeam([], "global");
  teams = teamsLib.createTeam(teams, "in-a", a);
  teams = teamsLib.createTeam(teams, "in-b", b);
  teamsLib.saveTeams(teams);
  const data = scanAll(a, CLAUDE_PROVIDER.projectAgentsDir(a));
  assert.deepEqual(names(data.teams.teams), ["global", "in-a"]);
  assert.equal(teamsLib.loadTeams().length, 3);
}));

function twoProjects(make, provider) {
  const cwd = mkTempDir("aw-cwd-");
  const other = mkTempDir("aw-other-");
  make(cwd, "here");
  make(other, "there");
  return {
    cwd,
    other,
    dir: provider.projectAgentsDir(cwd),
    cfg: { bookmarks: [other], trackedPluginAgents: [] },
  };
}

test("local team pool: orchestrator slot offers only that project's agents", withIsolation((th) => {
  const { cwd, other, dir, cfg } = twoProjects(makeProjectWithAgent, CLAUDE_PROVIDER);
  writeAgentFile(path.join(th.home, ".claude", "agents"), "me", {});
  const pool = (root, includeUser) =>
    names(buildAssignablePool(cwd, dir, cfg, [], CLAUDE_PROVIDER, { teamRoot: root, includeUser }));
  assert.deepEqual(pool(cwd, false), ["here"]);
  assert.deepEqual(pool(cwd, true), ["here", "me"]);
  assert.deepEqual(pool(other, false), ["there"]);
}));

test("global team pool is unchanged", withIsolation((th) => {
  const { cwd, dir, cfg } = twoProjects(makeProjectWithAgent, CLAUDE_PROVIDER);
  writeAgentFile(path.join(th.home, ".claude", "agents"), "me", {});
  assert.deepEqual(names(buildAssignablePool(cwd, dir, cfg)), ["here", "me", "there"]);
}));

test("local team pool works for Codex agents", withIsolation(() => {
  const { cwd, dir, cfg } = twoProjects(makeCodexProjectWithAgent, CODEX_PROVIDER);
  const pool = buildAssignablePool(cwd, dir, cfg, [], CODEX_PROVIDER, { teamRoot: cwd });
  assert.deepEqual(names(pool), ["here"]);
}));
