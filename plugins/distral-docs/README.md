# Distral Docs plugin for Claude

Connects Claude to a [Distral Docs](https://distral.app) server, hosted or self-hosted, so it can look up what your team has already decided before it works, and record what it built and why afterwards. It adds two skills:

| Skill | What it does |
| --- | --- |
| recall-context | Searches Distral for decisions, architecture and specs that bear on the task before Claude plans a change. |
| document-implementation | Records what was built: decision, rationale, implementation notes, tests, limitations and follow-ups, on the right page, with revision checks. |

Claude also gets the server's own MCP tools, which can search, read, create, edit, move, link, supersede, delete (move to trash, restorable from Git/trash) and restore pages, as well as list, approve or reject pending change proposals.

## Connecting

Install in one step in Claude Code 2.1.275 or later:

```text
/plugin install distral-docs --marketplace Distral-Docs/distral-plugin
```

The plugin connects to Distral Connect at https://mcp.distral.app/mcp. The first time Claude connects, your browser opens a Distral page: type your Distral server's address there and sign in on your server's own page. Your server's admin can turn Distral Connect off; it is on by default.

Distral Cloud sign-in will appear on that same page once it opens there. To reach a Distral Cloud workspace before then, or to connect straight to your own server, follow the [setup guide](https://github.com/Distral-Docs/distral-plugin#readme). The skills work with either connection.

To reduce tool-schema context, append `?tools=` to a direct `/mcp` URL (for example `?tools=coding`, `?tools=voice`, or `?tools=reader`; see [client-compatibility.md](https://github.com/Distral-Docs/distral-app/blob/main/docs/client-compatibility.md)).

## What the plugin runs and sends

- **No local code.** The plugin runs nothing on your computer. It adds two skills and one remote server.
- **One remote server.** The plugin's server is https://mcp.distral.app/mcp, Distral's hosted Distral Connect service, and it talks to no other service. Distral Connect passes your requests on to the Distral server you sign in to. It keeps encrypted sign-in data and link details, never the content of your requests or of the answers ([how it works](https://github.com/Distral-Docs/distral-app/blob/main/apps/gateway/README.md)).
- **What reaches that server.** Only what Claude asks Distral for: search queries, the pages it reads, and the pages and proposals it writes. When you ask Claude to document your work, the page it writes summarizes that work, so that summary is stored on your Distral server. Claude does not send the server your conversation.
- **Conflict reconciliation and optional LLM assistance.** Conflict reconciliation is deterministic by default. If a workspace administrator turns on the opt-in server-side LLM assistance (`use_llm_assist`, off by default), reconciliation requests go to the model provider that administrator configured (Ollama, an OpenAI-compatible service, Anthropic or Gemini).
- **Sign-in.** OAuth 2.1 with PKCE, on your own Distral server's page. Claude keeps the sign-in, not the plugin.

## Privacy

For the hosted Distral service, see the [privacy policy](https://distral.app/privacy). For a self-hosted server, its operator's policy applies.

## License

Apache-2.0, like the rest of [Distral Docs](https://github.com/Distral-Docs/distral-app/blob/main/LICENSE).
