# Distral Docs extension for Gemini CLI

Connects [Gemini CLI](https://github.com/google-gemini/gemini-cli) to your [Distral Docs](https://distral.app) knowledge base over Streamable HTTP MCP with OAuth 2.1, loads `GEMINI.md` instructions, and provides custom `/distral:*` slash commands and reusable `skills/`.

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

By default `DISTRAL_MCP_URL` is `https://mcp.distral.app/mcp` ([Distral Connect](../../apps/gateway/README.md)), where you sign in on your Distral server (or choose **Continue with Distral Cloud**).

To connect directly to a Distral Cloud workspace or a self-hosted server without Distral Connect, set `DISTRAL_MCP_URL` to `https://cloud.distral.app/w/<workspace>/mcp` or `https://<your-host>/mcp`. Append `?tools=coding` (or `?tools=reader` / `?tools=voice`) to trim tool-schema context.

## Slash commands & skills

| Command | Description |
| --- | --- |
| `/distral:recall <topic>` | Search Distral, batch-read active decisions/specs, inspect `query_knowledge` / `explain_claim`, and summarize constraints without writing. |
| `/distral:document <summary>` | Update or create a structured Distral page safely with `get_schema`, `authorization_basis`, `expected_revision`, and lock preservation. |
| `/distral:brainstorm <notes>` | Call `capture_brainstorm` with concrete decisions, rejected alternatives, numbers, open questions, and `follow_up_tickets`. |
| `/distral:conflicts [entity]` | Call `reconcile_claims` (`list_conflicts`) and `explain_claim` to inspect open disputes and 5D evidence lineages. |

Bundled Agent Skills under [`skills/`](./skills/) (`recall-context`, `document-implementation`) are discovered dynamically by Gemini CLI when relevant.

## Gemini Enterprise

For organization-wide **Gemini Enterprise** deployments (Custom MCP Server data store with an admin-issued OAuth 2.0 confidential client and PKCE `S256`), follow [docs/connectors/gemini-enterprise.md](../../docs/connectors/gemini-enterprise.md).
