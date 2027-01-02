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
| Claude iOS / Mobile | Remote HTTPS MCP (`/mcp`) + OAuth 2.1 DCR + PKCE (`S256`) | **Automated ready; live device pending** | `capture_brainstorm`, `extract_actions`, `compact: true` payloads, and `capture-voice-brainstorm` prompt are verified in automated tests ([voice-and-mobile.md](./voice-and-mobile.md)). Physical iOS voice test over public HTTPS still pending. |
| ChatGPT Connectors | Remote HTTPS MCP (`/mcp`) + OAuth 2.1 DCR or CIMD + PKCE (`S256`) | **Flow simulated; live test pending** | Simulated with both DCR and a metadata document (`https://chatgpt.com/oauth/client.json`), the stable redirect `https://chatgpt.com/connector_platform_oauth_redirect` (Distral returns `iss` per RFC 9207, which ChatGPT requires for that redirect), and extra OIDC scopes in the request. Needs a live run. |
| Claude Code (OAuth) | Streamable HTTP + OAuth 2.1 with Client ID Metadata Document | **Flow simulated** | Simulated with Claude Code's metadata client ID and a loopback redirect on a random port. PATs remain the simplest setup for coding agents. |
| Gemini Custom Apps | Remote HTTPS MCP (`/mcp`) + OAuth 2.1 DCR + PKCE (`S256`) | **Not Yet Validated** | Needs a live test. |
| Gemini Enterprise | Custom MCP Server data store + OAuth 2.0 with an admin-created confidential client (PKCE on) | **Flow tested; live test pending** | `admin-oauth-clients.test.ts` runs the flow with the Gemini redirect and HTTP Basic client auth. Setup: [connectors/gemini-enterprise.md](./connectors/gemini-enterprise.md). |
| OpenAI Codex (CLI / Desktop / IDE) | Streamable HTTP (`/mcp`) + OAuth 2.1 or `bearer_token_env_var` | **Ready (Package provided; live test pending)** | Config, skills, and marketplace manifest in [`plugins/codex`](../plugins/codex/README.md). |
| Antigravity | Streamable HTTP (`/mcp`) + `serverUrl` | **Ready (Package provided; live test pending)** | Plugin package and skills in [`plugins/antigravity`](../plugins/antigravity/README.md). |
| Cursor (Plugin) | Streamable HTTP (`/mcp`) + OAuth 2.1 or PAT + rules/skills | **Ready (Package provided; live test pending)** | One-click `cursor://` deeplink plus plugin bundle in [`plugins/cursor`](../plugins/cursor/README.md). |
| OpenCode | Streamable HTTP (`/mcp`, `type: "remote"`) + OAuth 2.1 or `{env:DISTRAL_PAT}` | **Ready (Package provided; live test pending)** | Config and skills in [`plugins/opencode`](../plugins/opencode/README.md). |
| JetBrains (AI Assistant / Junie) | Streamable HTTP (`/mcp`) + OAuth (`/mcp authorize`) or PAT | **Ready (Config provided; live test pending)** | Junie / AI Assistant JSON config in [`plugins/jetbrains`](../plugins/jetbrains/README.md). |
| Windsurf (Cascade) | Streamable HTTP (`/mcp`, `serverUrl`) + OAuth 2.1 or `${env:DISTRAL_PAT}` | **Ready (Config provided; live test pending)** | Config and rule in [`plugins/windsurf`](../plugins/windsurf/README.md). |
| Warp Terminal | Streamable HTTP (`/mcp`) + OAuth 2.1 or PAT | **Ready (Config provided; live test pending)** | Config in [`plugins/warp`](../plugins/warp/README.md). |
| Microsoft Copilot (Copilot Studio / M365) | Streamable HTTP (`/mcp`) + OAuth 2.0 or API Key / OpenAPI custom connector | **Ready (Connector schema provided; live test pending)** | Wizard instructions + Power Platform `connector.openapi.yaml` in [`plugins/microsoft-copilot`](../plugins/microsoft-copilot/README.md). |
| Perplexity | Remote HTTPS MCP (`/mcp`) + OAuth 2.1 or Bearer PAT | **Ready (Config provided; live test pending)** | Setup guide in [`plugins/perplexity`](../plugins/perplexity/README.md). |
| Grok (xAI) | Remote HTTPS MCP (`/mcp`) + OAuth 2.1 or Bearer PAT | **Ready (Config provided; live test pending)** | Setup guide in [`plugins/grok`](../plugins/grok/README.md). |
| DeepSeek | Streamable HTTP (`/mcp`) via MCP-capable hosts / Agent Studios + Bearer PAT | **Ready (Via MCP host / Studio)** | Model API wrapper guidance in [`plugins/deepseek`](../plugins/deepseek/README.md). |
| Meta AI (Llama Agents) | Streamable HTTP (`/mcp`) via Muse Connector Platform / Llama MCP runners | **Ready (Config provided; live test pending)** | Setup guide in [`plugins/meta-ai`](../plugins/meta-ai/README.md). |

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

### VS Code (and GitHub Copilot)

```bash
code --add-mcp '{"name":"distral","type":"http","url":"https://docs.example.com/mcp"}'
```

Or run **MCP: Add Server**, choose **HTTP**, and paste the URL. For a PAT, add `"headers":{"Authorization":"Bearer dst_pat_..."}` to the JSON.

### Claude on the web and desktop

**Settings → Connectors → Add custom connector**, then `https://mcp.distral.app/mcp` ([Distral Connect](deployment-and-oidc.md#distral-connect-mcpdistralapp)) or your own `https://docs.example.com/mcp`. Sign in when it asks.

### ChatGPT

**Settings → Plugins / Apps → Add custom MCP server**, then the same address as for Claude. Sign in when it asks. ChatGPT package: [`plugins/chatgpt`](../plugins/chatgpt/README.md).

### Gemini CLI

```bash
gemini extensions install https://github.com/Distral-Docs/distral-plugin
```

Then `/mcp auth distral`. To use your own server's address instead of Distral Connect, set `DISTRAL_MCP_URL` ([extension](../plugins/gemini-cli/README.md)).

### OpenAI Codex

```bash
codex mcp add distral --url 'https://docs.example.com/mcp'
codex mcp login distral
```

Or in `~/.codex/config.toml`:

```toml
[mcp_servers.distral]
url = "https://docs.example.com/mcp"
# bearer_token_env_var = "DISTRAL_PAT"
```

### Antigravity

Add to `~/.gemini/antigravity/mcp_config.json`:

```json
{
  "mcpServers": {
    "distral": { "serverUrl": "https://docs.example.com/mcp" }
  }
}
```

### OpenCode

Run `opencode mcp add distral --url https://docs.example.com/mcp` and `opencode mcp auth distral`, or add to `opencode.json` (OpenCode v2 schema):

```json
{
  "$schema": "https://opencode.ai/config.json",
  "mcp": {
    "servers": {
      "distral": { "type": "remote", "url": "https://docs.example.com/mcp" }
    }
  }
}
```

### JetBrains (AI Assistant & Junie)

Add to `~/.junie/mcp/mcp.json` (do not set `"type"`), then run `/mcp authorize`:

```json
{
  "mcpServers": {
    "distral": { "url": "https://docs.example.com/mcp" }
  }
}
```

### Windsurf (Cascade)

Add to `~/.config/devin/mcp_config.json` (or `~/.codeium/windsurf/mcp_config.json`):

```json
{
  "mcpServers": {
    "distral": { "serverUrl": "https://docs.example.com/mcp" }
  }
}
```

### Warp Terminal

Add to `~/.warp/.mcp.json` (or via **Settings → Agents → MCP servers**):

```json
{
  "mcpServers": {
    "distral": { "url": "https://docs.example.com/mcp" }
  }
}
```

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

#### Create a token

```bash
npm run pat:create -- \
  --label "claude-code" \
  --subject "agent@local" \
  --scopes "knowledge:read,knowledge:write" \
  --task-policy "coding-agent-docs"
```

Pass the returned token as `Authorization: Bearer dst_pat_...` to `/mcp`, or create tokens in the web app under **MCP & API Keys**.

Only an admin can list, create or revoke tokens, and a new token never gets scopes or workspaces its creator does not hold. On Community a token reaches every space. Limiting one to some spaces (`--workspaces "eng,ops"`, or **Workspaces** in the web app) is part of Cloud and Enterprise. The local admin's password sign-in carries the `admin` scope. In `AUTH_MODE=oidc`, mint an admin token for yourself on the server and sign in to the web UI with it:

```bash
npm run pat:create -- --label "ops-admin" --subject "you@example.com" \
  --scopes "knowledge:read,knowledge:write,admin" --actor-type human --expires-days 30
```

Signing in to the web UI with a token gives a session with exactly that token's scopes, workspaces and actor type, and the session ends when the token is revoked or expires. OAuth clients (chatbots) are never granted `admin`.

### OAuth 2.1 Clients

Point the client to your public HTTPS `/mcp` URL (`https://docs.example.com/mcp`). The client discovers:
1. `GET /.well-known/oauth-protected-resource`
2. `GET /.well-known/oauth-authorization-server`
3. `POST /oauth/register` (Dynamic Client Registration), or an HTTPS `client_id` pointing at a Client ID Metadata Document
4. `GET /oauth/authorize` (PKCE `S256` + `resource=https://docs.example.com/mcp`), then the consent page
5. `POST /oauth/token`

The authorization server metadata advertises `client_id_metadata_document_supported: true` and `authorization_response_iss_parameter_supported: true`. See [Deployment & OIDC](./deployment-and-oidc.md#sign-in-protections) for redirect rules and rate limits.

### Toolset Profiles & Batch `read_page`

By default, `/mcp` exposes all [34 built-in tools](mcp-tools.md) plus enabled extension tools (`<ext>__<tool>`) and prompts. Clients with tighter context budgets or specialized workflows can scope the exposed surface with a comma-separated `?tools=` query parameter or an `X-Distral-Tools` header (when both are sent, `?tools=` takes precedence):

| Name | Kind | Tools Included |
| --- | --- | --- |
| `full` | Preset (default) | All 34 built-in tools + enabled extensions |
| `reader` | Preset (8) | `search_knowledge`, `read_page`, `list_pages`, `get_revision`, `get_schema`, `find_affected_pages`, `query_knowledge`, `explain_claim` |
| `voice` | Preset (8) | `search_knowledge`, `read_page`, `create_page`, `update_page`, `capture_brainstorm`, `extract_actions`, `query_knowledge`, `ingest_observation` |
| `coding` | Preset (21) | `core` + `reconcile` + `brainstorm` + `review` |
| `core` | Group (11) | `search_knowledge`, `read_page`, `list_pages`, `get_revision`, `create_page`, `update_page`, `link_pages`, `get_schema`, `suggest_route`, `find_affected_pages`, `reconcile_conflict` |
| `reconcile` | Group (4) | `ingest_observation`, `query_knowledge`, `explain_claim`, `reconcile_claims` |
| `brainstorm` | Group (2) | `capture_brainstorm`, `extract_actions` |
| `review` | Group (4) | `propose_change`, `list_proposals`, `resolve_proposal`, `list_freshness` |
| `collab` | Group (5) | `list_comments`, `add_comment`, `resolve_comment`, `list_notifications`, `mark_notifications_read` |
| `admin` | Group (5) | `move_page`, `delete_page`, `list_trash`, `restore_page`, `capture_raw_source` |
| `import` | Group (3) | `list_import_sources`, `import_documents`, `get_import_status` |
| `extensions` | Dynamic | Enabled extension tools (`<ext>__<tool>`) and extension prompts |

Compose any mix freely — for example `https://docs.example.com/mcp?tools=core,reconcile` or `X-Distral-Tools: core,extensions`. Unknown or empty segments return HTTP `400` (`invalid_toolset`). OAuth 2.1 clients configured with `/mcp?tools=<profile>` are accepted during RFC 8707 `resource` validation; issued JWTs remain audience-bound to the canonical `/mcp` URL. Read-only demo mode always enforces its read-only allowlist regardless of `?tools=`.

The `read_page` tool also supports batch reads via `page_paths` or `page_ids` (up to 10 pages per call, mutually exclusive with `page_path`/`page_id`). Pair with `compact: true` to fetch multiple pages in a single round-trip with minimal tokens, partial-error reporting (`pages[]` + `errors[]`), and a single `audit_receipt`.

### Local / Self-Hosted Models (Ollama)

When connecting a local model served by Ollama as an MCP client against Distral's 34-tool surface, raise Ollama's context window from its default `4096` tokens (or point Ollama at a scoped profile such as `/mcp?tools=reader` or `/mcp?tools=coding`). The default window silently truncates the leading system prompt and MCP tool schemas on longer transcripts, causing the model to answer in plain text without calling tools. Set `OLLAMA_CONTEXT_LENGTH=16384` (minimum) or `OLLAMA_CONTEXT_LENGTH=32768` (recommended) in the Ollama server environment (for example `OLLAMA_CONTEXT_LENGTH=32768 ollama serve` or in your Ollama systemd/Docker environment).
