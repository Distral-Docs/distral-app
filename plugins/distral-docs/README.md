# Distral Docs plugin for Claude Code

Connects Claude Code to a [Distral Docs](https://github.com/Distral-Docs/distral-app) server, hosted or self-hosted, and adds two skills:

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

When Claude Code asks for **Distral MCP URL**, enter your server's MCP endpoint, such as `https://docs.example.com/mcp`. For a local server that's `http://127.0.0.1:3333/mcp`. The first time Claude Code connects it opens your browser to sign in with OAuth; run `/mcp` if you need to sign in again.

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

## Privacy

The plugin talks only to the Distral server whose URL you enter. Claude sends that server the tool calls it makes (search queries, page reads and the pages it writes), never the rest of your session. For the hosted service, see the [privacy policy](https://github.com/Distral-Docs/distral-app/blob/main/docs/connectors/privacy-policy.md). For a self-hosted server, its operator's policy applies.
