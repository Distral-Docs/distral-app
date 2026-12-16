# Distral gateway (the `mcp.distral.app` front door)

One MCP URL, `https://mcp.distral.app/mcp`, for every Distral workspace. Claude, ChatGPT and other MCP clients connect to it once. The person names their workspace, signs in on that workspace's own Distral, and from then on the gateway relays their MCP requests to it. This is what lets Distral be listed by name in the Claude and ChatGPT directories. The design is in ATR-98.

## How it works

1. The client registers with the gateway (dynamic client registration) and opens `/oauth/authorize`.
2. The gateway asks for the workspace name and looks it up (`CLOUD_TENANTS` for now; the Cloud tenant registry later).
3. It signs the person in at that Distral as an OAuth client of its own, "Distral Connect" (registered once per server, PKCE, confidential). The person sees their Distral's own login and consent.
4. It stores a **link**: the workspace, and that Distral's refresh token, envelope-encrypted (AES-256-GCM, a data key per secret, wrapped by `GATEWAY_ENCRYPTION_KEY`, bound to the row).
5. It returns its own code to the client, then issues its own tokens: 1-hour access JWTs that carry only the link id, and 30-day refresh tokens that rotate with reuse detection.
6. `/mcp` swaps the gateway token for a Distral access token (refreshed and rotated as needed) and streams the request and response through. If the Distral refuses a refresh, the link is deleted and the client is asked to connect again.

What it keeps: clients, links (workspace, Distral host, encrypted refresh token, timestamps), and hashes of its own codes and refresh tokens. What it never keeps or logs: request or response bodies, tool names or arguments. Each relayed request logs request id, link id, Distral host, HTTP method, status, latency and request size.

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
| `GATEWAY_DATABASE` | SQLite path (default `./data/gateway.db`). Back it up with the key kept separately. |
| `CLOUD_TENANTS` | JSON map of workspace name to that tenant's Distral origin. |
| `GATEWAY_CLIENT_NAME` | Name shown on each Distral's consent page (default `Distral Connect`). |
| `PORT`, `HOST` | Listen address (default `0.0.0.0:8787`). |

## Not built yet

- **Tool allowlist**: answer `tools/list` from the reviewed release and forward only those tools.
- **Self-hosted relay**: address entry, server checks, SSRF fencing, and the `CONNECT_RELAY` admin switch on Distral servers.
- KMS key wrapper, Postgres store, Docker image and deployment.
- Client ID Metadata Documents (CIMD) for clients that prefer them over registration.
