---
name: recall-context
description: Look up what Distral Docs already records about the code, feature, or environment at hand (decisions, architecture, specs, runbooks, reconciled facts) before planning or changing it. Use at the start of non-trivial work in a codebase whose team keeps knowledge in Distral.
---

# Recall context from Distral Docs

Before you plan or change anything non-trivial, check what the team has already decided and what facts are currently believed, so you build on the canonical record instead of contradicting it.

1. Pick 2–4 search terms from the task: the feature, component, service or ticket id, plus any domain words the user used.
2. Call `search_knowledge` with each term (`limit` 5–8; pass `compact: true` for voice or mobile sessions). Add `workspace` if the user or the repo names one.
3. `read_page` the few results that bear on the task (supports `compact: true`, and batch `page_paths`/`page_ids` up to 10 pages in one call). Prefer pages with `page_type` `decision`, `architecture` or `spec`, and status `active`. Treat `superseded` pages as history only.
4. For current infrastructure/service state, historical beliefs, or conflicting claims across assistants, call `query_knowledge` (modes: `entities`, `current_claims`, `historical_belief`, `valid_at`, `diff_beliefs`, `related`) and `explain_claim` to inspect 5D evidence, independent lineages, supersession chains, and open conflicts.
5. Call `extract_actions` (`compact: true` for voice/mobile) when you need deduplicated follow-up tickets or unchecked tasks from a page. In collaborative sessions, check `list_notifications` for `@mentions` (answer with `add_comment` / `reply_to`, resolve with `resolve_comment`, clear with `mark_notifications_read`).
6. Note each page's `revision`, `verification_status`, and returned `audit_receipt` metadata; you'll need `revision` if you later update that page.
7. Tell the user in two or three lines what you found that constrains the work (for example "Auth decision 2026-11: sessions are server-side; don't add JWT cookies"), with the page paths and any unresolved conflicts. If nothing relevant exists, say so in one line and carry on.

Don't write to Distral in this skill. If you find a page that's wrong, disputed, or out of date, mention it and offer to submit an observation (`ingest_observation`) or update it after the work.
