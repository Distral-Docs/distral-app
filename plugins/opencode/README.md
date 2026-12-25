# Distral Docs for OpenCode

Connect [OpenCode](https://opencode.ai) to your [Distral Docs](https://distral.app) knowledge base over Streamable HTTP MCP.

## Quick setup (CLI)

```bash
opencode mcp add distral --url https://mcp.distral.app/mcp
opencode mcp auth distral
```

Pass `--global` to write to `~/.config/opencode/opencode.json`, or `--header "Authorization=Bearer $DISTRAL_PAT"` to authenticate with a Personal Access Token instead of OAuth.

For a self-hosted server or Distral Cloud workspace, replace the URL with `https://docs.example.com/mcp` or `https://cloud.distral.app/w/<workspace>/mcp`. Append `?tools=coding` (or `?tools=reader` / `?tools=voice`) to trim tool-schema context.

## Manual `opencode.json` (OpenCode v2)

Copy [`opencode.json`](./opencode.json) into your project (`./opencode.json` or `./.opencode/opencode.json`) or global config (`~/.config/opencode/opencode.json`):

```json
{
  "$schema": "https://opencode.ai/config.json",
  "mcp": {
    "servers": {
      "distral": {
        "type": "remote",
        "url": "https://mcp.distral.app/mcp"
      }
    }
  }
}
```

## Personal Access Token (skip OAuth)

```json
{
  "$schema": "https://opencode.ai/config.json",
  "mcp": {
    "servers": {
      "distral": {
        "type": "remote",
        "url": "https://docs.example.com/mcp",
        "oauth": false,
        "headers": {
          "Authorization": "Bearer {env:DISTRAL_PAT}"
        }
      }
    }
  }
}
```

*(Legacy OpenCode v1 compatibility: older v1 builds place `"distral"` directly under `"mcp"` with `"enabled": true` instead of under `"mcp": { "servers": { ... } }`.)*

Use `opencode mcp list` to verify configured servers and `opencode mcp logout distral` to clear stored OAuth credentials.

## Skills

Copy the bundled skills into `.opencode/skills/` (project) or `~/.config/opencode/skills/` (global):

```bash
# Project-local
mkdir -p .opencode/skills && cp -r plugins/opencode/skills/* .opencode/skills/

# Global
mkdir -p ~/.config/opencode/skills && cp -r plugins/opencode/skills/* ~/.config/opencode/skills/
```

Includes [`skills/recall-context`](./skills/recall-context/SKILL.md) and [`skills/document-implementation`](./skills/document-implementation/SKILL.md).
