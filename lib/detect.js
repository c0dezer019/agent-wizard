"use strict";

const fs = require("fs");
const path = require("path");

// ---------------------------------------------------------------------------
// Codebase stack detection + agent recommendation matching
// ---------------------------------------------------------------------------

const STACK_KEYWORDS = [
  "react", "vue", "angular", "svelte", "next", "nuxt", "remix", "gatsby",
  "express", "fastify", "nestjs", "koa", "hapi",
  "django", "flask", "fastapi", "pyramid",
  "rails", "sinatra",
  "spring", "quarkus", "micronaut",
  "laravel", "symfony",
  "docker", "kubernetes", "k8s", "terraform", "ansible", "helm",
  "graphql", "grpc",
  "postgres", "postgresql", "mysql", "mongodb", "redis", "sqlite", "dynamodb",
  "aws", "gcp", "azure",
  "python", "node", "nodejs", "typescript", "javascript",
  "go", "golang", "rust", "ruby", "java", "php", "kotlin", "swift", "dotnet", "csharp",
  "jest", "vitest", "pytest", "mocha", "cypress", "playwright",
  "tailwind", "webpack", "vite", "babel",
  "electron", "flutter", "android", "ios", "swiftui",
  "solidity", "ethereum", "web3",
  "pandas", "numpy", "tensorflow", "pytorch", "sklearn",
];

function readJSON(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

function readText(file) {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return null;
  }
}

function listDir(dir) {
  try {
    return fs.readdirSync(dir);
  } catch {
    return [];
  }
}

// Compiled matchers, memoized: every caller passes one of this module's
// constant keyword lists, so the cache is bounded. Previously each call
// compiled ~80 RegExps (one per keyword), and the User tab calls
// matchKeywords once per agent on every redraw.
const WORD_RE_CACHE = new Map();
const STEM_RE_CACHE = new Map();

function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function wordRe(kw) {
  let re = WORD_RE_CACHE.get(kw);
  if (!re) {
    re = new RegExp(`(^|[^a-z0-9])${escapeRe(kw)}([^a-z0-9]|$)`, "i");
    WORD_RE_CACHE.set(kw, re);
  }
  return re;
}

function stemRe(stem) {
  let re = STEM_RE_CACHE.get(stem);
  if (!re) {
    re = new RegExp(`(^|[^a-z0-9])${escapeRe(stem)}[a-z0-9]*`, "i");
    STEM_RE_CACHE.set(stem, re);
  }
  return re;
}

function matchKeywords(text, keywords = STACK_KEYWORDS) {
  const found = new Set();
  const lower = (text || "").toLowerCase();
  for (const kw of keywords) {
    if (wordRe(kw).test(lower)) found.add(kw);
  }
  return found;
}

function matchStems(text, stems) {
  const found = new Set();
  const lower = (text || "").toLowerCase();
  for (const stem of stems) {
    if (stemRe(stem).test(lower)) found.add(stem);
  }
  return found;
}

function detectStackTags(cwd) {
  const tags = new Set();
  if (!cwd) return tags;

  const pkg = readJSON(path.join(cwd, "package.json"));
  if (pkg) {
    tags.add("node");
    tags.add("javascript");
    const deps = Object.assign(
      {},
      pkg.dependencies,
      pkg.devDependencies,
      pkg.peerDependencies,
    );
    for (const kw of matchKeywords(Object.keys(deps).join(" "))) tags.add(kw);
    if (deps["react-native"]) tags.add("react-native");
    if (fs.existsSync(path.join(cwd, "tsconfig.json"))) tags.add("typescript");
  }

  for (const f of ["requirements.txt", "pyproject.toml", "Pipfile", "setup.py"]) {
    const content = readText(path.join(cwd, f));
    if (content !== null) {
      tags.add("python");
      for (const kw of matchKeywords(content)) tags.add(kw);
    }
  }

  const goMod = readText(path.join(cwd, "go.mod"));
  if (goMod !== null) {
    tags.add("go");
    for (const kw of matchKeywords(goMod)) tags.add(kw);
  }

  if (fs.existsSync(path.join(cwd, "Cargo.toml"))) tags.add("rust");

  const gemfile = readText(path.join(cwd, "Gemfile"));
  if (gemfile !== null) {
    tags.add("ruby");
    for (const kw of matchKeywords(gemfile)) tags.add(kw);
  }

  if (
    fs.existsSync(path.join(cwd, "pom.xml")) ||
    fs.existsSync(path.join(cwd, "build.gradle")) ||
    fs.existsSync(path.join(cwd, "build.gradle.kts"))
  ) {
    tags.add("java");
  }

  // "java" alone says nothing about Kotlin or Android, so read what the build
  // declares. Plugins often live only in app/ or the version catalog.
  for (const f of [
    "build.gradle", "build.gradle.kts",
    "settings.gradle", "settings.gradle.kts",
    "app/build.gradle", "app/build.gradle.kts",
    "gradle/libs.versions.toml", "pom.xml",
  ]) {
    for (const kw of matchKeywords(readText(path.join(cwd, f)))) tags.add(kw);
  }

  const pubspec = readText(path.join(cwd, "pubspec.yaml"));
  if (pubspec !== null) {
    for (const kw of matchKeywords(pubspec)) tags.add(kw);
  }

  if (fs.existsSync(path.join(cwd, "Package.swift"))) tags.add("swift");
  if (listDir(cwd).some((f) => /\.(xcodeproj|xcworkspace)$/.test(f))) {
    tags.add("swift");
    tags.add("ios");
  }

  if (fs.existsSync(path.join(cwd, "composer.json"))) tags.add("php");
  if (listDir(cwd).some((f) => f.endsWith(".csproj"))) tags.add("dotnet");

  if (
    fs.existsSync(path.join(cwd, "Dockerfile")) ||
    fs.existsSync(path.join(cwd, "docker-compose.yml")) ||
    fs.existsSync(path.join(cwd, "docker-compose.yaml"))
  ) {
    tags.add("docker");
  }

  if (listDir(cwd).some((f) => f.endsWith(".tf"))) tags.add("terraform");

  return tags;
}

// Per-agent memo: the User tab asks for every agent's tags on every redraw,
// and descriptions can run to several KB. Keyed weakly by the agent object
// (a rescan produces fresh objects, so nothing outlives its scan) and
// re-checked against the text in case an object is mutated in place.
const AGENT_TAGS_CACHE = new WeakMap();

function agentStackTags(agent) {
  const text = `${agent.name} ${agent.description}`;
  const hit = AGENT_TAGS_CACHE.get(agent);
  if (hit && hit.text === text) return hit.tags;
  const tags = matchKeywords(text);
  AGENT_TAGS_CACHE.set(agent, { text, tags });
  return tags;
}

// Agents named for a cross-platform framework mention Android/iOS as build
// targets, so those tags alone must not recommend them for a native project.
const CROSS_PLATFORM = ["flutter", "react-native"];

function isRecommended(agent, stackTags) {
  if (!stackTags || stackTags.size === 0) return false;
  const name = (agent.name || "").toLowerCase();
  if (CROSS_PLATFORM.some((f) => name.includes(f) && !stackTags.has(f))) {
    return false;
  }
  const agentTags = agentStackTags(agent);
  for (const t of agentTags) if (stackTags.has(t)) return true;
  return false;
}

// ---------------------------------------------------------------------------
// Role-context recommender (for the team-builder orchestrator slot) — same
// keyword-matching shape as the stack recommender above, but scored/ranked
// rather than boolean, since the assignment picker needs an ordering.
//
// Split into three match strategies to avoid false positives: stems allow
// morphological variants ("lead"/"leader"/"leading") but would over-match on
// short/common substrings ("director" as a stem would hit "directory"; "head"
// would hit "header"), so those go in the exact-word list instead. Phrases
// are the strongest signal (title-shaped, e.g. "engineering manager") and
// score a bonus rather than replacing the single-word matchers.
// ---------------------------------------------------------------------------

// "architect", "manag(e/er/ement)", and "orchestrat(e/ion)" are deliberately
// excluded here — in this domain they're overwhelmingly technical terms
// (system/software architecture, React state management, pipeline
// orchestration) rather than people-leadership signals, and stemming them
// starred agents like "react-architect-ts" and "build-master" ("orchestrates
// the build pipeline") that have nothing to do with leading a team. The
// people-management senses of "manager"/"architect" are still caught by the
// LEAD_PHRASES below ("engineering manager"), which require the fuller,
// unambiguous title phrase instead of the bare stem.
//
// "principal" is deliberately excluded too — it's an IC-seniority signal
// (see SENIORITY_STEMS below), not a people-leadership one. A "principal
// engineer" doesn't necessarily lead anyone; conflating the two axes made
// senior ICs show up as false "leads" in the orchestrator recommender.
const LEAD_STEMS = [
  "lead", "staff", "coordinat", "supervis",
];

const LEAD_WORDS = [
  "director", "head", "chief", "captain", "owner", "vp",
];

const LEAD_PHRASES = [
  "tech lead", "technical lead", "team lead", "engineering manager",
  "lead software engineer", "delivery lead",
];

function roleContextScore(agent) {
  const text = `${agent.name} ${agent.description}`;
  const stemsMatched = matchStems(text, LEAD_STEMS).size;
  const wordsMatched = matchKeywords(text, LEAD_WORDS).size;
  const phrasesMatched = matchKeywords(text, LEAD_PHRASES).size;
  return stemsMatched + wordsMatched + 2 * phrasesMatched;
}

function isRecommendedOrchestrator(agent) {
  return roleContextScore(agent) > 0;
}

function rankOrchestratorCandidates(agents) {
  return agents
    .map((agent) => ({ agent, score: roleContextScore(agent) }))
    .sort((a, b) => b.score - a.score || a.agent.name.localeCompare(b.agent.name))
    .map(({ agent, score }) => ({ ...agent, roleScore: score }));
}

// ---------------------------------------------------------------------------
// Seniority scorer (for "promote to lead") — a distinct axis from
// roleContextScore above. Surfaces senior/principal/staff *individual
// contributors* as candidates worth forking into a lead, rather than
// agents that already read as leads.
// ---------------------------------------------------------------------------

const SENIORITY_STEMS = ["senior", "principal", "staff"];
const SENIORITY_WORDS = ["sr"];

function seniorityScore(agent) {
  const text = `${agent.name} ${agent.description}`;
  return (
    matchStems(text, SENIORITY_STEMS).size + matchKeywords(text, SENIORITY_WORDS).size
  );
}

function rankSeniorityCandidates(agents) {
  return agents
    .map((agent) => ({ agent, score: seniorityScore(agent) }))
    .sort((a, b) => b.score - a.score || a.agent.name.localeCompare(b.agent.name))
    .map(({ agent, score }) => ({ ...agent, seniorityScore: score }));
}

module.exports = {
  STACK_KEYWORDS,
  detectStackTags,
  agentStackTags,
  isRecommended,
  LEAD_STEMS,
  LEAD_WORDS,
  LEAD_PHRASES,
  roleContextScore,
  isRecommendedOrchestrator,
  rankOrchestratorCandidates,
  SENIORITY_STEMS,
  SENIORITY_WORDS,
  seniorityScore,
  rankSeniorityCandidates,
};
