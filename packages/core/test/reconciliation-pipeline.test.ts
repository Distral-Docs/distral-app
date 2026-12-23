import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AuthPrincipal } from '@distral/shared';
import {
  AuditStore,
  EvidenceBlobStore,
  GitKnowledgeStore,
  IngestionService,
  PolicyEngine,
  ReconciliationPipeline,
  ReconciliationStore,
  intervalsOverlap,
  isDirectAuthoritativeEvidence,
  openStateDb,
} from '@distral/core';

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

const agentA: AuthPrincipal = {
  subject: 'agent-a@local',
  clientId: 'claude-desktop',
  scopes: ['knowledge:read', 'knowledge:write'],
  workspaces: ['eng'],
  writeWorkspaces: ['eng'],
  authType: 'pat',
  actorType: 'agent',
};

const agentB: AuthPrincipal = {
  subject: 'agent-b@local',
  clientId: 'gemini-app',
  scopes: ['knowledge:read', 'knowledge:write'],
  workspaces: ['eng'],
  writeWorkspaces: ['eng'],
  authType: 'pat',
  actorType: 'agent',
};

const agentC: AuthPrincipal = {
  subject: 'agent-c@local',
  clientId: 'codex-cli',
  scopes: ['knowledge:read', 'knowledge:write', 'evidence:operational'],
  workspaces: ['eng'],
  writeWorkspaces: ['eng'],
  authType: 'pat',
  actorType: 'agent',
};

const basis = {
  mode: 'user_directed' as const,
  user_intent_summary: 'Reconcile infrastructure observation',
};

async function setup() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'distral-rec-pipe-'));
  const gitStore = new GitKnowledgeStore(path.join(dir, 'repo'));
  await gitStore.init();
  const db = openStateDb(path.join(dir, 'state.db'));
  const store = new ReconciliationStore({ db });
  store.init();
  const audit = new AuditStore(db);
  audit.init();
  const policy = new PolicyEngine(gitStore);
  const blobs = new EvidenceBlobStore(path.join(dir, 'evidence'));
  const ingestion = new IngestionService({ store, policy, audit, blobs });
  const pipeline = new ReconciliationPipeline({ store, ingestion, policy, audit });

  cleanups.push(async () => {
    db.close();
    await fs.rm(dir, { recursive: true, force: true });
  });

  return { dir, db, store, audit, ingestion, pipeline };
}

describe('claim-matcher and evidence authority helpers', () => {
  it('evaluates half-open temporal interval overlaps accurately', () => {
    expect(
      intervalsOverlap('2026-01-01T00:00:00.000Z', '2026-02-01T00:00:00.000Z', '2026-02-01T00:00:00.000Z', '2026-03-01T00:00:00.000Z'),
    ).toBe(false);
    expect(
      intervalsOverlap('2026-01-01T00:00:00.000Z', '2026-02-02T00:00:00.000Z', '2026-02-01T00:00:00.000Z', null),
    ).toBe(true);
    expect(intervalsOverlap(null, null, '2026-05-01T00:00:00.000Z', null)).toBe(true);
  });

  it('enforces category-specific primary evidence authority', () => {
    expect(
      isDirectAuthoritativeEvidence('runtime_state', { evidence_kind: 'deployment_event', origin_kind: 'primary' }),
    ).toBe(true);
    expect(
      isDirectAuthoritativeEvidence('runtime_state', { evidence_kind: 'git_commit', origin_kind: 'primary' }),
    ).toBe(false);
    expect(
      isDirectAuthoritativeEvidence('code_fact', { evidence_kind: 'git_commit', origin_kind: 'primary' }),
    ).toBe(true);
    expect(
      isDirectAuthoritativeEvidence('runtime_state', { evidence_kind: 'deployment_event', origin_kind: 'agent_restatement' }),
    ).toBe(false);
    expect(
      isDirectAuthoritativeEvidence('runtime_state', { evidence_kind: 'agent_observation', origin_kind: 'primary' }),
    ).toBe(false);
    expect(
      isDirectAuthoritativeEvidence('health', { evidence_kind: 'monitoring_event', origin_kind: 'primary' }),
    ).toBe(true);
    expect(
      isDirectAuthoritativeEvidence('decision', { evidence_kind: 'human_confirmation', origin_kind: 'primary' }),
    ).toBe(true);
  });
});

describe('ReconciliationPipeline (Stages 1-4 & 6)', () => {
  it('completes the Section 14 PostgreSQL -> Cloud SQL migration scenario with zero false supersession', async () => {
    const { store, pipeline } = await setup();

    const tPg = '2026-12-01T09:00:00.000Z';
    const tDecision = '2026-12-05T09:00:00.000Z';
    const tAgentC = '2026-12-10T09:00:00.000Z';
    const tDeploy = '2026-12-12T09:00:00.000Z';
    const tHealth = '2026-12-12T09:05:00.000Z';

    // 1. Agent A says Production API runs on PostgreSQL
    const rA = await pipeline.ingestAndReconcile(agentA, {
      workspace: 'eng',
      source_kind: 'ai_agent',
      actor: 'claude',
      observed_at: tPg,
      claims: [
        {
          entity: {
            canonical_name: 'Production API',
            aliases: ['prod-api'],
            entity_type: 'service',
            wiki_page_path: 'wiki/eng/production-api.md',
          },
          predicate: 'runs_in_production_on',
          predicate_category: 'runtime_state',
          value: 'PostgreSQL',
          scope: { env: 'production' },
          valid_from: tPg,
          evidence: [{ evidence_kind: 'agent_observation', excerpt: 'Observed pg pool config', occurred_at: tPg }],
        },
      ],
      authorization_basis: basis,
    });
    expect(rA.reconciled).toBe(true);
    expect(rA.claims[0]?.outcome).toBe('created');
    expect(rA.claims[0]?.state).toBe('proposed');
    expect(rA.outbox_enqueued).toHaveLength(1);
    const entityId = rA.claims[0]!.entity_id;
    const pgClaimId = rA.claims[0]!.claim_id;

    // 2. Agent B reports the team decided to migrate to Cloud SQL (different predicate — no false conflict!)
    const rB = await pipeline.ingestAndReconcile(agentB, {
      workspace: 'eng',
      source_kind: 'ai_agent',
      actor: 'gemini',
      observed_at: tDecision,
      claims: [
        {
          entity: { canonical_name: 'Production API', entity_type: 'service' },
          predicate: 'planned_database_target',
          predicate_category: 'decision',
          value: 'Cloud SQL',
          scope: { env: 'production' },
          valid_from: tDecision,
          evidence: [{ evidence_kind: 'document', excerpt: 'ADR-12 migration plan', occurred_at: tDecision }],
        },
      ],
      authorization_basis: basis,
    });
    expect(rB.claims[0]?.entity_id).toBe(entityId);
    expect(rB.claims[0]?.outcome).toBe('created');
    expect(rB.claims[0]?.state).toBe('proposed');
    expect(rB.conflicts).toHaveLength(0);

    // 3. Agent C (using alias "prod-api") reports Cloud SQL — disputes PostgreSQL without false supersession
    const rC = await pipeline.ingestAndReconcile(agentC, {
      workspace: 'eng',
      source_kind: 'ai_agent',
      actor: 'codex',
      observed_at: tAgentC,
      claims: [
        {
          entity: { canonical_name: 'prod-api', entity_type: 'service' },
          predicate: 'runs_in_production_on',
          predicate_category: 'runtime_state',
          value: 'Cloud SQL',
          scope: { env: 'production' },
          valid_from: tDeploy,
          evidence: [{ evidence_kind: 'agent_observation', excerpt: 'Migration finished', occurred_at: tAgentC }],
        },
      ],
      authorization_basis: basis,
    });
    expect(rC.claims[0]?.entity_id).toBe(entityId);
    expect(rC.claims[0]?.outcome).toBe('disputed');
    expect(rC.claims[0]?.state).toBe('proposed');
    expect(rC.conflicts).toHaveLength(1);
    expect(rC.conflicts[0]?.conflict_kind).toBe('contradiction');
    expect(store.getClaim('eng', pgClaimId)?.state).toBe('disputed');
    const cloudClaimId = rC.claims[0]!.claim_id;

    // 4. Primary deployment event corroborates Cloud SQL → promotes to verified, supersedes PostgreSQL, resolves conflict!
    const rDeploy = await pipeline.ingestAndReconcile(agentC, {
      workspace: 'eng',
      source_kind: 'external_integration',
      actor: 'cloud-deploy',
      client: 'github-actions',
      observed_at: tDeploy,
      claims: [
        {
          entity: { canonical_name: 'prod-api', entity_type: 'service' },
          predicate: 'runs_in_production_on',
          predicate_category: 'runtime_state',
          value: 'Cloud SQL',
          scope: { env: 'production' },
          valid_from: tDeploy,
          evidence: [
            {
              evidence_kind: 'deployment_event',
              origin_kind: 'primary',
              source_ref: { type: 'url', ref: 'deploy-900', url: 'https://deploy.example.com/900' },
              excerpt: 'Cloud Run prod revision switched DATABASE_URL to Cloud SQL',
              occurred_at: tDeploy,
            },
          ],
        },
      ],
      authorization_basis: basis,
    });
    expect(rDeploy.claims[0]?.claim_id).toBe(cloudClaimId);
    expect(rDeploy.claims[0]?.outcome).toBe('superseded_existing');
    expect(rDeploy.claims[0]?.state).toBe('verified');
    expect(rDeploy.claims[0]?.superseded_claim_ids).toEqual([pgClaimId]);
    expect(rDeploy.conflicts[0]?.status).toBe('resolved');

    const pgAfter = store.getClaim('eng', pgClaimId)!;
    expect(pgAfter.state).toBe('superseded');
    expect(pgAfter.superseded_by_claim_id).toBe(cloudClaimId);
    expect(pgAfter.valid_until).toBe(tDeploy);
    expect(
      store.listRelationshipsForObject('eng', 'claim', cloudClaimId).some((r) => r.rel_type === 'supersedes' && r.to_id === pgClaimId),
    ).toBe(true);

    // 5. Production health check verifies service availability immediately
    const rHealth = await pipeline.ingestAndReconcile(agentC, {
      workspace: 'eng',
      source_kind: 'external_integration',
      actor: 'uptime-monitor',
      client: 'cloud-monitoring',
      observed_at: tHealth,
      claims: [
        {
          entity: { canonical_name: 'Production API', entity_type: 'service' },
          predicate: 'service_health_status',
          predicate_category: 'health',
          value: 'healthy',
          scope: { env: 'production' },
          valid_from: tHealth,
          evidence: [
            {
              evidence_kind: 'monitoring_event',
              origin_kind: 'primary',
              excerpt: 'HTTP 200 across 3/3 probes',
              occurred_at: tHealth,
            },
          ],
        },
      ],
      authorization_basis: basis,
    });
    expect(rHealth.claims[0]?.state).toBe('verified');

    // Historical belief & world-validity reconstruction
    const activeNow = store.queryCurrentClaims('eng', { entityId, now: '2026-12-20T00:00:00.000Z' });
    expect(activeNow.map((c) => `${c.predicate}=${String(c.value)}`).sort()).toEqual([
      'planned_database_target=Cloud SQL',
      'runs_in_production_on=Cloud SQL',
      'service_health_status=healthy',
    ]);
    const validPreMigration = store.queryClaimsValidAt('eng', '2026-12-02T00:00:00.000Z', {
      entityId,
      predicate: 'runs_in_production_on',
    });
    expect(validPreMigration.map((c) => c.value)).toEqual(['PostgreSQL']);
  });

  it('refuses auto-merging ambiguous entity aliases and marks observation needs_clarification', async () => {
    const { store, pipeline } = await setup();

    const b1 = store.createEntity({
      workspace: 'eng',
      entityType: 'service',
      canonicalName: 'Billing API',
      actor: 'alice',
      subject: 'alice@local',
      client: 'seed',
    });
    const b2 = store.createEntity({
      workspace: 'eng',
      entityType: 'service',
      canonicalName: 'Billing Worker',
      actor: 'alice',
      subject: 'alice@local',
      client: 'seed',
    });
    store.addEntityAlias({ workspace: 'eng', entityId: b1.id, alias: 'Billing', aliasKind: 'name', confidenceSource: 'seed' });
    store.addEntityAlias({ workspace: 'eng', entityId: b2.id, alias: 'Billing', aliasKind: 'name', confidenceSource: 'seed' });

    const res = await pipeline.ingestAndReconcile(agentA, {
      workspace: 'eng',
      source_kind: 'ai_agent',
      actor: 'claude',
      claims: [
        {
          entity: { canonical_name: 'Billing', entity_type: 'service' },
          predicate: 'owner_team',
          value: 'payments',
        },
      ],
      authorization_basis: basis,
    });

    expect(res.reconciled).toBe(false);
    expect(res.needs_clarification).toBe(true);
    expect(res.observation.status).toBe('needs_clarification');
    expect(res.observation.pipeline_stage_reached).toBe('entity_resolved');
    expect(res.claims).toHaveLength(0);
    expect(res.conflicts).toHaveLength(1);
    expect(res.conflicts[0]?.conflict_kind).toBe('ambiguous_entity');
    expect(res.conflicts[0]?.candidate_entity_ids.sort()).toEqual([b1.id, b2.id].sort());
  });

  it('separates environments, disjoint validity windows, and multi-valued predicates without conflict', async () => {
    const { pipeline } = await setup();

    await pipeline.ingestAndReconcile(agentA, {
      workspace: 'eng',
      source_kind: 'ai_agent',
      actor: 'claude',
      claims: [
        {
          entity: { canonical_name: 'Orders API', entity_type: 'service' },
          predicate: 'runs_on',
          value: 'SQLite',
          scope: { env: 'staging' },
        },
        {
          entity: { canonical_name: 'Orders API', entity_type: 'service' },
          predicate: 'runs_on',
          value: 'PostgreSQL',
          scope: { env: 'production' },
          valid_from: '2026-01-01T00:00:00.000Z',
          valid_until: '2026-06-01T00:00:00.000Z',
        },
        {
          entity: { canonical_name: 'Orders API', entity_type: 'service' },
          predicate: 'runs_on',
          value: 'Cloud SQL',
          scope: { env: 'production' },
          valid_from: '2026-06-01T00:00:00.000Z',
        },
        {
          entity: { canonical_name: 'Orders API', entity_type: 'service' },
          predicate: 'depends_on',
          value: 'redis',
        },
        {
          entity: { canonical_name: 'Orders API', entity_type: 'service' },
          predicate: 'depends_on',
          value: 'pubsub',
        },
      ],
      authorization_basis: basis,
    });

    const conflicts = await pipeline.ingestAndReconcile(agentB, {
      workspace: 'eng',
      source_kind: 'ai_agent',
      actor: 'gemini',
      claims: [
        {
          entity: { canonical_name: 'Orders API', entity_type: 'service' },
          predicate: 'depends_on',
          value: 'kms',
        },
      ],
      authorization_basis: basis,
    });
    expect(conflicts.conflicts).toHaveLength(0);
    expect(conflicts.claims[0]?.outcome).toBe('created');
  });

  it('keeps corroborated agents proposed, guards human locks, blocks stale evidence, stops on raw text, and stays idempotent', async () => {
    const { store, pipeline } = await setup();

    // 1. Corroborated agents stay proposed (no auto-verify)
    const first = await pipeline.ingestAndReconcile(agentA, {
      workspace: 'eng',
      idempotency_key: 'corrob-1',
      source_kind: 'ai_agent',
      actor: 'claude',
      claims: [
        {
          entity: { canonical_name: 'Cache Service', entity_type: 'service' },
          predicate: 'cache_backend',
          value: 'Redis 7',
          evidence: [{ evidence_kind: 'agent_observation', excerpt: 'Observed Redis 7' }],
        },
      ],
      authorization_basis: basis,
    });
    const replay = await pipeline.ingestAndReconcile(agentA, {
      workspace: 'eng',
      idempotency_key: 'corrob-1',
      source_kind: 'ai_agent',
      actor: 'claude',
      claims: [
        {
          entity: { canonical_name: 'Cache Service', entity_type: 'service' },
          predicate: 'cache_backend',
          value: 'Redis 7',
          evidence: [{ evidence_kind: 'agent_observation', excerpt: 'Observed Redis 7' }],
        },
      ],
      authorization_basis: basis,
    });
    expect(replay.deduplicated).toBe(true);
    expect(replay.claims[0]?.claim_id).toBe(first.claims[0]?.claim_id);

    const second = await pipeline.ingestAndReconcile(agentB, {
      workspace: 'eng',
      source_kind: 'ai_agent',
      actor: 'gemini',
      claims: [
        {
          entity: { canonical_name: 'Cache Service', entity_type: 'service' },
          predicate: 'cache_backend',
          value: 'Redis 7',
          evidence: [{ evidence_kind: 'agent_observation', excerpt: 'Confirmed Redis 7 independently' }],
        },
      ],
      authorization_basis: basis,
    });
    expect(second.claims[0]?.outcome).toBe('corroborated');
    expect(second.claims[0]?.state).toBe('proposed');

    // 2. Human-locked claim blocks non-human supersession; human confirmation succeeds
    const humanDecision = await pipeline.ingestAndReconcile(humanPrincipal, {
      workspace: 'eng',
      source_kind: 'human',
      actor: 'alice',
      claims: [
        {
          entity: { canonical_name: 'Auth Policy', entity_type: 'decision' },
          predicate: 'auth_protocol',
          predicate_category: 'decision',
          value: 'OAuth 2.1 PKCE',
          valid_from: '2026-12-10T00:00:00.000Z',
          evidence: [{ evidence_kind: 'human_confirmation', excerpt: 'Approved by Alice' }],
        },
      ],
      authorization_basis: basis,
    });
    const authClaimId = humanDecision.claims[0]!.claim_id;
    store.setClaimHumanLock({
      workspace: 'eng',
      claimId: authClaimId,
      expectedVersion: 1,
      locked: true,
      isHuman: true,
      reason: 'Security policy freeze',
      actor: 'alice',
      subject: 'alice@local',
      client: 'web',
    });

    const blocked = await pipeline.ingestAndReconcile(agentA, {
      workspace: 'eng',
      source_kind: 'ai_agent',
      actor: 'claude',
      claims: [
        {
          entity: { canonical_name: 'Auth Policy', entity_type: 'decision' },
          predicate: 'auth_protocol',
          predicate_category: 'decision',
          value: 'Static API Key',
          valid_from: '2026-12-15T00:00:00.000Z',
          evidence: [{ evidence_kind: 'agent_observation', excerpt: 'Suggested static keys' }],
        },
      ],
      authorization_basis: basis,
    });
    expect(blocked.claims[0]?.outcome).toBe('blocked_by_lock');
    expect(blocked.conflicts[0]?.conflict_kind).toBe('human_lock_blocked');
    expect(store.getClaim('eng', authClaimId)?.state).toBe('verified');

    // 3. Stale older deployment_event arriving late disputes instead of superseding newer verified claim
    await pipeline.ingestAndReconcile(agentC, {
      workspace: 'eng',
      source_kind: 'external_integration',
      actor: 'deployer',
      claims: [
        {
          entity: { canonical_name: 'Search API', entity_type: 'service' },
          predicate: 'runs_in_production_on',
          predicate_category: 'runtime_state',
          value: 'AlloyDB',
          valid_from: '2026-12-15T00:00:00.000Z',
          evidence: [
            {
              evidence_kind: 'deployment_event',
              origin_kind: 'primary',
              excerpt: 'Prod deploy to AlloyDB',
              occurred_at: '2026-12-15T00:00:00.000Z',
            },
          ],
        },
      ],
      authorization_basis: basis,
    });
    const staleRes = await pipeline.ingestAndReconcile(agentC, {
      workspace: 'eng',
      source_kind: 'external_integration',
      actor: 'deployer',
      claims: [
        {
          entity: { canonical_name: 'Search API', entity_type: 'service' },
          predicate: 'runs_in_production_on',
          predicate_category: 'runtime_state',
          value: 'Old Postgres',
          valid_from: '2026-12-01T00:00:00.000Z',
          evidence: [
            {
              evidence_kind: 'deployment_event',
              origin_kind: 'primary',
              excerpt: 'Late historical deploy event',
              occurred_at: '2026-12-01T00:00:00.000Z',
            },
          ],
        },
      ],
      authorization_basis: basis,
    });
    expect(staleRes.claims[0]?.outcome).toBe('disputed');
    expect(staleRes.claims[0]?.policy_id).toBe('pol_stale_evidence_guard');

    // 4. Raw unstructured observation stops at extraction_required
    const rawRes = await pipeline.ingestAndReconcile(agentA, {
      workspace: 'eng',
      source_kind: 'ai_agent',
      actor: 'claude',
      raw_text: 'Unstructured brainstorm note with no claims yet.',
      authorization_basis: basis,
    });
    expect(rawRes.reconciled).toBe(false);
    expect(rawRes.extraction_required).toBe(true);
    expect(rawRes.observation.status).toBe('extraction_required');
  });

  it('promotes a disputed claim when corroborated by direct primary authoritative evidence', async () => {
    const { store, pipeline } = await setup();

    const t1 = '2026-12-01T10:00:00.000Z';
    const t2 = '2026-12-02T10:00:00.000Z';
    const t3 = '2026-12-03T10:00:00.000Z';

    const c1 = await pipeline.ingestAndReconcile(agentA, {
      workspace: 'eng',
      source_kind: 'ai_agent',
      actor: 'claude',
      observed_at: t1,
      claims: [
        {
          entity: { canonical_name: 'Edge Router', entity_type: 'service' },
          predicate: 'runs_in_production_on',
          predicate_category: 'runtime_state',
          value: 'GKE',
          scope: { env: 'production' },
          valid_from: t1,
          evidence: [{ evidence_kind: 'agent_observation', excerpt: 'Observed GKE manifest', occurred_at: t1 }],
        },
      ],
      authorization_basis: basis,
    });
    const c2 = await pipeline.ingestAndReconcile(agentB, {
      workspace: 'eng',
      source_kind: 'ai_agent',
      actor: 'gemini',
      observed_at: t2,
      claims: [
        {
          entity: { canonical_name: 'Edge Router', entity_type: 'service' },
          predicate: 'runs_in_production_on',
          predicate_category: 'runtime_state',
          value: 'Cloud Run',
          scope: { env: 'production' },
          valid_from: t2,
          evidence: [{ evidence_kind: 'agent_observation', excerpt: 'Observed Cloud Run config', occurred_at: t2 }],
        },
      ],
      authorization_basis: basis,
    });
    expect(c2.claims[0]?.outcome).toBe('disputed');
    expect(store.getClaim('eng', c1.claims[0]!.claim_id)?.state).toBe('disputed');

    // Corroborate the *first* disputed claim (state === 'disputed') with primary deployment evidence.
    const c1Deploy = await pipeline.ingestAndReconcile(agentC, {
      workspace: 'eng',
      source_kind: 'external_integration',
      actor: 'deployer',
      observed_at: t3,
      claims: [
        {
          entity: { canonical_name: 'Edge Router', entity_type: 'service' },
          predicate: 'runs_in_production_on',
          predicate_category: 'runtime_state',
          value: 'GKE',
          scope: { env: 'production' },
          valid_from: t3,
          evidence: [
            {
              evidence_kind: 'deployment_event',
              origin_kind: 'primary',
              excerpt: 'GKE rollout verified active',
              occurred_at: t3,
            },
          ],
        },
      ],
      authorization_basis: basis,
    });
    expect(c1Deploy.claims[0]?.claim_id).toBe(c1.claims[0]!.claim_id);
    expect(c1Deploy.claims[0]?.outcome).toBe('superseded_existing');
    expect(c1Deploy.claims[0]?.state).toBe('verified');
    expect(c1Deploy.claims[0]?.superseded_claim_ids).toEqual([c2.claims[0]!.claim_id]);
    expect(c1Deploy.conflicts[0]?.status).toBe('resolved');
  });

  it('adds a 3rd competing value to an existing open conflict and resolves all upon authoritative supersession', async () => {
    const { store, pipeline } = await setup();

    const t1 = '2026-12-01T10:00:00.000Z';
    const t2 = '2026-12-02T10:00:00.000Z';
    const t3 = '2026-12-03T10:00:00.000Z';
    const t4 = '2026-12-04T10:00:00.000Z';

    const r1 = await pipeline.ingestAndReconcile(agentA, {
      workspace: 'eng',
      source_kind: 'ai_agent',
      actor: 'claude',
      observed_at: t1,
      claims: [
        {
          entity: { canonical_name: 'Ledger Service', entity_type: 'service' },
          predicate: 'runs_in_production_on',
          predicate_category: 'runtime_state',
          value: 'PostgreSQL',
          scope: { env: 'production' },
          valid_from: t1,
          evidence: [{ evidence_kind: 'agent_observation', excerpt: 'Saw Postgres', occurred_at: t1 }],
        },
      ],
      authorization_basis: basis,
    });
    const r2 = await pipeline.ingestAndReconcile(agentB, {
      workspace: 'eng',
      source_kind: 'ai_agent',
      actor: 'gemini',
      observed_at: t2,
      claims: [
        {
          entity: { canonical_name: 'Ledger Service', entity_type: 'service' },
          predicate: 'runs_in_production_on',
          predicate_category: 'runtime_state',
          value: 'Cloud SQL',
          scope: { env: 'production' },
          valid_from: t2,
          evidence: [{ evidence_kind: 'agent_observation', excerpt: 'Saw Cloud SQL', occurred_at: t2 }],
        },
      ],
      authorization_basis: basis,
    });
    const conflictId = r2.conflicts[0]!.id;

    const r3 = await pipeline.ingestAndReconcile(agentC, {
      workspace: 'eng',
      source_kind: 'ai_agent',
      actor: 'codex',
      observed_at: t3,
      claims: [
        {
          entity: { canonical_name: 'Ledger Service', entity_type: 'service' },
          predicate: 'runs_in_production_on',
          predicate_category: 'runtime_state',
          value: 'Spanner',
          scope: { env: 'production' },
          valid_from: t3,
          evidence: [{ evidence_kind: 'agent_observation', excerpt: 'Saw Spanner', occurred_at: t3 }],
        },
      ],
      authorization_basis: basis,
    });
    expect(r3.conflicts).toHaveLength(1);
    expect(r3.conflicts[0]?.id).toBe(conflictId);
    expect(r3.conflicts[0]?.claim_ids.sort()).toEqual(
      [r1.claims[0]!.claim_id, r2.claims[0]!.claim_id, r3.claims[0]!.claim_id].sort(),
    );

    const rDeploy = await pipeline.ingestAndReconcile(agentC, {
      workspace: 'eng',
      source_kind: 'external_integration',
      actor: 'deployer',
      observed_at: t4,
      claims: [
        {
          entity: { canonical_name: 'Ledger Service', entity_type: 'service' },
          predicate: 'runs_in_production_on',
          predicate_category: 'runtime_state',
          value: 'Spanner',
          scope: { env: 'production' },
          valid_from: t4,
          evidence: [
            {
              evidence_kind: 'deployment_event',
              origin_kind: 'primary',
              excerpt: 'Spanner migration deployed',
              occurred_at: t4,
            },
          ],
        },
      ],
      authorization_basis: basis,
    });
    expect(rDeploy.claims[0]?.state).toBe('verified');
    expect(rDeploy.claims[0]?.superseded_claim_ids.sort()).toEqual(
      [r1.claims[0]!.claim_id, r2.claims[0]!.claim_id].sort(),
    );
    expect(store.getConflict('eng', conflictId)?.status).toBe('resolved');
  });

  it('prevents an unlocked competitor from masking a human-locked claim and blocks corroboration promotion', async () => {
    const { store, pipeline } = await setup();

    const t1 = '2026-12-01T10:00:00.000Z';
    const t2 = '2026-12-02T10:00:00.000Z';
    const t3 = '2026-12-03T10:00:00.000Z';
    const t4 = '2026-12-04T10:00:00.000Z';

    // Human-verified & human-locked claim
    const lockedRes = await pipeline.ingestAndReconcile(humanPrincipal, {
      workspace: 'eng',
      source_kind: 'human',
      actor: 'alice',
      observed_at: t1,
      claims: [
        {
          entity: { canonical_name: 'API Gateway', entity_type: 'service' },
          predicate: 'runs_in_production_on',
          predicate_category: 'runtime_state',
          value: 'Envoy',
          scope: { env: 'production' },
          valid_from: t1,
          evidence: [{ evidence_kind: 'human_confirmation', excerpt: 'Locked to Envoy', occurred_at: t1 }],
        },
      ],
      authorization_basis: basis,
    });
    const entityId = lockedRes.claims[0]!.entity_id;
    const lockedId = lockedRes.claims[0]!.claim_id;
    store.setClaimHumanLock({
      workspace: 'eng',
      claimId: lockedId,
      expectedVersion: 1,
      locked: true,
      isHuman: true,
      reason: 'Gateway freeze',
      actor: 'alice',
      subject: 'alice@local',
      client: 'web',
      recordedAt: t1,
    });

    // Unlocked verified competitor recorded later (so it sorts ahead of locked Envoy in match.targets)
    const unlocked = store.createClaim({
      workspace: 'eng',
      entityId,
      predicate: 'runs_in_production_on',
      predicateCategory: 'runtime_state',
      value: 'Nginx',
      scope: { env: 'production' },
      state: 'disputed',
      validFrom: t2,
      recordedAt: t2,
      actor: 'claude',
      subject: 'agent-a@local',
      client: 'claude-desktop',
    });

    // Open contradiction linking both the human-locked claim and the unlocked disputed claim
    const conflict = store.createConflict({
      workspace: 'eng',
      conflictKind: 'contradiction',
      entityId,
      predicate: 'runs_in_production_on',
      scopeKey: 'env=production',
      claimIds: [lockedId, unlocked.id],
      actor: 'alice',
      subject: 'alice@local',
      client: 'web',
      createdAt: t2,
    });

    // Competing non-human submission must be blocked by locked Envoy (never masked by unlocked Nginx)
    const blocked = await pipeline.ingestAndReconcile(agentC, {
      workspace: 'eng',
      source_kind: 'external_integration',
      actor: 'deployer',
      observed_at: t3,
      claims: [
        {
          entity: { canonical_name: 'API Gateway', entity_type: 'service' },
          predicate: 'runs_in_production_on',
          predicate_category: 'runtime_state',
          value: 'Caddy',
          scope: { env: 'production' },
          valid_from: t3,
          evidence: [
            {
              evidence_kind: 'deployment_event',
              origin_kind: 'primary',
              excerpt: 'Attempted Caddy deploy',
              occurred_at: t3,
            },
          ],
        },
      ],
      authorization_basis: basis,
    });
    expect(blocked.claims[0]?.outcome).toBe('blocked_by_lock');
    expect(blocked.claims[0]?.policy_id).toBe('pol_human_lock_guard');
    expect(blocked.conflicts[0]?.claim_ids).toContain(lockedId);
    expect(store.getClaim('eng', lockedId)?.state).toBe('verified');

    // Corroborating the unlocked competitor ("Nginx") with primary deployment evidence must NOT promote it
    // while the human-locked competitor ("Envoy") is active in the open contradiction.
    const corrobBlocked = await pipeline.ingestAndReconcile(agentC, {
      workspace: 'eng',
      source_kind: 'external_integration',
      actor: 'deployer',
      observed_at: t4,
      claims: [
        {
          entity: { canonical_name: 'API Gateway', entity_type: 'service' },
          predicate: 'runs_in_production_on',
          predicate_category: 'runtime_state',
          value: 'Nginx',
          scope: { env: 'production' },
          valid_from: t4,
          evidence: [
            {
              evidence_kind: 'deployment_event',
              origin_kind: 'primary',
              excerpt: 'Conflicting Nginx deploy report',
              occurred_at: t4,
            },
          ],
        },
      ],
      authorization_basis: basis,
    });
    expect(corrobBlocked.claims[0]?.claim_id).toBe(unlocked.id);
    expect(corrobBlocked.claims[0]?.outcome).toBe('blocked_by_lock');
    expect(corrobBlocked.claims[0]?.policy_id).toBe('pol_human_lock_guard');
    expect(corrobBlocked.claims[0]?.conflict_id).toBe(conflict.id);
    expect(store.getClaim('eng', lockedId)?.state).toBe('verified');
  });

  it('blocks every out-of-order stale deployment event against the newest active claim', async () => {
    const { pipeline } = await setup();

    await pipeline.ingestAndReconcile(agentC, {
      workspace: 'eng',
      source_kind: 'external_integration',
      actor: 'deployer',
      observed_at: '2026-12-15T12:00:00.000Z',
      claims: [
        {
          entity: { canonical_name: 'Checkout API', entity_type: 'service' },
          predicate: 'runs_in_production_on',
          predicate_category: 'runtime_state',
          value: 'Cloud SQL',
          scope: { env: 'production' },
          valid_from: '2026-12-15T12:00:00.000Z',
          evidence: [
            {
              evidence_kind: 'deployment_event',
              origin_kind: 'primary',
              excerpt: 'Current prod deploy',
              occurred_at: '2026-12-15T12:00:00.000Z',
            },
          ],
        },
      ],
      authorization_basis: basis,
    });

    for (let day = 1; day <= 4; day += 1) {
      const ts = `2026-12-0${day}T08:00:00.000Z`;
      const res = await pipeline.ingestAndReconcile(agentC, {
        workspace: 'eng',
        source_kind: 'external_integration',
        actor: 'deployer',
        observed_at: ts,
        claims: [
          {
            entity: { canonical_name: 'Checkout API', entity_type: 'service' },
            predicate: 'runs_in_production_on',
            predicate_category: 'runtime_state',
            value: `Legacy-${day}`,
            scope: { env: 'production' },
            valid_from: ts,
            evidence: [
              {
                evidence_kind: 'deployment_event',
                origin_kind: 'primary',
                excerpt: `Late deploy from day ${day}`,
                occurred_at: ts,
              },
            ],
          },
        ],
        authorization_basis: basis,
      });
      expect(res.claims[0]?.policy_id).toBe('pol_stale_evidence_guard');
      expect(res.claims[0]?.superseded_claim_ids).toEqual([]);
      expect(res.claims[0]?.state).toBe('proposed');
    }
  });
});
