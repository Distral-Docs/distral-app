# MCP Client Compatibility Matrix

Distral Docs exposes a standard Streamable HTTP MCP endpoint at `/mcp` paired with OAuth 2.1 (`/.well-known/oauth-protected-resource`, `/.well-known/oauth-authorization-server`, PKCE `S256`, Dynamic Client Registration at `/oauth/register`) and Bearer Personal Access Tokens (`dst_pat_...`).

**Support is tracked and claimed strictly per client.** Distral Docs does not claim universal mobile or voice client compatibility unless explicitly validated.

| Client | Transport / Auth Path | Current Status | Notes |
| --- | --- | --- | --- |
| `@modelcontextprotocol/sdk` Streamable HTTP Client | Streamable HTTP (`/mcp`) + OAuth 2.1 PKCE + DCR / PAT | **Verified (Automated E2E)** | Tested in `apps/server/test/oauth-and-mcp.test.ts` against a live HTTP server. |
| Coding Agents (Claude Code / Antigravity / Cursor / CLI) | Streamable HTTP (`/mcp`) + Scoped PAT (`dst_pat_...`) or OAuth 2.1 DCR | **Pending Live Smoke Test** | Ready for local or tunneled HTTPS connection; configure `Authorization: Bearer dst_pat_...` or OAuth discovery. |
| Claude Desktop / Web | Remote HTTPS MCP (`/mcp`) + OAuth 2.1 DCR + PKCE (`S256`) | **Pending Live Smoke Test** | Requires public HTTPS origin (`BASE_URL`) without reverse-proxy interstitials on `/.well-known/*`, `/oauth/*`, and `/mcp`. |
| Claude iOS / Mobile | Remote HTTPS MCP (`/mcp`) + OAuth 2.1 DCR + PKCE (`S256`) | **Not Yet Validated** | Requires live verification over HTTPS tunnel with upstream OIDC or local auth. |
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
