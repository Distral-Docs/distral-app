# Distral Docs

When working in a repository whose team uses Distral Docs:

- Before non-trivial planning or edits, call `search_knowledge` with 2-4 task keywords (`compact: true` for brief/voice sessions) and `read_page` on active `decision`, `architecture`, or `spec` matches. Check `query_knowledge` / `explain_claim` for current reconciled facts or disputes, and `extract_actions` to list follow-up tickets. Note each page's `revision` and `verification_status`.
- When the user asks to document what was built or decided, call `get_schema`, search for an existing page to update before creating a new one, preserve every `<!-- distral:lock --> ... <!-- /distral:lock -->` (and legacy `<!-- human:lock --> ... <!-- /human:lock -->`) block verbatim, never mutate `/docs/specs/` directly, and pass `authorization_basis: { "mode": "user_directed", "user_intent_summary": "..." }` and `expected_revision` on updates.
- For structured factual assertions with evidence, call `ingest_observation` (and `reconcile_claims` to inspect conflicts or propose resolutions for human review). For spoken/mobile brainstorms, call `capture_brainstorm` with concrete decisions, numbers, rejected alternatives, and follow-up tickets.
- Never overwrite conflicts blindly; re-read, merge, and retry (or inform the user if a proposal awaits review).
