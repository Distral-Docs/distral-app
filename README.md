# Distral Docs

**The assistant thinks. The user directs persistence. Distral remembers.**

Distral Docs is a persistent, model-agnostic MCP knowledge layer backed by canonical Git + Markdown storage and a derived, rebuildable SQLite search index. Assistants and coding agents reason in their own context and read or write concise, versioned Markdown documentation through a single authenticated Streamable HTTP `/mcp` endpoint.

---

## Core Architecture (Phase 1)

- **Canonical Storage (`@distral/core`):**
  - `_schema/workspace-policy.yaml`, `_schema/taxonomy.yaml`, `_schema/page-schema.json`: versioned schemas and mutation/task policies.
  - `wiki/<workspace>/*.md`: human-readable Markdown pages with typed YAML frontmatter, source references, relationships, and `superseded_decisions`.
  - `raw/`: **optional and disabled by default** (`allow_raw_capture: false`). Conversations are inputs, not the canonical store.
  - Atomic Git commits with structured `Distral-*` trailers and optimistic concurrency (`expected_revision` / `expected_content_hash`).
- **Derived Search Index (`node:sqlite` WAL + FTS5 + optional vectors):**
  - Heading-aware Markdown chunking indexed into SQLite `FTS5` (`porter unicode61`).
  - Optional `EmbeddingProvider` interface combining BM25 and cosine similarity via Reciprocal Rank Fusion (`k = 60`).
  - Fully rebuildable from committed Git files.
- **Authenticated MCP Ingress (`@distral/server`):**
  - Streamable HTTP MCP endpoint at `/mcp`.
  - Embedded OAuth 2.1 Authorization Server (`/.well-known/oauth-protected-resource`, `/.well-known/oauth-authorization-server`, Dynamic Client Registration at `/oauth/register`, mandatory PKCE `S256`, audience-bound JWTs per RFC 8707, rotating refresh tokens with reuse detection).
  - Upstream OIDC bridge (`AUTH_MODE=oidc`) and built-in local approval mode (`AUTH_MODE=local`).
  - Scoped Personal Access Tokens (`dst_pat_...`) for headless coding agents and CI.

---

## Quickstart

Requirements: **Node.js >= 22.5.0** (uses built-in `node:sqlite`) and `git`.

```bash
npm install
npm run build
npm test
```

Start the server locally:

```bash
DATA_DIR=./data PORT=3333 BASE_URL=http://127.0.0.1:3333 npm start
```

### Mint a Scoped PAT for Headless Coding Agents

```bash
npm run pat:create -- \
  --label "claude-code" \
  --subject "agent@local" \
  --scopes "knowledge:read,knowledge:write" \
  --workspaces "*" \
  --task-policy "coding-agent-docs"
```

Pass the returned token as `Authorization: Bearer dst_pat_...` to `/mcp`.

---

## Configuration

| Variable | Default | Description |
| --- | --- | --- |
| `PORT` | `3333` | HTTP listen port |
| `HOST` | `127.0.0.1` | Bind host |
| `BASE_URL` | `http://<HOST>:<PORT>` | Public origin used for OAuth metadata & RFC 8707 `aud` validation |
| `DATA_DIR` | `./data` | Directory holding `repo/`, `index.db`, and `auth.db` |
| `JWT_SECRET` | auto-generated in `DATA_DIR/.jwt-secret` | HS256 signing secret for OAuth access tokens |
| `AUTH_MODE` | `local` | `local` (built-in login form) or `oidc` (upstream OIDC bridge) |
| `LOCAL_ADMIN_USERNAME` | `admin` | Username in `local` auth mode |
| `LOCAL_ADMIN_PASSWORD` | auto-generated in `DATA_DIR/.local-admin-password` | Password in `local` auth mode |
| `OIDC_ISSUER_URL` | — | Upstream OIDC issuer URL (when `AUTH_MODE=oidc`) |
| `OIDC_CLIENT_ID` | — | Upstream OIDC client ID |
| `OIDC_CLIENT_SECRET` | — | Optional upstream OIDC client secret |
| `OIDC_SCOPES` | `openid profile email` | Scopes requested from upstream OIDC provider |
| `DISTRAL_BOOTSTRAP_PAT` | — | Optional PAT seeded on startup (`knowledge:read`, `knowledge:write`) |

### Cloudflare Tunnel / Reverse Proxy Notes

When exposing Distral Docs behind Cloudflare Access or a reverse proxy, bypass interactive browser auth walls on:
- `/.well-known/*`
- `/oauth/*`
- `/mcp`

OAuth 2.1 + PKCE and Bearer token authentication handle authorization directly at the MCP edge.

---

## MCP Tool Surface

| Tool | Scope | Purpose |
| --- | --- | --- |
| `search_knowledge` | `knowledge:read` | Hybrid BM25/vector search filtered by workspace, tags, and `page_type` |
| `read_page` | `knowledge:read` | Read page frontmatter, Markdown body, `revision`, `content_hash`, and backlinks |
| `list_pages` | `knowledge:read` | List workspace-filtered page hierarchy under `wiki/` |
| `get_revision` | `knowledge:read` | Inspect commit diff, Git trailers, and audit log or list page revisions |
| `create_page` | `knowledge:write` | Create a new canonical page (requires `authorization_basis`) |
| `update_page` | `knowledge:write` | Update an existing page with optimistic concurrency (`expected_revision`) |
| `link_pages` | `knowledge:write` | Atomically `link`, `unlink`, or `supersede` pages with concurrency checks |
| `capture_raw_source` | `raw:write` | Explicit opt-in capture to `raw/` (disabled unless enabled in `_schema/workspace-policy.yaml`) |
