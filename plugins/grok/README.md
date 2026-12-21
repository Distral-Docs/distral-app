# Distral Docs for Grok (xAI)

Connect **Grok** (Grok Build and web/app custom connector settings) to your [Distral Docs](https://distral.app) knowledge base over Streamable HTTP MCP.

## Setup

1. Open your Grok Build / custom connector settings and add a remote **Streamable HTTP** MCP server.
2. Enter:
   - **Name:** `Distral Docs`
   - **URL:** `https://mcp.distral.app/mcp` (or your public HTTPS self-hosted `/mcp` / Distral Cloud workspace URL)
3. Authenticate with OAuth 2.1 on your Distral server, or pass `Authorization: Bearer dst_pat_...` when configuring static headers.

## Config reference

See [`mcp.json`](./mcp.json):

```json
{
  "mcpServers": {
    "distral": {
      "type": "http",
      "url": "https://mcp.distral.app/mcp"
    }
  }
}
```
