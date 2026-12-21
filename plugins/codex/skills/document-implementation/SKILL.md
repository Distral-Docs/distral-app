---
name: document-implementation
description: Record what was built or decided in Distral Docs (decisions, rationale, architecture, implementation notes, tests, limitations, follow-ups) once a change is done. Use when the user asks to document, write up or save the work to Distral, or after finishing a change they asked to have recorded.
---

# Document implementation in Distral Docs

Distral is the team's canonical knowledge base. The user directs what gets saved, so write only when the user asked for it in this session, and say what you'll record before you write.

## 1. Find where it belongs

1. `search_knowledge` for the feature, component and ticket id.
2. `read_page` the best matches and note each `revision`.
3. If an existing page covers this topic, update it. Create a new page only for a genuinely new topic. When unsure, call `suggest_route` with a short summary and follow its target if it's sensible.
4. Call `get_schema` once before writing so page types, properties and relations are valid.

## 2. Write concise, structured Markdown

Never paste the chat transcript or large diffs. Use the sections that apply:

- **Summary**: one or two sentences on what changed and why.
- **Decision and rationale**: what was chosen, the alternatives considered, and why this one won. If it replaces an earlier decision, say which.
- **Architecture / implementation notes**: components touched, key files (`path/to/file.ts`), data flow, configuration changes and migrations.
- **Tests and evidence**: what was run and the result, plus links to the PR, commit or CI run.
- **Limitations and follow-ups**: known gaps, risks and next steps, with ticket ids.

Choose `page_type` from the schema (`decision` for a choice, `architecture` for system shape, `spec`, `guide`, `runbook`, `note`, `reference`). Add `source_refs` for the PR, commits and tickets. Record status, owner and dates as properties, and connections (`implements`, `depends_on`, `decided_in`) as typed relations rather than prose.

## 3. Write safely

- Every write needs `authorization_basis`: `{ "mode": "user_directed", "user_intent_summary": "<what the user asked you to record, in their terms>" }`.
- `update_page` needs `expected_revision` from your latest read. On `REVISION_CONFLICT`, re-read the page, merge your changes with what's there now, and retry. Never overwrite someone else's edit.
- Keep every `<!-- human:lock --> ... <!-- /human:lock -->` block exactly as it is.
- Use `link_pages` to connect the new or updated page to related pages you found in step 1.
- On `ONTOLOGY_VIOLATION`, fix the fields it lists using the allowed values and retry.
- If the server returns a proposal instead of applying the change, tell the user it's waiting for review in the Distral web app.

## 4. Report back

Reply with the page path(s) you created or updated, one line on what each now records, and anything you left out on purpose.
