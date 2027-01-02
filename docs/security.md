# Security notes

This page lists what Distral does to protect a self-hosted server, how it is
checked, and what is still open. Report a problem privately to the
maintainers rather than in a public issue.

## Request handling

- **Body size limits.** Every request body is capped before any JSON or form
  parsing: 4 MiB on `/mcp` and `/api`, 64 KiB on `/oauth/*`. Oversized bodies
  get `413 payload_too_large`, including streamed bodies that send no
  `Content-Length`. This also keeps very large inputs away from schema
  validation. Limits live in
  `apps/server/src/limits.ts`.
- **Static files.** The web reader is served by Distral's own handler, which
  resolves every path and refuses anything outside the built web folder. It
  does not use `@hono/node-server`'s `serveStatic`.
- **Security headers.** Every web reader file is served with a
  Content-Security-Policy. Scripts may load only from the same origin, plus
  the inline theme script in `index.html`, which is allowed by its SHA-256
  hash. The server computes that hash from the built file when it starts.
  The policy also blocks plugins (`object-src 'none'`) and framing
  (`frame-ancestors 'none'`, `X-Frame-Options: DENY`). Inline styles are
  allowed because React style props and Mermaid diagrams use them. Images
  may load over https so pages can embed them. Every response also sends
  `X-Content-Type-Options: nosniff` and `Referrer-Policy: same-origin`. The
  code is in `apps/server/src/web/security-headers.ts`.
- **Search engines.** A Distral server is a private workspace, so every
  response sends `X-Robots-Tag: noindex, nofollow` and the web app's
  `index.html` carries the same robots meta tag. `/robots.txt` keeps crawlers
  off `/api/`, `/mcp` and `/oauth/` but leaves the app shell crawlable, so a
  crawler that finds a link still sees the noindex and drops the page. The
  public site for the product is distral.app.
- **Error messages.** An unexpected error is logged in full with a request
  ID. The client gets only `INTERNAL_ERROR`, a generic message and that
  request ID, both on `/api` (also in the `X-Request-Id` header) and in MCP
  tool results. Raw exception text such as SQL or file paths stays in the
  server log.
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

## Sessions and access tokens

- A web session carries exactly the rights of what was used to sign in. A
  session opened with an access token has that token's scopes, workspaces,
  actor type and task policy, and it ends when the token is revoked or
  expires. Agent tokens therefore cannot verify pages, which is for people.
- Listing, creating and revoking access tokens needs the `admin` scope. Only
  the local admin's password session and tokens minted on the server with
  `npm run pat:create` can hold it; OAuth clients are never granted it.
- A new token's scopes and workspaces must be a subset of its creator's.
  Picking workspaces for one needs the same license as picking them for a
  member. A token that already has a limit keeps it on Community.
- Every web session has a record in `auth.db`. Logging out ends it on the
  server, so a copied cookie stops working. `POST /api/auth/logout-all` ends
  every session of the signed-in person. Changing `LOCAL_ADMIN_PASSWORD` ends
  every session opened with the old password.
- Failed sign-ins (password or access token, on the web login and the OAuth
  sign-in page together) are limited to 10 per address per 15 minutes; after
  that the server answers `429` with `Retry-After`. Behind a reverse proxy all
  callers share the proxy's address, so the limit applies to them together.
- Members added with a username and password also have a limit of their own: 10
  wrong passwords for one username in 15 minutes, from any address. The
  built-in admin account has no such limit, so nobody can use it to keep the
  owner out.
- Session cookies from before these changes are refused, so everyone signs in
  once more after upgrading.

## Users, roles and workspaces

- Everyone who can sign in is a user in `auth.db`, created when the owner adds
  them or the first time they sign in. In local mode the built-in admin account is the first owner.
  With OIDC, the first person to sign in becomes the owner, and so does
  anyone listed in `DISTRAL_OWNER_EMAILS` the first time they sign in.
- Community has two kinds of people. An **owner** runs the server: members,
  access tokens, webhooks, extensions and the search index. A **member** can
  read and edit every workspace.
- Without OIDC, the owner adds a member under **Members** by picking a username
  and a first password, and passes both on. No email is sent. That password
  only lets the person choose their own; until they do, it opens nothing, in
  the browser or for an AI tool. Passwords are stored as scrypt hashes, and
  no screen or API returns one. **Reset password** gives someone a new first
  password, signs them out everywhere, revokes their access tokens and
  disconnects their AI tools.
- The built-in admin account is separate: nobody can reset its password from
  Members. If it's lost, set `LOCAL_ADMIN_PASSWORD` (and
  `LOCAL_ADMIN_USERNAME`, when it isn't `admin`) and restart.
- With OIDC, the provider's allowlist says who may try to sign in, and only
  people the owner invited, or named in `OIDC_ALLOWED_EMAILS`, get in. Being in
  an allowed domain isn't enough on its own.
- To hand a server over, put only the new owner in `DISTRAL_OWNER_EMAILS` and
  restart. When no active owner is on that list, the next listed person to sign
  in becomes one. The same gets you back in after you switch from the built-in
  login to OIDC.
- Distral Cloud adds roles and access per workspace: **admin** (every
  workspace, members, access tokens and the search index), **editor** (read and
  write) and **viewer** (read only). Editors and viewers can be limited to some
  workspaces, each with read or write access. Someone with read access to a
  workspace can see it but not change it, comment on it or approve proposals
  in it.
- Where there are roles, groups at your sign-in provider can set them.
  `OIDC_GROUP_ROLE_MAP` gives each group a role, and
  `OIDC_GROUP_WORKSPACE_MAP` the spaces it opens. Both are applied at every
  sign-in, so they replace what an admin set under Members. Someone in several
  groups gets the strongest role and every space. Someone taken out of a group
  loses what it gave at their next sign-in: with no group left, they get
  `DISTRAL_DEFAULT_ROLE`, and can open no space at all if spaces come from
  groups. To cut somebody off at once, deactivate them. See
  [Self-hosting](deployment-and-oidc.md#roles-and-spaces-from-groups).
- An Enterprise license also allows [page rules](page-rules.md), which hide
  single pages or folders.
- A credential never gets more than its user: a session, access token or
  chatbot (OAuth) token is cut down to the user's current role and grants on
  every request. Deactivating a user ends their sessions and revokes their
  access tokens at once.
- On Cloud, admins manage editors and viewers; only owners add, change or
  remove admins and owners. Everywhere, nobody changes their own role, and the last active owner cannot
  be demoted or deactivated.
- Every change records the signed-in user in the audit log, the activity feed
  and a `Distral-User` commit trailer (when an agent names itself as the
  actor).
- Tokens created with `npm run pat:create` for a subject that is not a user
  keep exactly the scopes they were created with.

## How it is checked

- Unit and end-to-end tests run on every pull request (`npm test`).
- CI builds the Docker image, installs it with `install.sh` from a clean
  checkout, and runs `scripts/smoke-test.sh` against the running container.
  You can run the same script against your own server:

  ```bash
  scripts/smoke-test.sh https://wiki.example.com
  ```

## Open items

`npm audit --omit=dev` reports no known issues as of 2026-12-15. The
advisories found earlier that day were fixed by upgrading `simple-git` to
4.x, `zod` to 4.x and `@hono/node-server` to 2.x.

Other open items:

- A live sign-in test from Claude.ai and ChatGPT against a public https
  deployment.
- The OIDC consent step keeps pending approvals in memory, so a restart in
  the middle of a sign-in asks the user to start again.
