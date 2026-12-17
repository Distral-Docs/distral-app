---
name: use-distral
description: Use Distral Docs, the user's shared knowledge base, to look up what their team already recorded (decisions, runbooks, notes) and to save new knowledge when the user asks. Use when the user mentions Distral, asks what was decided or documented, or asks to save, document or write something up.
---

# Use Distral Docs

Distral Docs is the user's canonical knowledge base. Pages are Markdown, versioned, and shared with their team.

## Look things up

1. Call `search_knowledge` with 1–3 specific terms from the question.
2. `read_page` the results that matter, then answer from what the pages say. Name the pages you used.
3. If nothing relevant exists, say so. Don't invent content or page paths.

## Save only when asked

Write to Distral only when the user asks in this conversation to save, document, record or update something.

1. Search first. If a page on the topic exists, `read_page` it and `update_page` it with its current `expected_revision` instead of creating a duplicate.
2. Otherwise `create_page` under `wiki/<workspace>/`, with a clear title and concise Markdown: the decision or fact, why, sources, open questions.
3. Pass `authorization_basis` with `mode: "user_directed"` and a one-line `user_intent_summary` of what the user asked.
4. If the change is large or the user wants a teammate to check it, use `propose_change` instead, which waits for review.
5. Report the page path and revision. On `REVISION_CONFLICT`, read the page again, merge your change with what's there and retry.

Never save whole chat transcripts, secrets or credentials.
