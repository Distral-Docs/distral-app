# Distral Docs

Distral is the team's canonical, Git-backed Markdown knowledge base. Use the `distral` MCP tools to recall prior decisions before planning and to record outcomes only when the user directs you to save them.

## Recalling context (before non-trivial work)

1. Pick 2–4 search terms from the task (feature, component, service, or ticket ID) and call `search_knowledge` (`limit` 5–8). Add `workspace` if the user or repo names one.
2. Call `read_page` on the most relevant results, preferring `page_type` `decision`, `architecture`, or `spec` with status `active` (treat `superseded` pages as history only).
3. Note each page's `revision` in case you update it later.
4. Summarize any constraints you found in 2–3 lines with page paths. Do not write to Distral during recall.

## Documenting work (only when the user asks)

1. `search_knowledge` and `read_page` to find whether an existing page should be updated (or call `suggest_route` when unsure). Call `get_schema` once before writing so page types, properties, and relations are valid.
2. Write concise, structured Markdown (Summary, Decision and rationale, Architecture / implementation notes, Tests and evidence, Limitations and follow-ups). Never paste chat transcripts or large diffs.
3. Every write must include `authorization_basis`: `{ "mode": "user_directed", "user_intent_summary": "<what the user asked you to record, in their terms>" }`.
4. Pass `expected_revision` on `update_page`, preserve every `<!-- human:lock --> ... <!-- /human:lock -->` block verbatim, and use `link_pages` to connect related pages. If the server returns a proposal instead of applying directly, tell the user it is waiting for review in the Distral web app.
