"use strict";

const path = require("path");
const { Worker, isMainThread, parentPort, workerData } = require("worker_threads");

// ---------------------------------------------------------------------------
// Background cache for the two expensive directory walks:
//   - "plugin-dirs":   findPluginAgentDirs(~/.claude/plugins/marketplaces)
//                      (~1300 readdirs on a typical install)
//   - "bookmark-glob": glob bookmark expansion + the agents-folder filter
//                      (~1300 readdirs + a stat per match for `~/code/**`)
//
// Both used to run synchronously on the main thread — the plugin walk on
// every single keypress, the glob walk on every search open and every
// bookmarks-tab redraw. Under disk contention a single cold walk can take
// seconds, during which key-repeat events pile up and replay afterwards
// (the "picker keeps going after I let go" effect).
//
// Strategy: stale-while-revalidate. A cached value is always returned
// immediately; if it's older than TTL_MS a refresh runs in a worker thread
// (same sync walker code, just off the main thread) and replaces it when
// done, then notifies listeners so the UI can repaint. A key with no value
// yet is computed synchronously, unless a background job for it is already
// in flight — then callers get `undefined` and should render what they have.
//
// Opt-in via enable(): only the interactive TUI turns this on. Tests and
// library callers keep the old always-fresh synchronous behavior.
// ---------------------------------------------------------------------------

const TTL_MS = 30_000;

function compute(kind, arg) {
  // Lazy requires: scan.js requires this module, so a top-level require
  // would be circular.
  if (kind === "plugin-dirs") {
    return require("./scan").findPluginAgentDirs(arg);
  }
  // "bookmark-glob" or "bookmark-glob:<provider id>" (default Claude).
  if (kind.split(":")[0] === "bookmark-glob") {
    const { expandGlobDirs, isDir } = require("./util");
    const provider = require("./provider").getProvider(kind.split(":")[1]);
    return expandGlobDirs(arg).filter((root) => isDir(provider.projectAgentsDir(root)));
  }
  throw new Error(`bg-scan: unknown kind ${kind}`);
}

if (!isMainThread && workerData && workerData.__bgScan) {
  let value = null;
  let error = null;
  try {
    value = compute(workerData.kind, workerData.arg);
  } catch (err) {
    error = String((err && err.message) || err);
  }
  parentPort.postMessage({ value, error });
}

let enabled = false;
const cache = new Map(); // key -> { value, at }
const inflight = new Map(); // key -> Promise
const listeners = new Set();

function cacheKey(kind, arg) {
  return `${kind}\u0000${arg}`;
}

function enable() {
  enabled = true;
}

function isEnabled() {
  return enabled;
}

function onUpdate(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function refresh(kind, arg) {
  const key = cacheKey(kind, arg);
  if (inflight.has(key)) return inflight.get(key);
  const p = new Promise((resolve) => {
    let worker;
    try {
      worker = new Worker(__filename, {
        workerData: { __bgScan: true, kind, arg },
      });
    } catch {
      resolve(undefined);
      return;
    }
    // Never keep the process alive just for a background refresh.
    worker.unref();
    worker.once("message", ({ value, error }) => {
      if (!error) {
        const prev = cache.get(key);
        cache.set(key, { value, at: Date.now() });
        // Values are plain string arrays; only wake the UI on a real change
        // so a periodic TTL refresh doesn't force a pointless rescan.
        const changed = !prev || JSON.stringify(prev.value) !== JSON.stringify(value);
        if (changed) for (const fn of listeners) {
          try {
            fn(kind, arg);
            // eslint-disable-next-line no-empty
          } catch {}
        }
      }
      resolve(error ? undefined : value);
    });
    worker.once("error", () => resolve(undefined));
    worker.once("exit", () => resolve(undefined));
  }).finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

// Returns the cached/fresh value, or `undefined` only when caching is on,
// nothing is cached yet, and a background job for it is already running.
function get(kind, arg) {
  if (!enabled) return compute(kind, arg);
  const key = cacheKey(kind, arg);
  const entry = cache.get(key);
  if (entry) {
    if (Date.now() - entry.at > TTL_MS) refresh(kind, arg);
    return entry.value;
  }
  if (inflight.has(key)) return undefined;
  const value = compute(kind, arg);
  cache.set(key, { value, at: Date.now() });
  return value;
}

// Kick off background computation for keys not cached yet (startup prewarm).
function prewarm(jobs) {
  if (!enabled) return;
  for (const { kind, arg } of jobs) {
    if (!cache.has(cacheKey(kind, arg))) refresh(kind, arg);
  }
}

function isPending(kind, arg) {
  return inflight.has(cacheKey(kind, arg));
}

// Drop everything (used by tests; also handy after a bookmark change).
function reset() {
  cache.clear();
}

module.exports = {
  TTL_MS,
  compute,
  enable,
  isEnabled,
  onUpdate,
  get,
  refresh,
  prewarm,
  isPending,
  reset,
};
