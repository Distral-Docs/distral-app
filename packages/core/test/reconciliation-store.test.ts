import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  HumanLockViolationError,
  InvalidStateTransitionError,
  NotFoundError,
  PolicyError,
  ValidationError,
  VersionConflictError,
} from '@distral/shared';
import { ReconciliationStore, openStateDb, schemaVersion } from '@distral/core';

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()!();
});

async function setupStore() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'distral-rec-store-'));
  const dbPath = path.join(dir, 'state.db');
  const db = openStateDb(dbPath);
  const store = new ReconciliationStore({ db });
  store.init();
  cleanups.push(async () => {
    db.close();
    await fs.rm(dir, { recursive: true, force: true });
  });
  return { dir, db, store };
}

const actor = { actor: 'alice', subject: 'alice@local', client: 'test-suite' };

describe('state.db pragmas and reconciliation migrations', () => {
  it('enables WAL, foreign_keys, and busy_timeout and initializes idempotently', async () => {
    const { db, store } = await setupStore();
    expect(db.prepare('PRAGMA journal_mode').get()).toMatchObject({ journal_mode: 'wal' });
    expect(db.prepare('PRAGMA foreign_keys').get()).toMatchObject({ foreign_keys: 1 });
    expect(db.prepare('PRAGMA busy_timeout').get()).toMatchObject({ timeout: 5000 });
    expect(schemaVersion(db, 'reconciliation')).toBe(1);
    // Second init is a no-op.
    store.init();
    expect(schemaVersion(db, 'reconciliation')).toBe(1);
  });

  it('supports nested transactions via SAVEPOINT without throwing', async () => {
    const { store } = await setupStore();
    const created = store.inTransaction(() => {
      const entity = store.createEntity({
        workspace: 'eng',
        entityType: 'service',
        canonicalName: 'Nested API',
        ...actor,
      });
      store.addEntityAlias({
        workspace: 'eng',
        entityId: entity.id,
        alias: 'nested-api',
        aliasKind: 'slug',
        confidenceSource: 'test',
      });
      return entity;
    });
    expect(store.getEntity('eng', created.id)?.canonical_name).toBe('Nested API');
    expect(store.findEntitiesByAlias('eng', 'nested-api')).toHaveLength(1);
  });
});

describe('entities, aliases, and page move tracking', () => {
  it('enforces unique external_key per workspace, optimistic locking, ambiguous aliases, and followMovedPage', async () => {
    const { store } = await setupStore();
    const e1 = store.createEntity({
      workspace: 'eng',
      entityType: 'service',
      canonicalName: 'Billing API',
      externalKey: 'svc:billing',
      wikiPagePath: 'wiki/eng/billing.md',
      ...actor,
    });
    expect(store.findEntityByExternalKey('eng', 'svc:billing')?.id).toBe(e1.id);
    // Same external_key in same workspace fails; different workspace succeeds.
    expect(() =>
      store.createEntity({
        workspace: 'eng',
        entityType: 'service',
        canonicalName: 'Duplicate Billing',
        externalKey: 'svc:billing',
        ...actor,
      }),
    ).toThrow();
    const eOtherWs = store.createEntity({
      workspace: 'fin',
      entityType: 'service',
      canonicalName: 'Billing API',
      externalKey: 'svc:billing',
      ...actor,
    });
    expect(eOtherWs.workspace).toBe('fin');

    // Ambiguous alias shared across two entities in the same workspace returns both.
    const e2 = store.createEntity({
      workspace: 'eng',
      entityType: 'service',
      canonicalName: 'Billing Worker',
      ...actor,
    });
    store.addEntityAlias({
      workspace: 'eng',
      entityId: e1.id,
      alias: 'Billing',
      aliasKind: 'name',
      confidenceSource: 'agent',
    });
    store.addEntityAlias({
      workspace: 'eng',
      entityId: e2.id,
      alias: '  billing ',
      aliasKind: 'name',
      confidenceSource: 'agent',
    });
    expect(store.findEntitiesByAlias('eng', 'BILLING').map((e) => e.id).sort()).toEqual(
      [e1.id, e2.id].sort(),
    );

    // Optimistic version conflict.
    const updated = store.updateEntity({
      workspace: 'eng',
      id: e1.id,
      expectedVersion: 1,
      description: 'Core billing service',
      ...actor,
    });
    expect(updated.version).toBe(2);
    expect(() =>
      store.updateEntity({
        workspace: 'eng',
        id: e1.id,
        expectedVersion: 1,
        description: 'Stale write',
        ...actor,
      }),
    ).toThrow(VersionConflictError);

    // followMovedPage tracks Option A links.
    expect(store.followMovedPage('wiki/eng/billing.md', 'wiki/eng/services/billing.md')).toBe(1);
    expect(store.getEntity('eng', e1.id)?.wiki_page_path).toBe('wiki/eng/services/billing.md');
  });
});

describe('observations, conditional pipeline states, and evidence lineage', () => {
  it('deduplicates observations by idempotency key and enforces extraction_required for raw text', async () => {
    const { store } = await setupStore();
    const first = store.insertObservation({
      workspace: 'eng',
      idempotencyKey: 'req-42',
      intakeMode: 'structured',
      rawPayload: { claims: [{ predicate: 'runs_on', value: 'Cloud SQL' }] },
      sourceKind: 'mcp_client',
      ...actor,
    });
    expect(first.deduplicated).toBe(false);
    expect(first.observation.status).toBe('ingested');

    const replay = store.insertObservation({
      workspace: 'eng',
      idempotencyKey: 'req-42',
      intakeMode: 'structured',
      rawPayload: { claims: [{ predicate: 'runs_on', value: 'Cloud SQL' }] },
      sourceKind: 'mcp_client',
      ...actor,
    });
    expect(replay.deduplicated).toBe(true);
    expect(replay.observation.id).toBe(first.observation.id);

    // Raw unstructured observation defaults to extraction_required and cannot jump to reconciled.
    const rawObs = store.insertObservation({
      workspace: 'eng',
      intakeMode: 'unstructured_raw',
      rawPayload: { text: 'Team thinks we moved prod db to Cloud SQL' },
      sourceKind: 'ai_agent',
      ...actor,
    });
    expect(rawObs.observation.status).toBe('extraction_required');
    expect(rawObs.observation.pipeline_stage_reached).toBe('ingested');

    expect(() =>
      store.insertObservation({
        workspace: 'eng',
        intakeMode: 'unstructured_raw',
        rawPayload: { text: 'invalid direct reconciled' },
        sourceKind: 'ai_agent',
        status: 'reconciled',
        ...actor,
      }),
    ).toThrow(ValidationError);

    expect(() =>
      store.updateObservationProgress('eng', rawObs.observation.id, {
        status: 'reconciled',
        pipelineStageReached: 'ingested',
        ...actor,
      }),
    ).toThrow(ValidationError);

    const progressed = store.updateObservationProgress('eng', rawObs.observation.id, {
      status: 'reconciled',
      pipelineStageReached: 'conflict_resolved',
      ...actor,
    });
    expect(progressed.status).toBe('reconciled');

    // Structured observations also cannot jump to reconciled before conflict_resolved/projected.
    expect(() =>
      store.insertObservation({
        workspace: 'eng',
        intakeMode: 'structured',
        rawPayload: { claims: [] },
        sourceKind: 'mcp_client',
        status: 'reconciled',
        pipelineStageReached: 'ingested',
        ...actor,
      }),
    ).toThrow(ValidationError);
  });

  it('tracks root_source_hash lineage so repeated restatements count as one independent lineage', async () => {
    const { store } = await setupStore();
    const entity = store.createEntity({
      workspace: 'eng',
      entityType: 'service',
      canonicalName: 'Production API',
      ...actor,
    });
    const claim = store.createClaim({
      workspace: 'eng',
      entityId: entity.id,
      predicate: 'runs_in_production_on',
      predicateCategory: 'runtime_state',
      value: 'Cloud SQL',
      scope: { env: 'production' },
      ...actor,
    });

    // Primary evidence from a commit
    const primaryCommit = store.insertEvidence({
      workspace: 'eng',
      originKind: 'primary',
      evidenceKind: 'git_commit',
      sourceRef: { type: 'commit', ref: 'deadbeef' },
      excerpt: 'Switch DATABASE_URL to Cloud SQL',
      actor: 'ci',
      subject: 'ci',
      client: 'github',
    });
    // Agent A restates the same commit via derived_from_evidence_id
    const restateA = store.insertEvidence({
      workspace: 'eng',
      derivedFromEvidenceId: primaryCommit.id,
      originKind: 'agent_restatement',
      evidenceKind: 'agent_observation',
      excerpt: 'Claude saw commit deadbeef moving to Cloud SQL',
      actor: 'claude',
      subject: 'alice',
      client: 'claude-desktop',
    });
    // Agent B cites the same commit ref independently
    const restateB = store.insertEvidence({
      workspace: 'eng',
      originKind: 'agent_restatement',
      evidenceKind: 'agent_observation',
      sourceRef: { type: 'commit', ref: 'DEADBEEF' },
      excerpt: 'Codex also referenced commit DEADBEEF',
      actor: 'codex',
      subject: 'alice',
      client: 'codex-cli',
    });

    expect(restateA.root_source_hash).toBe(primaryCommit.root_source_hash);
    expect(restateB.root_source_hash).toBe(primaryCommit.root_source_hash);

    store.attachEvidenceToClaim({
      workspace: 'eng',
      claimId: claim.id,
      evidenceId: primaryCommit.id,
      stance: 'supports',
      ...actor,
    });
    store.attachEvidenceToClaim({
      workspace: 'eng',
      claimId: claim.id,
      evidenceId: restateA.id,
      stance: 'supports',
      ...actor,
    });
    store.attachEvidenceToClaim({
      workspace: 'eng',
      claimId: claim.id,
      evidenceId: restateB.id,
      stance: 'supports',
      ...actor,
    });

    const singleLineage = store.getClaimLineageSummary('eng', claim.id, 'supports');
    expect(singleLineage.total_evidence).toBe(3);
    expect(singleLineage.independent_lineages).toBe(1);
    expect(singleLineage.distinct_clients).toBe(3);

    // Adding an independent deployment event raises independent_lineages to 2.
    const deployEvd = store.insertEvidence({
      workspace: 'eng',
      originKind: 'primary',
      evidenceKind: 'deployment_event',
      sourceRef: { type: 'url', ref: 'deploy-881', url: 'https://deploy.example.com/881' },
      excerpt: 'Prod deploy 881 succeeded against Cloud SQL',
      actor: 'deployer',
      subject: 'deployer',
      client: 'cloud-run',
    });
    store.attachEvidenceToClaim({
      workspace: 'eng',
      claimId: claim.id,
      evidenceId: deployEvd.id,
      stance: 'supports',
      ...actor,
    });

    const twoLineages = store.getClaimLineageSummary('eng', claim.id, 'supports');
    expect(twoLineages.total_evidence).toBe(4);
    expect(twoLineages.independent_lineages).toBe(2);

    // Cross-workspace parent evidence or attachment is rejected.
    const otherEntity = store.createEntity({
      workspace: 'sec',
      entityType: 'service',
      canonicalName: 'Secret API',
      ...actor,
    });
    const otherClaim = store.createClaim({
      workspace: 'sec',
      entityId: otherEntity.id,
      predicate: 'uses_auth',
      value: 'oidc',
      ...actor,
    });
    expect(() =>
      store.insertEvidence({
        workspace: 'sec',
        derivedFromEvidenceId: primaryCommit.id,
        originKind: 'derived',
        evidenceKind: 'agent_observation',
        excerpt: 'cross-workspace leak attempt',
        ...actor,
      }),
    ).toThrow(NotFoundError);
    expect(() =>
      store.attachEvidenceToClaim({
        workspace: 'sec',
        claimId: otherClaim.id,
        evidenceId: primaryCommit.id,
        stance: 'supports',
        ...actor,
      }),
    ).toThrow(NotFoundError);
  });
});

describe('bi-temporal reconstruction, locks, conflicts, workspace ACLs, and outbox', () => {
  it('reconstructs exact historical belief states (including same-ms seq ties) and valid-time intervals', async () => {
    const { store } = await setupStore();
    const entity = store.createEntity({
      workspace: 'eng',
      entityType: 'service',
      canonicalName: 'Production API',
      ...actor,
    });

    const t1 = '2026-12-01T10:00:00.000Z';
    const t2 = '2026-12-05T10:00:00.000Z';
    const t3 = '2026-12-10T10:00:00.000Z';
    const t4 = '2026-12-15T10:00:00.000Z';

    const c1 = store.createClaim({
      workspace: 'eng',
      entityId: entity.id,
      predicate: 'runs_in_production_on',
      predicateCategory: 'runtime_state',
      value: 'PostgreSQL',
      scope: { env: 'production' },
      state: 'proposed',
      validFrom: t1,
      recordedAt: t1,
      ...actor,
    });
    const c1v2 = store.transitionClaimState({
      workspace: 'eng',
      claimId: c1.id,
      expectedVersion: 1,
      toState: 'verified',
      isHuman: true,
      recordedAt: t2,
      ...actor,
    });
    // Same-millisecond transitions at t3 (disputed -> verified -> disputed) — seq DESC resolves exact causal order.
    const c1v3a = store.transitionClaimState({
      workspace: 'eng',
      claimId: c1.id,
      expectedVersion: c1v2.version,
      toState: 'disputed',
      recordedAt: t3,
      ...actor,
    });
    const c1v3b = store.transitionClaimState({
      workspace: 'eng',
      claimId: c1.id,
      expectedVersion: c1v3a.version,
      toState: 'verified',
      isHuman: true,
      recordedAt: t3,
      ...actor,
    });
    const c1v3 = store.transitionClaimState({
      workspace: 'eng',
      claimId: c1.id,
      expectedVersion: c1v3b.version,
      toState: 'disputed',
      recordedAt: t3,
      ...actor,
    });
    const c2 = store.createClaim({
      workspace: 'eng',
      entityId: entity.id,
      predicate: 'runs_in_production_on',
      predicateCategory: 'runtime_state',
      value: 'Cloud SQL',
      scope: { env: 'production' },
      state: 'verified',
      validFrom: t4,
      recordedAt: t4,
      ...actor,
    });
    store.transitionClaimState({
      workspace: 'eng',
      claimId: c1.id,
      expectedVersion: c1v3.version,
      toState: 'superseded',
      supersededByClaimId: c2.id,
      validUntil: t4,
      isHuman: true,
      recordedAt: t4,
      ...actor,
    });

    // Belief at t1: c1 proposed
    expect(store.reconstructBeliefAt('eng', t1, { entityId: entity.id })).toMatchObject([
      { claim_id: c1.id, state: 'proposed', value: 'PostgreSQL' },
    ]);
    // Belief at t2: c1 verified
    expect(store.reconstructBeliefAt('eng', t2, { entityId: entity.id })).toMatchObject([
      { claim_id: c1.id, state: 'verified', value: 'PostgreSQL' },
    ]);
    // Belief at t3: c1 disputed
    expect(store.reconstructBeliefAt('eng', t3, { entityId: entity.id })).toMatchObject([
      { claim_id: c1.id, state: 'disputed', value: 'PostgreSQL' },
    ]);
    // Belief at t4: only c2 active; with includeSuperseded, c1 appears as superseded.
    expect(store.reconstructBeliefAt('eng', t4, { entityId: entity.id })).toMatchObject([
      { claim_id: c2.id, state: 'verified', value: 'Cloud SQL' },
    ]);
    const withSup = store.reconstructBeliefAt('eng', t4, {
      entityId: entity.id,
      includeSuperseded: true,
    });
    expect(withSup.find((s) => s.claim_id === c1.id)).toMatchObject({
      state: 'superseded',
      superseded_by_claim_id: c2.id,
    });

    // World validity time queries include superseded claims by default; explicit false excludes them.
    expect(
      store.queryClaimsValidAt('eng', '2026-12-12T00:00:00.000Z', {
        entityId: entity.id,
      }),
    ).toMatchObject([{ id: c1.id, value: 'PostgreSQL' }]);
    expect(
      store.queryClaimsValidAt('eng', '2026-12-12T00:00:00.000Z', {
        entityId: entity.id,
        includeSuperseded: false,
      }),
    ).toEqual([]);
    expect(
      store.queryClaimsValidAt('eng', '2026-12-16T00:00:00.000Z', {
        entityId: entity.id,
      }),
    ).toMatchObject([{ id: c2.id, value: 'Cloud SQL' }]);

    // Terminal state refuses further transitions.
    expect(() =>
      store.transitionClaimState({
        workspace: 'eng',
        claimId: c1.id,
        expectedVersion: c1v3.version + 1,
        toState: 'verified',
        isHuman: true,
        ...actor,
      }),
    ).toThrow(InvalidStateTransitionError);
  });

  it('enforces human-only locks, independent conflict lifecycle, workspace filtering, and outbox', async () => {
    const { store } = await setupStore();
    const engEntity = store.createEntity({
      workspace: 'eng',
      entityType: 'decision',
      canonicalName: 'Auth Decision',
      ...actor,
    });
    store.createEntity({
      workspace: 'hr',
      entityType: 'decision',
      canonicalName: 'HR Policy',
      ...actor,
    });

    const claim = store.createClaim({
      workspace: 'eng',
      entityId: engEntity.id,
      predicate: 'auth_protocol',
      predicateCategory: 'decision',
      value: 'OAuth 2.1 PKCE S256',
      state: 'verified',
      ...actor,
    });

    expect(() =>
      store.setClaimHumanLock({
        workspace: 'eng',
        claimId: claim.id,
        expectedVersion: claim.version,
        locked: true,
        isHuman: false,
        ...actor,
      }),
    ).toThrow(PolicyError);

    const locked = store.setClaimHumanLock({
      workspace: 'eng',
      claimId: claim.id,
      expectedVersion: claim.version,
      locked: true,
      isHuman: true,
      reason: 'Security sign-off',
      ...actor,
    });
    expect(locked.human_locked).toBe(true);

    expect(() =>
      store.transitionClaimState({
        workspace: 'eng',
        claimId: claim.id,
        expectedVersion: locked.version,
        toState: 'superseded',
        isHuman: false,
        ...actor,
      }),
    ).toThrow(HumanLockViolationError);

    // Independent conflict lifecycle
    const conflict = store.createConflict({
      workspace: 'eng',
      conflictKind: 'human_lock_blocked',
      entityId: engEntity.id,
      predicate: 'auth_protocol',
      scopeKey: 'global',
      claimIds: [claim.id],
      ...actor,
    });
    const reviewing = store.transitionConflictState({
      workspace: 'eng',
      conflictId: conflict.id,
      toState: 'under_review',
      ...actor,
    });
    expect(reviewing.status).toBe('under_review');
    const resolved = store.transitionConflictState({
      workspace: 'eng',
      conflictId: conflict.id,
      toState: 'resolved',
      resolutionSummary: 'Retained PKCE S256',
      ...actor,
    });
    expect(resolved.status).toBe('resolved');
    expect(resolved.resolved_by).toBe('alice');
    expect(() =>
      store.transitionConflictState({
        workspace: 'eng',
        conflictId: conflict.id,
        toState: 'under_review',
        ...actor,
      }),
    ).toThrow(InvalidStateTransitionError);
    const reopened = store.transitionConflictState({
      workspace: 'eng',
      conflictId: conflict.id,
      toState: 'reopened',
      ...actor,
    });
    expect(reopened.status).toBe('reopened');
    expect(reopened.resolved_at).toBeNull();

    // Workspace isolation
    expect(store.listEntities({ allowedWorkspaces: ['eng'] })).toHaveLength(1);
    expect(store.listEntities({ allowedWorkspaces: ['eng'], workspace: 'hr' })).toHaveLength(0);
    expect(store.listClaims({ allowedWorkspaces: ['hr'] })).toHaveLength(0);
    expect(store.listConflicts({ allowedWorkspaces: ['hr'] })).toHaveLength(0);

    // Relationships & outbox
    // Relationships enforce same-workspace referential integrity
    const hrEntity = store.createEntity({
      workspace: 'hr',
      entityType: 'decision',
      canonicalName: 'HR Only Entity',
      ...actor,
    });
    expect(() =>
      store.createRelationship({
        workspace: 'eng',
        fromKind: 'entity',
        fromId: engEntity.id,
        relType: 'related_to',
        toKind: 'entity',
        toId: hrEntity.id,
        createdBy: 'alice',
        subject: 'alice@local',
        client: 'test-suite',
      }),
    ).toThrow(NotFoundError);
    expect(() =>
      store.createRelationship({
        workspace: 'eng',
        fromKind: 'entity',
        fromId: hrEntity.id,
        relType: 'related_to',
        toKind: 'claim',
        toId: claim.id,
        createdBy: 'alice',
        subject: 'alice@local',
        client: 'test-suite',
      }),
    ).toThrow(NotFoundError);

    const rel = store.createRelationship({
      workspace: 'eng',
      fromKind: 'entity',
      fromId: engEntity.id,
      relType: 'related_to',
      toKind: 'claim',
      toId: claim.id,
      createdBy: 'alice',
      subject: 'alice@local',
      client: 'test-suite',
    });
    expect(store.listRelationshipsForObject('eng', 'claim', claim.id)).toMatchObject([
      { id: rel.id, rel_type: 'related_to' },
    ]);

    const obx = store.enqueueOutbox({
      workspace: 'eng',
      eventKind: 'project_entity',
      targetId: engEntity.id,
      createdAt: '2026-12-21T00:00:00.000Z',
    });
    expect(store.listPendingOutbox(10, '2026-12-21T01:00:00.000Z')).toHaveLength(1);
    const processing = store.markOutboxStatus(obx.id, 'processing');
    expect(processing.attempts).toBe(1);
    const failed = store.markOutboxStatus(obx.id, 'failed', { lastError: 'transient git lock' });
    expect(failed.attempts).toBe(1);
    const done = store.markOutboxStatus(obx.id, 'done');
    expect(done.status).toBe('done');
    expect(done.attempts).toBe(1);
    expect(store.listPendingOutbox(10, '2026-12-21T01:00:00.000Z')).toHaveLength(0);
  });
});
