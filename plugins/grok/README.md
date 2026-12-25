# Distral Docs for Grok (xAI)

Connect **Grok** (Grok web/app custom connectors, **Grok Build** CLI, and the xAI Responses API) to your [Distral Docs](https://distral.app) knowledge base over Streamable HTTP MCP.

## 1. Grok Web / App (Custom Remote MCP Connector)

1. Open Grok's custom connector / MCP settings and add a remote **Streamable HTTP** MCP server.
2. Enter:
   - **Name:** `Distral Docs`
   - **URL:** `https://mcp.distral.app/mcp` (or your public HTTPS self-hosted `/mcp` / Distral Cloud workspace URL `https://cloud.distral.app/w/<workspace>/mcp`)
   - Append `?tools=coding` or `?tools=voice` on direct `/mcp` URLs to keep tool-schema context compact.
3. Authenticate with OAuth 2.1 (PKCE `S256`) on your Distral server, or pass `Authorization: Bearer dst_pat_...` when configuring static headers.

## 2. Grok Build CLI Plugin

This directory is an Agent Plugin 1.0 package containing [`plugin.json`](./plugin.json), [`mcp.json`](./mcp.json), `assets/logo.png`, and reusable [`skills/`](./skills/) (`recall-context` and `document-implementation`).

Validate locally and load it in Grok Build:

```bash
grok plugin validate ./plugins/grok
```

Copy or reference `plugins/grok` from your `.grok/plugins/` (project) or `~/.grok/plugins/` (global) directory.

## 3. xAI Responses API (Remote MCP tool)

Pass Distral as a remote MCP tool in your API request:

```json
{
  "type": "mcp",
  "server_label": "distral",
  "server_url": "https://docs.example.com/mcp?tools=coding",
  "headers": {
    "Authorization": "Bearer dst_pat_REPLACE_WITH_TOKEN"
  }
}
```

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
