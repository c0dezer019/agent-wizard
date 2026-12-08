"use strict";

// Detached helper for providers that can't be given a session ID up front
// (Codex). The wizard is blocked in spawnSync while the session runs, so this
// separate process waits for the new session to appear in the tool's storage
// and logs it right away. It runs detached, so closing the terminal doesn't
// take it down before it has written.

const { getProvider } = require("./provider");
const { upsertSessionRecord } = require("./session-log");

const POLL_MS = 1000;

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

// No fixed timeout: the tool may sit on a startup prompt (folder trust, hook
// review) for any length of time before the session exists. Give up only once
// the wizard that started us is gone, after one last look.
function watch(providerId, cwd, since, agentName, wizardPid) {
  const provider = getProvider(providerId);
  const wizardAlive = isAlive(wizardPid);
  const sessionId = provider.detectNewSessionId(cwd, since);
  if (sessionId) upsertSessionRecord({ sessionId, cwd, agentName }, provider);
  else if (wizardAlive) {
    setTimeout(watch, POLL_MS, providerId, cwd, since, agentName, wizardPid);
  }
}

if (require.main === module) {
  const [providerId, cwd, since, agentName, wizardPid] = process.argv.slice(2);
  watch(providerId, cwd, Number(since), agentName, Number(wizardPid));
}
