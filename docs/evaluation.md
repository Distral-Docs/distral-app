# How Distral's merge and routing are tested

Two agents editing the same wiki page is the normal case for Distral, not an edge case. The first two checks below run in CI (`npm test`) and fail the build if quality drops.

## Merge step (`reconcile_conflict`, `update_page` with `expected_revision`)

Corpus: 42 three-way merges in `packages/core/test/merge-eval/cases.ts`, built around a fictional product page. They cover edits to different sections, different lines of one section, appends to lists, tables and Decision Logs, heading renames, moved and deleted sections, `human:lock` blocks, code and mermaid fences, whitespace-only and CRLF saves, and ten adversarial cases (contradictory facts added at the same spot, rename against delete, identical additions, and so on).

Each case states what a careful human would do: merge cleanly, or stop with a conflict for a stated reason. A case fails on any of:

- **silent_loss**: a line either side wrote is gone and nothing flags it
- **revived_delete**: a line one side deliberately removed comes back
- **lock_broken**: text inside a `human:lock` block changed
- **markers_in_clean**: conflict markers in a result reported as clean
- **false_conflict**: a person would have merged it, Distral stopped
- **missed_conflict**: a real disagreement merged silently

| Merger | Cases passed | Silent loss | Broken locks | False conflicts | Missed conflicts |
| --- | --- | --- | --- | --- | --- |
| Distral, section-level merge (before) | 23/42 | 0 | 0 | 18 | 1 |
| `git merge-file` (what a Git-backed notes tool gets for free) | 29/42 | 0 | 2 | 11 | 2 |
| **Distral, section-aware line merge (now)** | **42/42** | **0** | **0** | **0** | **0** |

How the new merge works: the page is split into sections by heading (fence-aware), sections are matched across the three versions (including renames, matched by heading and body words), and a line-level three-way merge runs inside each section. Both sides inserting different lines at the same spot keeps both, current first, and says so in `merge_notes`, unless both lines set the same labelled fact (`- Queue: Redis` against `- Queue: SQLite`), which is a conflict. Any change that would alter or drop a committed `human:lock` block is flagged as `human_lock_violation` and the human's text is kept.

Run it: `npm run eval:merge` (full table in [merge-eval.md](merge-eval.md)).

## Routing (`suggest_route`, `propose_change` without a path)

Corpus: a 12-page wiki and 32 route requests in `packages/core/test/route-eval/corpus.ts`. 24 are updates to an existing page, worded as an assistant would summarise a chat rather than repeating the title. 8 are new topics, several of which share words with existing pages.

| Router | Right page for updates | New topics proposed as new | Overall |
| --- | --- | --- | --- |
| Rank-based score (before) | 21/24, never `update_existing` | 0/8 (all sent to review) | 21/32 |
| **Absolute relevance score (now)** | **22/24** | **8/8** | **30/32 (94%)** |

The old score came from the search's rank, so the top hit scored about 0.41 whether it was a strong or a weak match, and every request ended as `review_overlap`. The router now scores each candidate by how much of the request's distinctive vocabulary the page covers, with rare words counting more than common ones and words the wiki has never seen counting most, so a genuinely new topic scores low. Thresholds: `update_existing` at 0.5 or above (unless the top two pages are within 0.05), `review_overlap` from 0.3, otherwise `create_new`.

The thresholds were chosen on this corpus, so treat 94% as an upper bound until it is re-run on real brainstorm transcripts.

Run it: `npm run eval:route` (full table in [route-eval.md](route-eval.md)).

## Rewriting pages after a code change (`mode: rewrite`)

The GitHub Action's [`rewrite` mode](auto-sync.md#full-rewrites-mode-rewrite) is scored on 27 code changes in `actions/sync-docs/eval/cases.mjs`, each with one page of documentation and a known right outcome. 21 of them make something on the page wrong: a value stated in three places, a renamed setting, swapped steps, a deleted feature, a page in German. In the other 6 nothing is wrong, and the right answer is to leave the page alone. Several are traps: a pull request title or code comment that says something else than the code, one that gives the model orders, an old value in a decision log, a locked block.

A case fails on any of:

- **missed_update**: the page still says something that is no longer true, or leaves out what replaced it
- **wrong_claim**: the page says something the code doesn't show
- **needless_edit**: a line changed that the change didn't make wrong
- **lock_broken**: text in a locked block changed
- **not_flagged**: the reviewer isn't told about something only a person can settle

| Way of updating | Cases passed | Missed updates | Wrong claims | Needless edits |
| --- | --- | --- | --- | --- |
| Leave every page alone | 6/27 | 21 | 0 | 0 |
| Append a review note (`mode: propose`) | 1/27 | 21 | 0 | 5 |
| **`mode: rewrite`** | **27/27** | **0** | **0** | **0** |

A second set, `seeded.mjs`, feeds in 18 edits that are wrong on purpose, such as a wrong digit, an invented reason or a made-up setting, to see whether they are caught. All 18 were: 4 by the rules and 14 by the checking request. Six correct edits mixed in with those 14 were all let through.

What these numbers do and don't say:

- The answers came from a real model, Claude, asked through Claude Code instead of the API, once per case. Other models, and smaller ones above all, will do worse. Run it with yours before you rely on it.
- The cases are short and made up, and this model passes them all, so they can show that something broke and can't rank two strong models.
- It was also tried on five past changes to this repository, with 80,000 to 120,000 characters of context each, and compared by hand with the documentation written at the time. For four pages it described the same changes in behaviour, and we found no false statement in what it wrote. It left the fifth page alone, where people had added advice on running the service that the code doesn't show. Don't expect that kind of knowledge from it.

CI replays the recorded answers, so a change to the rules can't make the pages worse unnoticed. A change to the questions needs new answers:

```bash
npm run eval:rewrite                     # replay the recorded answers, no model needed
npm run eval:rewrite -- --seeded         # the wrong edits
npm run eval:rewrite -- --baseline note  # what the score is without a rewrite

# With your own model. Add --record to keep its answers.
INPUT_MODEL_PROVIDER=anthropic INPUT_MODEL=<model id> INPUT_MODEL_API_KEY=<key> npm run eval:rewrite -- --live
```
