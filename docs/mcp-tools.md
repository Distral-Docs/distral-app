# MCP tools

The 35 tools a connected assistant or coding agent gets at `/mcp`, and the scope each one needs. To show a client fewer of them, add `?tools=` to the address ([toolset profiles](client-compatibility.md#toolset-profiles--batch-read_page)). `search_knowledge`, `read_page` and `list_pages` can also read a [snapshot](snapshots.md) with `snapshot_id`.

| Tool | Scope | Purpose |
| --- | --- | --- |
| `search_knowledge` | `knowledge:read` | Hybrid BM25/vector search filtered by workspace, tags, and `page_type`. Puts misspelled words right and says so in `corrected_query` |
| `read_page` | `knowledge:read` | Read page frontmatter, Markdown body, `revision`, `content_hash`, and backlinks |
| `list_pages` | `knowledge:read` | List workspace-filtered page hierarchy under `wiki/` or `docs/` |
| `get_revision` | `knowledge:read` | Inspect commit diff, Git trailers, and audit log or list page revisions |
| `get_schema` | `knowledge:read` | Page types, typed properties, relation types, workspaces and tags this wiki accepts |
| `query_ontology` | `knowledge:read` | List pages by type, status, tags and typed properties, count them, or follow relations up to five steps from a page |
| `suggest_route` | `knowledge:read` | Deterministic zero-LLM topic/page routing suggestion |
| `find_affected_pages` | `knowledge:read` | Which pages cover a list of changed code files, so docs can be updated with the code |
| `list_freshness` | `knowledge:read` | Which pages are verified, due for review, stale or never verified, with days remaining. `include_problems` adds near-duplicate titles and dead links |
| `reconcile_conflict` | `knowledge:read` | 3-way Markdown merge & conflict hunk inspection using `base_revision` |
| `create_page` | `knowledge:write` | Create a new canonical page (requires `authorization_basis`) |
| `update_page` | `knowledge:write` | Update an existing page with optimistic concurrency (`expected_revision`) |
| `link_pages` | `knowledge:write` | Atomically `link`, `unlink`, or `supersede` pages with concurrency checks |
| `move_page` | `knowledge:write` | Move and/or rename a page; wikilinks, backlinks, typed relations and `page_ref` properties elsewhere follow in the same commit |
| `delete_page` | `knowledge:write` | Move a page to the trash (restorable; history stays in Git) |
| `list_trash` | `knowledge:read` | Deleted pages you can read, with where they came from |
| `restore_page` | `knowledge:write` | Put a deleted page back, at its old path or at `restore_to` |
| `propose_change` | `knowledge:write` | Stage a reviewable change proposal (diff, conflicts, typed properties and relations, optional Mermaid) without committing |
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
