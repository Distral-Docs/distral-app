# Distral Docs for Warp

Connect [Warp Terminal](https://www.warp.dev) agents to your [Distral Docs](https://distral.app) knowledge base over Streamable HTTP MCP.

## Setup via Warp UI

1. Open **Settings → Agents → MCP servers**.
2. Click **+ Add** and choose **Streamable HTTP or SSE Server** (or paste JSON).
3. Enter `https://mcp.distral.app/mcp` (or your self-hosted / Distral Cloud `/mcp` URL).

## Setup via `~/.warp/.mcp.json`

Copy [`mcp.json`](./mcp.json) to `~/.warp/.mcp.json`:

```json
{
  "mcpServers": {
    "distral": {
      "url": "https://mcp.distral.app/mcp"
    }
  }
}
```

## Personal Access Token

```json
{
  "mcpServers": {
    "distral": {
      "url": "https://docs.example.com/mcp",
      "headers": {
        "Authorization": "Bearer dst_pat_REPLACE_WITH_TOKEN"
      }
    }
  }
}
```
