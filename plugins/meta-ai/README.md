# Distral Docs for Meta AI (Llama Agents)

Connect **Meta AI** (via the Muse Connector Platform or custom Llama-based MCP agent runners) to your [Distral Docs](https://distral.app) knowledge base over Streamable HTTP MCP.

## Setup

Register Distral's public HTTPS Streamable HTTP endpoint:

- **URL:** `https://mcp.distral.app/mcp` (or your self-hosted `/mcp` / Distral Cloud workspace URL)
- **Authentication:** OAuth 2.1 (PKCE `S256`, DCR / CIMD) or a scoped Bearer Personal Access Token (`Authorization: Bearer dst_pat_...`).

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
