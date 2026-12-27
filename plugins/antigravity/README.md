# Distral Docs plugin for Google Antigravity

Connects Antigravity to your [Distral Docs](https://distral.app) knowledge base over MCP so your agent can look up team decisions, specs, and architecture before planning, and write back concise, revision-safe Markdown documentation after a change.

## What is included

- **MCP server (`distral`):** Connects to `https://mcp.distral.app/mcp` ([Distral Connect](https://github.com/Distral-Docs/distral-app/blob/main/apps/gateway/README.md)) over Streamable HTTP with OAuth 2.1.
- **`rules/AGENTS.md`:** Always-on rule that recalls Distral context before non-trivial work and keeps matching Distral Docs pages in sync after code or repo-doc changes (direct update via `coding-agent-docs` or `user_directed` when docs are in scope, `propose_change` otherwise).
- **`hooks.json` (`Stop` hook):** Deterministic post-turn hook (`hooks/distral-sync-hook.mjs`) that stays silent on read-only turns or turns that already updated Distral, and nudges the agent once when code/doc/infra edits or commits haven't been synced (set `DISTRAL_URL` + `DISTRAL_TOKEN` to pre-filter via `/api/sync/affected`, or `DISTRAL_AUTO_SYNC=off` to disable).
- **`recall-context` skill:** Searches Distral for existing decisions, architecture, specs, and runbooks before starting non-trivial work.
- **`document-implementation` skill:** Writes structured, revision-checked Markdown updates or change proposals back to Distral when docs are in scope or when you ask to record your work.

## Connecting to your server

1. Enable the plugin in Antigravity.
2. When prompted to sign in to `distral`, choose **Continue with Distral Cloud** if offered or enter your self-hosted server's address, then complete sign-in in your browser.
3. To connect directly without Distral Connect, point the `distral` MCP server to `https://cloud.distral.app/w/<workspace>/mcp` or `https://<your-host>/mcp`. Append `?tools=coding` (or `?tools=reader` / `?tools=voice`) to trim tool-schema context.

## Local validation

```bash
agy plugin validate plugins/antigravity --strict
```
