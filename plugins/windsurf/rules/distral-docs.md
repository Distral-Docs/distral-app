# Distral Docs

When working in a repository whose team uses Distral Docs:

- Before non-trivial planning or edits, call `search_knowledge` with 2-4 task keywords and `read_page` on active `decision`, `architecture`, or `spec` matches. Note each page's `revision`.
- When the user asks to document what was built or decided, call `get_schema`, search for an existing page to update before creating a new one, preserve every `<!-- human:lock --> ... <!-- /human:lock -->` block verbatim, and pass `authorization_basis: { "mode": "user_directed", "user_intent_summary": "..." }` and `expected_revision` on updates.
- Never overwrite conflicts blindly; re-read, merge, and retry (or inform the user if a proposal awaits review).
