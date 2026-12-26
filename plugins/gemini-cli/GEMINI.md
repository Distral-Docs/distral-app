# Distral Docs

Distral is the team's canonical, Git-backed Markdown knowledge base. Use the `distral` MCP tools to recall prior decisions and reconciled facts before planning, and to record outcomes, observations, or brainstorms only when the user directs you to save them.

## Recalling context (before non-trivial work)

1. Pick 2–4 search terms from the task (feature, component, service, or ticket ID) and call `search_knowledge` (`limit` 5–8; pass `compact: true` for brief/voice sessions). Add `workspace` if the user or repo names one.
2. Call `read_page` on the most relevant results (use batch `page_paths`/`page_ids`, up to 10 pages, and `compact: true` for brief/voice sessions), preferring `page_type` `decision`, `architecture`, or `spec` with status `active` (treat `superseded` pages as history only). Note `verification_status`, `superseded_by`, `revision`, and returned `audit_receipt` metadata.
3. For current facts, historical beliefs, or disputed claims across agents, call `query_knowledge` and `explain_claim` (shows 5D evidence, independent lineages, supersession chain, and open conflicts). Use `extract_actions` (`compact: true`) to pull deduplicated follow-up tickets from a page. In collaborative workspaces, check `list_notifications` for `@mentions` and reply/resolve/clear with `add_comment`, `resolve_comment`, and `mark_notifications_read`.
4. Summarize any constraints you found in 2–3 lines with page paths. Do not write to Distral during recall.

## Documenting work (when asked or when docs/behavior change)

1. `find_affected_pages` (passing `repo` and changed `files`), `search_knowledge`, and `read_page` to find whether an existing page should be updated (or call `suggest_route` when unsure). Call `get_schema` once before writing so page types, properties, and relations are valid.
2. Write concise, structured Markdown (Summary, Decision and rationale, Architecture / implementation notes, Tests and evidence, Limitations and follow-ups). Never paste chat transcripts or large diffs.
3. For spoken/mobile brainstorming sessions, call `capture_brainstorm` with concrete decisions, rejected alternatives, specifics/numbers, open questions, and `follow_up_tickets` — and confirm back with the returned `voice_confirmation`.
4. For structured facts or evidence about services, infrastructure, or decisions, call `ingest_observation` with source references. Use `reconcile_claims` (`list_conflicts` / `propose_resolution`) to surface disputes or propose resolutions for human review; never claim to override locked facts or self-verify claims.
5. When migrating existing docs, use `list_import_sources`, `import_documents` (dry-run first), and `get_import_status`.
6. Every write must include `authorization_basis` and structured `sources` (PR/commit/issue): use `update_page` with `{ "mode": "user_directed", "user_intent_summary": "<what the user asked you to record, in their terms>" }` when asked, or `{ "mode": "scoped_task_policy", "policy_id": "coding-agent-docs", "task_ref": "<PR/issue/branch>" }` when repo docs or architecture/behavior changes are in scope. When docs were not in scope, when targeting `/docs/specs/`, when credentials return `PROPOSALS_ONLY`, or when routing is uncertain, use `propose_change` instead.
7. Pass `expected_revision` on `update_page`, preserve every `<!-- distral:lock --> ... <!-- /distral:lock -->` (and legacy `<!-- human:lock --> ... <!-- /human:lock -->`) block verbatim, do not write directly under `/docs/specs/`, and use `link_pages` to connect related pages. If the server returns a proposal instead of applying directly, tell the user it is waiting for review in the Distral web app.
