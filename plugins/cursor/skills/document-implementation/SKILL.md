---
name: document-implementation
description: Record what was built, decided, observed, or brainstormed in Distral Docs (decisions, rationale, architecture, implementation notes, tests, limitations, follow-up tickets) once a change or discussion is done. Use when the user asks to document, write up, capture a brainstorm, or save the work to Distral, and after completing a code or repo-doc change whose topic already lives in Distral Docs.
---

# Document implementation in Distral Docs

Distral is the team's canonical knowledge base. Keep it in sync with repo docs (`docs/`, `README.md`, runbooks) and architecture, API, infrastructure, or operational changes: update matching pages directly when docs are in scope (or when the user asked), and stage a reviewable proposal otherwise.

## 1. Choose the right write workflow

- **Page creation or update (code, specs, decisions, runbooks):** call `find_affected_pages` (with `repo` and changed `files` to match `code_paths` globs) and `search_knowledge` for the feature, component and ticket id, then `read_page` the best matches (supports batch `page_paths`/`page_ids`, up to 10 pages, plus `compact: true`) and note each `revision`. Update an existing page when one covers the topic; create a new page only for a genuinely new topic (or call `suggest_route` when unsure). Attach `code_paths` globs on architecture/guide/runbook pages so future edits match deterministically. Call `get_schema` once before writing so page types, properties and relations are valid.
- **Bootstrapping `code_paths` for a repo:** when asked to map a repository to Distral Docs (or when `find_affected_pages` returns `mapped_pages_count: 0`), inspect the repo layout, call `list_pages` and `read_page` on active technical pages, and save repo-qualified `code_paths` globs (e.g. `my-repo:src/auth/**`) via `update_page`, leaving index/overview pages unmapped.
- **Comments & notifications:** when responding to `@mentions` or review threads, check `list_notifications`, reply with `add_comment` (`reply_to`), resolve with `resolve_comment`, and clear with `mark_notifications_read`.
- **Migrating existing docs:** call `list_import_sources`, run `import_documents` in dry-run mode first, and track progress with `get_import_status`.
- **Voice or mobile brainstorm capture:** call `capture_brainstorm` with concrete `decisions`, `rejected_alternatives`, `specifics_and_numbers`, `open_questions`, and `follow_up_tickets` (`title`, `priority`, `owner`, `tracker`). Never pass only a brief 1-line recap or dump raw transcripts unless asked. Confirm back using the returned `voice_confirmation` (and use `extract_actions` with `compact: true` to read back tickets for Linear, Jira, or GitHub).
- **Structured facts & conflicting evidence:** when recording a verifiable fact about an entity (service, database, infrastructure, decision) with source evidence, call `ingest_observation` with source lineage instead of blindly overwriting disputed pages. Use `reconcile_claims` (`list_conflicts` or `propose_resolution`) to inspect unresolved disputes or propose resolutions for human review — never claim to override locked facts or self-verify claims.

## 2. Write concise, structured Markdown

Never paste the chat transcript or large diffs. Use the sections that apply:

- **Summary**: one or two sentences on what changed and why.
- **Decision and rationale**: what was chosen, the alternatives considered, and why this one won. If it replaces an earlier decision, say which.
- **Architecture / implementation notes**: components touched, key files (`path/to/file.ts`), data flow, configuration changes and migrations.
- **Tests and evidence**: what was run and the result, plus links to the PR, commit or CI run.
- **Limitations and follow-ups**: known gaps, risks and next steps, with ticket ids.

Choose `page_type` from the schema (`decision` for a choice, `architecture` for system shape, `spec`, `guide`, `runbook`, `note`, `reference`). Add `source_refs` for the PR, commits and tickets. Record status, owner and dates as properties, and connections (`implements`, `depends_on`, `decided_in`) as typed relations rather than prose.

## 3. Write safely

- Every write needs `authorization_basis`:
  - **Direct update (`update_page` / `create_page`):** when the user asked to record the work, use `{ "mode": "user_directed", "user_intent_summary": "<what the user asked you to record, in their terms>" }`. When finishing a task with doc or architecture changes in scope, you may use the built-in scoped task policy `{ "mode": "scoped_task_policy", "policy_id": "coding-agent-docs", "task_ref": "<PR/issue/branch>" }`.
  - **Proposal (`propose_change`):** use `propose_change` instead of direct writes when the user did not ask for doc updates, when targeting `/docs/specs/`, when credentials return `PROPOSALS_ONLY`, or when page routing is uncertain — so a human reviews it in Review & Activity.
- Always attach structured `sources` for every PR, commit, issue, or URL cited in `content_markdown` (not just inline text).
- `update_page` needs `expected_revision` from your latest read. On `REVISION_CONFLICT`, re-read the page, merge your changes with what's there now, and retry. Never overwrite someone else's edit.
- Keep every `<!-- distral:lock --> ... <!-- /distral:lock -->` (and legacy `<!-- human:lock --> ... <!-- /human:lock -->`) block exactly as it is.
- Never write directly under `/docs/specs/` as an agent; use `propose_change` for human review.
- Use `link_pages` to connect the new or updated page to related pages you found in step 1.
- On `ONTOLOGY_VIOLATION`, fix the fields it lists using the allowed values and retry.
- If the server returns a proposal instead of applying the change, tell the user it's waiting for review in the Distral web app.

## 4. Report back

Reply with the page path(s), observation ID(s), or proposal ID(s) created or updated, one line on what each now records, and anything you left out on purpose.
