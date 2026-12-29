# Releasing Distral Docs

Releases are automated. People merge pull requests; the workflows write the changelog, tag the release and publish the image.

## Commit messages

`main` uses [Conventional Commits](https://www.conventionalcommits.org/). Pull requests are best squash-merged, and the **PR title** becomes the commit, so the `PR title` check enforces the format:

| Prefix | Goes in the changelog as | Version bump (before 1.0) | Version bump (1.0 and later) |
| --- | --- | --- | --- |
| `feat:` | Features | minor (0.**2**.0) | minor |
| `fix:`, `perf:`, `security:` | Bug fixes / Performance / Security | patch | patch |
| `deps:`, `docs:` | Dependencies / Documentation | patch | patch |
| `refactor:`, `test:`, `ci:`, `build:`, `chore:` | hidden | none | none |
| `feat!:` or a `BREAKING CHANGE:` footer | Breaking changes | minor | **major** |

A scope is optional: `fix(auth): refuse expired sessions`.

## Versions

The version lives in one place: `version` in the root `package.json`. Release PRs also update the workspace `package.json` files and `package-lock.json` to match, and CI runs `scripts/check-versions.mjs` to catch any drift. The server reads the root version at startup and reports it on `/health` and in the MCP server info. The image also reports the commit it was built from (`commit` on `/health`).

## Channels

| Image tag | What it is | Moves when |
| --- | --- | --- |
| `:edge` | the latest commit on `main` that passed CI | every merge to `main` |
| `:sha-<commit>` | one exact commit on `main` | never (immutable) |
| `:X.Y.Z` | one release | never |
| `:X.Y` | the newest patch of a minor line | each stable release in that line |
| `:latest` | the newest stable release | each stable release |
| `:X.Y.Z-rc.N` | a pre-release | never; does not move `:X.Y` or `:latest` |

Images are built **once**, on `main`, by the CI workflow. A release does not rebuild anything: it adds tags to the image CI already built and tested for that commit, so `:X.Y.Z` has the same digest as the `:sha-<commit>` that passed CI. The digest is printed in the release job summary.

The gateway (the `mcp.distral.app` front door) ships the same way as its own image, `ghcr.io/distral-docs/distral-gateway`: `:edge` and `:sha-<commit>` from CI, `:X.Y.Z` and `:latest` (stable only) on release, signed with cosign. Every push to `main` that changes the gateway deploys it to Cloud Run once CI passes (turn off with the repository variable `GATEWAY_DEPLOY_ON_MAIN` = `false`); see [deploy/gateway-cloud-run.md](deploy/gateway-cloud-run.md).

Self-hosters who want predictable upgrades should pin `:X.Y` (patches only) or `:X.Y.Z`. `:edge` is for trying unreleased changes.

## How a release happens

1. Every time CI passes on `main`, the **Release Please** workflow updates one open pull request titled `chore: release X.Y.Z`. It holds the new `CHANGELOG.md` section and the version bumps.
2. Before merging it, edit the release PR's `CHANGELOG.md` section if needed, and add an **Upgrading** subsection when the release needs anything from operators: a config change, a one-way data migration, a removed setting. Migrations run on start-up and refuse to start an older release on newer data (see [deployment-and-oidc.md](deployment-and-oidc.md#upgrades)), so say so when a release adds one.
3. Merging the release PR tags `vX.Y.Z` and creates the GitHub Release with that changelog section as its notes.
4. The **Release** workflow then:
   - waits for CI's `:sha-<commit>` image of the release commit;
   - tags it `:X.Y.Z` (plus `:X.Y` and `:latest` for stable releases);
   - saves the data directory that this release writes to the `upgrade-fixtures` branch, after checking that `main` can open it. CI copies that branch's fixtures in before the upgrade test, so every later change is checked against this release. Keep the branch; nothing needs merging. To run the test locally with every fixture, run `scripts/upgrade-fixtures.sh fetch` first.

To re-run a promotion by hand (for example after a registry outage), run the **Release** workflow from the Actions tab with the tag.

## Supply chain

- **Pinned actions.** Every GitHub Action is pinned to a full commit SHA (the tag is in a comment). Renovate updates the pins weekly. Tags can be moved by an attacker; commits can't (see the March 2026 Trivy tag compromise, CVE-2026-33634).
- **Checks on every PR:** unit and integration tests, Playwright end-to-end tests against the built container, a Trivy scan of the image (fails on fixable high and critical findings; accepted exceptions go in `.trivyignore` with a reason), and CodeQL (also weekly on `main`).
- **Every image on `main`** carries an SBOM and SLSA provenance (`mode=max`) as BuildKit attestations.
- **Every release** is signed with cosign (keyless, GitHub OIDC). The SBOM and provenance are also attached to the GitHub Release. See [SECURITY.md](../SECURITY.md#verifying-releases) to verify.
- **Dependencies:** Renovate opens grouped PRs on Monday mornings (UTC) and security fixes at any time. The runtime image drops npm and takes Debian security updates at build time.

## Cadence

Community releases ship **monthly**, in the first week of the month: merge the open release PR if it has user-facing changes. Security fixes ship as patch releases as soon as they are ready, without waiting for the monthly release.

## One-time repository setup

- **Settings → Actions → General → Workflow permissions:** allow GitHub Actions to create and approve pull requests (release-please opens the release PR).
- **Optional:** add a `RELEASE_PLEASE_TOKEN` secret (a fine-grained token with contents and pull-request write access, or a GitHub App token). PRs opened with the default `GITHUB_TOKEN` do not start CI, so without it the release PR's checks have to be started by hand (close and reopen it, or push to it).
- **Renovate:** install the [Renovate GitHub App](https://github.com/apps/renovate) on the repository; it reads `renovate.json`.
- **Private vulnerability reporting:** Settings → Code security → enable "Private vulnerability reporting", so the link in `SECURITY.md` works.
- **Code scanning:** CodeQL results show under Security → Code scanning once the workflow has run on `main`.
- **Squash merging** keeps one conventional commit per PR. Merge commits also work, as long as the commits inside the PR follow the format.

## MCP Registry

Each stable release also publishes `server.json` to the official MCP Registry (`io.github.Distral-Docs/distral-docs`), so Distral shows up in VS Code's and GitHub's MCP search. The `publish-mcp-registry` job in `release-please.yml` calls `.github/workflows/publish-mcp-registry.yml`, which signs in with GitHub OIDC (no secret). release-please bumps the version in `server.json`, and `scripts/check-versions.mjs` fails CI if it drifts. To publish by hand, run **Publish to MCP Registry** from the Actions tab with a release tag or `main`. The namespace must match the GitHub org's exact capitalisation (`Distral-Docs`); the registry refuses `distral-docs` with a 403.
