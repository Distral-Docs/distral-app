# ADR-0001: Reconciliation Storage in SQLite `state.db` and Option A Markdown Projection

- **Status:** Accepted
- **Date:** 2026-12-21
- **Scope:** Distral Knowledge Reconciliation Engine (M001–M006)

## Context

Distral Docs is a single-container, zero-external-database knowledge platform (`install.sh` and one-container-per-workspace isolation on Distral Cloud). The reconciliation engine needs ACID transactions, foreign-key integrity, bi-temporal queries, append-only event history, and a crash-safe outbox for Markdown projection—without breaking self-hosting or introducing unnecessary operational complexity.

At the same time, `/data/repo/wiki/` (Git + Markdown) must remain the human-readable canonical artifact where people read, review, and protect knowledge with `<!-- human:lock -->` blocks.

## Decisions

1. **Retain SQLite `state.db` (WAL) behind `ReconciliationStore`.**
   - Do **not** introduce a mandatory PostgreSQL dependency.
   - Harden `openStateDb()` to enable `PRAGMA foreign_keys = ON;` and `PRAGMA busy_timeout = 5000;` alongside `PRAGMA journal_mode = WAL;`.
   - Version all `rec_*` tables as an independent `'reconciliation'` component inside `packages/core/src/migrations.ts` (append-only, transactional, downgrade-refusing).
   - Keep `index.db` strictly derived/rebuildable from Git; `state.db` remains the single non-rebuildable operational store already covered by offline and online atomic backups.
   - Wrap nested store calls cleanly using `BEGIN IMMEDIATE` at depth 0 and `SAVEPOINT` for nested depths.

2. **Adopt Option A for Markdown projection (implemented in M004).**
   - Entities link explicitly to wiki pages via `rec_entities.wiki_page_path` (synchronized automatically on `move_page` through `knowledge.onPageMoved`).
   - Projection writes only inside deterministic fenced markers (`<!-- distral:reconciled:start ... -->` / `<!-- distral:reconciled:end -->`), preserving human-authored prose and `<!-- human:lock -->` blocks verbatim.
   - Automatic entity-page generation under `wiki/<workspace>/entities/<slug>.md` is opt-in via workspace policy rather than forced on existing wikis.
   - Projection runs through the transactional `rec_outbox` table and `GitKnowledgeStore.withWriteLock`, keeping Git writes crash-recoverable and preventing SQLite/Git split-brain.

## Consequences

- **Positive:** Preserves one-container self-hosting, existing backup/restore tooling, workspace isolation, and clean upgrade paths from v0.13.0 and earlier fixtures.
- **Positive:** Zero Git write-lock contention during high-rate observation ingestion; exact point-in-time SQL queries over `rec_claims` and `rec_events`.
- **Trade-off:** Multi-node horizontal write scaling would require a future alternative adapter implementing the `ReconciliationStore` interface (e.g. Postgres in `ee/` or hosted Enterprise); this boundary is kept clean without prematurely paying that operational cost today.
