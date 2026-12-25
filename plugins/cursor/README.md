# Distral Docs for Cursor

Connect [Cursor](https://cursor.com) to your [Distral Docs](https://distral.app) knowledge base with MCP, rules, and reusable skills.

## One-click install

**Distral Connect (`https://mcp.distral.app/mcp`):**

```text
cursor://anysphere.cursor-deeplink/mcp/install?name=distral&config=eyJ1cmwiOiJodHRwczovL21jcC5kaXN0cmFsLmFwcC9tY3AifQ==
```

For a self-hosted server or Distral Cloud workspace, replace `<base64>` with the base64-encoded JSON `{"url":"https://docs.example.com/mcp"}` (or use the **Add to Cursor** button in your Distral web app under **Connect AI / MCP & API Keys**):

```text
cursor://anysphere.cursor-deeplink/mcp/install?name=distral&config=<base64>
```

## Manual `.cursor/mcp.json`

Copy [`mcp.json`](./mcp.json) to `.cursor/mcp.json` (project) or `~/.cursor/mcp.json` (global):

```json
{
  "mcpServers": {
    "distral": {
      "url": "https://mcp.distral.app/mcp"
    }
  }
}
```

Cursor completes OAuth 2.1 automatically on first connect. For headless or token-based access, add `"headers": { "Authorization": "Bearer dst_pat_REPLACE_WITH_TOKEN" }`. Append `?tools=coding` (or `?tools=reader` / `?tools=voice`) to the `/mcp` URL to scope the exposed toolset profile.

## Rules & skills

- [`rules/distral-docs.mdc`](./rules/distral-docs.mdc) — optional Cursor rule reminding the agent to check and update Distral Docs.
- [`skills/`](./skills/) — `recall-context` and `document-implementation` skills.
- Indexed by [`.cursor-plugin/marketplace.json`](../../.cursor-plugin/marketplace.json).
