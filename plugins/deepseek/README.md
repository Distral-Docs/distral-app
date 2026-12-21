# Distral Docs for DeepSeek

DeepSeek models expose OpenAI- and Anthropic-compatible tool-calling APIs rather than a single built-in consumer MCP connector store. Connect DeepSeek models to [Distral Docs](https://distral.app) through any MCP-capable host, coding agent (such as OpenCode, Cursor, VS Code, or Cline), or MCP Agent Studio using Streamable HTTP (`/mcp`) and a scoped Personal Access Token (`dst_pat_...`) or OAuth 2.1.

## Config snippet

See [`mcp.json`](./mcp.json):

```json
{
  "mcpServers": {
    "distral": {
      "type": "http",
      "url": "https://mcp.distral.app/mcp",
      "headers": {
        "Authorization": "Bearer dst_pat_REPLACE_WITH_TOKEN"
      }
    }
  }
}
```

Replace `https://mcp.distral.app/mcp` with `https://docs.example.com/mcp` or `https://cloud.distral.app/w/<workspace>/mcp` for direct connections, and mint a scoped token in your Distral web app under **Connect AI / MCP & API Keys**.
