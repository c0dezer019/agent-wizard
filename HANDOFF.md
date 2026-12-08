# Handoff

## 2026-12-07: recommended agents missed `kotlin-engineer` — done, uncommitted

- Root cause: Gradle projects were tagged `java` only (`lib/detect.js`).
- Fix and details: see `CHANGELOG.md` (this project's recent-changes file). Tests in `lib/detect.test.js`.
- `stackTags` is set in `scanAll` (`lib/scan.js`).

### Unrelated fix
- `lib/scan.js` had a literal NUL byte, so git/grep treated it as binary. Replaced with the `\0` escape.

### Open / known issues
- Detection looks at the cwd root and `app/` only. Android modules under other names, with no version catalog or root plugin block, are missed. Starting in a subfolder of a project is also missed.
- Matching is plain keyword overlap, comments in manifests included. The recommended list is alphabetical, not ranked.
- Previous entry (2026-12-02, resume passes `--agent`; removed from the tree in 171a27b) is in git history.
