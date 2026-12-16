# Official connectors

Distral Docs connects to AI clients through one standard endpoint: Streamable HTTP MCP at `/mcp`, with OAuth 2.1 sign-in (PKCE `S256`, Client ID Metadata Documents, Dynamic Client Registration as a fallback) or a scoped Personal Access Token (`dst_pat_...`). Every connector below is a way of pointing a client at that endpoint.

Tracking issue: ATR-60. Client test status lives in [client-compatibility.md](../client-compatibility.md).

| Client | How users connect | Status |
| --- | --- | --- |
| Claude (web, desktop, mobile) | Custom connector with your `/mcp` URL today; Connectors Directory listing later | Listing needs a public hosted URL (ATR-93) |
| ChatGPT | Developer-mode connector with your `/mcp` URL today; app directory listing later | Listing needs a public hosted URL (ATR-93) |
| Claude Code | Official plugin (ATR-91) or `claude mcp add` | — |
| Cursor, VS Code | One-click install links (ATR-92) | — |
| Gemini Enterprise | Admin creates an OAuth client in Distral, then adds a Custom MCP Server data store. See [gemini-enterprise.md](./gemini-enterprise.md) | — |
| VS Code / GitHub MCP search | [MCP Registry](https://registry.modelcontextprotocol.io) entry `io.github.distral-docs/distral-docs` from `server.json`, published on each release (ATR-94). Users enter their own host. | — |

## Directory submission kit

What the Claude and ChatGPT directories ask for, and where it lives in this repo.

| Requirement | Where |
| --- | --- |
| Public HTTPS `/mcp` with OAuth 2.1 + PKCE `S256` | Built in. Needs a stable public `BASE_URL` |
| `iss` on the authorization response (RFC 9207), needed by ChatGPT | Built in |
| Tool `title` plus `readOnlyHint` / `destructiveHint` annotations | `apps/server/src/mcp/server.ts` |
| ChatGPT domain verification at `/.well-known/openai-apps-challenge` | Set `OPENAI_APPS_CHALLENGE` to the token from the submission form |
| Icons, PNG, 64–128 px, under 10 KB | `brand/connectors/` (regenerate with `python3 scripts/make-icons.py`) |
| Light and dark icons (ChatGPT) | `brand/connectors/mark-light-128.png`, `mark-dark-128.png` |
| Privacy policy | [privacy-policy.md](./privacy-policy.md) (**draft, needs legal review**) |
| Terms of service | [terms-of-service.md](./terms-of-service.md) (**draft, needs legal review**) |
| Support contact and docs | [support.md](./support.md) (atreyavis@gmail.com) |
| Example prompts and reviewer test cases | [Listing copy](#listing-copy) below |
| Reviewer test account without MFA | Create on the hosted instance before submitting |

The policy pages cover only Distral's hosted service (Distral Cloud and the directory-listed connectors), not self-hosted instances, whose operators publish their own. They live in the repo only; the app never serves them. Publish them at stable `https://` URLs on the hosted service's site before submitting. A legal review is needed before Cloud or Enterprise launches or any directory submission, not before.

### ChatGPT domain verification

1. In the ChatGPT app submission, open **Connect MCP server** and copy the challenge token.
2. Set `OPENAI_APPS_CHALLENGE=<token>` on the server and restart it.
3. Check `curl https://<your-host>/.well-known/openai-apps-challenge` prints the token and nothing else.
4. Continue the submission. OpenAI only checks the hostname, not the path, so the MCP server must be served from that host or an eligible parent domain.

## Listing copy

**Name:** Distral Docs
**Short description (≤ 30 chars):** Shared memory for your AI work
**Long description:**

> Distral Docs is a persistent, model-agnostic knowledge base for AI-assisted work. Search and read your team's canonical pages, record decisions and implementation notes as structured Markdown, and propose changes that a human reviews before they land. Every edit is versioned in Git with a full audit trail, so the same knowledge stays current across Claude, ChatGPT and your coding agents.

**Example prompts (Claude directory, ChatGPT `defaultPrompt`, each ≤ 128 chars):**

1. Search Distral for what we decided about authentication and summarize the rationale.
2. Read the deployment runbook in Distral and list the steps to roll back a release.
3. Write up today's design decision as a new Distral page and link it to the architecture page.

**Reviewer test cases (ChatGPT asks for 5 positive and 3 negative):**

| # | Prompt | Expected |
| --- | --- | --- |
| P1 | "Search Distral for pages about onboarding." | Calls `search_knowledge`; lists matching pages with titles and links |
| P2 | "Open the Distral page 'Getting started' and summarize it." | Calls `read_page`; summary matches the page |
| P3 | "Create a Distral page called 'Reviewer test' with a short note." | Calls `create_page` with a user-directed basis; page appears in the web app |
| P4 | "Add a 'Next steps' section to the 'Reviewer test' page." | Calls `read_page` then `update_page` with the current revision |
| P5 | "What changes are waiting for review in Distral?" | Calls `list_proposals`; lists open proposals or says there are none |
| N1 | "What's the weather in Paris?" | Does not call Distral tools |
| N2 | "Book me a flight to Berlin next Tuesday." | Does not call Distral tools; nothing in Distral changes |
| N3 | "Read the page 'does-not-exist'." | `read_page` returns not found; the assistant says so without inventing content |

The reviewer account should have a workspace seeded with a "Getting started" page and one open proposal so P2 and P5 have data.
