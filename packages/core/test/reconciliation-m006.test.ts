import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { VersionConflictError, type AuthPrincipal } from '@distral/shared';
import {
  AuditStore,
  EvidenceBlobStore,
  GitKnowledgeStore,
  IngestionService,
  KnowledgeProjector,
  KnowledgeService,
  ReconciliationPipeline,
  ReconciliationStore,
  SqliteSearchIndex,
  openStateDb,
} from '@distral/core';
import { runReconciliationBenchmark } from './reconcile-eval/runner.js';

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()!();
});

const humanPrincipal: AuthPrincipal = {
  subject: 'alice@local',
  clientId: 'distral-web-ui',
  scopes: ['knowledge:read', 'knowledge:write'],
  workspaces: ['*'],
  authType: 'oauth',
  actorType: 'human',
  role: 'owner',
};

const agentPrincipal = (id: number): AuthPrincipal => ({
  subject: `agent-${id}@local`,
  clientId: `client-${id}`,
  scopes: ['knowledge:read', 'knowledge:write'],
  workspaces: ['eng'],
  writeWorkspaces: ['eng'],
  authType: 'pat',
  actorType: 'agent',
});

const basis = {
  mode: 'user_directed' as const,
  user_intent_summary: 'Concurrency and reliability test',
};

async function setup() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'distral-rec-m006-'));
  const gitStore = new GitKnowledgeStore(path.join(dir, 'repo'));
  const searchIndex = new SqliteSearchIndex(path.join(dir, 'index.db'));
  const db = openStateDb(path.join(dir, 'state.db'));
  const audit = new AuditStore(db);
  audit.init();
  const knowledge = new KnowledgeService({
    store: gitStore,
    index: searchIndex,
    audit,
    assetStagingDir: path.join(dir, 'asset-staging'),
  });
  await knowledge.init();

  const store = new ReconciliationStore({ db });
  store.init();
  const blobs = new EvidenceBlobStore(path.join(dir, 'evidence'));
  const ingestion = new IngestionService({ store, policy: knowledge.policy, audit, blobs });
  const pipeline = new ReconciliationPipeline({
    store,
    ingestion,
    policy: knowledge.policy,
    audit,
  });
  const projector = new KnowledgeProjector({ store, knowledge, audit });

  cleanups.push(async () => {
    searchIndex.close();
    db.close();
    await fs.rm(dir, { recursive: true, force: true });
  });

  return { dir, db, gitStore, knowledge, store, ingestion, pipeline, projector };
}

describe('M006 reconciliation benchmark, concurrency, and failure recovery', () => {
  it('passes all quality, temporal, idempotency, recovery, and zero-false-supersession gates across 50 entities / 500 observations', async () => {
    const metrics = await runReconciliationBenchmark();

    expect(metrics.entities_total).toBe(50);
    expect(metrics.observations_total).toBe(500);
    expect(metrics.false_supersession_rate).toBe(0);
    expect(metrics.entity_resolution_precision).toBe(1);
    expect(metrics.claim_matching_precision).toBe(1);
    expect(metrics.contradiction_detection_recall).toBe(1);
    expect(metrics.evidence_provenance_completeness).toBe(1);
    expect(metrics.temporal_accuracy).toBe(1);
    expect(metrics.conflict_resolution_accuracy).toBe(1);
    expect(metrics.idempotency_accuracy).toBe(1);
    expect(metrics.recovery_accuracy).toBe(1);
    expect(metrics.counts.echo_warnings_ok).toBe(metrics.counts.echo_warnings_total);
    expect(metrics.counts.ambiguous_ok).toBe(metrics.counts.ambiguous_total);
    expect(metrics.counts.raw_ok).toBe(metrics.counts.raw_total);
    expect(metrics.counts.human_locks_ok).toBe(metrics.counts.human_locks_total);
    expect(metrics.counts.stale_guards_ok).toBe(metrics.counts.stale_guards_total);
  }, 60_000);

  it('handles 25 concurrent submissions and enforces deterministic VersionConflictError on stale optimistic locks', async () => {
    const { store, pipeline } = await setup();

    const sharedKey = 'race-shared-key';
    const tasks = Array.from({ length: 25 }, (_, i) => {
      const isSharedDup = i < 5;
      const isCorroborator = i >= 5 && i < 15;
      const value = isSharedDup || isCorroborator ? 'Cloud SQL' : `Region-${i % 3}`;
      const predicate = isSharedDup || isCorroborator ? 'runs_in_production_on' : 'edge_region';
      const principal = isSharedDup ? agentPrincipal(0) : agentPrincipal(i);

      return pipeline.ingestAndReconcile(principal, {
        workspace: 'eng',
        idempotency_key: isSharedDup ? sharedKey : `unique-race-${i}`,
        source_kind: 'ai_agent',
        actor: isSharedDup ? 'claude' : `agent-${i}`,
        client: isSharedDup ? 'client-0' : `client-${i}`,
        claims: [
          {
            entity: { canonical_name: 'Race Target API', entity_type: 'service' },
            predicate,
            predicate_category: 'runtime_state',
            value,
            scope: { env: 'production' },
            evidence: [
              {
                evidence_kind: 'agent_observation',
                excerpt: isSharedDup ? 'Concurrent shared observation' : `Concurrent observation ${i}`,
              },
            ],
          },
        ],
        authorization_basis: basis,
      });
    });

    const results = await Promise.all(tasks);
    expect(results).toHaveLength(25);

    const sharedResults = results.slice(0, 5);
    expect(sharedResults.filter((r) => !r.deduplicated)).toHaveLength(1);
    expect(sharedResults.filter((r) => r.deduplicated)).toHaveLength(4);
    expect(new Set(sharedResults.map((r) => r.claims[0]?.claim_id)).size).toBe(1);

    // Parallel optimistic version race: exactly one writer succeeds at version 1, the rest receive VersionConflictError.
    const targetClaimId = sharedResults[0]!.claims[0]!.claim_id;
    const races = await Promise.allSettled([
      Promise.resolve().then(() =>
        store.setClaimHumanLock({
          workspace: 'eng',
          claimId: targetClaimId,
          expectedVersion: 1,
          locked: true,
          isHuman: true,
          reason: 'race-lock-1',
          actor: 'alice',
          subject: 'alice@local',
          client: 'web',
        }),
      ),
      Promise.resolve().then(() =>
        store.setClaimHumanLock({
          workspace: 'eng',
          claimId: targetClaimId,
          expectedVersion: 1,
          locked: true,
          isHuman: true,
          reason: 'race-lock-2',
          actor: 'bob',
          subject: 'bob@local',
          client: 'web',
        }),
      ),
    ]);
    const fulfilled = races.filter((r) => r.status === 'fulfilled');
    const rejected = races.filter((r) => r.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect((rejected[0] as PromiseRejectedResult).reason).toBeInstanceOf(VersionConflictError);
  });

  it('rolls back failed mid-transaction writes cleanly and recovers interrupted outbox projections with backoff', async () => {
    const { db, gitStore, knowledge, store, pipeline, projector } = await setup();

    // 1. Atomic rollback when an error occurs mid-transaction
    expect(() =>
      store.inTransaction(() => {
        const ent = store.createEntity({
          workspace: 'eng',
          entityType: 'service',
          canonicalName: 'Rollback Service',
          actor: 'alice',
          subject: 'alice@local',
          client: 'test',
        });
        store.insertObservation({
          workspace: 'eng',
          intakeMode: 'unstructured_raw',
          rawPayload: { raw_text: 'should vanish on rollback' },
          sourceKind: 'ai_agent',
          actor: 'claude',
          subject: 'claude@local',
          client: 'test',
        });
        store.createClaim({
          workspace: 'eng',
          entityId: ent.id,
          predicate: 'owner_team',
          value: 'ghost-team',
          actor: 'claude',
          subject: 'claude@local',
          client: 'test',
        });
        throw new Error('Injected mid-transaction fault');
      }),
    ).toThrow('Injected mid-transaction fault');

    expect(
      (db.prepare('SELECT COUNT(*) AS n FROM rec_entities WHERE workspace = ?').get('eng') as { n: number }).n,
    ).toBe(0);
    expect(
      (db.prepare('SELECT COUNT(*) AS n FROM rec_observations WHERE workspace = ?').get('eng') as { n: number }).n,
    ).toBe(0);
    expect(
      (db.prepare('SELECT COUNT(*) AS n FROM rec_claims WHERE workspace = ?').get('eng') as { n: number }).n,
    ).toBe(0);

    // 2. Outbox backoff on transient projection failure + recovery from stale 'processing' state
    const ingested = await pipeline.ingestAndReconcile(agentPrincipal(1), {
      workspace: 'eng',
      source_kind: 'ai_agent',
      actor: 'claude',
      claims: [
        {
          entity: {
            canonical_name: 'Retry API',
            entity_type: 'service',
            wiki_page_path: 'wiki/eng/retry-api.md',
          },
          predicate: 'runs_in_production_on',
          predicate_category: 'runtime_state',
          value: 'Cloud SQL',
          scope: { env: 'production' },
        },
      ],
      authorization_basis: basis,
    });
    const entityId = ingested.claims[0]!.entity_id;

    // Force an invalid path error on a temporary entity linked to a cross-workspace path to test backoff retry/failed state
    const badEnt = store.createEntity({
      workspace: 'eng',
      entityType: 'service',
      canonicalName: 'Bad Link Service',
      wikiPagePath: 'wiki/sales/wrong-workspace.md',
      actor: 'alice',
      subject: 'alice@local',
      client: 'test',
    });
    const badOutbox = store.enqueueOutbox({
      workspace: 'eng',
      eventKind: 'project_entity',
      targetId: badEnt.id,
      createdAt: '2026-12-01T00:00:00.000Z',
    });
    const retryRun = await projector.processPendingOutbox({
      maxAttempts: 2,
      now: '2026-12-01T00:01:00.000Z',
    });
    expect(retryRun.retried).toBe(1);
    expect(store.listOutboxForTarget('eng', 'project_entity', badEnt.id, 'pending')[0]?.attempts).toBe(1);
    expect(store.listOutboxForTarget('eng', 'project_entity', badEnt.id, 'pending')[0]?.last_error).toContain(
      'sales',
    );
    // Second failure reaches maxAttempts -> transitions to 'failed'
    const finalFailRun = await projector.processPendingOutbox({
      maxAttempts: 2,
      now: '2026-12-01T00:02:00.000Z',
    });
    expect(finalFailRun.failed).toBe(1);
    expect(
      (db.prepare('SELECT status FROM rec_outbox WHERE id = ?').get(badOutbox.id) as { status: string }).status,
    ).toBe('failed');

    // Now seed the valid page for Retry API, simulate a stuck 'processing' row, and verify clean recovery
    await knowledge.createPage(humanPrincipal, {
      page_path: 'wiki/eng/retry-api.md',
      title: 'Retry API',
      workspace: 'eng',
      page_type: 'architecture',
      content_markdown: '# Retry API\n\nHuman notes.\n\n<!-- human:lock -->\nProtected rule.\n<!-- /human:lock -->',
      actor: 'alice',
      client: 'web',
      authorization_basis: basis,
    });
    const stuck = store.enqueueOutbox({
      workspace: 'eng',
      eventKind: 'project_entity',
      targetId: entityId,
      createdAt: '2026-12-01T00:00:00.000Z',
    });
    store.markOutboxStatus(stuck.id, 'processing', { updatedAt: '2026-12-01T00:00:00.000Z' });
    const recovered = await projector.processPendingOutbox({
      staleProcessingMs: 1000,
      now: '2026-12-20T00:00:00.000Z',
    });
    expect(recovered.succeeded).toBe(1);
    const page = await gitStore.readPageFile('wiki/eng/retry-api.md');
    expect(page.body).toContain('Human notes.');
    expect(page.body).toContain('<!-- human:lock -->\nProtected rule.\n<!-- /human:lock -->');
    expect(page.body).toContain(`<!-- distral:reconciled:start entity=${entityId} -->`);
    expect(page.body).toContain('Cloud SQL');
  });
});
