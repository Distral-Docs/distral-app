# Distral gateway (the `mcp.distral.app` front door)

One MCP URL, `https://mcp.distral.app/mcp`, for every Distral workspace. Claude, ChatGPT and other MCP clients connect to it once. The person names their workspace, signs in on that workspace's own Distral, and from then on the gateway relays their MCP requests to it. This is what lets Distral be listed by name in the Claude and ChatGPT directories. The design is in ATR-98.

## How it works

1. The client registers with the gateway (dynamic client registration) and opens `/oauth/authorize`.
2. The gateway asks for the workspace name and looks it up (`CLOUD_TENANTS` for now; the Cloud tenant registry later).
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
export CLOUD_TENANTS='{"acme":"https://acme.cloud.distral.app"}'
npm run build --workspace=@distral/gateway && npm start --workspace=@distral/gateway
```

| Variable | Meaning |
| --- | --- |
| `GATEWAY_BASE_URL` | Public origin, no path. https, or http on localhost. |
| `GATEWAY_JWT_SECRET` | Signs gateway access tokens. 32+ characters. |
| `GATEWAY_ENCRYPTION_KEY` | 32 random bytes, base64. Wraps the keys that protect stored refresh tokens. Losing it ends every link. |
| `GATEWAY_DATABASE_URL` | Postgres connection string. When set, the gateway uses Postgres instead of SQLite and any number of instances can share it. Tables are prefixed `gateway_`. |
| `GATEWAY_DATABASE` | SQLite path when no `GATEWAY_DATABASE_URL` is set (default `./data/gateway.db`). One instance only. Back it up with the key kept separately. |
| `CLOUD_TENANTS` | JSON map of workspace name to that tenant's Distral origin. |
| `CLOUD_TENANT_DOMAIN` | Parent domain shown on the sign-in page (default `cloud.distral.app`, so `acme.cloud.distral.app`). |
| `GATEWAY_CLIENT_NAME` | Name shown on each Distral's consent page (default `Distral Connect`). |
| `PORT`, `HOST` | Listen address (default `0.0.0.0:8787`). |

## Deploying on Distral Cloud

The hosted front door follows the Managed Cloud GCP plan (ATR-98, ATR-63). The image is `ghcr.io/distral-docs/distral-gateway` (built from `apps/gateway/Dockerfile`), and the one-time setup and the deploy workflow are in [docs/deploy/gateway-cloud-run.md](../../docs/deploy/gateway-cloud-run.md).

- **Runtime:** Cloud Run service `mcp-frontdoor` at `mcp.distral.app`, proxied by Cloudflare (orange cloud, SSL Full (strict)). Cloud Run sets `PORT`; `HOST` already defaults to `0.0.0.0`. Raise the request timeout (up to 60 minutes) so streamed MCP responses aren't cut at the default 5 minutes.
- **Tenants:** each Cloud workspace is `<workspace>.cloud.distral.app`, reached through the Cloudflare Tunnel in front of the tenant hosts.
- **Secrets:** `GATEWAY_JWT_SECRET` and `GATEWAY_ENCRYPTION_KEY` come from GCP Secret Manager at runtime, never from the image.
- **Cloudflare rules:** no Access interstitials or bot challenges on `/.well-known/*`, `/oauth/*` or `/mcp`, since AI clients can't solve them. Add an edge rate limit on `/oauth/register`; the gateway's own per-IP limit is a second line.
- **Storage:** set `GATEWAY_DATABASE_URL` to the Neon database's **pooled** connection string (the host with `-pooler`, plus `sslmode=require`), stored in Secret Manager. Pick the Neon region closest to the Cloud Run region. Tables are prefixed `gateway_`, so the gateway can share a database with the control plane. Neon's pooler runs in transaction mode, and the gateway only uses transaction-scoped locks, so that is safe. A sleeping Neon compute adds a few hundred ms to the first request after idle. Cloud SQL or AlloyDB stay an option for enterprise needs later: it's the same code with a different URL. Never run Cloud Run on SQLite: its disk is wiped on restart and instances can't share it.
- **Many instances:** instances share everything through Postgres. Refreshing a link's Distral token takes a Postgres advisory lock, so two instances never spend the same refresh token, and the fresh Distral access token is stored sealed for the others to use. Codes, refresh-token rotation and sign-in callbacks are each decided in one statement, so only one instance can win.
- **Rate limits:** the `/oauth/register` limit counts per instance, so the Cloudflare edge limit is the real one.

## Not built yet

- **Tool allowlist**: answer `tools/list` from the reviewed release and forward only those tools.
- **Self-hosted relay**: address entry, server checks, SSRF fencing, and the `CONNECT_RELAY` admin switch on Distral servers.
- A Cloud KMS key wrapper.
- Client ID Metadata Documents (CIMD) for clients that prefer them over registration.
