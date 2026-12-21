# Distral Docs for Perplexity

Connect [Perplexity](https://www.perplexity.ai) to your [Distral Docs](https://distral.app) knowledge base as a custom remote MCP connector.

## Setup

1. Open **Settings → Connectors** (or Custom MCP Connectors on supported plans).
2. Add a remote **Streamable HTTP** MCP server with:
   - **Name:** `Distral Docs`
   - **URL:** `https://mcp.distral.app/mcp` (or your public HTTPS self-hosted `/mcp` / Distral Cloud workspace URL)
3. Complete OAuth 2.1 sign-in on your Distral server, or supply a scoped Bearer token (`Authorization: Bearer dst_pat_...`) if configuring headers.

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
