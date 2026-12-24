# Distral Docs plugin for Google Antigravity

Connects Antigravity to your [Distral Docs](https://distral.app) knowledge base over MCP so your agent can look up team decisions, specs, and architecture before planning, and write back concise, revision-safe Markdown documentation after a change.

## What is included

- **MCP server (`distral`):** Connects to `https://mcp.distral.app/mcp` ([Distral Connect](../../apps/gateway/README.md)) over Streamable HTTP with OAuth 2.1.
- **`recall-context` skill:** Searches Distral for existing decisions, architecture, specs, and runbooks before starting non-trivial work.
- **`document-implementation` skill:** Writes structured, revision-checked Markdown updates or change proposals back to Distral when you ask to record your work.

## Connecting to your server

1. Enable the plugin in Antigravity.
2. When prompted to sign in to `distral`, complete the OAuth flow in your browser via Distral Connect (`https://mcp.distral.app/mcp`) and enter your Distral server address.
3. For a Distral Cloud workspace (before Cloud sign-in is enabled on `mcp.distral.app`), or to connect directly to a self-hosted server without Distral Connect, point the `distral` MCP server to `https://cloud.distral.app/w/<workspace>/mcp` or `https://<your-host>/mcp`. Append `?tools=coding` (or `?tools=reader` / `?tools=voice`) to trim tool-schema context.

## Local validation

```bash
agy plugin validate plugins/antigravity --strict
```
