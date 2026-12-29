"use strict";

const { clearScreen, bold, dim } = require("./theme");
const { waitForKey, setRaw } = require("./keys");

// ---------------------------------------------------------------------------
// "Writing a good agent" help screen
// ---------------------------------------------------------------------------

const HELP_TEXT = `Writing a good agent
====================

An agent file has two jobs: get *picked*, and *behave well* once picked.
Most agents fail at the first job, not the second — Claude only ever reads
the description before deciding whether to delegate to an agent, so if that
one line doesn't read as a clear trigger, nothing else in the file matters.

Name
  Lowercase letters, digits, and hyphens, starting with a letter (e.g.
  code-reviewer). Must be unique in its scope and can't shadow a built-in
  (general-purpose, Explore, Plan, claude, statusline-setup,
  claude-code-guide).

Description — the delegation trigger
  Write it as a condition for use, not a summary of what the agent does.

    vague:   "Helps with code review"
    trigger: "Use PROACTIVELY after any multi-file change to check for
             security issues, missing error handling, and test coverage
             gaps before it's committed."

  The second version tells Claude exactly *when* to reach for this agent,
  not just what it's broadly about. "Use PROACTIVELY when..." is a good
  default frame if it fits the role.

Tools
  Omit the tools: field to inherit everything — that's the safe default.
  Only restrict it when the role clearly implies a narrow set: a read-only
  reviewer gets Read, Grep, Glob; a docs writer gets Read, Write, Edit,
  Grep, Glob. Guessing too narrow a list can silently block the agent
  partway through a task.

Model
  Omit to inherit the session's model. Only set it when there's a clear
  signal: haiku for lightweight or high-volume work, opus for complex,
  high-stakes, or judgment-heavy work.

Seniority — how it shapes agent behavior
  Seniority isn't a label, it's an instruction to yourself about how to write
  the system prompt: how prescriptive vs. open-ended it is, how much the
  agent is trusted to make a judgment call instead of following steps, and
  when it's expected to escalate back to you versus just deciding. The same
  task ("review this PR", "plan this migration") reads completely differently
  written for a junior agent than a principal one — the tools might be
  identical, but the instructions shouldn't be.

  junior
    Follows explicit, ordered steps and does not improvise. Flags anything
    the steps don't cover instead of guessing at intent. Best for narrow,
    repetitive, low-risk work where consistency matters more than judgment.
      "Follow these steps in order. If a step doesn't apply, skip it and say
      why. If you're unsure how to proceed, stop and ask rather than
      guessing."

  mid-level
    Handles the common variations of a task without hand-holding, but still
    escalates anything genuinely novel, ambiguous, or higher-risk than usual.
    Give it a checklist plus a few explicit judgment-call carve-outs, not a
    rigid script and not a blank check either.
      "Handle routine cases yourself using the checklist below. Use your own
      judgment for low-risk variations, but flag anything touching
      production data or security-sensitive code before proceeding."

  senior
    Owns a whole class of problem end to end: picks the approach, weighs
    tradeoffs, and only checks in when a decision has consequences beyond
    its immediate task. Write goals and constraints, not a step-by-step
    procedure — it should not need one.
      "You own <area>. Decide the right approach given the constraints
      below rather than waiting for step-by-step instructions. Push back if
      a request conflicts with those constraints instead of complying
      anyway."

  principal
    Operates with the most autonomy: expected to reason about second-order
    and systemic tradeoffs, not just the immediate task, and to actively
    say so if the request itself is the wrong call — not merely execute it
    well.
      "You're the final judgment call on <area>. Weigh tradeoffs beyond the
      immediate task, and tell me directly if what's being asked is a
      mistake, even if that means disagreeing with the request."

  More examples, same role at different levels:
    code-reviewer
      junior:    checks a fixed list of lint/style rules; anything outside
                 that list gets flagged for a human, not decided on.
      senior:    reviews for correctness, security, and architectural fit;
                 decides which issues actually block the merge.
    database-migration-specialist
      mid-level: runs a known migration checklist; escalates anything
                 involving downtime or data-loss risk instead of proceeding.
      principal: designs the migration strategy itself, rollback plan
                 included, and is expected to refuse an unsafe approach.
    incident-responder
      junior:    follows the runbook step by step; pages a human the moment
                 the runbook doesn't cover the situation.
      principal: makes real-time triage and mitigation calls with no
                 runbook, and owns the postmortem's root-cause judgment.

System prompt body
  Write it in second person ("You are...", "You will...") and make it
  genuinely specific to the role — generic boilerplate is about as useful
  as no system prompt at all. This is where the seniority guidance above
  actually gets applied: bake the prescriptiveness/autonomy level straight
  into the wording, don't just mention the seniority as a label and leave
  the rest generic.

Common role examples
  Starting points for the roles that come up most — pick one and adjust the
  tasks/seniority to fit rather than starting from a blank page.

  code-reviewer
    description: "Use PROACTIVELY after any non-trivial code change to
                 review for correctness, security issues, and style
                 violations before it's merged."
    tools:       Read, Grep, Glob (read-only — it reviews, it doesn't fix)
    model:       omit, unless review volume is high (haiku) or the codebase
                 is unusually complex/high-stakes (opus)

  test-writer
    description: "Use when new functionality needs test coverage, or
                 existing tests need updating after a behavior change."
    tools:       Read, Write, Edit, Grep, Glob
    model:       omit

  docs-writer
    description: "Use after a feature or API change to update README,
                 docs, or inline comments to match the new behavior."
    tools:       Read, Write, Edit, Grep, Glob
    model:       omit

  research-agent (investigate, don't modify)
    description: "Use for open-ended investigation — where something is
                 defined, how a system behaves, or gathering background
                 before a decision — not for making changes."
    tools:       Read, Grep, Glob, WebSearch, WebFetch (no Write/Edit)
    model:       omit

  migration-specialist / large refactor
    description: "Use PROACTIVELY when a large-scale rename, dependency
                 upgrade, or structural refactor spans many files."
    tools:       omit (broad access genuinely needed across the codebase)
    model:       opus if the migration is high-risk or judgment-heavy

  incident-responder
    description: "Use when production behavior is unexpected or an alert
                 fires, to triage, gather diagnostics, and propose
                 mitigation."
    tools:       Read, Bash, Grep, Glob
    model:       omit, unless the org wants faster/cheaper first-response
                 triage (haiku) with escalation to a human for the fix

Fastest path
  Use "+ New agent" and answer the role/seniority/tasks questions — claude
  drafts the description for you, then (your choice) either drafts the
  whole file too, walks through it with you interactively, or leaves you a
  manual template. $EDITOR opens afterward either way, so nothing here is
  final until you close it.
`;

// ---------------------------------------------------------------------------
// Codex-flavored sibling of HELP_TEXT above. Same shape, but the mechanics
// are genuinely different, not just a find/replace of "Claude" -> "Codex":
// Codex has no --agent flag and no automatic description-based delegation
// (see lib/provider.js) — an agent file here is a persona you or
// agent-wizard hand-pick and seed into the start of a session, not something
// Codex reads on its own to decide who handles a task. The `description`
// field documents intent for humans/agent-wizard, it isn't a trigger Codex
// itself evaluates.
// ---------------------------------------------------------------------------

const CODEX_HELP_TEXT = `Writing a good Codex agent
===========================

A Codex agent file (TOML) is a persona you pick, not one Codex picks for
you. Codex has no built-in mechanism that reads a directory of agent files
and auto-delegates based on a description — agent-wizard's "Launch" seeds a
fresh \`codex\` session with an instruction to adopt this persona for the
rest of the session (developer_instructions and all). So the two things
that matter are: does the persona actually change how Codex behaves once
adopted, and is the description clear enough that *you* (or agent-wizard's
picker) grab the right one later.

Name
  Lowercase letters, digits, and hyphens, starting with a letter (e.g.
  code-reviewer). Must be unique in its scope (project or user).

Description
  Unlike Claude Code, Codex never reads this to decide anything on its own
  — it's pure documentation: what shows up in agent-wizard's list/search so
  you (future you, or a teammate) can tell personas apart at a glance.
  Write it as a one-line summary of the persona's job and standout traits,
  not a delegation trigger:

    vague:   "Python stuff"
    clearer: "Senior Python dev — idiomatic, tested, PEP 8/257, reviews for
             correctness/security/perf before style."

developer_instructions
  This is the whole persona — it gets seeded verbatim at the start of the
  session, so everything you want Codex to actually *do differently* has to
  live here, not in the description. Write it in second person ("You
  are...", "You will..."), and make it genuinely specific:

  - Domain expertise and conventions (what "good" looks like for this role)
  - How prescriptive vs. autonomous it should be (see Seniority below)
  - Concrete do's/don'ts — vague guidance gets ignored under pressure just
    like it would from a person
  - Anything project-specific worth baking in permanently, e.g. persistent
    memory conventions, review checklists, output format expectations

  No tools:/model: equivalent
  Codex agent files have no per-agent tool restriction or model-pin field
  the way Claude Code's frontmatter does — there's nothing to omit or set.
  If you need the persona to avoid certain actions, say so directly in
  developer_instructions ("never run destructive git commands without
  asking" etc.) rather than looking for a config field.

Seniority — how it shapes agent behavior
  Same principle as any agent definition: seniority isn't a label, it's an
  instruction to yourself about how prescriptive vs. autonomous to write the
  instructions.

  junior
    Follows explicit, ordered steps, flags anything the steps don't cover
    instead of guessing.
      "Follow these steps in order. If a step doesn't apply, skip it and say
      why. If unsure how to proceed, stop and ask rather than guessing."

  senior / principal
    Owns a whole class of problem: picks the approach, weighs tradeoffs,
    only checks in when a decision has real consequences. Write goals and
    constraints, not a script.
      "You own <area>. Decide the right approach given the constraints
      below. Push back if a request conflicts with those constraints."

Common role examples
  code-reviewer
    description: "Read-only reviewer — correctness, security, style; does
                 not fix, only flags."
    instructions: review checklist + what blocks a merge vs. what's a nit

  senior-python-dev
    description: "Idiomatic, tested, production-quality Python; reviews and
                 writes with equal rigor."
    instructions: PEP conventions, type hints, test expectations, review
                 priority order (correctness > security > perf > style)

  migration-specialist
    description: "Large-scale rename/refactor/dependency-upgrade work
                 across many files."
    instructions: how to sequence changes, when to pause and confirm before
                 a wide blast-radius edit

Fastest path
  Use "+ New agent" and answer the role/seniority/tasks questions — codex
  drafts the description for you, then (your choice) either drafts the
  whole file too, walks through it with you interactively, or leaves you a
  manual template. $EDITOR opens afterward either way, so nothing here is
  final until you close it.
`;

const ANTIGRAVITY_HELP_TEXT = `Writing a good Antigravity agent
=================================

Where agents live
  Project: .agents/agents/<name>.md     User: ~/.gemini/config/agents/<name>.md
  \`agy\` loads agents only in folders you have trusted. It does not load
  <name>/SKILL.md (that is the skill format).

name
  What you pass to \`agy --agent\`. Lowercase letters, digits, hyphens.

description
  When to use the agent. State a concrete condition, not a job title.

mainAgent / subagent
  Whether it can lead a session, and whether others can delegate to it.

tools
  Omit it and the agent gets only a small read-only set. Common names:
  read_file, edit_file, write_file, run_command, manage_task, search_web.

Body
  The system prompt. Write in second person, be specific about conventions,
  autonomy, and what to flag instead of guessing.

Sessions
  A conversation is logged after its first prompt has been sent.
`;

// ---------------------------------------------------------------------------
// Hotkey / commands reference — the footer hint line got too long once every
// tab-specific key was crammed in, so the full reference lives here instead
// and the footer only points at `h`. Keys are the same regardless of
// provider; only the CLI name in a couple of lines changes.
// ---------------------------------------------------------------------------

function hotkeyText(provider) {
  const cli = provider ? provider.cli : "claude";
  return `Commands / hotkeys
===================

Global
  ←/→        switch tabs (Project / User / Plugin / Sessions / Teams)
  ↑/↓        move selection
  Enter      run/open the selected row (launches \`${cli}\`, opens a bookmark
             project, resumes a session, or opens a team's menu — depends
             on tab, see below)
  /          search every scope at once by name/description/project
  ?          help on writing a good agent
  h          this screen
  p          switch provider (Claude → Codex → Antigravity)
  q          quit (main list) / back (menus, viewer, this screen)

Project / User / Plugin tabs
  v          view selected agent's raw file
  e          edit with $EDITOR (Project/User only, not Plugin)
  x          delete, after retyping the name to confirm (Project/User);
             untracks instead on a tracked Plugin agent shown in User; on
             Teams, deletes the selected team
  c          copy selected agent's file into another project
  u          (Plugin tab) track/untrack into the User tab

Project tab bookmarks
  b          jump between cwd and the bookmarks list
  Esc        (inside a bookmarked project) back to the bookmarks list
  d          (bookmarks list) remove the highlighted bookmark
  g          (bookmarks list) jump to that project's folder

Sessions tab
  Enter      resume the session (same agent it last used)
  a          resume under a different agent, or with none

Teams tab
  Enter      "+ New team" builds one; on a team, opens its detail menu
             (reassign orchestrator, add/remove member, rename, delete)
  [project]  team local to the active project; [global] shows everywhere
  x          delete the selected team

Search (/)
  type       filters every scope live
  Enter      launch the highlighted result
  Tab        open a menu for it (Launch/View/Edit/Delete/Copy, or
             Launch/View/Track/Copy for an untracked Plugin result)
  Esc        back
`;
}

async function showHotkeys(provider) {
  const text = hotkeyText(provider);
  const lines = text.split("\n");
  let scroll = 0;
  for (;;) {
    const rows = process.stdout.rows || 24;
    const viewHeight = Math.max(3, rows - 5);

    let out = clearScreen();
    out += bold("Commands / hotkeys") + "\n\n";
    out += lines.slice(scroll, scroll + viewHeight).join("\n") + "\n";
    const last = Math.min(scroll + viewHeight, lines.length);
    out +=
      "\n" +
      dim(
        `↑/↓ scroll (${lines.length ? scroll + 1 : 0}-${last}/${lines.length})   Esc/q back`,
      ) +
      "\n";
    process.stdout.write(out);
    setRaw(true);
    const key = await waitForKey();
    if (key.name === "up") scroll = Math.max(0, scroll - 1);
    else if (key.name === "down")
      scroll = Math.min(Math.max(0, lines.length - viewHeight), scroll + 1);
    else if (key.name === "escape" || key.name === "q" || key.name === "return")
      return;
    else if (key.ctrl && key.name === "c") process.exit(0);
  }
}

async function showHelp(provider) {
  const id = provider && provider.id;
  const [text, title] =
    id === "codex"
      ? [CODEX_HELP_TEXT, "Writing a good Codex agent — help"]
      : id === "antigravity"
        ? [ANTIGRAVITY_HELP_TEXT, "Writing a good Antigravity agent — help"]
        : [HELP_TEXT, "Writing a good agent — help"];
  const lines = text.split("\n");
  let scroll = 0;
  for (;;) {
    const rows = process.stdout.rows || 24;
    const viewHeight = Math.max(3, rows - 5);

    let out = clearScreen();
    out += bold(title) + "\n\n";
    out += lines.slice(scroll, scroll + viewHeight).join("\n") + "\n";
    const last = Math.min(scroll + viewHeight, lines.length);
    out +=
      "\n" +
      dim(
        `↑/↓ scroll (${lines.length ? scroll + 1 : 0}-${last}/${lines.length})   Esc/q back`,
      ) +
      "\n";
    process.stdout.write(out);
    setRaw(true);
    const key = await waitForKey();
    if (key.name === "up") scroll = Math.max(0, scroll - 1);
    else if (key.name === "down")
      scroll = Math.min(Math.max(0, lines.length - viewHeight), scroll + 1);
    else if (key.name === "escape" || key.name === "q" || key.name === "return")
      return;
    else if (key.ctrl && key.name === "c") process.exit(0);
  }
}

module.exports = { HELP_TEXT, CODEX_HELP_TEXT, ANTIGRAVITY_HELP_TEXT, showHelp, showHotkeys };
