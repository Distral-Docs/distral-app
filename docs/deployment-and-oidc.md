# Self-Hosted Deployment, OIDC, Backups & Upgrades

Distral Docs packages the HTTP MCP server, OAuth 2.1 Authorization Server, Git+Markdown canonical store, SQLite derived search index, and Modern Swiss Wiki Web/PWA reader into a single container.

## Managed Cloud

Managed Cloud is invite-only. For a public, always-free preview without an account, use the [read-only demo](deploy/demo-cloud-run.md). To run your own server, skip to the [Docker Compose quickstart](#1-single-command-docker-compose-quickstart).

1. **Create.** Sign in at [cloud.distral.app](https://cloud.distral.app) and create a workspace from your account. The control plane queues a provisioning job in Neon Postgres. A worker uses `tenantctl` on the tenant VM to create the workspace container and storage. Once ready, the workspace is served at `/w/<workspace>` and its MCP endpoint at `/w/<workspace>/mcp`.
2. **Idle.** Standard stops the container after 30 minutes of inactivity by default (configurable). A stopped container uses no CPU or RAM. Its `DATA_DIR` stays on persistent VM disk, including the Git repository, SQLite databases and [Yjs drafts](live-collaboration.md) in `live/docs/`. Neon holds control-plane state, not the workspace's pages.
3. **Wake.** A successful login triggers prewarming. Any routed workspace request, including OAuth discovery and direct or [relayed MCP](../apps/gateway/README.md#distral-cloud), can wake a sleeping workspace. The router holds the original request for up to five seconds and forwards it once if ready. Otherwise clients can receive HTTP `503` with `Retry-After: 3` and JSON containing `error` (`workspace_waking`, `workspace_starting` or `workspace_error`) and `message`. Respect the delay; if errors persist, contact support. The first request can take a few seconds. Subsecond responses for warm requests are a target, not a guarantee.

**Dedicated/Warm** optionally keeps one workspace container running, equivalent to `min-instances=1` for that workspace. This avoids an idle cold start. Both modes run on a shared VM, not Cloud Run or isolated hardware. The [gateway](deploy/gateway-cloud-run.md) and demo are separate Cloud Run services.

**Operator costs.** Stopping a container frees capacity on the host; it doesn't stop billing for the VM, NAT or Neon. As an example, incremental persistent disk at ~$0.04/GiB-month costs about $0.40 for 10 GiB per month. Actual infrastructure costs vary; this isn't a customer price.

---

## 1. Single-Command Docker Compose Quickstart

```bash
curl -fsSL https://distral.app/install | bash
```

`distral.app/install` serves [`install.sh`](../install.sh) from `main`; if you'd rather read it first or fetch it from GitHub directly, use `curl -fsSL https://raw.githubusercontent.com/Distral-Docs/distral-app/main/install.sh | bash`.

The installer needs only Docker with the Compose plugin. It downloads `docker-compose.yml` into `~/distral-docs` (set `DISTRAL_DIR` to change it), writes `.env` with a random JWT secret, pulls `registry.distral.app/distral-docs/distral-app:latest`, waits until `/health` answers and prints a one-time setup link. Open that link to create your admin password. To set the public URL or port of a new install, pass them in: `curl -fsSL … | BASE_URL=https://docs.example.com PORT=8080 bash`.

<a id="install-counts"></a>**Install counts.** distral.app and `registry.distral.app` count downloads of the installer and the image. When the new server answers, the installer also tells distral.app that the install finished: a random ID (kept in `.env` as `DISTRAL_INSTALL_ID`), whether it's a new install or an update, the Distral version, and the OS and CPU type. Your country is recorded too, worked out from your IP address. The server itself does not report its use. The [privacy policy](https://distral.app/privacy/#install) says what is recorded.

- **Turn off the report and the image count:** `curl -fsSL https://distral.app/install | DISTRAL_TELEMETRY=0 bash`, on a new or an existing server. The installer then sets `DISTRAL_IMAGE` in `.env` to the same image on `ghcr.io`, so later upgrades and `docker compose pull` skip `registry.distral.app` too. `DO_NOT_TRACK=1` does the same.
- **Skip the script download count as well:** `curl -fsSL https://raw.githubusercontent.com/Distral-Docs/distral-app/main/install.sh | DISTRAL_TELEMETRY=0 bash`.
- **Never reported:** automated runs (`CI` set), `--build`, `DISTRAL_PULL=0` and images from anywhere but `registry.distral.app`.

From a checkout of this repository, `./install.sh` does the same in the checkout. `./install.sh --build` builds the image from the checkout instead of pulling it, and records `COMPOSE_FILE` in `.env` so later `docker compose` commands there keep using the local build. To configure by hand, copy `.env.example` to `.env` and run `docker compose up -d`. Leave `JWT_SECRET` and `LOCAL_ADMIN_PASSWORD` empty unless you have your own values: Distral makes a random secret, and you choose the password in the browser. Copies made before this release filled both with public example values; the server warns at startup if it still uses them. Change them if so.

**First-run setup.** Creating the admin account always needs the token in the setup link, so nobody else who can reach the port can claim a new server. Lost the link? `docker compose logs` shows it as `setup_url`; a restart makes a new one. Setting `LOCAL_ADMIN_PASSWORD` skips browser setup.

**Adding people.** Open **Members** in the account menu, pick a username and a first password for the person, and send them both with your server's address. Distral sends no email. They choose their own password the first time they sign in, and use that login to connect Claude, ChatGPT and other AI tools too. If they forget it, **Reset password** gives them a new first password. To let people sign in with accounts they already have, [connect a sign-in provider](#2-upstream-oidc-bridge-authentik-zitadel-google) instead.

**Who can reach the port.** `DISTRAL_BIND` in `.env` sets the address Docker publishes the port on:

| `DISTRAL_BIND` | Reachable from |
| --- | --- |
| `127.0.0.1` (default) | This computer only, including a reverse proxy or tunnel running on it |
| `0.0.0.0` | Every network this machine is on |

The installer uses `0.0.0.0` when you pass a public `BASE_URL`, and keeps `0.0.0.0` for installs made before this setting existed. If you update `docker-compose.yml` yourself and reach Distral from another machine, add `DISTRAL_BIND=0.0.0.0` to `.env` first.

Persistent state is stored inside the `distral_data` Docker volume mounted at `/data`:
- `/data/repo`: Canonical Git repository (`_schema/`, `wiki/`, optional `raw/`)
- `/data/index.db`: SQLite FTS5 search index. Rebuildable from `/data/repo`; safe to delete.
- `/data/state.db`: Audit log, review proposals, page comments, share links, and canonical reconciliation records (`rec_*`). **Not rebuildable: back it up.**
- `/data/auth.db`: People and their hashed passwords, OAuth 2.1 clients, refresh tokens, and hashed Personal Access Tokens (`dst_pat_...`). **Not rebuildable: back it up.**
- `/data/.jwt-secret` and `/data/.local-admin-password`: Auto-generated secrets if not provided via env

---

## 2. Upstream OIDC Bridge (Authentik, ZITADEL, Google)

To delegate user login to an upstream OIDC Identity Provider instead of local credentials:

1. Create a Confidential (or PKCE Public) OIDC application in your IdP with callback URL:
   ```text
   https://docs.example.com/oauth/callback
   ```
2. Set the following in `.env`:
   ```env
   BASE_URL=https://docs.example.com
   AUTH_MODE=oidc
   OIDC_ISSUER_URL=https://auth.example.com/application/o/distral/
   OIDC_CLIENT_ID=<your-client-id>
   OIDC_CLIENT_SECRET=<your-client-secret>
   OIDC_SCOPES=openid profile email
   # Who may sign in. Required: without one of these the server refuses to start,
   # because otherwise every account at the provider (every Google user, say) could open your wiki.
   # People named here get in as members. People in an allowed domain also need an invite.
   OIDC_ALLOWED_EMAILS=you@example.com
   OIDC_ALLOWED_DOMAINS=example.com
   # Optional: the name on the sign-in button ("Continue with Acme SSO").
   # Defaults to a known provider name (Google, Microsoft, Okta…) or the issuer's host name.
   OIDC_PROVIDER_NAME=Acme SSO
   # Who runs the server. Put your own email here before you first sign in this way.
   DISTRAL_OWNER_EMAILS=you@example.com
   ```
   `OIDC_ALLOW_ANY_USER=true` turns the allowlist off. Use it only when the provider itself limits who can sign in (a company Authentik or ZITADEL tenant, say). Accounts whose provider reports `email_verified: false` are always refused.
3. Restart with `docker compose up -d`.

Usernames and passwords made under **Members** stop working in this mode. Someone whose username is the email address they have at the provider keeps their account. Invite everyone else by email, and deactivate their old account.

**People** sign in to the web app with **Continue with <provider>** on the sign-in screen. The same callback URL serves both people and chatbots. The first time someone signs in, Distral creates their user: the first person (or anyone in `DISTRAL_OWNER_EMAILS`) becomes an owner, and people you invited or named in `OIDC_ALLOWED_EMAILS` become members, who can read and edit everything. Anyone else is asked to get an invite. Owners manage members under **Members** in the account menu. An invite sends no email: Members shows the link to pass on. A provider that decides itself who may sign in can publish `distral_members_endpoint` in its discovery document, as Distral Cloud does; Distral then posts invites, role changes, cancelled invites and deactivated members there (with the client id and secret, only on the issuer's own host), and changes nothing if it refuses. Deactivating someone still works when the provider can't be reached, and Members says so. On Distral Cloud, `OIDC_ROLE_CLAIM` names the ID token claim that carries each person's role (owner, admin, editor or viewer). It is applied at every sign-in, so roles changed on Cloud's members page don't drift from Distral's. Community ignores it, and `DISTRAL_DEFAULT_ROLE` too, except that `viewer` there keeps people named in `OIDC_ALLOWED_EMAILS` out until you invite them. Signing in with an access token is still offered as a fallback, and a session opened that way has only that token's rights.

**Chatbots** (Claude, ChatGPT) go through the same provider. After the provider signs someone in, Distral shows its own consent page naming the app that asked and the site the approval will be sent to, and issues nothing until they press **Allow**. Signing in to the provider proves who someone is; the consent page is where they say they meant to connect that app.

### Roles and spaces from groups

Enterprise and Cloud only; Community ignores these settings and says so in its log.

```bash
OIDC_GROUPS_CLAIM=groups   # the claim your provider puts group names in
OIDC_GROUP_ROLE_MAP={"Docs admins":"admin","Staff":"viewer"}
OIDC_GROUP_WORKSPACE_MAP={"Engineering":["eng:write","handbook"],"Support":["support:write"]}
```

- A space on its own can be read; add `:write` to let editors change it. Admins and owners open every space.
- Set `DISTRAL_DEFAULT_ROLE=viewer` unless people outside your groups should be able to edit.
- Names have to match exactly. Some providers send ids instead of names, or only send groups when asked: add the scope to `OIDC_SCOPES`. Microsoft Entra leaves groups out for people in more than 200.
- A missing claim counts as no groups, so nobody keeps access they can't show. The last owner, and anyone in `DISTRAL_OWNER_EMAILS`, stays an owner.
- Distral doesn't start with a map it can't read.

### Sign-in protections

- **Registration and metadata clients.** Apps can register with Dynamic Client Registration (`POST /oauth/register`) or use an HTTPS client ID that points at a Client ID Metadata Document, as Claude Code and ChatGPT can. Distral fetches those documents only from public addresses, follows no redirects, and reads at most 5 KB.
- **Redirects.** A redirect must match a registered one exactly, except loopback redirects (`http://localhost`, `http://127.0.0.1`), which match on any port, as native apps pick a free port each time. The consent page warns when the redirect is on the user's own computer.
- **Rate limits.** Ten wrong passwords in 15 minutes block the password form for that address; 20 registrations an hour per address, and 300 an hour in total, are allowed. Behind a reverse proxy or tunnel every request shares the proxy's address, so these limits then apply to everyone together.
- **Framing.** The sign-in and consent pages refuse to be shown inside another site (`X-Frame-Options: DENY`).

### Cloudflare Tunnel / Access Bypass Rules

If exposing Distral Docs behind Cloudflare Access, bypass browser interstitials on:
- `/.well-known/*`
- `/oauth/*`
- `/mcp`

OAuth 2.1 + PKCE (`S256`) and audience-bound JWT / scoped PAT verification run directly in Distral Docs.

A client that keeps a `GET /mcp` stream open to listen gets an SSE comment (`: keepalive`) every 35 seconds, so Cloudflare (which drops a response after 100 idle seconds) and other proxies keep the stream alive. The stream and its server close when the client disconnects.

### Distral Connect (mcp.distral.app)

People can reach a public Distral server through Distral's shared address, `https://mcp.distral.app/mcp`, which is the one listed in the Claude and ChatGPT directories. They type your server's address on its sign-in page, then sign in on your server as usual. The service passes their MCP requests through to your server without storing their content.

It is on by default. To turn it off, set `CONNECT_RELAY=deny`, or use the switch in the web app under **MCP & API Keys → Distral Connect** (admins only; the switch overrides the variable). Turning it off refuses the service's sign-ins and tokens at once and revokes its refresh tokens, so every link through it ends; people can still add your server's own `/mcp` address to their AI client. `/health` reports the current setting as `connect_relay`, which is how the service checks it. The service is recognised by its redirect origin, `CONNECT_RELAY_ORIGINS` (default `https://mcp.distral.app`).

### Search engines

Distral keeps itself out of search results: every response carries `X-Robots-Tag: noindex, nofollow`, and `/robots.txt` keeps crawlers off the API, MCP and OAuth endpoints. If Cloudflare's managed robots.txt is on for your domain, Cloudflare adds its own rules in front of Distral's file; that is fine, since the noindex header still applies to every page.

---

### Serving Distral under a path

`BASE_URL` may include a path, such as `https://example.com/wiki`. Distral then serves everything under that path: the web app, `/api`, `/mcp`, `/oauth` and its OAuth metadata. The session cookie is limited to the path, and the installed app's service worker only covers it. A reverse proxy in front must forward the path **unchanged** (don't strip the prefix). Distral Cloud uses this to run each workspace at `https://cloud.distral.app/w/<workspace>`.

For an issuer with a path, OAuth clients look for metadata at `/.well-known/oauth-authorization-server/wiki` and `/.well-known/oauth-protected-resource/wiki/mcp` on the host (RFC 8414, RFC 9728). Distral answers those too, so forward them to it as well. `/health` also answers at the host's root, for container health checks.

### Notification emails (off by default)

Distral can email people about @mentions, replies, review requests and pages they watch (see [comments.md](comments.md#email)). It sends nothing until you choose a transport:

```env
EMAIL_TRANSPORT=smtp        # none (default) | log | file | smtp
EMAIL_FROM="Distral <notifications@docs.example.com>"
SMTP_URL=smtps://user:password@smtp.example.com:465
```

`smtps://` speaks TLS from the start; `smtp://` must offer STARTTLS, and Distral refuses to send in the clear unless `SMTP_ALLOW_INSECURE=true` (only for a relay on the same machine or a private network). Any provider with SMTP works (Postmark, Amazon SES, Resend, Mailgun, your own relay). To try it without sending anything, use `EMAIL_TRANSPORT=log` (emails go to the server log) or `EMAIL_TRANSPORT=file` (one `.eml` file each in `DATA_DIR/outbox`). Each person picks what they get under **Notifications → Email settings**, where **Send me a test email** checks the setup.

---

## 3. Optional Server-Side LLM Assistance (Off by Default)

Normal reads and writes do **not** call any server-side LLM. If you explicitly want optional server-side reconciliation or reviewable Mermaid diagram suggestions:

```env
LLM_ASSIST_ENABLED=true
LLM_ASSIST_PROVIDER=ollama   # none | ollama | openai_compatible | anthropic | gemini
LLM_ASSIST_MODEL=ling-3.0-tiny:int4
LLM_ASSIST_BASE_URL=http://host.docker.internal:11434
LLM_ASSIST_MAX_INPUT_CHARS=24000
```

Assisted outputs are returned only as `pending_review` proposals or conflict suggestions—never silently committed to Git.

**Ollama context length (`OLLAMA_CONTEXT_LENGTH`).** Ollama defaults to a `4096`-token context window, which silently truncates the leading system prompt and Distral's MCP tool schemas on longer chat-to-wiki transcripts (causing models to reply in plain text instead of calling tools) and can also clip `LLM_ASSIST_MAX_INPUT_CHARS` reconciliation prompts. Set `OLLAMA_CONTEXT_LENGTH=16384` (minimum) or `OLLAMA_CONTEXT_LENGTH=32768` (recommended) in the Ollama server environment—for example `OLLAMA_CONTEXT_LENGTH=32768 ollama serve`, or in your Ollama systemd/Docker service configuration.

---

## 4. Backups & Restores

Back up these items. Together they are everything Distral keeps:

| Path | Holds | Rebuildable? |
| --- | --- | --- |
| `/data/repo` | Canonical pages, schema, history (Git) | No |
| `/data/state.db` | Audit log, review proposals, page comments, share links, reconciliation graph (`rec_*`) | No |
| `/data/live` | Shared drafts nobody has saved yet | No |
| `/data/extensions` | Extensions added as files (or wherever `EXTENSIONS_DIR` points) | No (when present) |
| `/data/evidence` | Optional content-addressed JSON blobs for reconciliation observations > 64 KiB | No (when present) |
| `/data/auth.db` | People and their hashed passwords, OAuth clients, refresh tokens, hashed access tokens | No (you would add everyone again, and they would reconnect their AI tools) |
| `/data/.jwt-secret` | Signing key, when `JWT_SECRET` is not set | No (everyone would sign in again) |
| `/data/.local-admin-password` | Admin password, when `LOCAL_ADMIN_PASSWORD` is not set | No (a new one is generated) |

`/data/index.db` is only the search index. Leave it out; it is rebuilt from `/data/repo` on start.
`/data/asset-staging` and `/data/import-staging` hold uploads waiting for a page save or an
import; they clear themselves (after 7 days and 1 day).

### With the backup command

One command writes all of it to a single file, also while the server runs:

```bash
docker compose exec -T distral node apps/server/dist/cli-backup.js create --out-dir /data/backups --keep 14
docker compose cp distral:/data/backups ./backups
```

The archive holds password hashes and the signing key, so keep it as safe as the server itself. Files that settings keep outside `/data` (`EXTENSIONS_DIR`, and secrets in `.env`) are yours to back up.

To restore, stop the server and run the command on its volume:

```bash
docker compose stop
docker compose run --rm --no-deps -v "$(pwd)/backups":/backups distral \
  node apps/server/dist/cli-backup.js restore --in /backups/distral-<time>.tar.gz --target /data --force
docker compose start
```

It checks every file against the archive's manifest and rebuilds the search index before it touches anything. `--force` moves the data that was there to `/data/replaced-<time>/`; delete that once all is well. Running from a checkout, use `npm run backup -- create` and `npm run backup -- restore`.

On Kubernetes, the [Helm chart](../deploy/helm/distral/README.md) can run this every night.

### By hand

Stop the container first. A clean stop closes the SQLite files, so each `.db` file is complete on its own:

```bash
docker compose stop
docker run --rm \
  -v distral-docs_distral_data:/data:ro \
  -v "$(pwd)":/backup \
  alpine sh -c 'cd /data && tar czf /backup/distral-backup-$(date +%Y%m%d).tgz repo state.db auth.db $(ls -A | grep -xE "\.jwt-secret|\.local-admin-password|evidence|live|asset-staging|extensions")'
docker compose start
```

To restore:

```bash
docker compose down
docker run --rm \
  -v distral-docs_distral_data:/data \
  -v "$(pwd)":/backup \
  alpine sh -c "tar xzf /backup/distral-backup-YYYYMMDD.tgz -C /data"
docker compose up -d
```

If `/data/index.db` is deleted or missing on startup, Distral Docs automatically rebuilds it from `/data/repo`. Deleting it no longer loses proposals, comments or the audit log.

### Online / Zero-Downtime Atomic Backup

When you cannot stop the container, take a WAL-safe SQLite snapshot of `state.db` and `auth.db` together with a Git bundle of `/data/repo`:

> Never `cp` live WAL-mode SQLite files (`state.db`, `auth.db`) while writes are running — uncommitted frames in `-wal` can be missed or torn.

```bash
BACKUP_DIR="$(pwd)/backup-$(date +%Y%m%d-%H%M%S)"
mkdir -p "$BACKUP_DIR"

# 1. Atomic Git repository bundle (all refs and commit history)
docker compose exec -T distral git -C /data/repo bundle create - --all > "$BACKUP_DIR/repo.bundle"

# 2. WAL-safe online SQLite backups (requires sqlite3 in container or a sidecar sharing the volume)
docker run --rm \
  -v distral-docs_distral_data:/data \
  -v "$BACKUP_DIR":/backup \
  keinos/sqlite3 sh -c 'sqlite3 /data/state.db ".backup /backup/state.db" && sqlite3 /data/auth.db ".backup /backup/auth.db"'

# 3. Auto-generated secrets (when not managed via .env)
docker run --rm \
  -v distral-docs_distral_data:/data:ro \
  -v "$BACKUP_DIR":/backup \
  alpine sh -c 'for f in .jwt-secret .local-admin-password; do [ -f "/data/$f" ] && cp "/data/$f" "/backup/$f"; done'
```

To restore from an online backup, clone `repo.bundle` back into `/data/repo` (`git clone /backup/repo.bundle /data/repo`), copy `state.db`, `auth.db`, and any secret files into `/data` (leaving out `index.db`), and start Distral Docs.

### Post-Restore Verification Checklist

After restoring (with or without `index.db`):

1. `GET /ready` returns HTTP `200` with `repo`, `index_db`, `state_db`, and `auth_db` healthy.
2. Startup automatically rebuilds `/data/index.db` from `/data/repo` when missing or empty. Otherwise it compares the index with the files and indexes the pages that differ, for example after a crash or a `git pull` made while the server was stopped. A write that a crash cut short is undone.
3. `search_knowledge` and `read_page` return restored pages with accurate `verification_status` (`verified`, `expired`, `unverified`, or `pending_proposal`) and `superseded_by` links.
4. `list_proposals` preserves pending review proposals, `GET /api/comments` preserves page comments, and `state.db` `audit_log` preserves historical audit entries.

This combined Git + `state.db` backup/restore and search-index rebuild flow is verified automatically in `apps/server/test/pre-launch-pilot.test.ts` (Pilot Test 4).

**Upgrading from a version without `state.db`:** on first start, Distral copies the audit log, proposals and comments from `index.db` into `state.db` once and logs how many rows it moved. Take a backup that includes `index.db` before upgrading, and do not delete `index.db` until the server has started once on the new version.

---

## 5. Upgrades

Run the installer again (or `docker compose pull && docker compose up -d` in the install folder). It keeps `.env` and the data volume.

`DISTRAL_IMAGE` in `.env` picks the image. Pin a minor line to get patches only, and read the release notes (the **Upgrading** section) before moving to a new minor:

```bash
DISTRAL_IMAGE=registry.distral.app/distral-docs/distral-app:0.4      # newest 0.4.x
DISTRAL_IMAGE=registry.distral.app/distral-docs/distral-app:0.4.0    # one exact release
```

If you built from source with `./install.sh --build`, upgrade with `git pull && docker compose up -d --build`.

`:latest` is the newest stable release and `:edge` is the latest commit on `main`. `/health` reports the running `version` and `commit`. See [releasing.md](releasing.md#channels) for every channel.

**Database changes run on their own.** Each SQLite database (`index.db`, `state.db`, `auth.db`) records which numbered schema migrations it has had, in a `schema_migrations` table. On start, the server applies any new ones, each in its own transaction, and logs nothing if there are none. `PRAGMA user_version` on each file shows how many have been applied.

- Take a backup before upgrading (see above). A migration that fails is rolled back and the server refuses to start, so the data stays as it was.
- **Downgrades are refused.** If a newer release has already migrated a database, an older server stops with "written by a newer Distral release". Restore the backup you took before the upgrade, or run the newer release.
- Every release is tested by booting it on data written by earlier releases (`apps/server/test/upgrade-from-releases.test.ts`).

For optional Forgejo/GitHub two-way Git sync, see [git-remote-sync.md](git-remote-sync.md).
