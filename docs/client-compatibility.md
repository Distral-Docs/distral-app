# MCP Client Compatibility Matrix

Distral Docs exposes a standard Streamable HTTP MCP endpoint at `/mcp` paired with OAuth 2.1 (`/.well-known/oauth-protected-resource`, `/.well-known/oauth-authorization-server`, PKCE `S256`, Dynamic Client Registration at `/oauth/register`) and Bearer Personal Access Tokens (`dst_pat_...`).

For official connectors, directory listings and the submission kit, see [connectors/README.md](./connectors/README.md).

**Support is tracked and claimed strictly per client.** Distral Docs does not claim universal mobile or voice client compatibility unless explicitly validated.

| Client | Transport / Auth Path | Current Status | Notes |
| --- | --- | --- | --- |
| `@modelcontextprotocol/sdk` Streamable HTTP Client | Streamable HTTP (`/mcp`) + OAuth 2.1 PKCE + DCR / PAT | **Verified (Automated E2E + Live Docker)** | Verified in `apps/server/test/oauth-and-mcp.test.ts`, `web-api-and-phase2-mcp.test.ts`, and live against a Docker Compose host (`http://127.0.0.1:3333/mcp`) across the 13 tools that existed then (`get_schema` was added later and is covered by the automated tests). |
| Modern Swiss Wiki Web / PWA Reader | Same-origin `/api/*` (HttpOnly cookie) + `manifest.webmanifest` + Service Worker | **Verified (Live Browser QA)** | Verified live in Chromium against a Docker Compose host: login, Mermaid rendering, GFM tables, `human:lock` framing, Time-Scrub diffs, and Proposal Review approval. |
| Coding Agents (Claude Code / Antigravity / Cursor / CLI) | Streamable HTTP (`/mcp`) + Scoped PAT (`dst_pat_...`) or OAuth 2.1 DCR | **Ready (HTTP + PAT Verified)** | Configure `Authorization: Bearer dst_pat_...` minted via `npm run pat:create` or the Web UI **MCP Tokens & Setup** dialog. |
| Claude Desktop / Web | Remote HTTPS MCP (`/mcp`) + OAuth 2.1 DCR + PKCE (`S256`) | **Verified (Live)** | Added as a Claude custom connector against a self-hosted server over public HTTPS in December 2026: sign-in, consent, and `get_schema` / `list_pages` calls from Claude conversations, re-checked on 2026-12-17. `chatbot-sign-in.test.ts` keeps replaying Claude's documented steps (401 discovery, DCR with `https://claude.ai/api/mcp/auth_callback`, consent, form-encoded token request with `resource`, refresh rotation, `invalid_grant` on reuse). Through `mcp.distral.app`, see [connectors/README.md](./connectors/README.md). |
| Claude iOS / Mobile | Remote HTTPS MCP (`/mcp`) + OAuth 2.1 DCR + PKCE (`S256`) | **Not Yet Validated** | Requires live verification over public HTTPS tunnel with upstream OIDC or local auth. |
| ChatGPT Connectors | Remote HTTPS MCP (`/mcp`) + OAuth 2.1 DCR or CIMD + PKCE (`S256`) | **Flow simulated; live test pending** | Simulated with both DCR and a metadata document (`https://chatgpt.com/oauth/client.json`), the stable redirect `https://chatgpt.com/connector_platform_oauth_redirect` (Distral returns `iss` per RFC 9207, which ChatGPT requires for that redirect), and extra OIDC scopes in the request. Needs a live run. |
| Claude Code (OAuth) | Streamable HTTP + OAuth 2.1 with Client ID Metadata Document | **Flow simulated** | Simulated with Claude Code's metadata client ID and a loopback redirect on a random port. PATs remain the simplest setup for coding agents. |
| Gemini Custom Apps | Remote HTTPS MCP (`/mcp`) + OAuth 2.1 DCR + PKCE (`S256`) | **Not Yet Validated** | Needs a live test. |
| Gemini Enterprise | Custom MCP Server data store + OAuth 2.0 with an admin-created confidential client (PKCE on) | **Flow tested; live test pending** | `admin-oauth-clients.test.ts` runs the flow with the Gemini redirect and HTTP Basic client auth. Setup: [connectors/gemini-enterprise.md](./connectors/gemini-enterprise.md). |

## Client Configuration Examples

The web app's **MCP & API Keys** dialog has a **Connect a client** panel that fills in your server's URL (and a new token, if you just created one) for each client below, with copy buttons and a one-click **Add to Cursor** link.

### Claude Code

```bash
claude mcp add --transport http distral https://docs.example.com/mcp
```

Or install the official plugin, which also adds Distral skills: `/plugin marketplace add Distral-Docs/distral-plugin`, then `/plugin install distral-docs@distral`. Add `--header "Authorization: Bearer dst_pat_..."` to the `claude mcp add` command to use a PAT instead of OAuth.

### Cursor

One-click link: `cursor://anysphere.cursor-deeplink/mcp/install?name=distral&config=<base64 of {"url":"https://docs.example.com/mcp"}>`. Or add to `.cursor/mcp.json`:

```json
{
  "mcpServers": {
    "distral": { "url": "https://docs.example.com/mcp" }
  }
}
```

### VS Code

```bash
code --add-mcp '{"name":"distral","type":"http","url":"https://docs.example.com/mcp"}'
```

Or run **MCP: Add Server**, choose **HTTP**, and paste the URL. For a PAT, add `"headers":{"Authorization":"Bearer dst_pat_..."}` to the JSON.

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
3. `POST /oauth/register` (Dynamic Client Registration), or an HTTPS `client_id` pointing at a Client ID Metadata Document
4. `GET /oauth/authorize` (PKCE `S256` + `resource=https://docs.example.com/mcp`), then the consent page
5. `POST /oauth/token`

The authorization server metadata advertises `client_id_metadata_document_supported: true` and `authorization_response_iss_parameter_supported: true`. See [Deployment & OIDC](./deployment-and-oidc.md#sign-in-protections) for redirect rules and rate limits.

### Local / Self-Hosted Models (Ollama)

When connecting a local model served by Ollama as an MCP client against Distral's 19-tool surface, raise Ollama's context window from its default `4096` tokens. The default window silently truncates the leading system prompt and MCP tool schemas on longer transcripts, causing the model to answer in plain text without calling tools. Set `OLLAMA_CONTEXT_LENGTH=16384` (minimum) or `OLLAMA_CONTEXT_LENGTH=32768` (recommended) in the Ollama server environment (for example `OLLAMA_CONTEXT_LENGTH=32768 ollama serve` or in your Ollama systemd/Docker environment).
