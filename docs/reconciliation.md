# Knowledge Reconciliation Engine

This document describes Distral's model-agnostic Knowledge Reconciliation Engine across all six milestones: **canonical knowledge model and persistence (M001)**, **ingestion and normalization (M002)**, **entity resolution, claim matching, and deterministic conflict policies (M003)**, **5D evidence scoring, explainability, human governance, and Option A Markdown projection (M004)**, **MCP and authenticated REST integration (M005)**, and **synthetic benchmarking, concurrency, and failure recovery (M006)** — plus the **Facts & Conflicts** Web UI (`/reconciliation`) and PAT-only `evidence:operational` trust boundary shipped in `v0.16.0`.

> **Design decisions:** See [ADR-0001](adr/0001-reconciliation-storage-and-projection.md) (storage & projection) and [ADR-0002](adr/0002-evidence-lineage-and-conservative-reconciliation.md) (evidence lineage & conservative reconciliation).

## 1. Five Canonical Primitives

Schemas and validators live in [`packages/shared/src/reconciliation.ts`](../packages/shared/src/reconciliation.ts); SQLite persistence lives in [`packages/core/src/reconciliation/`](../packages/core/src/reconciliation/).

| Primitive | Table(s) | Purpose |
| --- | --- | --- |
| **Entity** | `rec_entities`, `rec_entity_aliases` | Real-world subjects (`project`, `repository`, `service`, `database`, `infrastructure`, `person`, `organization`, `decision`, `requirement`, `document`) with stable `ent_...` IDs, optional unique `external_key` per workspace, optional `wiki_page_path` (kept in sync via `knowledge.onPageMoved`), optimistic `version`, and intentionally non-unique `alias_norm` lookup so ambiguous aliases are detected rather than collapsed. |
| **Claim** | `rec_claims` | Independently addressable assertions `(entity_id, predicate, scope_key, value_hash)` with `predicate_category`, `cardinality` (`single_valued` / `multi_valued`), explicit `state`, bi-temporal fields, human-lock fields, and optimistic `version`. |
| **Evidence** | `rec_evidence`, `rec_claim_evidence` | Immutable, content-addressed supporting/contradicting/contextualizing records linked to claims with a `stance` (`supports`, `contradicts`, `contextualizes`), optional 5-dimension evaluation snapshot, and full lineage tracking (`derived_from_evidence_id`, `root_source_hash`, `origin_kind`). |
| **Relationship** | `rec_relationships` | Typed edges between entities and/or claims (`supports`, `contradicts`, `supersedes`, `derived_from`, `depends_on`, `refines`, `duplicates`, `related_to`). |
| **State** | `rec_claims.state`, `rec_conflicts.status`, `rec_events` | Explicit, validated claim and conflict lifecycle state machines recorded in the append-only `rec_events` ledger. |

Supporting operational tables in `state.db`:
- `rec_observations`: Immutable incoming observation records with idempotency key (`UNIQUE(workspace, client, idempotency_key)`), SHA-256 `content_sha256`, `intake_mode` (`structured`, `unstructured_raw`, `hybrid`), conditional `status`, and `pipeline_stage_reached`.
- `rec_conflicts`: Independently tracked conflicts (`contradiction`, `ambiguous_entity`, `human_lock_blocked`, `temporal_overlap`) with their own lifecycle (`open`, `under_review`, `resolved`, `dismissed`, `reopened`) and optional `proposal_id` link into `proposals`.
- `rec_events`: Append-only explainability and belief-history ledger ordered by monotonic `seq INTEGER PRIMARY KEY AUTOINCREMENT`. Every claim mutation records a complete `ClaimBeliefSnapshot` in `snapshot_json`.
- `rec_outbox`: Transactional outbox for crash-safe downstream Markdown/Git projection (Option A, implemented in M004).

## 2. Bi-Temporal Model & Historical Reconstruction

Distral distinguishes **real-world validity time** from **belief/recording time**:

- `valid_from` / `valid_until`: When a fact was true in the real world.
- `recorded_at` / `superseded_at`: When Distral learned the fact and when Distral replaced it.

Two distinct queries are supported directly by `ReconciliationStore`:
- **`reconstructBeliefAt(workspace, asOfRecorded, filter?)`**: Replays the latest `snapshot_json` per `claim_id` from `rec_events` where `recorded_at <= asOfRecorded`, breaking identical-timestamp ties causally by `seq DESC`.
- **`queryClaimsValidAt(workspace, asOfValid, filter?)`**: Returns claims whose real-world validity interval `[valid_from, valid_until)` covers `asOfValid`.

## 3. Evidence Lineage

To prevent multiple AI agents restating the same commit, ticket, or prior agent message from inflating corroboration:

- Every `rec_evidence` row carries `root_source_hash` and `origin_kind` (`primary`, `secondary`, `derived`, `agent_restatement`).
- When `derived_from_evidence_id` is supplied, the store verifies the parent exists in the **same workspace** and inherits its `root_source_hash`.
- Otherwise, `root_source_hash` is computed canonically from `source_ref` (`{ type, ref, url }`) when present, or falls back to `content_sha256`.
- `getClaimLineageSummary()` counts both `total_evidence` and `independent_lineages` (distinct `root_source_hash` values).

## 4. Independent Claim & Conflict State Machines

**Claim lifecycle (`CLAIM_STATE_TRANSITIONS`):**
- `proposed` → `verified`, `disputed`, `superseded`, `obsolete`, `unknown`
- `verified` → `disputed`, `superseded`, `obsolete`
- `disputed` → `verified`, `superseded`, `obsolete`, `unknown`
- `unknown` → `proposed`, `verified`, `obsolete`
- `superseded` → *(terminal)*
- `obsolete` → *(terminal)*

If `human_locked` is `true`, non-human transitions to `superseded` or `obsolete` are rejected with `HumanLockViolationError` (HTTP `409`). Locking or unlocking a claim via `setClaimHumanLock()` requires `isHuman: true` (otherwise `POLICY_VIOLATION`).

**Conflict lifecycle (`CONFLICT_STATE_TRANSITIONS`):**
- `open` → `under_review`, `resolved`, `dismissed`
- `under_review` → `open`, `resolved`, `dismissed`
- `resolved` → `reopened`
- `dismissed` → `reopened`
- `reopened` → `under_review`, `resolved`, `dismissed`

## 5. Conditional Pipeline States

Raw-text-only observations (`intake_mode: 'unstructured_raw'`) default to `status: 'extraction_required'` and `pipeline_stage_reached: 'ingested'`. The store rejects marking an `unstructured_raw` observation as `'reconciled'` unless it has progressed to `'conflict_resolved'` or `'projected'`.

## 6. SQLite Hardening & Migration Compatibility

`openStateDb()` enables:
- `PRAGMA journal_mode = WAL;`
- `PRAGMA foreign_keys = ON;`
- `PRAGMA busy_timeout = 5000;`

All `rec_*` tables are managed as an independent append-only component (`'reconciliation'`, version `1`) in `state.db` via [`migrations.ts`](../packages/core/src/migrations.ts), preserving existing `audit_log`, `proposals`, `page_comments`, and `page_shares` schemas and downgrade refusal (`SchemaTooNewError`).

## 7. M002 — Ingestion & Normalization (Stages 1 & 2)

Implemented in [`packages/core/src/reconciliation/evidence-blobs.ts`](../packages/core/src/reconciliation/evidence-blobs.ts), [`normalize.ts`](../packages/core/src/reconciliation/normalize.ts), and [`ingest.ts`](../packages/core/src/reconciliation/ingest.ts):

- **Pure deterministic normalizer (`normalizeObservationInput`)**:
  - Classifies intake mode automatically: `structured` (claims only), `hybrid` (claims + `raw_text`), or `unstructured_raw` (no claims; requires non-empty `raw_text`, `raw_metadata`, or `entities`).
  - Normalizes predicates (`normalizePredicateName`), infers `predicate_category` and `cardinality` deterministically, rejects inverted temporal bounds (`valid_until < valid_from`), canonicalizes scopes, normalizes `wiki_page_path` and aliases, and deduplicates identical intra-observation claim candidates while merging all attached evidence.
  - Rejects evidence declaring `origin_kind: 'primary'` together with `derived_from_evidence_id`.
- **Ingestion service (`IngestionService`)**:
  - Enforces `knowledge:write`, workspace write ACLs, and `authorization_basis` before any write.
  - **Anti-spoofing:** Rejects `evidence_kind: 'human_confirmation'` from non-human principals (`POLICY_VIOLATION`), and maps `source_kind: 'human'` from agents to `'agent_observation'`.
  - **Idempotency mismatch protection:** Checks `(workspace, client, idempotency_key)` before writing blobs or database rows. Identical replays return `deduplicated: true` without extra rows or audit entries; differing payloads with the same key fail with `VALIDATION_ERROR`.
  - **Conditional `extraction_required` contract:** Raw-text-only observations remain at `status: 'extraction_required'` and `pipeline_stage_reached: 'ingested'`, persist a primary raw evidence row, and return `extraction_instructions` containing `observation_id` and `parent_evidence_id` so the calling model can submit derived structured claims with `derived_from_evidence_id` intact. `structured` and `hybrid` observations advance to `status: 'normalized'`, `pipeline_stage_reached: 'normalized'`.
  - **Immutable auditability:** Records `reconciliation_ingest` entries in `audit_log` and verifies SHA-256 integrity on `readObservationRawPayload()`.
- **Content-addressed blob offload (`EvidenceBlobStore`)**:
  - Payloads larger than `64 KiB` (`MAX_INLINE_PAYLOAD_BYTES`) offload to `/data/evidence/<sha256[:2]>/<sha256>.json` using exclusive writes (`wx`) and SHA-256 verification on both duplicate writes and reads; `rec_observations.content_sha256` always stores the hash of the full canonical payload.

## 8. M003 — Entity Resolution, Claim Matching & Conflict Policies (Stages 3, 4 & 6)

Implemented in [`entity-resolver.ts`](../packages/core/src/reconciliation/entity-resolver.ts), [`claim-matcher.ts`](../packages/core/src/reconciliation/claim-matcher.ts), [`policy-engine.ts`](../packages/core/src/reconciliation/policy-engine.ts), and [`pipeline.ts`](../packages/core/src/reconciliation/pipeline.ts):

- **Deterministic entity resolution (`resolveEntityCandidate`)**:
  - Resolves strictly within `workspace` in order: `entity_id` → `external_key` → alias/canonical name (following `merged_into_entity_id` redirects with cycle guard, excluding `archived` entities, optionally narrowing by `entity_type` when multiple matches exist).
  - Never auto-merges on ambiguity: returns `outcome: 'ambiguous'`, opens an `ambiguous_entity` conflict, and marks the observation `needs_clarification` at `pipeline_stage_reached: 'entity_resolved'`.
- **Pure claim matching (`matchClaimCandidate`)**:
  - Compares active non-terminal claims in the same `scope_key` with overlapping half-open validity intervals `[valid_from, valid_until)` (`intervalsOverlap`).
  - Separates environments (`env=staging` vs `env=production`), disjoint validity windows, and `multi_valued` predicates (`depends_on`, etc.) without false conflicts.
- **Conservative deterministic policies (`policy-engine.ts`)**:
  - `isDirectAuthoritativeEvidence()` requires `origin_kind === 'primary'` and category-specific `evidence_kind` (`deployment_event`/`monitoring_event`/`api_response` for `runtime_state`; `monitoring_event` for `health`; `git_commit`/`pull_request` for `code_fact`; `human_confirmation` for decisions/ownership/architecture/requirements/general). Agent observations are never directly authoritative.
  - Corroborating agent observations keep claims `proposed` by default (`pol_corroborate_keep_state`) per ADR-0002.
  - Competing single-valued claims open a `contradiction` conflict (`pol_conservative_dispute`) unless authoritative non-stale evidence (or explicit human confirmation) permits supersession (`pol_authoritative_runtime_supersession`, `pol_human_supersession`, `pol_authoritative_supersedes_proposed`).
  - Stale older evidence arriving late is blocked from auto-superseding newer facts (`pol_stale_evidence_guard`).
  - Human-locked claims block non-human supersession (`pol_human_lock_guard`), opening a `human_lock_blocked` conflict. An agent's contradiction of a locked claim opens a conflict and leaves the claim's state alone.
  - **Facts a person verified are only replaced by a person** (`pol_human_verified_guard`), whatever evidence an agent declares. The agent's value is stored as `proposed`, and a `contradiction` conflict opens for review. This holds after the claim becomes `disputed` or the conflict is dismissed (`isClaimHumanVerified()` reads the evidence and event ledger, not the `verified_by` label).
  - Operational evidence can't replace a claim whose category is decision, requirement, ownership or architecture, and an agent can't relabel such a predicate as operational (`resolveAgentPredicateCategory()`).
  - `verified_by` is the signed-in subject, not the `actor` label in the request.
  - **Trust boundary (`evidence:operational` scope):** primary operational evidence (`deployment_event`, `monitoring_event`, `api_response`, `git_commit`, `pull_request`) only auto-verifies or supersedes claims when submitted by a human or a PAT holding `evidence:operational` (or `admin`). Interactive OAuth clients and ordinary AI agent tokens can never hold `evidence:operational` — if they declare primary operational evidence, it is stored as `proposed` and opens a conflict for review (`pol_untrusted_operational_evidence`). Even trusted `evidence:operational` tokens cannot replace human-verified (`pol_human_verified_guard`) or human-locked (`pol_human_lock_guard`) claims.
- **Pipeline orchestrator (`ReconciliationPipeline`)**:
  - Runs Stages 3, 4, and 6 inside one `state.db` transaction, stops early on `extraction_required` observations (`reconciled: false`), supports end-to-end idempotent replay, resolves open `contradiction` conflicts when corroborated claims are promoted by direct authoritative evidence, and enqueues `project_entity` outbox entries for mutated entities linked to a `wiki_page_path`.

## 9. M004 — 5D Evidence Evaluation, Explainability, Human Governance & Option A Projection

Implemented in [`evidence-eval.ts`](../packages/core/src/reconciliation/evidence-eval.ts), [`explainer.ts`](../packages/core/src/reconciliation/explainer.ts), [`governance.ts`](../packages/core/src/reconciliation/governance.ts), and [`projector.ts`](../packages/core/src/reconciliation/projector.ts):

- **Contextual 5D evidence evaluation (`evidence-eval.ts`)**:
  - Evaluates each claim-evidence link across five independent dimensions — `authority`, `directness`, `recency` (category-specific thresholds), `corroboration` (`independent_lineages`, `distinct_actors`, `distinct_clients`), and `integrity` — without collapsing them into a single confidence score.
  - Persists contextual snapshots in `rec_claim_evidence.evaluation_json` during `ReconciliationPipeline` and governance attachments while keeping `rec_evidence` immutable.
  - Flags `has_echo_chamber_warning: true` whenever raw supporting evidence rows exceed distinct `root_source_hash` lineages.
- **Explainability & belief diffing (`KnowledgeExplainer`)**:
  - Answers *"Why does Distral believe this?"* via `explainClaim()` and `explainEntity()` with full provenance: entity/aliases, 5D evidence profile, contributing sources, immutable observation metadata, recursive cycle-guarded supersession history, applied policies, human governance status, active conflicts, warnings, and event timeline.
  - Answers *"What changed between T1 and T2?"* via `reconstructBelief()` and `diffBeliefs()` over the append-only `rec_events` ledger.
  - Enforces `knowledge:read` and workspace ACLs on every query.
- **Human-only governance (`ReconciliationGovernanceService`)**:
  - Exposes `lockClaim`, `unlockClaim`, `verifyClaim`, `rejectClaim`, `resolveConflict`, and `linkEntityToWikiPage`, strictly requiring `actorType === 'human'` and `knowledge:write` access (otherwise `POLICY_VIOLATION`).
  - Kept off the MCP tool surface per ADR-0002 for authenticated REST/Web UI wiring in M005.
- **Stage 7 Option A Markdown projection (`KnowledgeProjector`)**:
  - Renders deterministic, timestamp-free Markdown blocks inside `<!-- distral:reconciled:start entity=... -->` / `<!-- distral:reconciled:end -->` markers using linear-time `indexOf` splicing (zero backtracking regexes) and escapes `-->`, newlines, and table pipes.
  - Preserves human-authored prose and `<!-- human:lock -->` blocks verbatim (refusing to splice overlapping lock regions with `HumanLockViolationError`).
  - Re-projecting unchanged state is a byte-identical no-op (no duplicate Git commit).
  - Processes `rec_outbox` entries with grouping per `(workspace, entity_id)`, exponential backoff retries, and stale-`processing` crash recovery via `resetStaleProcessingOutbox()`, updating both Git and `SqliteSearchIndex` under `GitKnowledgeStore.withWriteLock`.
  - Respects `reconciliation.auto_create_entity_pages` in `_schema/workspace-policy.yaml` (default `false`), and rebuilds projections deterministically from `state.db` via `rebuildWorkspaceProjections()`.

## 10. M005 — MCP Integration & Authenticated REST API

Implemented in [`apps/server/src/mcp/server.ts`](../apps/server/src/mcp/server.ts), [`apps/server/src/mcp/handler.ts`](../apps/server/src/mcp/handler.ts), [`apps/server/src/web/reconciliation-routes.ts`](../apps/server/src/web/reconciliation-routes.ts), and [`apps/server/src/web/api-routes.ts`](../apps/server/src/web/api-routes.ts).

### 4 Cohesive MCP Tools (total MCP surface at v0.18.0: 33 built-in tools + extensions)

All pre-existing MCP tools remain unchanged and backwards-compatible. Alongside the 4 reconciliation tools, `v0.16.0` added 2 voice/mobile tools (`capture_brainstorm`, `extract_actions`), `v0.17.0` added 5 comment/notification tools (`list_comments`, `add_comment`, `resolve_comment`, `list_notifications`, `mark_notifications_read`) and 3 import tools (`list_import_sources`, `import_documents`, `get_import_status`), and `v0.18.0` added batch `read_page` (`page_paths`/`page_ids`) plus scoped toolset profiles via `?tools=` or `X-Distral-Tools` (`core`, `reconcile`, `brainstorm`, `review`, `collab`, `admin`, `import`, `reader`, `voice`, `coding`, `full`, and `extensions`). Enabled extensions add dynamic `<ext>__<tool>` tools. Human-only governance stays off MCP per ADR-0002.

| Tool | Read-Only Demo | Purpose |
| --- | --- | --- |
| `ingest_observation` | Hidden | Submit structured, hybrid, or raw observations (reconciles Stages 1–6 by default; `reconcile: false` stops at Stages 1–2) or inspect status (`mode: "status"`). Supports `idempotency_key` retries. |
| `query_knowledge` | Available | Query reconciled beliefs across 6 modes: `entities`, `current_claims`, `historical_belief`, `valid_at`, `diff_beliefs`, and `related`. |
| `explain_claim` | Available | Return full auditable provenance (`KnowledgeExplainer.explainClaim` or `explainEntity`): 5D evidence profile, echo-chamber warnings, original observations, supersession chain, applied policies, human governance state, and active conflicts. |
| `reconcile_claims` | Hidden | List unresolved conflicts (`list_conflicts`), reconcile an already-normalized observation (`reconcile_observation`), or record a conflict-resolution proposal (`propose_resolution` → `under_review`) for human review without overriding locks or finalizing conflicts. |

### Authenticated REST Endpoints (`/api/reconciliation/*`)

- **Reads (`knowledge:read` + workspace ACLs):** `GET /entities`, `GET /entities/:entityId`, `GET /claims` (supports `as_of_recorded` and `as_of_valid`), `GET /claims/:claimId/explain`, `GET /beliefs/diff`, `GET /conflicts`, `GET /observations/:observationId`.
- **Observation intake (`knowledge:write` + workspace write ACLs):** `POST /observations` (`201` on new, `200` on idempotent replay; `reconcile: false` stops at ingestion/normalization).
- **Human-only governance (`actorType === 'human'` + `knowledge:write`; agents receive HTTP `403` `POLICY_VIOLATION`):** `POST /claims/:claimId/lock`, `POST /claims/:claimId/unlock`, `POST /claims/:claimId/verify`, `POST /claims/:claimId/reject`, `POST /conflicts/:conflictId/resolve`, `PUT /entities/:entityId/wiki-link`, and `POST /project` (global outbox drain additionally requires wildcard workspace write access).
- **`READ_ONLY_DEMO` mode:** `GET` read endpoints and MCP `query_knowledge` / `explain_claim` work unauthenticated with the demo viewer principal; all `POST`/`PUT` routes return HTTP `403` `READ_ONLY_DEMO` and write MCP tools are excluded.

## 11. M006 — Synthetic Benchmark, Concurrency & Failure Recovery

Implemented in [`packages/core/test/reconcile-eval/dataset.ts`](../packages/core/test/reconcile-eval/dataset.ts), [`packages/core/test/reconcile-eval/runner.ts`](../packages/core/test/reconcile-eval/runner.ts), [`scripts/reconcile-eval.ts`](../scripts/reconcile-eval.ts), and [`packages/core/test/reconciliation-m006.test.ts`](../packages/core/test/reconciliation-m006.test.ts).

Run the benchmark and regression gates with:

```bash
npm run build && npm run eval:reconcile
```

Supports `--out <path>` (write Markdown report) and `--json` (machine-readable metrics). Exits non-zero if `false_supersession_rate > 0` or any quality, temporal, idempotency, provenance, or recovery gate falls below threshold.

### Dataset & Reliability Coverage

- **50 canonical entities** (all 10 entity types, aliases, external keys, 2 intentionally ambiguous alias pairs, and 5 wiki-linked pages under `wiki/bench/`).
- **500 observations** across 5 AI agents, 2 external integrations, and 1 human owner:
  - Multi-environment & `multi_valued` baseline (`100`)
  - Exact idempotency replays & multi-agent echo-chamber restatements (`80`)
  - Authoritative supersession chains (`70`)
  - Unresolved 3-way contradictions (`50`)
  - Out-of-order stale deployment events (`40`)
  - Wrong-category (`git_commit` on `runtime_state`), missing-evidence, and human-rejected incorrect claims (`40`)
  - Disjoint temporal validity windows (`30`)
  - Human-locked decisions with agent override attempts (`30`)
  - Ambiguous entity aliases & unstructured raw text including prompt injections (`30`)
  - Concurrent `Promise.all` updates & interrupted outbox crash-recovery projections (`30`)
- **Additional Vitest suites (`reconciliation-m006.test.ts`):** 25-way concurrent submissions + parallel optimistic-lock `VersionConflictError` race test, mid-transaction fault rollback check, and outbox backoff/max-attempt failure + stale-`processing` crash recovery with `<!-- human:lock -->` preservation.

### Real Bug Caught & Fixed by M006

On its first run, the benchmark detected an **8.28% false supersession rate (`24/290`)** and **50.00% stale-evidence guard rate (`16/32`)**: when multiple out-of-order stale deployment events arrived after a newer verified claim (`Dec 15` followed by `Dec 01`–`Dec 04`), equal-state `disputed` claims sorted by `recorded_at DESC` instead of effective real-world time (`valid_from ?? recorded_at DESC`), and `pipeline.ts` evaluated only `match.targets[0]`. Fixing `sortByPrecedence()` in [`claim-matcher.ts`](../packages/core/src/reconciliation/claim-matcher.ts) and evaluating `decideCompetingValueAction()` across all active targets in [`pipeline.ts`](../packages/core/src/reconciliation/pipeline.ts) with priority `pol_human_lock_guard` > `pol_stale_evidence_guard` > `pol_conservative_dispute` eliminated the bug (regression test added in [`reconciliation-pipeline.test.ts`](../packages/core/test/reconciliation-pipeline.test.ts)).

### Measured Results (`npm run eval:reconcile`, 2203.49 ms total)

| Metric | Result | Counts |
| --- | --- | --- |
| Entity resolution precision | 100.00% | 420/420 |
| Claim matching precision | 100.00% | 420/420 |
| Contradiction detection recall | 100.00% | 22/22 |
| False supersession rate | 0.00% | 0/290 |
| Evidence provenance completeness | 100.00% | 354/354 |
| Temporal accuracy | 100.00% | 59/59 |
| Conflict resolution accuracy | 100.00% | 14/14 |
| Idempotency accuracy | 100.00% | 50/50 |
| Failure recovery accuracy | 100.00% | 6/6 |
| Echo-chamber warnings | 100.00% | 8/8 |
| Ambiguous entity refusal | 100.00% | 15/15 |
| Raw `extraction_required` gate | 100.00% | 15/15 |
| Human-lock guard | 100.00% | 24/24 |
| Stale-evidence guard | 100.00% | 32/32 |

| Operation | Latency |
| --- | --- |
| Ingest + reconcile (p50 / p95 / mean) | 0.94 / 2.89 / 1.29 ms |
| `explainClaim` (p50 / p95) | 0.33 / 0.46 ms |
| `queryCurrentClaims` (p50) | 0.07 ms |
| Temporal reconstruction / valid-at (p50) | 0.02 ms |
| Option A outbox recovery + projection | 615.63 ms |
