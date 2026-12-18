---
name: recall-context
description: Look up what Distral Docs already records about the code or feature at hand (decisions, architecture, specs, runbooks) before planning or changing it. Use at the start of non-trivial work in a codebase whose team keeps knowledge in Distral.
---

# Recall context from Distral Docs

Before you plan or change anything non-trivial, check what the team has already decided, so you build on the canonical record instead of contradicting it.

1. Pick 2–4 search terms from the task: the feature, component, service or ticket id, plus any domain words the user used.
2. Call `search_knowledge` with each term (`limit` 5–8). Add `workspace` if the user or the repo names one.
3. `read_page` the few results that bear on the task. Prefer pages with `page_type` `decision`, `architecture` or `spec`, and status `active`. Treat `superseded` pages as history only.
4. Note each page's `revision`; you'll need it if you later update that page.
5. Tell the user in two or three lines what you found that constrains the work (for example "Auth decision 2026-11: sessions are server-side; don't add JWT cookies"), with the page paths. If nothing relevant exists, say so in one line and carry on.

Don't write to Distral in this skill. If you find a page that's wrong or out of date, mention it and offer to update it after the work.
