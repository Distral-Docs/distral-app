# Distral Docs for OpenAI Codex

Connect [OpenAI Codex](https://openai.com/codex/) (CLI, IDE extension, and desktop app) to your [Distral Docs](https://distral.app) knowledge base over Streamable HTTP MCP.

## Quick setup (CLI)

```bash
codex mcp add distral --url 'https://mcp.distral.app/mcp'
codex mcp login distral
```

For a self-hosted server or Distral Cloud workspace, replace the URL with `https://docs.example.com/mcp` or `https://cloud.distral.app/w/<workspace>/mcp`. Append `?tools=coding` (or `?tools=reader` / `?tools=voice`) to trim tool-schema context.

Check active servers with `codex mcp list` (or `/mcp` inside a session).

## Manual `~/.codex/config.toml`

Add the block from [`config.toml.example`](./config.toml.example) to `~/.codex/config.toml` (or `.codex/config.toml` in a repository):

```toml
[mcp_servers.distral]
url = "https://mcp.distral.app/mcp"
# Optional: use a scoped Personal Access Token instead of OAuth
# bearer_token_env_var = "DISTRAL_PAT"
```

When using a Personal Access Token, export it in your shell:

```bash
export DISTRAL_PAT='dst_pat_REPLACE_WITH_TOKEN'
```

## Plugin & skills

This folder bundles the Distral Docs MCP config alongside `recall-context` and `document-implementation` skills in [`skills/`](./skills/) and is indexed by [`.agents/plugins/marketplace.json`](../../.agents/plugins/marketplace.json).
