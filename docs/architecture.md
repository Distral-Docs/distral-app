# How Distral is built

What runs where, and which document covers each part. New here? Start with the [README](../README.md).

- **[Public demo](deploy/demo-cloud-run.md):** Cloud Run can scale to zero (`min-instances=0`). Each instance starts with the same bundled sample Git repository and prebuilt SQLite databases, with no external database.
- **[Managed Cloud](deployment-and-oidc.md#managed-cloud):** the control plane queues provisioning in Neon. A worker runs `tenantctl` on a shared VM and marks the workspace ready. Each workspace keeps Git, SQLite and Yjs drafts on persistent disk even when its container stops. Successful sign-in starts prewarming; the first request after idle may still take a few seconds.
- **Canonical Storage (`@distral/core`):**
  - `_schema/workspace-policy.yaml`, `_schema/taxonomy.yaml`, `_schema/page-schema.json`: versioned schemas and mutation/task policies.
  - `wiki/<workspace>/*.md`: human-readable Markdown pages with typed YAML frontmatter, source references, relationships, `<!-- human:lock -->` blocks, and `superseded_decisions`.
  - `raw/`: **optional and disabled by default** (`allow_raw_capture: false`). Conversations are inputs, not the canonical store.
  - Atomic Git commits with structured `Distral-*` trailers and optimistic concurrency (`expected_revision` / `expected_content_hash`).
- **Typed Ontology (`_schema/ontology.yaml`):**
  - Typed page properties and named relations (`depends_on`, `implements`, `decided_in`, `part_of`, ...) shared by people, chatbots and coding agents, checked on every write. Bad writes fail with `ONTOLOGY_VIOLATION` and the allowed values, so agents fix and retry on their own. See [ontology.md](ontology.md).
- **Comments:** people and agents discuss a page in threads with replies, @mention each other, get in-app notifications, resolve threads, and merge suggested text into the page with one click. Agents take part through the comment and notification MCP tools. See [comments.md](comments.md).
- **Slack and webhooks:** admins send page edits, comments and proposed changes to a Slack channel or, signed, to any HTTPS endpoint. See [webhooks.md](webhooks.md).
- **Freshness:** a person (never an agent) can mark a page as verified; the mark lasts for the page's review interval (workspace default 60 days) and is cleared when the page's text or title changes. See [freshness.md](freshness.md).
- **Derived Search Index (`node:sqlite` WAL + FTS5 + optional vectors):**
  - Heading-aware Markdown chunking indexed into SQLite `FTS5` (`porter unicode61`), optional `EmbeddingProvider` cosine RRF fusion (`k = 60`), backlinks graph, and full rebuild from Git.
- **Optional Routing & Reconciliation (`@distral/core` Phase 2):**
  - Deterministic zero-LLM `TopicRouter` (`suggest_route`), 3-way Markdown reconciler (`reconcile_conflict`), and reviewable `ChangeProposal` queue (`propose_change`, `list_proposals`, `resolve_proposal`).
  - Merge and routing quality are measured on test corpora in CI; see [evaluation.md](evaluation.md) (merge: 42/42 cases, routing: 30/32).
  - Optional opt-in `LlmAssistProvider` (`ollama`, `openai_compatible`, `anthropic`, `gemini`) disabled by default; generates reviewable proposals only.
- **Security & releases:** report vulnerabilities privately (see [SECURITY.md](../SECURITY.md)); release images are signed with cosign and carry an SBOM and SLSA provenance ([releasing.md](releasing.md)).
- **Observability:** JSON logs with a request ID on every line, `/ready` (Git + SQLite) beside `/health`, Prometheus `/metrics` (off unless `METRICS_TOKEN` is set) and optional OpenTelemetry traces. See [observability.md](observability.md).
- **Extensions (preview):** admins add, turn on and grant extensions under **Extensions** in the account menu; the `distral.extension/v1` contract covers templates, ontology additions, MCP tools and prompts, importers, event handlers and sandboxed editor blocks. Extensions run outside the server with only the permissions an admin grants. See [extensions](extensions/README.md).
- **Images & export:** uploaded images wait outside Git until a page that uses them is saved, then go into the same commit as the page; unused uploads are deleted after 7 days. Pages export as one Markdown file, a Markdown bundle, or a ZIP with the images inside. See [assets-and-export.md](assets-and-export.md).
- **Authenticated MCP & Web/PWA Reader (`@distral/server` + `@distral/web`):**
  - Streamable HTTP `/mcp` ([35 tools](mcp-tools.md), including `query_ontology`, `include_hygiene` on `list_freshness`, and `snapshot_id` on read/search/list tools; plus the zero-auth read-only `/public/mcp` endpoint for published `visibility: public` docs).
  - Dual-zone `/wiki` + `/docs` canonical layout with `/public`, `/llms.txt`, `/llms-full.txt`, `/public/raw/*`, and deterministic OpenAPI/AsyncAPI rendering with a client-side browser playground ([public-docs-and-openapi.md](public-docs-and-openapi.md)).
  - Declarative `.distral/policies.yaml` read policies, BYO OIDC group/role/workspace mapping, pinned Git snapshots with deterministic USTAR `.tar.gz` exports ([policies-and-snapshots.md](policies-and-snapshots.md)), and atomic backup/restore + Helm chart ([backup-and-helm.md](backup-and-helm.md)).
  - Embedded OAuth 2.1 AS (`/.well-known/oauth-protected-resource`, `/.well-known/oauth-authorization-server`, Dynamic Client Registration at `/oauth/register`, Client ID Metadata Documents, PKCE `S256`, RFC 8707 audience-bound JWTs, rotating refresh tokens, a consent page that names the app and where it redirects), upstream OIDC bridge (`AUTH_MODE=oidc`, with a required allowlist of emails or domains), local login mode, and scoped PATs (`dst_pat_...`).
  - Modern Swiss Wiki Web & installable PWA reader with collapsible spaces, `⌘K` search, Mermaid diagram rendering, Transit-Line revision diffs, direct human commits, provenance/backlinks drawer, and Proposals Review Inbox.
- **Editions:** the Apache-2.0 code never depends on [`ee/`](../ee/README.md), and the Community Docker image doesn't contain it. Paid features stay off unless the server is given a licensed feature set; `GET /api/features` and `/health` show the edition.
