# Distral gateway (the `mcp.distral.app` front door)

One MCP URL, `https://mcp.distral.app/mcp`, for every Distral workspace: Distral Cloud workspaces, and self-hosted servers whose admin allows it. Claude, ChatGPT and other MCP clients connect to it once. The person chooses Distral Cloud (one sign-in at `cloud.distral.app`, which knows their workspace) or types their own server's address, signs in on that Distral's own page, and from then on the gateway relays their MCP requests to it. This is what lets Distral be listed by name in the Claude and ChatGPT directories. The design is in ATR-98.

## How it works

1. The client registers with the gateway (dynamic client registration) and opens `/oauth/authorize`.
2. The person picks **Continue with Distral Cloud** (shown when `CLOUD_URL` is set; see below) or types the address of their own server, which the gateway checks and asks them to confirm (see below).
3. It signs the person in at that Distral as an OAuth client of its own, "Distral Connect" (registered once per server, PKCE, confidential). The person sees their Distral's own login and consent.
4. It stores a **link**: the workspace, and that Distral's refresh and access tokens, envelope-encrypted (AES-256-GCM, a data key per secret, wrapped by `GATEWAY_ENCRYPTION_KEY`, bound to the row).
5. It returns its own code to the client, then issues its own tokens: 1-hour access JWTs that carry only the link id, and 30-day refresh tokens that rotate with reuse detection.
6. `/mcp` swaps the gateway token for a Distral access token (refreshed and rotated as needed) and streams the request and response through. If the Distral refuses a refresh, the link is deleted and the client is asked to connect again.

What it keeps: clients, links (workspace, Distral host, encrypted Distral tokens, timestamps), and hashes of its own codes and refresh tokens. What it never keeps or logs: request or response bodies, tool names or arguments. Each relayed request logs request id, link id, Distral host, HTTP method, status, latency and request size.

## Run it

```bash
export GATEWAY_BASE_URL=https://mcp.distral.app
export GATEWAY_JWT_SECRET=$(openssl rand -base64 48)
export GATEWAY_ENCRYPTION_KEY=$(openssl rand -base64 32)
export GATEWAY_DATABASE=/data/gateway.db
export CLOUD_URL=https://cloud.distral.app   # omit for a self-hosted-only gateway
npm run build --workspace=@distral/gateway && npm start --workspace=@distral/gateway
```

| Variable | Meaning |
| --- | --- |
| `GATEWAY_BASE_URL` | Public origin, no path. https, or http on localhost. |
| `GATEWAY_JWT_SECRET` | Signs gateway access tokens. 32+ characters. |
| `GATEWAY_ENCRYPTION_KEY` | 32 random bytes, base64. Wraps the keys that protect stored refresh tokens. Losing it ends every link. |
| `GATEWAY_DATABASE_URL` | Postgres connection string. When set, the gateway uses Postgres instead of SQLite and any number of instances can share it. Tables are prefixed `gateway_`. |
| `GATEWAY_DATABASE` | SQLite path when no `GATEWAY_DATABASE_URL` is set (default `./data/gateway.db`). One instance only. Back it up with the key kept separately. |
| `CLOUD_URL` | Origin of Distral Cloud, such as `https://cloud.distral.app`. Unset (the default) hides **Continue with Distral Cloud**. Its host and subdomains are never accepted as a self-hosted address. |
| `GATEWAY_CLIENT_NAME` | Name shown on each Distral's consent page (default `Distral Connect`). |
| `RELAY_SELF_HOSTED` | `off` hides the "your own server" option. On by default. |
| `RELAY_BLOCKED_HOSTS` | Comma-separated hosts (their subdomains too) the gateway refuses to link to, such as reported phishing hosts. |
| `RELAY_RATE_LIMIT_PER_SECOND` | Requests per second per link, with bursts of twice that (default `10`). Counted per instance. |
| `RELAY_ALLOW_INSECURE_TARGETS` | `true` lets self-hosted addresses be http, any port and private addresses. Tests and local development only: refused unless `GATEWAY_BASE_URL` is http on localhost. |
| `OPENAI_APPS_CHALLENGE` | ChatGPT app submission domain-verification token, served as plain text at `/.well-known/openai-apps-challenge`. |
| `PORT`, `HOST` | Listen address (default `0.0.0.0:8787`). |

## Distral Cloud

Everyone on Distral Cloud signs in at one address, `cloud.distral.app`, and their login decides which workspace is theirs, the way Linear or Notion work. There's no workspace name to type.

1. The person picks **Continue with Distral Cloud**. The gateway sets a short-lived cookie that ties this sign-in to their browser (`__Host-dgw_cloud`, HttpOnly, SameSite=Lax) and sends them to `CLOUD_URL/connect/workspace?state=…&redirect_uri=https://mcp.distral.app/oauth/cloud/callback`.
2. The Cloud control plane signs them in (or sees they already are), picks their workspace (a chooser only when they belong to several), and sends them back to the `redirect_uri` with `state` and `workspace=<name>`, or `error=access_denied`. It must only ever redirect to the gateway's own callback.
3. The gateway checks that the cookie matches `state` and that the name is a plain workspace name, then signs the person in at `CLOUD_URL/w/<workspace>` exactly as it does for any other Distral: OAuth metadata at `/.well-known/oauth-authorization-server/w/<workspace>` (RFC 8414), its own registration, PKCE, and the workspace's consent page. The workspace's login is single sign-on through the control plane, so there's no second password.

The workspace name only decides where the person signs in. The workspace's own OAuth server still decides whether they're a member. The router forwards the path unchanged; the tenant's `BASE_URL` includes `/w/<workspace>`.

### Waking a workspace

[Managed Cloud Standard](../../docs/deployment-and-oidc.md#managed-cloud) stops an idle workspace container after 30 minutes by default. Successful login prewarms it. A routed request, including an MCP call, OAuth discovery or token refresh, also triggers wake. The gateway uses the existing workspace URL and credentials; it needs no worker access or separate wake endpoint. Dedicated/Warm keeps one container running on the shared VM.

The Cloud router waits up to five seconds to forward the original request once. If the workspace isn't ready, MCP clients can receive HTTP `503` with `Retry-After: 3` and JSON such as `{"error":"workspace_waking","message":"Your workspace is waking up."}`. The other router codes are `workspace_starting` and `workspace_error`. The gateway also returns these responses when discovery or refresh encounters them before an MCP call. It keeps the link and doesn't replay a POST on `503`. Respect `Retry-After`; don't assume an unrelated network timeout means a write never ran.

During browser sign-in, temporary discovery or registration failures show the sign-in page with HTTP `503` and `Retry-After`. A failed single-use code exchange returns the OAuth error `temporarily_unavailable` to the client so it can restart authorization.

## Self-hosted servers

People with their own Distral server can use the same URL: on the sign-in page they type their server's address instead of choosing Distral Cloud. Before the gateway sends anyone anywhere:

1. **Address.** It must be a domain name (no IP addresses, `localhost`, `.local` or `.internal`), on https and port 443. What the person typed is reduced to its origin, so `docs.example.com/mcp` works.
2. **Not Distral's own.** Cloud addresses (`cloud.distral.app` and its subdomains) and the gateway itself are refused, as are hosts on `RELAY_BLOCKED_HOSTS`.
3. **It's a Distral that allows the relay.** `/health` must say `"service": "distral-docs"` and `"connect_relay": "allow"`, and the server's OAuth metadata must list endpoints on that same origin. Servers older than this release don't report `connect_relay` and are refused with a message asking the admin to update.
4. **The person confirms the host.** A second page shows the host name in large type and asks them to continue only if it is their organization's server. This guards against links that try to send people to a look-alike server.

**Private networks are fenced off.** Every request to a self-hosted server (checks, registration, tokens, and `/mcp`) goes through a fetch that resolves the host itself, refuses the connection if any address is private, loopback, link-local (including cloud metadata at 169.254.169.254), carrier-grade NAT, multicast or otherwise reserved, for IPv4 and IPv6 (mapped and NAT64 forms included), and then connects to the address it checked, so DNS can't be re-pointed between the check and the connection. It never follows redirects. Distral Cloud is Distral's own and uses the plain fetch.

**Server admins decide.** Each Distral server has a `CONNECT_RELAY` setting (`allow` by default) and an admin switch under MCP & API Keys → Distral Connect. Turning it off refuses the gateway's registrations, sign-ins, token grants and access tokens at once, and revokes its refresh tokens, so existing links end on their next request. The server recognises the gateway by its redirect origin (`CONNECT_RELAY_ORIGINS`, default `https://mcp.distral.app`).

**Limits.** Each link may send `RELAY_RATE_LIMIT_PER_SECOND` requests per second (429 beyond it), bodies are capped at 4 MB, and the server must start answering within 60 seconds.

## Deploying on Distral Cloud

The hosted front door follows the Managed Cloud GCP plan (ATR-98, ATR-63). The image is `ghcr.io/distral-docs/distral-gateway` (built from `apps/gateway/Dockerfile`), and the one-time setup and the deploy workflow are in [docs/deploy/gateway-cloud-run.md](../../docs/deploy/gateway-cloud-run.md).

- **Runtime:** Cloud Run service `mcp-frontdoor` at `mcp.distral.app`, proxied by Cloudflare (orange cloud, SSL Full (strict)). Cloud Run sets `PORT`; `HOST` already defaults to `0.0.0.0`. Raise the request timeout (up to 60 minutes) so streamed MCP responses aren't cut at the default 5 minutes.
- **Cloud workspaces:** tenants share one public origin, `https://cloud.distral.app/w/<workspace>`. Their containers run on a tenant VM, separately from this Cloud Run service.
- **Secrets:** `GATEWAY_JWT_SECRET` and `GATEWAY_ENCRYPTION_KEY` come from GCP Secret Manager at runtime, never from the image.
- **Cloudflare rules:** no Access interstitials or bot challenges on `/.well-known/*`, `/oauth/*` or `/mcp`, since AI clients can't solve them. Add an edge rate limit on `/oauth/register`; the gateway's own per-IP limit is a second line.
- **Storage:** set `GATEWAY_DATABASE_URL` to the Neon database's **pooled** connection string (the host with `-pooler`, plus `sslmode=require`), stored in Secret Manager. Pick the Neon region closest to the Cloud Run region. Tables are prefixed `gateway_`, so the gateway can share a database with the control plane. Neon's pooler runs in transaction mode, and the gateway only uses transaction-scoped locks, so that is safe. A sleeping Neon compute adds a few hundred ms to the first request after idle. Cloud SQL or AlloyDB stay an option for enterprise needs later: it's the same code with a different URL. Never run Cloud Run on SQLite: its disk is wiped on restart and instances can't share it.
- **Many instances:** instances share everything through Postgres. Refreshing a link's Distral token takes a Postgres advisory lock, so two instances never spend the same refresh token, and the fresh Distral access token is stored sealed for the others to use. Codes, refresh-token rotation and sign-in callbacks are each decided in one statement, so only one instance can win.
- **Rate limits:** the `/oauth/register` and per-link limits count per instance, so the Cloudflare edge limit is the real one.

## Not built yet

- **Tool allowlist**: answer `tools/list` from the reviewed release and forward only those tools.
- A Cloud KMS key wrapper.
- Client ID Metadata Documents (CIMD) for clients that prefer them over registration.
