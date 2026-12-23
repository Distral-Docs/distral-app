# ADR-0002: Evidence Lineage, Conservative Auto-Verification, and Dual State Machines

- **Status:** Accepted
- **Date:** 2026-12-21
- **Scope:** Distral Knowledge Reconciliation Engine (M001–M006)

## Context

Multi-agent knowledge bases fail in two common ways:
1. **Echo-chamber corroboration:** Multiple agents repeat the same outdated commit, document, or prior agent claim, creating a false illusion of independent confirmation.
2. **False supersession:** A newer but weaker agent statement silently replaces an established or human-approved decision, destroying trust and losing history.

Additionally, consumer AI clients may submit unstructured raw text without an internally hosted LLM in Distral, and claims vs. conflicts evolve on independent lifecycles.

## Decisions

1. **Track explicit evidence lineage (`root_source_hash` + `derived_from_evidence_id`).**
   - `rec_evidence` stores `origin_kind` (`primary`, `secondary`, `derived`, `agent_restatement`), optional same-workspace `derived_from_evidence_id`, and `root_source_hash`.
   - Derived or restated evidence inherits its parent's `root_source_hash`; root evidence hashes its canonical `source_ref` (`{ type, ref, url }`) or falls back to `content_sha256`.
   - Corroboration counts **distinct `root_source_hash` values** (`independent_lineages`), never raw evidence row counts.

2. **Conservative auto-verification by default.**
   - Corroborated AI agent observations remain `proposed` by default; agreement increases visible corroboration metadata without independently establishing truth.
   - Workspace-level auto-verification on corroboration may be introduced later as an opt-in policy, disabled by default.

3. **Human-only governance & `evidence:operational` trust boundary.**
   - A non-human actor never replaces a claim a person verified, whatever evidence it declares; it opens a conflict instead.
   - Primary operational evidence only auto-verifies or supersedes non-human-verified claims when the caller holds the PAT-only `evidence:operational` scope (never granted to OAuth clients). Ordinary AI agent tokens declaring `deployment_event` / `monitoring_event` / `git_commit` stay `proposed` and dispute under `pol_untrusted_operational_evidence`.
   - Locking/unlocking claims (`setClaimHumanLock`) and overriding/superseding human-locked claims (`superseded` / `obsolete`) require `isHuman === true`.
   - Matches Distral's existing freshness rule (`docs/freshness.md`): governance stays on authenticated REST/Web UI endpoints, never exposed as an agent-callable MCP tool.

4. **Conditional pipeline execution for unstructured observations.**
   - Distral requires no internal LLM.
   - Raw-text-only observations (`intake_mode: 'unstructured_raw'`) are stored immutably with `status: 'extraction_required'` and `pipeline_stage_reached: 'ingested'`, preventing unextracted inputs from ever being reported as `reconciled`.

5. **Independent claim and conflict state machines backed by an append-only event ledger.**
   - Claims (`proposed | verified | disputed | superseded | obsolete | unknown`) and conflicts (`open | under_review | resolved | dismissed | reopened`) validate transitions independently and refuse invalid transitions with `INVALID_STATE_TRANSITION` (HTTP `422`).
   - `rec_events` uses monotonic `seq INTEGER PRIMARY KEY AUTOINCREMENT` and stores a full `ClaimBeliefSnapshot` on every claim mutation, enabling exact deterministic reconstruction of historical belief states (`reconstructBeliefAt`) even for same-millisecond updates.

## Consequences

- **Positive:** Prevents echo-chamber amplification and drives false supersession toward zero.
- **Positive:** Guarantees full explainability (*"Why did Distral believe X at time T?"*) from the canonical data model without retroactively reconstructing state from logs.
- **Trade-off:** Higher reliance on direct operational evidence or explicit human review before promoting contested facts to `verified`.
