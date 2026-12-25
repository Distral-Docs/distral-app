# Official connectors

Distral Docs connects to AI clients through one standard endpoint: Streamable HTTP MCP at `/mcp`, with OAuth 2.1 sign-in (PKCE `S256`, Client ID Metadata Documents, Dynamic Client Registration as a fallback) or a scoped Personal Access Token (`dst_pat_...`). Every connector below is a way of pointing a client at that endpoint.

Tracking issue: ATR-60. Client test status lives in [client-compatibility.md](../client-compatibility.md).

| Client | How users connect | Status |
| --- | --- | --- |
| Claude (web, desktop, mobile) | Connectors Directory listing for `https://mcp.distral.app/mcp`, or a custom connector with your own `/mcp` URL | Ready to submit once the reviewer workspace on Distral Cloud is set up (ATR-93). Custom connector verified live. |
| ChatGPT | App directory listing for `https://mcp.distral.app/mcp` (package in [plugins/chatgpt](../../plugins/chatgpt/)), or a developer-mode connector with your own `/mcp` URL | Needs the demo video, the reviewer workspace on Distral Cloud and a live ChatGPT sign-in run first (ATR-93) |
| Claude Code | Official plugin in Claude's plugin directory, from [Distral-Docs/distral-plugin](https://github.com/Distral-Docs/distral-plugin) | Published (`0.21.1`; `.claude-plugin/icon.png` bundled) |
| OpenAI Codex | Plugin package & skills in [plugins/codex](../../plugins/codex/) + [`.agents/plugins/marketplace.json`](../../.agents/plugins/marketplace.json) (`codex mcp add distral --url ...`) | Ready (live test pending; video pending for ChatGPT/OpenAI directory) |
| Gemini CLI | Extension at the root of [Distral-Docs/distral-plugin](https://github.com/Distral-Docs/distral-plugin) with `GEMINI.md`, `/distral:*` commands & `skills/` (`gemini extensions install https://github.com/Distral-Docs/distral-plugin`) | Published (`0.21.1`; commands + skills complete) |
| Antigravity | Plugin package & skills in [plugins/antigravity](../../plugins/antigravity/) | Ready (live test pending) |
| Cursor | Plugin package, logo, rules & skills in [plugins/cursor](../../plugins/cursor/) + [`.cursor-plugin/marketplace.json`](../../.cursor-plugin/marketplace.json) + one-click `cursor://` link | Ready (`0.21.1`; ready to submit to Cursor Marketplace) |
| OpenCode | OpenCode v2 config (`mcp.servers.distral`) & skills in [plugins/opencode](../../plugins/opencode/) | Ready (v2 schema verified against `opencode v2.6.7`) |
| JetBrains (AI Assistant / Junie) | MCP config in [plugins/jetbrains](../../plugins/jetbrains/) | Ready (live test pending) |
| Windsurf (Cascade) | MCP config & rule in [plugins/windsurf](../../plugins/windsurf/) | Ready (live test pending) |
| Warp Terminal | MCP config in [plugins/warp](../../plugins/warp/) | Ready (live test pending) |
| VS Code / GitHub MCP search | One-click `code --add-mcp` and [MCP Registry](https://registry.modelcontextprotocol.io) entry `io.github.Distral-Docs/distral-docs` from `server.json` | Published (`0.21.1` active, checked 2026-12-25) |
| Gemini Enterprise | Admin creates an OAuth client in Distral, then adds a Custom MCP Server data store. See [gemini-enterprise.md](./gemini-enterprise.md) | Flow tested; live test pending |
| Microsoft Copilot (Studio / M365 / GitHub) | Streamable HTTP wizard + Power Platform OpenAPI schema in [plugins/microsoft-copilot](../../plugins/microsoft-copilot/) | Ready (live test pending) |
| Perplexity | Custom remote Streamable HTTP MCP connector guide in [plugins/perplexity](../../plugins/perplexity/) | Ready (live test pending) |
| Grok (xAI) | Custom remote MCP connector, Grok Build `plugin.json` package & skills, and xAI Responses API guide in [plugins/grok](../../plugins/grok/) | Ready (`0.21.1`; live test pending) |
| DeepSeek | Streamable HTTP MCP config for DeepSeek-powered MCP hosts / Agent Studios in [plugins/deepseek](../../plugins/deepseek/) | Ready (via MCP host / Studio) |
| Meta AI (Connectors, Muse Code & Llama Stack) | Meta AI Connectors Program guide, Muse Code `plugin.json` + skills, and `llama-stack-toolgroup.json` in [plugins/meta-ai](../../plugins/meta-ai/) | Ready (`0.21.1`; live test pending) |

All official client plugin, extension, and connector packages live in `plugins/` of this repository and are mirrored automatically on each release into the unified public SHA-1 distribution repo [Distral-Docs/distral-plugin](https://github.com/Distral-Docs/distral-plugin) via `.github/workflows/sync-plugin.yml`.

## Directory submission kit

What the Claude and ChatGPT directories ask for, and where it lives in this repo.

| Requirement | Where |
| --- | --- |
| Public HTTPS `/mcp` with OAuth 2.1 + PKCE `S256` | `https://mcp.distral.app/mcp`, the gateway ([apps/gateway](../../apps/gateway/README.md)) |
| `iss` on the authorization response (RFC 9207), needed by ChatGPT | Built in |
| Tool `title` plus explicit `readOnlyHint`, `destructiveHint` and `openWorldHint` on every tool | `apps/server/src/mcp/server.ts`; a test in `oauth-and-mcp.test.ts` keeps them complete |
| ChatGPT domain verification at `/.well-known/openai-apps-challenge` | On `mcp.distral.app`: set the `OPENAI_APPS_CHALLENGE` variable in the `gateway-production` environment and redeploy the gateway. Self-hosted servers: the server's own `OPENAI_APPS_CHALLENGE` |
| Icons, PNG, 64–128 px, under 10 KB | `brand/connectors/` (regenerate with `python3 scripts/make-icons.py`) |
| Light and dark icons (ChatGPT) | `brand/connectors/mark-light-128.png`, `mark-dark-128.png` |
| Privacy policy | https://distral.app/privacy, from [privacy-policy.md](./privacy-policy.md) (**draft, needs legal review**) |
| Terms of service | https://distral.app/terms, from [terms-of-service.md](./terms-of-service.md) (**draft, needs legal review**) |
| Support contact and docs | https://distral.app/support, from [support.md](./support.md) (support@distral.app) |
| Example prompts and reviewer test cases | [Listing copy](#listing-copy) below; the ChatGPT package carries them in `plugins/chatgpt/plugin.json` |
| Reviewer test account without MFA | A seeded `review` workspace on Distral Cloud, [deploy/review-workspace](../../deploy/review-workspace/README.md) (reviewers pick **Continue with Distral Cloud** and sign in with an email and password) |

The policy pages cover only Distral's hosted service (Distral Cloud and the directory-listed connectors), not self-hosted instances, whose operators publish their own. They live in the repo only; the app never serves them. Publish them at stable `https://` URLs on the hosted service's site before submitting. A legal review is needed before Cloud or Enterprise launches or any directory submission, not before.

## Before submitting

Checked against each directory's official pages on 2026-12-17. Submitting, accepting each directory's terms and the policy acknowledgments are done by a person from Distral's own accounts.

| Item | Claude connector | Claude plugin | ChatGPT app | Where it stands |
| --- | --- | --- | --- | --- |
| Reviewer workspace `review` on Distral Cloud, seeded, with a reviewer account | Required | — | Required | Not set up yet; steps in [deploy/review-workspace](../../deploy/review-workspace/README.md) |
| **Continue with Distral Cloud** showing on the `mcp.distral.app` sign-in page | Required | — | Required | Verify `CLOUD_URL=https://cloud.distral.app` in `gateway-production` and check the deployed sign-in page. The gateway doesn't accept `cloud.distral.app` as a self-hosted address. |
| Live sign-in through `mcp.distral.app` to a Cloud workspace | Confirm in the portal's **Test & launch** step | — | Required by the reviewer test cases | Claude custom connector verified against a self-hosted server; repeat through `mcp.distral.app` with the reviewer account. ChatGPT not yet run live |
| Demo video URL | — | — | Required | `demo_recording_url` in `plugins/chatgpt/plugin.json` is still a placeholder |
| ChatGPT domain verification | — | — | Required | Set `OPENAI_APPS_CHALLENGE` in the `gateway-production` environment, then redeploy |
| OpenAI organization verification | — | — | Required to publish under a name | Done by the organization owner in OpenAI's settings |
| Privacy, terms, support pages | Privacy + docs URL | `privacyPolicyUrl` in `plugin.json` | All four URLs | Live at distral.app/privacy, /terms and /support |
| Claude account that can submit | Any paid plan | Any paid plan, GitHub connected with push access to this repo | — | |

### Claude connector portal values

The portal at [claude.ai/directory/manage](https://claude.ai/directory/manage) → **Submit new** → **MCP connector** asks for these. `https://mcp.distral.app/mcp` is one URL for everyone, so leave **Users connect to different URLs** off (listings with per-customer URLs can only be published once Verified).

| Step | Value |
| --- | --- |
| Connection | `https://mcp.distral.app/mcp` |
| Tools | Synced from the server: 33 tools, each with a `title` and read-only or destructive hints |
| Server name (≤ 100) | Distral Docs |
| One-liner (≤ 200) | Shared, versioned memory for your AI work: search your team's pages, save decisions as Markdown, and propose changes for review. |
| Description (≤ 2,000) | The long description under [Listing copy](#listing-copy), plus: "Connect to a Distral Cloud workspace or to your organization's own Distral server. You sign in on your Distral's own page, and Claude only sees what your account can see." |
| Categories (1–5) | Productivity, Knowledge management, Developer tools (pick the closest the portal offers) |
| Documentation URL | https://github.com/Distral-Docs/distral-app/blob/main/docs/client-compatibility.md (or a docs page on distral.app once there is one) |
| Privacy policy URL | https://distral.app/privacy |
| Support contact | support@distral.app, https://distral.app/support |
| Icon | `https://distral.app/icon-512.png` (512×512 PNG, white rounded tile) |
| Slug | `distral-docs` (permanent once published) |
| Use cases / prerequisites | A Distral Cloud workspace, or a Distral server (0.5.0 or later) whose admin allows Distral Connect. Reads and writes. |
| Company | Distral Docs, https://distral.app |
| Authentication | Required. OAuth with dynamic client registration and client metadata documents; no client ID to enter |
| Data handling | Own API (the gateway relays to the Distral the user signs in to). No health data, no sponsored content |
| Test & launch | Reviewer steps from [deploy/review-workspace](../../deploy/review-workspace/README.md); credentials go in the portal only |
| Compliance | Seven acknowledgments, read and ticked by the person submitting |

Submit the Claude plugin too (portal values under [Claude plugin directory](#claude-plugin-directory-claude-code-plugin)) and pair it with the connector listing.

### ChatGPT domain verification

1. In the ChatGPT app submission, open **Connect MCP server** and copy the challenge token.
2. Set `OPENAI_APPS_CHALLENGE=<token>` on the server and restart it.
3. Check `curl https://<your-host>/.well-known/openai-apps-challenge` prints the token and nothing else.
4. Continue the submission. OpenAI only checks the hostname, not the path, so the MCP server must be served from that host or an eligible parent domain.

### ChatGPT app directory

Checked against OpenAI's own docs on December 19, 2026: [Upload and submit your plugin](https://developers.openai.com/plugins/deploy/submission), [Remote MCP server review requirements](https://developers.openai.com/plugins/deploy/app-review), [Plugin guidelines](https://developers.openai.com/apps-sdk/app-submission-guidelines) and [Authentication](https://developers.openai.com/plugins/build/auth). The dashboard's own checks win over this list.

What OpenAI asks for, and where Distral stands:

| Requirement | Where it stands |
| --- | --- |
| Organization owner, or a member with **Apps Management Write**, and individual or business verification in the OpenAI organization's settings | Yours to do in OpenAI's settings |
| The OpenAI project doesn't use EU data residency (those projects can't submit MCP plugins) | Yours to check |
| ZIP with `plugin.json`, `mcp.json`, `skills/` and `assets/` at its root | `scripts/package-chatgpt-plugin.sh` builds it from `plugins/chatgpt`; it stops while the video URL is a placeholder |
| Listing fields: `displayName` and `shortDescription` ≤ 30 characters, `longDescription` ≤ 4,000, `developerName`, `category`, four HTTPS policy and support URLs, up to three `defaultPrompt`s ≤ 128 characters, brand colors with 2:1 contrast, a square `logo` | All set in `plugins/chatgpt/plugin.json` |
| Exactly one remote MCP server with OAuth (`dcr`, `cimd` or `provided` client), no API keys or fixed headers | `mcp.json`: `https://mcp.distral.app/mcp`, OAuth with dynamic client registration |
| OAuth server: protected resource metadata, authorization server metadata with `S256`, `resource` honored, redirect to `https://chatgpt.com/...` allowed, RFC 9207 `iss` | Built into the gateway; it accepts any `https` redirect registered by dynamic client registration |
| `readOnlyHint`, `destructiveHint` and `openWorldHint` set on every tool | Set on all 33 tools in `apps/server/src/mcp/server.ts`; the gateway relays them |
| Domain verification: the token as plain text at `https://<host>/.well-known/openai-apps-challenge` on the MCP host or an eligible parent domain | Set `OPENAI_APPS_CHALLENGE` in `gateway-production` and redeploy (steps above) |
| Reviewer credentials in the dashboard's **Review details**: a test account with sample data, a login URL and sign-in steps, no MFA, email or SMS codes, magic links or private network | Verify the seeded `review` workspace on Distral Cloud through **Continue with Distral Cloud** on `mcp.distral.app` before submitting. |
| Five positive and three negative test cases, run with the test account before submitting | In `plugin.json`; written against the seeded pages, not yet run live |
| `review.demo_recording_url`: a video of the main use cases on the supported surfaces | Placeholder |
| `publication.release_notes` | Set |
| Skills pass OpenAI's safety and security scan | One skill, `skills/use-distral`; it has no commands or setup steps |

Steps once those are in place:

1. On the OpenAI dashboard's **Plugins** page, choose **Upload new or existing plugin**, pick the verified developer identity and upload the ZIP. Fix any validation or **Metadata & Skills** findings and upload again.
2. Under **MCPs**, connect `https://mcp.distral.app/mcp`, complete domain verification, sign in with the reviewer account, and wait for the tool scan. Use **Rescan** after server fixes.
3. Fill in **Review details**: the reviewer account's email and password, the login steps (add the connector, choose **Continue with Distral Cloud**, sign in), and anything reviewers should know. Distral Connect is Distral's own hosted front door to Distral servers, not a third-party relay; say so if reviewers ask, since OpenAI's guidelines refuse unofficial pass-through layers.
4. **Submit for review** and complete the policy attestations. Feedback arrives by email; to appeal, reply to that email.
5. After approval, **Publish plugin**. A new package (text, assets or skills) needs a new ZIP and review. Tool changes are rescanned daily. The MCP server's origin can't change later without a new plugin.

### Claude plugin directory (Claude Code plugin)

The plugin's one MCP server is the fixed address `https://mcp.distral.app/mcp`. The directory accepts a plugin from an organization it hasn't verified only when each MCP server has a fixed public `url`, so the plugin can't take the address as a `${user_config...}` option. For a direct Cloud or self-hosted connection, use `claude mcp add` (see the plugin README). The plugin bundles a 512×512 PNG at `plugins/distral-docs/.claude-plugin/icon.png` referenced by `"icon": "./.claude-plugin/icon.png"` in `plugin.json`. `claude plugin validate` passes with zero warnings, and the folder has only text files and that single PNG, a README of 300+ words, `license` in `plugin.json`, and no hooks, scripts or launchers.

The directory reads the plugin from [Distral-Docs/distral-plugin](https://github.com/Distral-Docs/distral-plugin), not from this repo. distral-app and landing-page use Git's SHA-256 object format, and the directory's **Validate** can't resolve any branch or tag in them ("Branch or tag not found"), so the plugin lives in a separate repo in the usual SHA-1 format. `plugins/distral-docs` here stays the source; after each release, copy it to the same path in distral-plugin so the `version` there goes up too. distral-plugin must be public before the listing can go live.

Submit at [claude.ai/directory/manage](https://claude.ai/directory/manage) → **Submit new** → **Plugin bundle** (any paid plan; the submitter's connected GitHub account must be able to push to the repo):

| Portal field | Value |
| --- | --- |
| Repository | `Distral-Docs/distral-plugin` |
| Plugin path | `plugins/distral-docs` |
| Branch or tag | Leave empty (follows `main`). |
| Reads or stores personal data? | No. The plugin stores nothing; pages Claude writes are stored on the user's own Distral server. |
| Sends data to services other than its connectors? | No. Only the Distral server whose URL the user enters. |
| Data retention | None in the plugin. The user's Distral server keeps pages under its own policy. |
| Intended for people under 18? | No |
| How new versions arrive | GitHub push webhook (needs repo admin) |

Things a reviewer may raise:

- **Name check.** "Distral" could be held as **Name matches a known brand** if a reviewer reads it as close to another AI brand. A hold isn't a rejection; answer that Distral Docs is our own product name.
- **The MCP server is also a connector.** Anthropic suggests submitting the remote server as an **MCP connector** too: submit `https://mcp.distral.app/mcp` (ATR-93).
- **Privacy policy URL** points at the draft in this repo. Publish it on the hosted site first if the form asks for one.

## Listing copy

**Name:** Distral Docs
**Short description (≤ 30 chars):** Shared memory for your AI work
**Long description:**

> Distral Docs is a persistent, model-agnostic knowledge base for AI-assisted work. Search and read your team's canonical pages, record decisions and implementation notes as structured Markdown, and propose changes that a human reviews before they land. MCP tools can create, edit, move, link, supersede, delete (move to trash, restorable from Git/trash) and restore pages, as well as approve or reject pending change proposals. Conflict reconciliation is deterministic by default; if a workspace administrator enables opt-in server-side LLM assistance (`use_llm_assist`, disabled by default), requests are sent to the workspace-configured model provider (`ollama`, `openai_compatible`, `anthropic` or `gemini`). Every edit is versioned in Git with a full audit trail, so the same knowledge stays current across Claude, ChatGPT and your coding agents.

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

The reviewer workspace's seed script creates "Getting started", "Onboarding checklist", "Architecture overview", "Decision: Authentication" and "Deployment runbook", plus one open proposal, so every case has data.
