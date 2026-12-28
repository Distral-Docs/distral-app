# Distral Docs

[![Release](https://img.shields.io/github/v/release/Distral-Docs/distral-app?sort=semver)](https://github.com/Distral-Docs/distral-app/releases)
[![CI](https://github.com/Distral-Docs/distral-app/actions/workflows/ci.yml/badge.svg)](https://github.com/Distral-Docs/distral-app/actions/workflows/ci.yml)
[![Live Demo](https://img.shields.io/badge/demo-demo.distral.app-EB5757)](https://demo.distral.app)
[![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)

**The assistant thinks. You direct. Distral remembers.**

One memory for every assistant you think with. Brainstorm in Claude, ChatGPT or Gemini, build in Claude Code or Cursor, and when something is worth keeping, say so: Distral turns it into a versioned Markdown page that every assistant, agent and teammate reads next. Pages live in a Git repository you own. Website: [distral.app](https://distral.app).

- **One MCP endpoint for every client.** Streamable HTTP `/mcp` with real OAuth 2.1 sign-in for chatbots and scoped tokens for coding agents. 33 tools, from `search_knowledge` and `propose_change` to Knowledge Reconciliation (`ingest_observation`, `query_knowledge`, `explain_claim`, `reconcile_claims`), voice/mobile capture (`capture_brainstorm`, `extract_actions`), page comment threads and notifications (`list_comments`, `add_comment`, `resolve_comment`, `list_notifications`, `mark_notifications_read`) and imports (`import_documents`).
- **Agents can't overwrite people's work.** Every write names the revision it expects, `<!-- distral:lock -->` (and legacy `<!-- human:lock -->`) sections stay word for word, and overlapping edits go through a three-way merge or a review inbox.
- **Plain Git + Markdown.** Clone it, grep it, revert it. Search is a rebuildable SQLite index beside it.
- **A typed knowledge graph.** Page properties and relations (`depends_on`, `decided_in`, ...) are checked on every write.
- **Self-host in a minute.** One container, no Postgres or Redis. Apache-2.0.

## Connect your assistant

| You want to | Do this |
| --- | --- |
| Try it without installing | Open the always-free, read-only preview at [demo.distral.app](https://demo.distral.app) (sample data, no sign-in; read-only MCP: `https://demo.distral.app/mcp`) |
| Run your own server | `curl -fsSL https://distral.app/install \| bash` ([Quickstart](#quickstart)) |
| **Claude Code** | `claude plugin marketplace add Distral-Docs/distral-plugin && claude plugin install distral-docs@distral` (or in-session `/plugin install distral-docs --marketplace Distral-Docs/distral-plugin`, [plugin](plugins/distral-docs/README.md)) |
| **Cursor** | [One-click install](cursor://anysphere.cursor-deeplink/mcp/install?name=distral&config=eyJ1cmwiOiJodHRwczovL21jcC5kaXN0cmFsLmFwcC9tY3AifQ==) · or install from the Cursor Marketplace / [`plugins/cursor`](plugins/cursor/README.md) |
| **VS Code / GitHub Copilot** | [One-click install](vscode:mcp/install?%7B%22name%22%3A%22distral%22%2C%22type%22%3A%22http%22%2C%22url%22%3A%22https%3A%2F%2Fmcp.distral.app%2Fmcp%22%7D) · or `code --add-mcp '{"name":"distral","type":"http","url":"https://mcp.distral.app/mcp"}'` (swap URL for self-hosted `https://<your-host>/mcp`) |
| **Gemini CLI** | `gemini extensions install https://github.com/Distral-Docs/distral-plugin` ([extension](plugins/gemini-cli/README.md)) |
| **ChatGPT** | Settings → Plugins / Apps → Add custom MCP server → `https://mcp.distral.app/mcp` (OAuth 2.1, [package](plugins/chatgpt/README.md)) |
| **Claude Web / Desktop** | Add custom connector `https://mcp.distral.app/mcp` (OAuth 2.1, [Distral Connect](#distral-connect-mcpdistralapp)), or your self-hosted `https://<your-host>/mcp` |
| Other clients | Point at `https://<your-host>/mcp` (or `https://cloud.distral.app/w/<workspace>/mcp`); see [docs/client-compatibility.md](docs/client-compatibility.md#client-configuration-examples). Append `?tools=coding`, `?tools=voice`, or `?tools=reader` on direct `/mcp` URLs to trim tool-schema context. |

Which clients have been tested, and how, is tracked per client in [docs/client-compatibility.md](docs/client-compatibility.md). Directory submission drafts live in [docs/directory-listings.md](docs/directory-listings.md).

## Editions

| | What it is | Status |
| --- | --- | --- |
| **Community** | Everything in this repository outside `ee/`: the wiki, MCP server, OAuth and OIDC sign-in, roles, search and the web app. Apache-2.0. | Available, free |
| **Managed Cloud** | Sign in at [cloud.distral.app](https://cloud.distral.app) and create a workspace from your account. Standard workspaces sleep after 30 idle minutes by default and wake on the next request, including MCP at `https://cloud.distral.app/w/<workspace>/mcp`. Dedicated/Warm keeps one container running. | Invite-only beta. Ask at support@distral.app |
| **Enterprise** | Paid features under [`ee/`](ee/README.md), such as SCIM provisioning, enforced single sign-on and audit log export, switched on by a license. | In development |

### Distral Connect (`mcp.distral.app`)

[`apps/gateway`](apps/gateway/README.md) runs the hosted front door at `https://mcp.distral.app/mcp`. Choose **Continue with Distral Cloud** when offered (`CLOUD_URL` set), or enter your self-hosted server's address. Sign in on your Distral's own page. The gateway relays MCP requests and keeps encrypted tokens and link metadata, never request or response bodies. Self-hosted servers allow it by default and can turn it off with `CONNECT_RELAY=deny` or the admin switch under **MCP & API Keys → Distral Connect** ([details](docs/deployment-and-oidc.md#distral-connect-mcpdistralapp)).

## Architecture Overview

- **[Public demo](docs/deploy/demo-cloud-run.md):** Cloud Run can scale to zero (`min-instances=0`). Each instance starts with the same bundled sample Git repository and prebuilt SQLite databases, with no external database.
- **[Managed Cloud](docs/deployment-and-oidc.md#managed-cloud):** the control plane queues provisioning in Neon. A worker runs `tenantctl` on a shared VM and marks the workspace ready. Each workspace keeps Git, SQLite and Yjs drafts on persistent disk even when its container stops. Successful sign-in starts prewarming; the first request after idle may still take a few seconds.
- **Canonical Storage (`@distral/core`):**
  - `_schema/workspace-policy.yaml`, `_schema/taxonomy.yaml`, `_schema/page-schema.json`: versioned schemas and mutation/task policies.
  - `wiki/<workspace>/*.md`: human-readable Markdown pages with typed YAML frontmatter, source references, relationships, `<!-- human:lock -->` blocks, and `superseded_decisions`.
  - `raw/`: **optional and disabled by default** (`allow_raw_capture: false`). Conversations are inputs, not the canonical store.
  - Atomic Git commits with structured `Distral-*` trailers and optimistic concurrency (`expected_revision` / `expected_content_hash`).
- **Typed Ontology (`_schema/ontology.yaml`):**
  - Typed page properties and named relations (`depends_on`, `implements`, `decided_in`, `part_of`, ...) shared by people, chatbots and coding agents, checked on every write. Bad writes fail with `ONTOLOGY_VIOLATION` and the allowed values, so agents fix and retry on their own. See [docs/ontology.md](docs/ontology.md).
- **Comments:** people and agents discuss a page in threads with replies, @mention each other, get in-app notifications, resolve threads, and merge suggested text into the page with one click. Agents take part through the comment and notification MCP tools. See [docs/comments.md](docs/comments.md).
- **Slack and webhooks:** admins send page edits, comments and proposed changes to a Slack channel or, signed, to any HTTPS endpoint. See [docs/webhooks.md](docs/webhooks.md).
- **Freshness:** a person (never an agent) can mark a page as verified; the mark lasts for the page's review interval (workspace default 60 days) and is cleared when the page's text or title changes. See [docs/freshness.md](docs/freshness.md).
- **Derived Search Index (`node:sqlite` WAL + FTS5 + optional vectors):**
  - Heading-aware Markdown chunking indexed into SQLite `FTS5` (`porter unicode61`), optional `EmbeddingProvider` cosine RRF fusion (`k = 60`), backlinks graph, and full rebuild from Git.
- **Optional Routing & Reconciliation (`@distral/core` Phase 2):**
  - Deterministic zero-LLM `TopicRouter` (`suggest_route`), 3-way Markdown reconciler (`reconcile_conflict`), and reviewable `ChangeProposal` queue (`propose_change`, `list_proposals`, `resolve_proposal`).
  - Merge and routing quality are measured on test corpora in CI; see [docs/evaluation.md](docs/evaluation.md) (merge: 42/42 cases, routing: 30/32).
  - Optional opt-in `LlmAssistProvider` (`ollama`, `openai_compatible`, `anthropic`, `gemini`) disabled by default; generates reviewable proposals only.
- **Security & releases:** report vulnerabilities privately (see [SECURITY.md](SECURITY.md)); release images are signed with cosign and carry an SBOM and SLSA provenance ([docs/releasing.md](docs/releasing.md)).
- **Observability:** JSON logs with a request ID on every line, `/ready` (Git + SQLite) beside `/health`, Prometheus `/metrics` (off unless `METRICS_TOKEN` is set) and optional OpenTelemetry traces. See [docs/observability.md](docs/observability.md).
- **Extensions (preview):** admins add, turn on and grant extensions under **Extensions** in the account menu; the `distral.extension/v1` contract covers templates, ontology additions, MCP tools and prompts, importers, event handlers and sandboxed editor blocks. Extensions run outside the server with only the permissions an admin grants. See [docs/extensions](docs/extensions/README.md).
- **Images & export:** uploaded images wait outside Git until a page that uses them is saved, then go into the same commit as the page; unused uploads are deleted after 7 days. Pages export as one Markdown file, a Markdown bundle, or a ZIP with the images inside. See [docs/assets-and-export.md](docs/assets-and-export.md).
- **Authenticated MCP & Web/PWA Reader (`@distral/server` + `@distral/web`):**
  - Streamable HTTP `/mcp` (33 tools + the `document-implementation` and `capture-voice-brainstorm` prompts; read calls return hash-chained `audit_receipt` metadata).
  - Embedded OAuth 2.1 AS (`/.well-known/oauth-protected-resource`, `/.well-known/oauth-authorization-server`, Dynamic Client Registration at `/oauth/register`, Client ID Metadata Documents, PKCE `S256`, RFC 8707 audience-bound JWTs, rotating refresh tokens, a consent page that names the app and where it redirects), upstream OIDC bridge (`AUTH_MODE=oidc`, with a required allowlist of emails or domains), local login mode, and scoped PATs (`dst_pat_...`).
  - Modern Swiss Wiki Web & installable PWA reader with collapsible spaces, `⌘K` search, Mermaid diagram rendering, Transit-Line revision diffs, direct human commits, provenance/backlinks drawer, and Proposals Review Inbox.

---

## Quickstart

### Option A: One-line install with Docker (about a minute)

```bash
curl -fsSL https://distral.app/install | bash
```

`distral.app/install` serves [`install.sh`](install.sh) from `main`; if you'd rather read it first or fetch it from GitHub directly, use `curl -fsSL https://raw.githubusercontent.com/Distral-Docs/distral-app/main/install.sh | bash`.

This needs only Docker. It installs into `~/distral-docs`, pulls the published image (amd64 and arm64), writes `.env` with a random admin password, starts the server and prints how to sign in. Run it again to upgrade. From a checkout, `./install.sh` does the same in the checkout, and `./install.sh --build` builds the image from your source instead (several minutes).

See [docs/deployment-and-oidc.md](docs/deployment-and-oidc.md) for OIDC setup, Cloudflare Tunnel bypass rules, backups, and upgrades.

#### What installing counts

We count installs, because it's the only way we know whether anyone uses Distral. It's on by default, and your running server never reports anything about its use, content or users.

- **When an install or update finishes,** the installer sends a random ID for the server, whether it's new or an update, the version, and the OS and CPU type. We also record the date, your country and a hash of your IP address that changes daily, not the address itself.
- **When the installer or the image is downloaded,** distral.app and `registry.distral.app` (run by [Scarf](https://about.scarf.sh)) count the download.

To turn off the report and the image count, now and for later upgrades:

```bash
curl -fsSL https://distral.app/install | DISTRAL_TELEMETRY=0 bash
```

`DO_NOT_TRACK=1` does the same. To skip the script download count as well, [get the script from GitHub](docs/deployment-and-oidc.md#install-counts). The [privacy policy](https://distral.app/privacy/#install) has the details.

### Option B: Local Development (Node.js >= 22.5.0 & Git)

```bash
npm install
npm run build
npm test
DATA_DIR=./data PORT=3333 BASE_URL=http://127.0.0.1:3333 npm start
```

### Claude Code Plugin

```text
/plugin marketplace add Distral-Docs/distral-plugin
/plugin install distral-docs@distral
```

Enter your server's `/mcp` URL when asked; Claude Code signs in with OAuth. The plugin adds the `recall-context` and `document-implementation` skills. See [plugins/distral-docs](./plugins/distral-docs/README.md).

### Mint a Scoped PAT for Headless Coding Agents

```bash
npm run pat:create -- \
  --label "claude-code" \
  --subject "agent@local" \
  --scopes "knowledge:read,knowledge:write" \
  --workspaces "*" \
  --task-policy "coding-agent-docs"
```

Pass the returned token as `Authorization: Bearer dst_pat_...` to `/mcp`, or create tokens directly inside the Web UI under **MCP & API Keys**. That dialog's **Connect a client** panel gives ready-to-paste setup for Claude Code, Cursor (with a one-click install link), VS Code, and Claude or ChatGPT connectors; see [docs/client-compatibility.md](./docs/client-compatibility.md#client-configuration-examples).

Only an admin can list, create or revoke tokens, and a new token never gets scopes or workspaces its creator does not hold. The local admin's password sign-in carries the `admin` scope. In `AUTH_MODE=oidc`, mint an admin token for yourself on the server and sign in to the web UI with it:

```bash
npm run pat:create -- --label "ops-admin" --subject "you@example.com" \
  --scopes "knowledge:read,knowledge:write,admin" --actor-type human --expires-days 30
```

Signing in to the web UI with a token gives a session with exactly that token's scopes, workspaces and actor type, and the session ends when the token is revoked or expires. OAuth clients (chatbots) are never granted `admin`.

---

## MCP Tool Surface (33 Tools)

| Tool | Scope | Purpose |
| --- | --- | --- |
| `search_knowledge` | `knowledge:read` | Hybrid BM25/vector search filtered by workspace, tags, and `page_type`. Puts misspelled words right and says so in `corrected_query` |
| `read_page` | `knowledge:read` | Read page frontmatter, Markdown body, `revision`, `content_hash`, and backlinks |
| `list_pages` | `knowledge:read` | List workspace-filtered page hierarchy under `wiki/` |
| `get_revision` | `knowledge:read` | Inspect commit diff, Git trailers, and audit log or list page revisions |
| `get_schema` | `knowledge:read` | Page types, typed properties, relation types, workspaces and tags this wiki accepts |
| `suggest_route` | `knowledge:read` | Deterministic zero-LLM topic/page routing suggestion |
| `list_freshness` | `knowledge:read` | Which pages are verified, due for review, stale or never verified, with days remaining |
| `reconcile_conflict` | `knowledge:read` | 3-way Markdown merge & conflict hunk inspection using `base_revision` |
| `create_page` | `knowledge:write` | Create a new canonical page (requires `authorization_basis`) |
| `update_page` | `knowledge:write` | Update an existing page with optimistic concurrency (`expected_revision`) |
| `link_pages` | `knowledge:write` | Atomically `link`, `unlink`, or `supersede` pages with concurrency checks |
| `move_page` | `knowledge:write` | Move and/or rename a page; wikilinks, backlinks and typed relations elsewhere follow in the same commit |
| `delete_page` | `knowledge:write` | Move a page to the trash (restorable; history stays in Git) |
| `list_trash` | `knowledge:read` | Deleted pages you can read, with where they came from |
| `restore_page` | `knowledge:write` | Put a deleted page back, at its old path or at `restore_to` |
| `propose_change` | `knowledge:write` | Stage a reviewable change proposal (diff, conflicts, optional Mermaid) without committing |
| `list_proposals` | `knowledge:read` | List pending or resolved change proposals |
| `resolve_proposal` | `knowledge:write` | Approve (commit atomically) or reject a pending change proposal |
| `capture_raw_source` | `raw:write` | Explicit opt-in capture to `raw/` (disabled unless enabled in `_schema/workspace-policy.yaml`) |
| `ingest_observation` | `knowledge:write` | Submit an observation to Knowledge Reconciliation, or check the status of one already sent |
| `query_knowledge` | `knowledge:read` | Query reconciled entities, current and past claims, and relationships |
| `explain_claim` | `knowledge:read` | Why Distral believes a claim: evidence, sources, what it superseded and open conflicts |
| `reconcile_claims` | `knowledge:read` to list, `knowledge:write` to act | List open conflicts, reconcile an observation, or propose a resolution for a person to review |
| `capture_brainstorm` | `knowledge:write` | Save a spoken or mobile brainstorm as a page with follow-up ticket drafts |
| `extract_actions` | `knowledge:read` | Pull follow-up tickets from a page's tables and unchecked tasks |
| `list_comments` | `knowledge:read` | List the comment threads on a page |
| `add_comment` | `knowledge:write` | Start a comment thread or reply to one, with @mentions and suggested text |
| `resolve_comment` | `knowledge:write` | Resolve or reopen a comment thread |
| `list_notifications` | Any signed-in client | List the mentions and replies addressed to this client |
| `mark_notifications_read` | Any signed-in client | Mark this client's notifications read |
| `list_import_sources` | Any signed-in client | List the tools Distral can import from and how to start each import |
| `import_documents` | `knowledge:write` | Import Markdown or HTML documents as pages (dry run by default) |
| `get_import_status` | Whoever started the import | Check an import's progress and report |

## License

Distral Docs is open core:

- Everything outside the [`ee/`](ee/) folder is licensed under the
  [Apache License 2.0](LICENSE). That is the whole of Distral Community: the
  wiki, the MCP server, the web app and search.
- Code in [`ee/`](ee/) is under the [Distral Commercial License](ee/LICENSE).
  You can read, run and change it to develop and test Distral; production use
  needs a Distral Enterprise or Cloud subscription.

The Apache-2.0 code never depends on `ee/`, and the Community Docker image
doesn't contain it. A server runs with every paid feature off unless it's given
a licensed feature set; `GET /api/features` and `/health` show the edition. See
[`ee/README.md`](ee/README.md) for how paid features plug in.
