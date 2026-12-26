---
name: use-distral
description: Use Distral Docs, the user's shared knowledge base, to look up what their team already recorded (decisions, runbooks, notes, reconciled facts) and to save new knowledge, observations, or voice brainstorms when the user asks. Use when the user mentions Distral, asks what was decided or believed, asks why a fact is true, or asks to save, document, capture a brainstorm, or extract follow-up tickets.
---

# Use Distral Docs

Distral Docs is the user's canonical knowledge base. Pages are Markdown, versioned, and shared with their team.

## Look things up

1. Call `search_knowledge` with 1–3 specific terms from the question (pass `compact: true` on voice or mobile turns).
2. `read_page` the results that matter (supports `compact: true`, and batch `page_paths`/`page_ids` up to 10 pages in one call), then answer from what the pages say. Name the pages you used and note `verification_status` / `superseded_by` when present.
3. For current facts, historical beliefs, or conflicting claims across assistants, call `query_knowledge` (modes: `entities`, `current_claims`, `historical_belief`, `valid_at`, `diff_beliefs`, `related`) and `explain_claim` to explain *why* Distral believes a fact (evidence, lineages, supersession history, open conflicts).
4. If you need deduplicated action items or follow-up tickets from a page, call `extract_actions` (`compact: true` for voice/mobile).
5. In collaborative workspaces, check `list_notifications` for `@mentions`, answer with `add_comment` (`reply_to`), resolve with `resolve_comment`, and clear with `mark_notifications_read`.
6. When asked to migrate existing docs, use `list_import_sources`, `import_documents` (dry-run first), and `get_import_status`.
7. If nothing relevant exists, say so. Don't invent content or page paths. Read calls return hash-chained `audit_receipt` metadata you can cite for traceability.

## Keep Distral Docs in sync

Write directly to Distral when the user asks to save/document work or when finishing a task with repo-doc (`docs/`, `README.md`, runbooks) or architecture/behavior changes in scope; otherwise stage a reviewable proposal with `propose_change`.

1. **Voice or mobile brainstorms:** call `capture_brainstorm` with concrete `decisions`, `rejected_alternatives`, `specifics_and_numbers`, `open_questions`, and `follow_up_tickets` (`title`, `priority`, `owner`, `tracker`) — never dump just a 1-line recap or full raw transcript. Read back the concise `voice_confirmation`.
2. **Structured facts / observations:** when reporting a fact with evidence (e.g., a deploy, commit, decision, or service state), call `ingest_observation` with source lineage. If claims conflict, call `reconcile_claims` (`list_conflicts` or `propose_resolution`) so a human can review — never claim to override locked facts.
3. **Pages:** call `find_affected_pages` (when you have changed files/repo) or `search_knowledge` first. If a page on the topic exists, `read_page` it and `update_page` it with its current `expected_revision` instead of creating a duplicate. Otherwise `create_page` under `wiki/<workspace>/`, with a clear title and concise Markdown. Keep every `<!-- distral:lock --> ... <!-- /distral:lock -->` (and legacy `<!-- human:lock --> ... <!-- /human:lock -->`) block verbatim.
4. Pass `authorization_basis` with `mode: "user_directed"` and a one-line `user_intent_summary` when asked, or `mode: "scoped_task_policy"` (`policy_id: "coding-agent-docs"`, `task_ref: "<PR/issue/branch>"`) when docs are in scope. Attach structured `sources` for any PR, commit, or issue cited.
5. Use `propose_change` instead (which waits for review in Review & Activity) when docs were not in scope, when the change is large or needs teammate review, when credentials are `PROPOSALS_ONLY`, when routing is uncertain, or when targeting `/docs/specs/`.
6. Report the page path and revision. On `REVISION_CONFLICT`, read the page again, merge your change with what's there and retry.

Never save whole chat transcripts, secrets or credentials.
