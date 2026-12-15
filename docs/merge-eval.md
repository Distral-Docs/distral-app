# Merge-step evaluation

Corpus: 42 three-way merges (packages/core/test/merge-eval/cases.ts).

## Distral reconciler: 42/42 cases pass

| Failure | Cases |
| --- | --- |
| silent_loss | 0 |
| revived_delete | 0 |
| lock_broken | 0 |
| markers_in_clean | 0 |
| false_conflict | 0 |
| missed_conflict | 0 |
| wrong_reason | 0 |
| wrong_result | 0 |

| Case | Expected | Got | Failures |
| --- | --- | --- | --- |
| sep-01 Two agents edit different sections | clean | clean | pass |
| sep-02 Incoming adds a new section in the middle; current edits another | clean | clean | pass |
| sep-03 Both agents add different new sections at the end | clean | clean | pass |
| sep-04 Incoming deletes an obsolete section; current did not touch it | clean | clean | pass |
| sep-05 Incoming is identical to base (no-op save) while current changed | clean | clean | pass |
| same-01 Same section, different lines (agents document separate issues) | clean | clean | pass |
| same-02 Same line changed to different values (threshold disagreement) | conflict | conflict | pass |
| same-03 Same line changed identically by both agents | clean | clean | pass |
| same-04 Both agents append a bullet to the same list | clean | clean | pass |
| same-05 Incoming deletes a line that current edited | conflict | conflict | pass |
| same-06 Same paragraph, adjacent lines edited by both | clean | clean | pass |
| same-07 Incoming deletes a section that current edited | conflict | conflict | pass |
| same-08 Both agents rewrite the whole section differently | conflict | conflict | pass |
| struct-01 Current renames a heading; incoming edits that section body | clean | clean | pass |
| struct-02 Incoming renames a heading; current edits that section body | clean | clean | pass |
| struct-03 Current reorders sections; incoming edits a moved section | clean | clean | pass |
| struct-04 Both agents add a section with the same heading but different content | conflict | conflict | pass |
| struct-05 Duplicate subheadings under different parents edited by each side | clean | clean | pass |
| struct-06 Incoming inserts a new duplicate-named subsection before existing ones | clean | clean | pass |
| struct-07 Preamble edited by both on different lines | clean | clean | pass |
| lock-01 Incoming rewrites text inside a human:lock block | conflict | conflict | pass |
| lock-02 Incoming edits next to a lock; lock untouched | clean | clean | pass |
| lock-03 Incoming deletes the whole locked section | conflict | conflict | pass |
| md-01 Heading-like lines inside a code fence; code and prose edited separately | clean | clean | pass |
| md-02 Mermaid diagram edited by incoming, prose below edited by current | clean | clean | pass |
| md-03 Both agents add a different row to the same table | clean | clean | pass |
| md-04 Same table cell changed to different prices | conflict | conflict | pass |
| dec-01 Incoming replaces a decision and logs it; current adds an unrelated row | clean | clean | pass |
| dec-02 Both agents append different entries to the Decision Log | clean | clean | pass |
| dec-03 Incoming renames a term across the page; current edits one of those sections elsewhere | clean | clean | pass |
| fmt-01 Current only changed whitespace; incoming made a real edit in that section | clean | clean | pass |
| fmt-02 Incoming arrives with Windows line endings and one real edit | clean | clean | pass |
| adv-01 Both agents insert a contradictory decision at the same spot | conflict | conflict | pass |
| adv-02 Both agents append a different paragraph to the end of one section | clean | clean | pass |
| adv-03 Incoming moves a paragraph to another section; current edited that paragraph | conflict | conflict | pass |
| adv-04 Both agents delete the same stale line | clean | clean | pass |
| adv-05 Current deletes a section; incoming adds a new section right after it | clean | clean | pass |
| adv-06 Both agents delete different bullets from one list | clean | clean | pass |
| adv-07 A human edited inside the lock; incoming edits elsewhere | clean | clean | pass |
| adv-08 Incoming renames a heading; current deleted that section | conflict | conflict | pass |
| adv-09 Both agents add the identical new section | clean | clean | pass |
| adv-10 Long section: incoming edits first and last lines, current edits the middle | clean | clean | pass |

## Baseline: git merge-file: 29/42 cases pass

| Failure | Cases |
| --- | --- |
| silent_loss | 0 |
| revived_delete | 0 |
| lock_broken | 2 |
| markers_in_clean | 0 |
| false_conflict | 11 |
| missed_conflict | 2 |
| wrong_reason | 0 |
| wrong_result | 0 |

| Case | Expected | Got | Failures |
| --- | --- | --- | --- |
| sep-01 Two agents edit different sections | clean | clean | pass |
| sep-02 Incoming adds a new section in the middle; current edits another | clean | clean | pass |
| sep-03 Both agents add different new sections at the end | clean | conflict | false_conflict |
| sep-04 Incoming deletes an obsolete section; current did not touch it | clean | clean | pass |
| sep-05 Incoming is identical to base (no-op save) while current changed | clean | clean | pass |
| same-01 Same section, different lines (agents document separate issues) | clean | clean | pass |
| same-02 Same line changed to different values (threshold disagreement) | conflict | conflict | pass |
| same-03 Same line changed identically by both agents | clean | clean | pass |
| same-04 Both agents append a bullet to the same list | clean | conflict | false_conflict |
| same-05 Incoming deletes a line that current edited | conflict | conflict | pass |
| same-06 Same paragraph, adjacent lines edited by both | clean | conflict | false_conflict |
| same-07 Incoming deletes a section that current edited | conflict | conflict | pass |
| same-08 Both agents rewrite the whole section differently | conflict | conflict | pass |
| struct-01 Current renames a heading; incoming edits that section body | clean | clean | pass |
| struct-02 Incoming renames a heading; current edits that section body | clean | clean | pass |
| struct-03 Current reorders sections; incoming edits a moved section | clean | clean | pass |
| struct-04 Both agents add a section with the same heading but different content | conflict | conflict | pass |
| struct-05 Duplicate subheadings under different parents edited by each side | clean | clean | pass |
| struct-06 Incoming inserts a new duplicate-named subsection before existing ones | clean | clean | pass |
| struct-07 Preamble edited by both on different lines | clean | conflict | false_conflict |
| lock-01 Incoming rewrites text inside a human:lock block | conflict | clean | lock_broken, missed_conflict |
| lock-02 Incoming edits next to a lock; lock untouched | clean | clean | pass |
| lock-03 Incoming deletes the whole locked section | conflict | clean | lock_broken, missed_conflict |
| md-01 Heading-like lines inside a code fence; code and prose edited separately | clean | clean | pass |
| md-02 Mermaid diagram edited by incoming, prose below edited by current | clean | clean | pass |
| md-03 Both agents add a different row to the same table | clean | conflict | false_conflict |
| md-04 Same table cell changed to different prices | conflict | conflict | pass |
| dec-01 Incoming replaces a decision and logs it; current adds an unrelated row | clean | clean | pass |
| dec-02 Both agents append different entries to the Decision Log | clean | conflict | false_conflict |
| dec-03 Incoming renames a term across the page; current edits one of those sections elsewhere | clean | conflict | false_conflict |
| fmt-01 Current only changed whitespace; incoming made a real edit in that section | clean | conflict | false_conflict |
| fmt-02 Incoming arrives with Windows line endings and one real edit | clean | conflict | false_conflict |
| adv-01 Both agents insert a contradictory decision at the same spot | conflict | conflict | pass |
| adv-02 Both agents append a different paragraph to the end of one section | clean | conflict | false_conflict |
| adv-03 Incoming moves a paragraph to another section; current edited that paragraph | conflict | conflict | pass |
| adv-04 Both agents delete the same stale line | clean | clean | pass |
| adv-05 Current deletes a section; incoming adds a new section right after it | clean | conflict | false_conflict |
| adv-06 Both agents delete different bullets from one list | clean | clean | pass |
| adv-07 A human edited inside the lock; incoming edits elsewhere | clean | clean | pass |
| adv-08 Incoming renames a heading; current deleted that section | conflict | conflict | pass |
| adv-09 Both agents add the identical new section | clean | clean | pass |
| adv-10 Long section: incoming edits first and last lines, current edits the middle | clean | clean | pass |

## Failure details (Distral)

