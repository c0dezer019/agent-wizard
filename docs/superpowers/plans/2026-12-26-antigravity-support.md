# Antigravity support — plan

Spec: `docs/superpowers/specs/2026-12-26-antigravity-support-design.md`. Run `npm test` after each task. No commits unless asked.

1. `lib/antigravity.test.js` (failing first): provider dirs/args/template, flat + nested listing, folded `description`, history.jsonl detection, mode persistence, glob bookmarks.
2. `lib/provider.js` `ANTIGRAVITY_PROVIDER` + `nextProvider`; `lib/antigravity-sessions.js`.
3. `lib/scan.js` nested listing; `scan-frontmatter.js` block scalars; `bg-scan.js` provider-aware glob filter; `config.js` mode.
4. `lib/actions.js`, `render.js`, `help.js`, `agent-wizard.js`: replace two-way codex checks; `--agy`; delete/create handle nested.
5. `*.antigravity.md` prompts; real `agy` check in a pty; docs.

Review focus: drafted output wrapped in code fences; session started from a subfolder; deleting a nested agent with `references/`; project with only nested agents; existing Claude/Codex behavior unchanged.
