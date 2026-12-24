# Distral Docs for OpenCode

Connect [OpenCode](https://opencode.ai) to your [Distral Docs](https://distral.app) knowledge base over Streamable HTTP MCP.

## Quick setup (CLI)

```bash
opencode mcp add distral --url https://mcp.distral.app/mcp
opencode mcp auth distral
```

For a self-hosted server or Distral Cloud workspace, replace the URL with `https://docs.example.com/mcp` or `https://cloud.distral.app/w/<workspace>/mcp`. Append `?tools=coding` (or `?tools=reader` / `?tools=voice`) to trim tool-schema context.

## Manual `opencode.json`

Copy [`opencode.json`](./opencode.json) into your project or global config:

```json
{
  "$schema": "https://opencode.ai/config.json",
  "mcp": {
    "distral": {
      "type": "remote",
      "url": "https://mcp.distral.app/mcp",
      "enabled": true
    }
  }
}
```

*(Note: on OpenCode v2, nest the server entry under `"mcp": { "servers": { "distral": { ... } } }`.)*

## Personal Access Token (skip OAuth)

```json
{
  "$schema": "https://opencode.ai/config.json",
  "mcp": {
    "distral": {
      "type": "remote",
      "url": "https://docs.example.com/mcp",
      "enabled": true,
      "oauth": false,
      "headers": {
        "Authorization": "Bearer {env:DISTRAL_PAT}"
      }
    }
  }
}
```

Use `opencode mcp debug distral` to inspect connection/token status and `opencode mcp logout distral` to clear stored OAuth tokens.

## Skills

This package also includes [`skills/recall-context`](./skills/recall-context/SKILL.md) and [`skills/document-implementation`](./skills/document-implementation/SKILL.md).
