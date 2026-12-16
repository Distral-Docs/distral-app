<!--
The PR title becomes the commit on main, so it must follow Conventional Commits,
for example "feat: move and rename pages" or "fix(auth): refuse expired sessions".
See docs/releasing.md for the types.
-->

## What this changes

<!-- What a user or operator would notice, and why. Link the issue: "Closes #123". -->

## How it was tested

<!-- Tests added or run, and anything checked by hand. -->

## Checklist

- [ ] `npm run build`, `npm run typecheck` and `npm test` pass
- [ ] Tests added or updated for the changed behaviour
- [ ] Docs and README updated if a setting, MCP tool or anything operators see changed
- [ ] Apache-2.0 code doesn't import from `ee/`
- [ ] No version bumps or `CHANGELOG.md` edits (Release Please does those)
