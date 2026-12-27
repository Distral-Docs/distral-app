# Distral Docs Sync Rule

When working in a repository whose team keeps knowledge in Distral Docs:

## Recall before non-trivial work

- Before planning or editing code, call `search_knowledge` with 2–4 task keywords and `read_page` on active `decision`, `architecture`, or `spec` matches. Check `query_knowledge` / `explain_claim` for current facts or open conflicts, and note each page's `revision` and `verification_status`.

## Keep Distral Docs in sync when work completes

Whenever you update repository documentation (`docs/`, `README.md`, runbooks) or change architecture, APIs, infrastructure, or operational behavior, call `find_affected_pages` (passing `repo` and changed `files` to match `code_paths` globs) or `search_knowledge` and `read_page` for matching canonical pages before finishing:

- **Direct update (`update_page`) when docs are in scope:** use this when the task includes an "update docs" step, implements an architecture or operational behavior change with docs in scope, or was explicitly requested by the user. Pass `expected_revision` from your latest read, attach structured `sources` (PR, commit, or issue references), preserve every `<!-- distral:lock --> ... <!-- /distral:lock -->` (and legacy `<!-- human:lock --> ... <!-- /human:lock -->`) block verbatim, and set `authorization_basis` to `{ "mode": "user_directed", "user_intent_summary": "..." }` (when asked) or `{ "mode": "scoped_task_policy", "policy_id": "coding-agent-docs", "task_ref": "<PR/issue/branch>" }`.
- **Stage a proposal (`propose_change`) otherwise:** use this when the user did not ask for doc updates, when targeting `/docs/specs/`, when the server returns `PROPOSALS_ONLY`, or when page routing is uncertain — so the change appears in Review & Activity for human approval.
- Avoid creating duplicate pages when an existing page covers the topic (update it instead, or call `suggest_route` when unsure).
- Never dump full chat transcripts, large diffs, or secrets. On `REVISION_CONFLICT`, re-read the page, merge your changes, and retry.
- Report the updated page path(s) and revision SHA(s), or proposal ID(s), in your final response.
