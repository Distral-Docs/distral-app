# Public Docs Portal, `/llms.txt`, and OpenAPI Reference

Distral Docs supports a **dual-zone** repository layout:

- `wiki/<workspace>/...` — internal operational knowledge (`zone: wiki`, default `visibility: private`).
- `docs/<workspace>/...` (or `docs/guides/...`, `docs/api-reference/...`, `docs/specs/...`) — developer documentation and specifications (`zone: docs`).

Legacy `wiki/` pages keep byte-identical frontmatter: `zone` is only serialized when `'docs'`, `visibility` only when `'public'`, and `dev_docs` only when defined.

## Publishing Public Docs

Mark any active page with `visibility: public` (in the Page Editor Inspector or frontmatter). Optionally define navigation order in `_schema/api-navigation.yaml`.

Unauthenticated endpoints mounted outside session/MCP auth expose **only** pages where `visibility === 'public' && status === 'active'` (private, draft, superseded, archived, trashed, and `raw/` content are never returned):

| Endpoint | Purpose |
| --- | --- |
| `GET /public` / `GET /public/*` | Public documentation web portal (`x-robots-tag: index, follow`, `Cache-Control: public, max-age=60`). |
| `GET /llms.txt` / `GET /public/:workspace/llms.txt` | Index of public pages for LLM clients (respecting `dev_docs.llms_include`). |
| `GET /llms-full.txt` / `GET /public/:workspace/llms-full.txt` | Full concatenated Markdown corpus with revision and verification metadata. |
| `GET /public/raw/*` | Raw Markdown with `ETag`, `X-Distral-Revision`, and `X-Distral-Verification-Status`. |
| `ALL /public/mcp` / `ALL /public/:workspace/mcp` | Zero-auth Streamable HTTP read-only Reader MCP (`search_knowledge`, `read_page`, `list_pages`, `get_schema`). |
| `GET /public/api/{navigation,page,search,openapi/operation}` | JSON endpoints powering the public portal. |
| `GET /public/api/assets/*` | Assets referenced by active public pages (`nosniff`, sandbox CSP; non-raster sent as attachment). |

## OpenAPI / AsyncAPI Reference & Playground

Attach `dev_docs` metadata (`spec_source`, `operation_id`, `method`, `path`, `version`) or embed an ```` ```openapi ```` fence pointing to a spec stored under `docs/specs/...` or `docs/<workspace>/specs/...`.

- Specs are parsed deterministically with cycle-safe local `$ref` resolution and cURL/TypeScript/Python snippet generation.
- The **Try It** playground executes `window.fetch()` directly from the reader's browser — requests never proxy through the Distral server.

## Hygiene Sweeps & Untracked Code Proposals

- `GET /api/hygiene/report` (and `list_freshness` with `include_hygiene: true`) detects near-duplicate active pages, scalar config contradictions, open reconciliation conflicts, broken wikilinks, missing `spec_source` files, and stale pages.
- GitHub/GitLab sync and `actions/sync-docs` detect untracked non-test source files (`propose-untracked: true`) and optionally stage starter `docs/<workspace>/guides/*.md` proposals with pre-populated `code_paths` globs.
