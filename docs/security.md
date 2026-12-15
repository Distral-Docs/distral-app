# Security notes

This page lists what Distral does to protect a self-hosted server, how it is
checked, and what is still open. Report a problem privately to the
maintainers rather than in a public issue.

## Request handling

- **Body size limits.** Every request body is capped before any JSON or form
  parsing: 4 MiB on `/mcp` and `/api`, 64 KiB on `/oauth/*`. Oversized bodies
  get `413 payload_too_large`, including streamed bodies that send no
  `Content-Length`. This also keeps very large inputs away from schema
  validation (see the zod advisory below). Limits live in
  `apps/server/src/limits.ts`.
- **Static files.** The web reader is served by Distral's own handler, which
  resolves every path and refuses anything outside the built web folder. It
  does not use `@hono/node-server`'s `serveStatic`.
- **Git access.** Revision ids are checked against `^[a-f0-9]{7,40}$` and page
  paths are normalised before they reach git, so user input is never passed
  to git as an option.

## Sign-in

- OAuth 2.1 with PKCE S256 only, exact redirect matching (any port for
  loopback addresses), `resource` checked on every request, and rotating
  refresh tokens. See `docs/deployment-and-oidc.md` for the full list of
  sign-in protections.
- The web session cookie is `httpOnly`, `SameSite=Lax`, and `Secure` whenever
  `BASE_URL` is https.
- When `JWT_SECRET` is not set, a random 32-byte secret is created in the
  data folder. `install.sh` generates a 32-byte secret as well. If you set
  your own, use at least 32 random characters.

## How it is checked

- Unit and end-to-end tests run on every pull request (`npm test`).
- CI builds the Docker image, installs it with `install.sh` from a clean
  checkout, and runs `scripts/smoke-test.sh` against the running container.
  You can run the same script against your own server:

  ```bash
  scripts/smoke-test.sh https://wiki.example.com
  ```

## Open items

Dependency advisories reported by `npm audit --omit=dev` on 2026-12-15. Each
fix needs a major-version upgrade, so they are tracked here until that
upgrade is tested.

| Package | Advisory | Exposure in Distral |
| --- | --- | --- |
| `simple-git` 3.x | GHSA-g4wm-2vf7-vfgr, GHSA-858h-whjf-mvg5, GHSA-x6jw-m9v5-85vh (critical). Fixed in 4.x. | Low. Distral only passes validated revision ids and normalised paths, but the upgrade should still happen. |
| `zod` 3.x | Memory use when validating oversized collections (high). Fixed in 4.x. | Reduced by the body size limits above. |
| `@hono/node-server` 1.x | GHSA-rmxm-3fg6-px4f, `serveStatic` path decoding (moderate). Fixed in 2.x. | Not used: Distral does not call `serveStatic`. |

Other open items:

- A live sign-in test from Claude.ai and ChatGPT against a public https
  deployment.
- The OIDC consent step keeps pending approvals in memory, so a restart in
  the middle of a sign-in asks the user to start again.
