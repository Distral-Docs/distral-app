# Distral Docs extension for Gemini CLI

Connects [Gemini CLI](https://github.com/google-gemini/gemini-cli) to your [Distral Docs](https://distral.app) knowledge base over Streamable HTTP MCP with OAuth 2.1, and loads `GEMINI.md` instructions for recalling context and documenting work.

## Install

```bash
gemini extensions install https://github.com/Distral-Docs/distral-plugin
```

Or from a local checkout:

```bash
gemini extensions install ./plugins/gemini-cli
```

## Sign in

In Gemini CLI, authenticate the `distral` MCP server:

```text
/mcp auth distral
```

By default `DISTRAL_MCP_URL` is `https://mcp.distral.app/mcp` ([Distral Connect](../../apps/gateway/README.md)), where you enter your self-hosted Distral server's address and sign in.

To connect directly to a Distral Cloud workspace or a self-hosted server without Distral Connect, set `DISTRAL_MCP_URL` to `https://cloud.distral.app/w/<workspace>/mcp` or `https://<your-host>/mcp`. Append `?tools=coding` (or `?tools=reader` / `?tools=voice`) to trim tool-schema context.
