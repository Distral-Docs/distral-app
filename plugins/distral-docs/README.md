# Distral Docs plugin for Claude

Connects Claude to a [Distral Docs](https://github.com/Distral-Docs/distral-app) server, hosted or self-hosted, and adds two skills:

| Skill | What it does |
| --- | --- |
| `/distral-docs:recall-context` | Searches Distral for decisions, architecture and specs that bear on the task before Claude plans a change. |
| `/distral-docs:document-implementation` | Records what was built: decision, rationale, implementation notes, tests, limitations and follow-ups, on the right page, with revision checks. |

Claude also gets all of the server's MCP tools (`search_knowledge`, `read_page`, `create_page`, `update_page`, `propose_change` and the rest).

## Install

```text
/plugin marketplace add Distral-Docs/distral-app
/plugin install distral-docs@distral
```

When Claude Code asks for **Distral MCP URL**, keep the default, `https://mcp.distral.app/mcp`, to reach your own server through Distral Connect: type its address on the sign-in page. Distral Cloud sign-in will appear on that same page once it opens there; until then, a Distral Cloud workspace enters its own address, `https://cloud.distral.app/w/<workspace>/mcp`. To connect straight to a self-hosted server instead, enter its own MCP endpoint, such as `https://docs.example.com/mcp`, or `http://127.0.0.1:3333/mcp` for a local one. The first time Claude Code connects it opens your browser to sign in with OAuth; run `/mcp` if you need to sign in again.

From a shell you can set the URL at install time:

```bash
claude plugin marketplace add Distral-Docs/distral-app
claude plugin install distral-docs@distral --config mcp_url=https://docs.example.com/mcp
```

To change the URL later, open `/config` and edit the plugin's option.

## Use a Personal Access Token instead

For headless or CI use, skip the plugin's sign-in and add the server with a PAT minted under **MCP Tokens & Setup** in the web app (or `npm run pat:create`):

```bash
claude mcp add --transport http distral https://docs.example.com/mcp \
  --header "Authorization: Bearer dst_pat_REPLACE_WITH_TOKEN"
```

You can still install the plugin for its skills; disable its own `distral` server in `/mcp` so you don't have two.

## Develop

```bash
claude plugin validate ./plugins/distral-docs
claude plugin validate .            # the marketplace at the repo root
claude --plugin-dir ./plugins/distral-docs
```

## What the plugin runs and sends

- **No local code.** The plugin has no hooks, scripts or local servers. It adds two skills and one remote MCP server.
- **One remote server, the one you choose.** The MCP server is the URL in **Distral MCP URL**, and the plugin talks to no other service. The default is `https://mcp.distral.app/mcp`, Distral's hosted Distral Connect service, which relays your requests to the Distral you sign in to; it keeps encrypted sign-in tokens and link metadata, never request or response bodies ([how it works](https://github.com/Distral-Docs/distral-app/blob/main/apps/gateway/README.md)).
- **What reaches that server.** Only the MCP tool calls Claude makes: search queries, the pages it reads, and the pages and proposals it writes. When you ask Claude to document your work, the page it writes summarizes that work, so that summary is stored on your Distral server. Claude does not send the server your session transcript.
- **Sign-in.** OAuth 2.1 with PKCE against your server. Tokens are kept by Claude, not by the plugin.

## Privacy

For the hosted Distral service, see the [privacy policy](https://github.com/Distral-Docs/distral-app/blob/main/docs/connectors/privacy-policy.md). For a self-hosted server, its operator's policy applies.

## License

Apache-2.0, like the rest of [Distral Docs](https://github.com/Distral-Docs/distral-app/blob/main/LICENSE).
