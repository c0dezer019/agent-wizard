"use strict";

const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const { runAgentSession, resumeSession } = require("./actions");
const { loadSessionLog, saveSessionLog } = require("./session-log");
const { CLAUDE_PROVIDER, CODEX_PROVIDER } = require("./provider");
const codexSessions = require("./codex-sessions");

// A provider whose "CLI" is a tiny node child that snapshots sessions.json
// while it is running, which is what is left behind if the wizard is killed
// (closed terminal, reboot) before the child exits.
function fakeProvider({ detected = null, transcript = true } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aw-launch-"));
  const log = path.join(dir, "agent-wizard", "sessions.json");
  const during = path.join(dir, "during.json");
  const script = `const fs=require("fs");
    fs.writeFileSync(${JSON.stringify(during)},
      fs.existsSync(${JSON.stringify(log)}) ? fs.readFileSync(${JSON.stringify(log)}) : '{"sessions":[]}');`;
  const provider = {
    ...CLAUDE_PROVIDER,
    cli: process.execPath,
    configHome: () => dir,
    runArgs: () => ({ cmd: process.execPath, args: ["-e", script] }),
    resumeArgs: () => ["-e", script],
    detectSessionId: () => detected,
    hasTranscript: () => transcript,
  };
  const snapshot = () => JSON.parse(fs.readFileSync(during, "utf8")).sessions;
  return { dir, provider, snapshot };
}

function quietly(fn) {
  const write = process.stdout.write;
  process.stdout.write = () => true;
  try {
    return fn();
  } finally {
    process.stdout.write = write;
    process.stdin.removeAllListeners("keypress");
  }
}

test("a fresh launch is logged while the session is still running", () => {
  const { dir, provider, snapshot } = fakeProvider();
  quietly(() => runAgentSession({ name: "a1" }, dir, provider));
  assert.strictEqual(snapshot().length, 1);
  assert.strictEqual(snapshot()[0].agentName, "a1");
  assert.strictEqual(loadSessionLog(provider)[0].sessionId, snapshot()[0].sessionId);
});

test("a launch that never wrote a transcript is dropped from the log", () => {
  const { dir, provider } = fakeProvider({ transcript: false });
  quietly(() => runAgentSession({ name: "a1" }, dir, provider));
  assert.deepStrictEqual(loadSessionLog(provider), []);
});

test("a new session ID seen at exit (/clear) is logged too", () => {
  const { dir, provider } = fakeProvider({ detected: "after-clear" });
  quietly(() => runAgentSession({ name: "a1" }, dir, provider));
  const ids = loadSessionLog(provider).map((s) => s.sessionId);
  assert.strictEqual(ids.length, 2);
  assert.ok(ids.includes("after-clear"));
});

test("another logged session detected at exit keeps its own agent", () => {
  const { dir, provider } = fakeProvider({ detected: "other" });
  saveSessionLog(
    [{ sessionId: "other", cwd: dir, agentName: "a2", startedAt: 1, lastActiveAt: 1 }],
    provider,
  );
  quietly(() => runAgentSession({ name: "a1" }, dir, provider));
  const other = loadSessionLog(provider).find((s) => s.sessionId === "other");
  assert.strictEqual(other.agentName, "a2");
});

test("a resume is logged before the session exits", () => {
  const { dir, provider, snapshot } = fakeProvider();
  const session = { sessionId: "s1", cwd: dir, agentName: "a1" };
  quietly(() => resumeSession(session, undefined, provider));
  assert.strictEqual(snapshot()[0].sessionId, "s1");
});

test("only Claude accepts a preset session ID", () => {
  assert.deepStrictEqual(CLAUDE_PROVIDER.runArgs("a1", "id1").args, [
    "--agent", "a1", "--session-id", "id1",
  ]);
  assert.deepStrictEqual(CLAUDE_PROVIDER.runArgs("a1").args, ["--agent", "a1"]);
  assert.strictEqual(CLAUDE_PROVIDER.supportsPresetSessionId, true);
  assert.strictEqual(CODEX_PROVIDER.supportsPresetSessionId, false);
});

// Points Codex's storage and the wizard's log at a temp dir. Environment
// variables, so the detached watcher process sees the same place.
function withCodexHome(fn) {
  const keys = ["HOME", "USERPROFILE", "CODEX_HOME"];
  const saved = keys.map((k) => process.env[k]);
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "aw-codex-"));
  process.env.HOME = process.env.USERPROFILE = home;
  process.env.CODEX_HOME = path.join(home, ".codex");
  try {
    return fn(home);
  } finally {
    keys.forEach((k, i) => {
      if (saved[i] === undefined) delete process.env[k];
      else process.env[k] = saved[i];
    });
  }
}

// Codex session IDs are UUIDv7: the first 48 bits are the creation time.
function uuidAt(ms, tail = "1") {
  const hex = ms.toString(16).padStart(12, "0");
  return `${hex.slice(0, 8)}-${hex.slice(8)}-7000-8000-${tail.padStart(12, "0")}`;
}

function writeRollout(id, meta) {
  const dir = path.join(codexSessions.codexSessionsRoot(), "2026", "01", "01");
  fs.mkdirSync(dir, { recursive: true });
  const line = JSON.stringify({ type: "session_meta", payload: { session_id: id, ...meta } });
  fs.writeFileSync(path.join(dir, `rollout-${id}.jsonl`), line + "\n");
}

test("only a session created since launch counts as new", () => {
  withCodexHome((home) => {
    const since = Date.now();
    writeRollout(uuidAt(since - 60000), { cwd: home }); // older, still being written
    writeRollout(uuidAt(since + 5, "2"), { cwd: home, thread_source: "subagent" });
    assert.strictEqual(codexSessions.detectNewSessionId(home, since), null);
    writeRollout(uuidAt(since + 10, "3"), { cwd: home, thread_source: "user" });
    assert.strictEqual(codexSessions.detectNewSessionId(home, since), uuidAt(since + 10, "3"));
  });
});

test("a fresh Codex launch is logged while the session is still running", () => {
  withCodexHome((home) => {
    const log = path.join(home, ".codex", "agent-wizard", "sessions.json");
    const dir = path.join(codexSessions.codexSessionsRoot(), "2026", "01", "01");
    const during = path.join(home, "during.json");
    // Stand-in for `codex`: writes its rollout, then waits to be logged.
    const script = `const fs=require("fs");
      const hex=Date.now().toString(16).padStart(12,"0");
      const id=hex.slice(0,8)+"-"+hex.slice(8)+"-7000-8000-000000000001";
      fs.mkdirSync(${JSON.stringify(dir)},{recursive:true});
      fs.writeFileSync(${JSON.stringify(dir)}+"/rollout-"+id+".jsonl",
        JSON.stringify({type:"session_meta",payload:{session_id:id,cwd:process.cwd()}})+"\\n");
      const end=Date.now()+8000;
      const t=setInterval(()=>{
        if(!fs.existsSync(${JSON.stringify(log)}) && Date.now()<end) return;
        clearInterval(t);
        fs.writeFileSync(${JSON.stringify(during)},
          fs.existsSync(${JSON.stringify(log)}) ? fs.readFileSync(${JSON.stringify(log)}) : '{"sessions":[]}');
      },50);`;
    const provider = {
      ...CODEX_PROVIDER,
      runArgs: () => ({ cmd: process.execPath, args: ["-e", script] }),
    };
    const cwd = fs.realpathSync(home);
    quietly(() => runAgentSession({ name: "a1" }, cwd, provider));
    const seen = JSON.parse(fs.readFileSync(during, "utf8")).sessions;
    assert.strictEqual(seen.length, 1);
    assert.strictEqual(seen[0].agentName, "a1");
    assert.strictEqual(loadSessionLog(provider).length, 1);
  });
});
