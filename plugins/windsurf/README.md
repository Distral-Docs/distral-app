# Distral Docs for Windsurf

Connect [Windsurf](https://windsurf.com) (Cascade) to your [Distral Docs](https://distral.app) knowledge base over Streamable HTTP MCP.

## Setup

Open the Cascade panel → **MCP servers** → **Configure** (or edit `~/.config/devin/mcp_config.json` / `~/.codeium/windsurf/mcp_config.json`; on Windows `%APPDATA%\devin\mcp_config.json` or `%USERPROFILE%\.codeium\windsurf\mcp_config.json`) and add [`mcp_config.json`](./mcp_config.json):

```json
{
  "mcpServers": {
    "distral": {
      "serverUrl": "https://mcp.distral.app/mcp"
    }
  }
}
```

Click **Refresh** in the Cascade MCP panel. Windsurf prompts for OAuth 2.1 sign-in automatically on first connect.

For a self-hosted server or Distral Cloud workspace, replace `serverUrl` with `https://docs.example.com/mcp` or `https://cloud.distral.app/w/<workspace>/mcp`. Append `?tools=coding` (or `?tools=reader` / `?tools=voice`) to trim tool-schema context.

## Personal Access Token

```json
{
  "mcpServers": {
    "distral": {
      "serverUrl": "https://docs.example.com/mcp",
      "headers": {
        "Authorization": "Bearer ${env:DISTRAL_PAT}"
      }
    }
  }
}
```

## Cascade rule

An optional rule is included in [`rules/distral-docs.md`](./rules/distral-docs.md).
