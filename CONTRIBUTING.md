# Contributing to Distral Docs

Thanks for helping. Bug reports, fixes, docs and new features are all welcome.

- **Found a security problem?** Don't open an issue. Follow [SECURITY.md](SECURITY.md).
- **Found a bug or want a feature?** [Open an issue](https://github.com/Distral-Docs/distral-app/issues/new/choose) first. For anything bigger than a small fix, agree on the approach in the issue before you write the code, so your work isn't wasted.
- **Need help running Distral?** See [SUPPORT.md](.github/SUPPORT.md).

Everyone taking part follows our [Code of Conduct](CODE_OF_CONDUCT.md).

## Set up

You need Node.js 22.5 or later (CI uses Node 24) and Git. Docker is only needed for the container and end-to-end tests.

```bash
npm install
npm run build
npm run typecheck
npm test
DATA_DIR=./data PORT=3333 BASE_URL=http://127.0.0.1:3333 npm start
```

## Where things live

| Path | What it is |
| --- | --- |
| `packages/shared` | Types and feature keys shared by every package |
| `packages/core` | Git + Markdown storage, search index, router, reconciler, ontology |
| `apps/server` | MCP endpoint, OAuth/OIDC sign-in, REST API |
| `apps/web` | Web app and installable PWA |
| `apps/gateway` | The `mcp.distral.app` front door |
| `ee/` | Distral Enterprise code, under a commercial license (see below) |
| `plugins/` | The Claude Code plugin |
| `e2e/` | Playwright tests that run against the built container, and the simulated companies in `e2e/simulation` |
| `docs/` | User and operator documentation |

## Before you open a pull request

1. **Run the checks CI runs:** `npm run build`, `npm run typecheck`, `npm test`, `node scripts/check-ee-boundary.mjs` and `node scripts/check-versions.mjs`.
2. **Add or update tests** for the behaviour you changed.
3. **Changing the reconciler or router?** Run `npm run eval:merge` or `npm run eval:route` and say in the PR whether the scores moved ([docs/evaluation.md](docs/evaluation.md)).
4. **Changing the UI or sign-in?** Run the end-to-end tests: `./install.sh --build` (so the container runs your code, not the published image), then `npm run e2e` (see the CI workflow for the environment variables it sets).
5. **Changing how pages are written, moved, found or shared?** Run the simulated companies: `npm run simulate` ([docs/simulation.md](docs/simulation.md)).
6. **Update the docs** in `docs/` and the README when you change a setting, an MCP tool or anything an operator sees.

## Pull request rules

- **Title:** PRs are squash-merged and the title becomes the commit on `main`, so it must follow [Conventional Commits](https://www.conventionalcommits.org/), for example `feat: move and rename pages` or `fix(auth): refuse expired sessions`. The `PR title` check enforces this. [docs/releasing.md](docs/releasing.md#commit-messages) lists the types and what each does to the version.
- **Don't bump versions or edit `CHANGELOG.md`.** Release Please does both from the PR titles.
- **Keep the open-core line.** Apache-2.0 code under `packages/`, `apps/`, `scripts/` and `e2e/` must never import from `ee/`. Paid features are switched on by a feature set, never by build flags ([ee/README.md](ee/README.md)).
- **Pin GitHub Actions** to a full commit SHA, with the tag in a comment.
- **Keep each PR to one change.** Smaller PRs get reviewed sooner.

## Licensing of contributions

Distral Docs is open core. Files outside `ee/` are under the [Apache License 2.0](LICENSE), and under section 5 of that license, anything you submit for inclusion there is licensed under Apache-2.0 too. Files in `ee/` are under the [Distral Commercial License](ee/LICENSE), and changes to them stay under that license. Please open an issue before working in `ee/`.
