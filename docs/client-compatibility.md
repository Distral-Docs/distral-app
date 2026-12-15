# MCP Client Compatibility Matrix

Distral Docs exposes a standard Streamable HTTP MCP endpoint at `/mcp` paired with OAuth 2.1 (`/.well-known/oauth-protected-resource`, `/.well-known/oauth-authorization-server`, PKCE `S256`, Dynamic Client Registration at `/oauth/register`) and Bearer Personal Access Tokens (`dst_pat_...`).

**Support is tracked and claimed strictly per client.** Distral Docs does not claim universal mobile or voice client compatibility unless explicitly validated.

| Client | Transport / Auth Path | Current Status | Notes |
| --- | --- | --- | --- |
| `@modelcontextprotocol/sdk` Streamable HTTP Client | Streamable HTTP (`/mcp`) + OAuth 2.1 PKCE + DCR / PAT | **Verified (Automated E2E + Live Docker)** | Verified in `apps/server/test/oauth-and-mcp.test.ts`, `web-api-and-phase2-mcp.test.ts`, and live against a Docker Compose host (`http://127.0.0.1:3333/mcp`) across the 13 tools that existed then (`get_schema` was added later and is covered by the automated tests). |
| Modern Swiss Wiki Web / PWA Reader | Same-origin `/api/*` (HttpOnly cookie) + `manifest.webmanifest` + Service Worker | **Verified (Live Browser QA)** | Verified live in Chromium against a Docker Compose host: login, Mermaid rendering, GFM tables, `human:lock` framing, Time-Scrub diffs, and Proposal Review approval. |
| Coding Agents (Claude Code / Antigravity / Cursor / CLI) | Streamable HTTP (`/mcp`) + Scoped PAT (`dst_pat_...`) or OAuth 2.1 DCR | **Ready (HTTP + PAT Verified)** | Configure `Authorization: Bearer dst_pat_...` minted via `npm run pat:create` or the Web UI **MCP Tokens & Setup** dialog. |
| Claude Desktop / Web | Remote HTTPS MCP (`/mcp`) + OAuth 2.1 DCR + PKCE (`S256`) | **Pending Public HTTPS Tunnel Test** | Requires public HTTPS origin (`BASE_URL`) without reverse-proxy interstitials on `/.well-known/*`, `/oauth/*`, and `/mcp`. |
| Claude iOS / Mobile | Remote HTTPS MCP (`/mcp`) + OAuth 2.1 DCR + PKCE (`S256`) | **Not Yet Validated** | Requires live verification over public HTTPS tunnel with upstream OIDC or local auth. |
| Gemini Custom Apps / ChatGPT Connectors | Remote HTTPS MCP (`/mcp`) + OAuth 2.1 DCR + PKCE (`S256`) | **Not Yet Validated** | Vendor connector OAuth / CIMD quirks must be tested live per client before claiming support. |

## Client Configuration Examples

### Scoped Bearer PAT (Headless Coding Agents)

```json
{
  "mcpServers": {
    "distral": {
      "type": "http",
      "url": "http://127.0.0.1:3333/mcp",
      "headers": {
        "Authorization": "Bearer dst_pat_REPLACE_WITH_TOKEN"
      }
    }
  }
}
```

### OAuth 2.1 Clients

Point the client to your public HTTPS `/mcp` URL (`https://docs.example.com/mcp`). The client discovers:
1. `GET /.well-known/oauth-protected-resource`
2. `GET /.well-known/oauth-authorization-server`
3. `POST /oauth/register` (Dynamic Client Registration)
4. `GET /oauth/authorize` (PKCE `S256` + `resource=https://docs.example.com/mcp`)
5. `POST /oauth/token`
