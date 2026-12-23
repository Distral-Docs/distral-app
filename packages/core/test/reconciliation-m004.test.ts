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
  KnowledgeExplainer,
  KnowledgeProjector,
  KnowledgeService,
  ReconciliationGovernanceService,
  ReconciliationPipeline,
  ReconciliationStore,
  SqliteSearchIndex,
  evaluateEvidenceForClaim,
  openStateDb,
  spliceReconciledSection,
  summarizeClaimEvidenceProfile,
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

const otherWsAgent: AuthPrincipal = {
  subject: 'outsider@local',
  clientId: 'cursor',
  scopes: ['knowledge:read', 'knowledge:write'],
  workspaces: ['sales'],
  writeWorkspaces: ['sales'],
  authType: 'pat',
  actorType: 'agent',
};

const basis = {
  mode: 'user_directed' as const,
  user_intent_summary: 'Reconcile and verify engineering knowledge',
};

async function setup() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'distral-rec-m004-'));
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
  const explainer = new KnowledgeExplainer({ store, policy: knowledge.policy });
  const governance = new ReconciliationGovernanceService({
    store,
    policy: knowledge.policy,
    audit,
  });
  const projector = new KnowledgeProjector({ store, knowledge, audit });

  cleanups.push(async () => {
    searchIndex.close();
    db.close();
    await fs.rm(dir, { recursive: true, force: true });
  });

  return { dir, db, gitStore, searchIndex, knowledge, store, audit, pipeline, explainer, governance, projector };
}

describe('M004 5D evidence evaluation', () => {
  it('scores authority, directness, and recency contextually by predicate category', async () => {
    const { store } = await setup();

    const gitEv = store.insertEvidence({
      workspace: 'eng',
      originKind: 'primary',
      evidenceKind: 'git_commit',
      sourceRef: { type: 'commit', ref: 'abc123' },
      excerpt: 'Switched DB adapter',
      actor: 'ci',
      subject: 'ci',
      client: 'github',
      occurredAt: '2026-12-10T00:00:00.000Z',
      recordedAt: '2026-12-10T00:00:00.000Z',
    });
    const deployEv = store.insertEvidence({
      workspace: 'eng',
      originKind: 'primary',
      evidenceKind: 'deployment_event',
      excerpt: 'Prod deploy completed',
      actor: 'deployer',
      subject: 'deployer',
      client: 'cloud-run',
      occurredAt: '2026-12-10T00:00:00.000Z',
      recordedAt: '2026-12-10T00:00:00.000Z',
    });
    const restateEv = store.insertEvidence({
      workspace: 'eng',
      derivedFromEvidenceId: gitEv.id,
      originKind: 'agent_restatement',
      evidenceKind: 'agent_observation',
      excerpt: 'Repeated commit message',
      actor: 'claude',
      subject: 'agent-a@local',
      client: 'claude-desktop',
      occurredAt: '2026-12-19T00:00:00.000Z',
      recordedAt: '2026-12-19T00:00:00.000Z',
    });

    const gitCodeDim = evaluateEvidenceForClaim({
      predicateCategory: 'code_fact',
      evidence: gitEv,
      peerEvidenceForStance: [gitEv],
      asOf: '2026-12-20T00:00:00.000Z',
    });
    expect(gitCodeDim.authority).toBe('authoritative');
    expect(gitCodeDim.directness).toBe('direct');
    expect(gitCodeDim.recency.bucket).toBe('fresh');
    expect(gitCodeDim.integrity.has_external_ref).toBe(true);

    const gitRuntimeDim = evaluateEvidenceForClaim({
      predicateCategory: 'runtime_state',
      evidence: gitEv,
      peerEvidenceForStance: [gitEv],
      asOf: '2026-12-30T00:00:00.000Z',
    });
    expect(gitRuntimeDim.authority).toBe('high');
    expect(gitRuntimeDim.directness).toBe('indirect');
    expect(gitRuntimeDim.recency.bucket).toBe('aging');

    const deployRuntimeDim = evaluateEvidenceForClaim({
      predicateCategory: 'runtime_state',
      evidence: deployEv,
      peerEvidenceForStance: [deployEv],
      asOf: '2026-12-12T00:00:00.000Z',
    });
    expect(deployRuntimeDim.authority).toBe('authoritative');
    expect(deployRuntimeDim.directness).toBe('direct');
    expect(deployRuntimeDim.recency.bucket).toBe('fresh');

    const restateDim = evaluateEvidenceForClaim({
      predicateCategory: 'health',
      evidence: restateEv,
      peerEvidenceForStance: [restateEv],
      asOf: '2026-12-29T00:00:00.000Z',
    });
    expect(restateDim.authority).toBe('low');
    expect(restateDim.directness).toBe('inferred');
    expect(restateDim.recency.bucket).toBe('stale');
  });

  it('detects echo-chamber corroboration and persists 5D evaluation_json via pipeline', async () => {
    const { store, pipeline } = await setup();

    const first = await pipeline.ingestAndReconcile(agentA, {
      workspace: 'eng',
      source_kind: 'ai_agent',
      actor: 'claude',
      claims: [
        {
          entity: { canonical_name: 'Search Index', entity_type: 'service' },
          predicate: 'backing_engine',
          predicate_category: 'architecture',
          value: 'SQLite FTS5',
          evidence: [{ evidence_kind: 'document', origin_kind: 'primary', source_ref: { type: 'url', ref: 'doc-1' }, excerpt: 'Design doc says FTS5' }],
        },
      ],
      authorization_basis: basis,
    });
    const claimId = first.claims[0]!.claim_id;
    const attached = store.listEvidenceForClaim('eng', claimId);
    expect(attached[0]?.evaluation).not.toBeNull();
    expect(attached[0]?.evaluation?.authority).toBe('high');
    const rootEvidenceId = attached[0]!.evidence.id;

    // Two more agents restate the exact same root evidence
    await pipeline.ingestAndReconcile(agentB, {
      workspace: 'eng',
      source_kind: 'ai_agent',
      actor: 'gemini',
      claims: [
        {
          entity: { canonical_name: 'Search Index', entity_type: 'service' },
          predicate: 'backing_engine',
          predicate_category: 'architecture',
          value: 'SQLite FTS5',
          evidence: [{ evidence_kind: 'agent_observation', origin_kind: 'agent_restatement', derived_from_evidence_id: rootEvidenceId, excerpt: 'Restating doc-1' }],
        },
      ],
      authorization_basis: basis,
    });
    await pipeline.ingestAndReconcile(agentC, {
      workspace: 'eng',
      source_kind: 'ai_agent',
      actor: 'codex',
      claims: [
        {
          entity: { canonical_name: 'Search Index', entity_type: 'service' },
          predicate: 'backing_engine',
          predicate_category: 'architecture',
          value: 'SQLite FTS5',
          evidence: [{ evidence_kind: 'agent_observation', origin_kind: 'agent_restatement', derived_from_evidence_id: rootEvidenceId, excerpt: 'Also restating doc-1' }],
        },
      ],
      authorization_basis: basis,
    });

    const profile = summarizeClaimEvidenceProfile({
      claim: store.getClaim('eng', claimId)!,
      evidenceLinks: store.listEvidenceForClaim('eng', claimId),
    });
    expect(profile.supporting_total).toBe(3);
    expect(profile.supporting_independent_lineages).toBe(1);
    expect(profile.supporting_distinct_actors).toBe(3);
    expect(profile.has_echo_chamber_warning).toBe(true);
  });
});

describe('M004 explainability, belief diff, and workspace ACLs', () => {
  it('explains full Section 14 provenance, diffs historical beliefs, and enforces read ACLs', async () => {
    const { store, pipeline, explainer } = await setup();

    const tPg = '2026-12-01T09:00:00.000Z';
    const tAgentC = '2026-12-05T09:00:00.000Z';
    const tDeploy = '2026-12-10T09:00:00.000Z';

    const rA = await pipeline.ingestAndReconcile(agentA, {
      workspace: 'eng',
      source_kind: 'ai_agent',
      actor: 'claude',
      observed_at: tPg,
      claims: [
        {
          entity: { canonical_name: 'Production API', aliases: ['prod-api'], entity_type: 'service' },
          predicate: 'runs_in_production_on',
          predicate_category: 'runtime_state',
          value: 'PostgreSQL',
          scope: { env: 'production' },
          valid_from: tPg,
          evidence: [{ evidence_kind: 'agent_observation', excerpt: 'Observed pg pool', occurred_at: tPg }],
        },
      ],
      authorization_basis: basis,
    });
    const entityId = rA.claims[0]!.entity_id;
    const pgClaimId = rA.claims[0]!.claim_id;
    const tAfterPg = new Date().toISOString();
    await new Promise((r) => setTimeout(r, 10));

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
          evidence: [{ evidence_kind: 'agent_observation', excerpt: 'Migrated', occurred_at: tAgentC }],
        },
      ],
      authorization_basis: basis,
    });
    const cloudClaimId = rC.claims[0]!.claim_id;

    await pipeline.ingestAndReconcile(agentC, {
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
              source_ref: { type: 'url', ref: 'deploy-1', url: 'https://deploy.example.com/1' },
              excerpt: 'Switched DATABASE_URL to Cloud SQL',
              occurred_at: tDeploy,
            },
          ],
        },
      ],
      authorization_basis: basis,
    });
    const tAfterDeploy = new Date().toISOString();

    const explanation = explainer.explainClaim(agentA, {
      workspace: 'eng',
      claimId: cloudClaimId,
      asOf: tDeploy,
    });
    expect(explanation.entity.id).toBe(entityId);
    expect(explanation.entity_aliases.map((a) => a.alias)).toContain('prod-api');
    expect(explanation.evidence_profile.has_direct_authoritative_support).toBe(true);
    expect(explanation.contributing_sources.length).toBeGreaterThanOrEqual(2);
    expect(explanation.original_observations.length).toBeGreaterThanOrEqual(2);
    expect(explanation.supersession_chain.previous_claims.map((p) => p.claim_id)).toEqual([pgClaimId]);
    expect(explanation.supersession_chain.previous_claims[0]?.policy_id).toBe(
      'pol_authoritative_runtime_supersession',
    );
    expect(explanation.policies_applied.length).toBeGreaterThan(0);
    expect(explanation.uncertainties.open_conflicts).toHaveLength(0);
    expect(explanation.summary).toContain('Production API');
    expect(explanation.summary).toContain('Cloud SQL');

    const entityExp = explainer.explainEntity(agentA, { workspace: 'eng', entityId });
    expect(entityExp.claims.map((c) => c.claim.id)).toEqual([cloudClaimId]);

    const histBefore = explainer.reconstructBelief(agentA, {
      workspace: 'eng',
      asOfRecorded: tAfterPg,
      entityId,
    });
    expect(histBefore.beliefs.map((b) => `${b.claim_id}:${b.state}`)).toEqual([`${pgClaimId}:proposed`]);

    const diff = explainer.diffBeliefs(agentA, {
      workspace: 'eng',
      fromRecordedAt: tAfterPg,
      toRecordedAt: tAfterDeploy,
      entityId,
    });
    expect(diff.added.map((b) => b.claim_id)).toEqual([cloudClaimId]);
    expect(diff.changed).toHaveLength(1);
    expect(diff.changed[0]?.claim_id).toBe(pgClaimId);
    expect(diff.changed[0]?.before.state).toBe('proposed');
    expect(diff.changed[0]?.after.state).toBe('superseded');
    expect(diff.events_between.length).toBeGreaterThan(0);

    // Cross-workspace ACL enforcement
    expect(() =>
      explainer.explainClaim(otherWsAgent, { workspace: 'eng', claimId: cloudClaimId }),
    ).toThrow(/workspace/i);
    expect(() =>
      explainer.reconstructBelief(otherWsAgent, { workspace: 'eng', asOfRecorded: tAfterDeploy }),
    ).toThrow(/workspace/i);
    expect(store.getClaim('eng', cloudClaimId)?.state).toBe('verified');
  });
});

describe('M004 human governance and Option A projection', () => {
  it('enforces human-only governance operations and resolves conflicts with projection enqueueing', async () => {
    const { store, pipeline, governance } = await setup();

    const r1 = await pipeline.ingestAndReconcile(agentA, {
      workspace: 'eng',
      source_kind: 'ai_agent',
      actor: 'claude',
      claims: [
        {
          entity: { canonical_name: 'Payments API', entity_type: 'service' },
          predicate: 'owner_team',
          predicate_category: 'ownership',
          value: 'billing',
        },
      ],
      authorization_basis: basis,
    });
    const r2 = await pipeline.ingestAndReconcile(agentB, {
      workspace: 'eng',
      source_kind: 'ai_agent',
      actor: 'gemini',
      claims: [
        {
          entity: { canonical_name: 'Payments API', entity_type: 'service' },
          predicate: 'owner_team',
          predicate_category: 'ownership',
          value: 'fintech',
        },
      ],
      authorization_basis: basis,
    });
    const entityId = r1.claims[0]!.entity_id;
    const claim1Id = r1.claims[0]!.claim_id;
    const claim2Id = r2.claims[0]!.claim_id;
    const conflictId = r2.conflicts[0]!.id;

    // Non-human principals are strictly rejected across all governance methods
    expect(() =>
      governance.lockClaim(agentA, { workspace: 'eng', claimId: claim1Id, expectedVersion: 1 }),
    ).toThrow(/human actor/i);
    expect(() =>
      governance.verifyClaim(agentA, { workspace: 'eng', claimId: claim1Id, expectedVersion: 1 }),
    ).toThrow(/human actor/i);
    expect(() =>
      governance.rejectClaim(agentA, {
        workspace: 'eng',
        claimId: claim1Id,
        expectedVersion: 1,
        reason: 'nope',
      }),
    ).toThrow(/human actor/i);
    expect(() =>
      governance.resolveConflict(agentA, {
        workspace: 'eng',
        conflictId,
        action: 'resolve',
        winningClaimId: claim1Id,
        resolutionSummary: 'nope',
      }),
    ).toThrow(/human actor/i);
    expect(() =>
      governance.linkEntityToWikiPage(agentA, {
        workspace: 'eng',
        entityId,
        expectedVersion: 1,
        wikiPagePath: 'wiki/eng/payments.md',
      }),
    ).toThrow(/human actor/i);

    // Cross-workspace wiki_page_path rejected
    expect(() =>
      governance.linkEntityToWikiPage(humanPrincipal, {
        workspace: 'eng',
        entityId,
        expectedVersion: 1,
        wikiPagePath: 'wiki/sales/payments.md',
      }),
    ).toThrow(/belongs to workspace "sales"/i);

    const linked = governance.linkEntityToWikiPage(humanPrincipal, {
      workspace: 'eng',
      entityId,
      expectedVersion: 1,
      wikiPagePath: 'wiki/eng/payments.md',
    });
    expect(linked.wiki_page_path).toBe('wiki/eng/payments.md');

    const resolved = governance.resolveConflict(humanPrincipal, {
      workspace: 'eng',
      conflictId,
      action: 'resolve',
      winningClaimId: claim2Id,
      resolutionSummary: 'Owned by fintech org',
    });
    expect(resolved.conflict.status).toBe('resolved');
    expect(resolved.winning_claim?.id).toBe(claim2Id);
    expect(resolved.winning_claim?.state).toBe('verified');
    expect(resolved.superseded_claim_ids).toEqual([claim1Id]);

    const locked = governance.lockClaim(humanPrincipal, {
      workspace: 'eng',
      claimId: claim2Id,
      expectedVersion: resolved.winning_claim!.version,
      reason: 'Org chart decision',
    });
    expect(locked.human_locked).toBe(true);
    const unlocked = governance.unlockClaim(humanPrincipal, {
      workspace: 'eng',
      claimId: claim2Id,
      expectedVersion: locked.version,
    });
    expect(unlocked.human_locked).toBe(false);

    const outbox = store.listOutboxForTarget('eng', 'project_entity', entityId, 'pending');
    expect(outbox.length).toBeGreaterThanOrEqual(2);
  });

  it('projects fenced Option A Markdown safely, preserves human locks, recovers stale outbox, and rebuilds deterministically', async () => {
    const { gitStore, knowledge, store, pipeline, governance, projector } = await setup();

    const originalBody = [
      '# Payments Service',
      '',
      'Human-authored overview that must stay untouched.',
      '',
      '<!-- human:lock -->',
      'Always keep double-entry ledger reconciliation enabled.',
      '<!-- /human:lock -->',
    ].join('\n');

    await knowledge.createPage(humanPrincipal, {
      page_path: 'wiki/eng/payments-service.md',
      title: 'Payments Service',
      workspace: 'eng',
      page_type: 'architecture',
      content_markdown: originalBody,
      actor: 'alice',
      client: 'web',
      authorization_basis: basis,
    });

    const r1 = await pipeline.ingestAndReconcile(agentA, {
      workspace: 'eng',
      source_kind: 'ai_agent',
      actor: 'claude',
      claims: [
        {
          entity: {
            canonical_name: 'Payments Service',
            entity_type: 'service',
            wiki_page_path: 'wiki/eng/payments-service.md',
          },
          predicate: 'runs_in_production_on',
          predicate_category: 'runtime_state',
          value: 'PostgreSQL',
          scope: { env: 'production' },
        },
      ],
      authorization_basis: basis,
    });
    const entityId = r1.claims[0]!.entity_id;

    // 1. Outbox run updates page in Git + search index while preserving prose & lock verbatim
    const firstRun = await projector.processPendingOutbox();
    expect(firstRun.succeeded).toBe(1);
    expect(firstRun.outcomes[0]?.action).toBe('updated');
    const firstSha = firstRun.outcomes[0]!.commit_sha!;

    const pageAfterFirst = await gitStore.readPageFile('wiki/eng/payments-service.md');
    expect(pageAfterFirst.body).toContain('Human-authored overview that must stay untouched.');
    expect(pageAfterFirst.body).toContain(
      '<!-- human:lock -->\nAlways keep double-entry ledger reconciliation enabled.\n<!-- /human:lock -->',
    );
    expect(pageAfterFirst.body).toContain(`<!-- distral:reconciled:start entity=${entityId} -->`);
    expect(pageAfterFirst.body).toContain('PostgreSQL');

    const searchRes = await knowledge.searchKnowledge(agentA, {
      query: 'PostgreSQL',
      workspace: 'eng',
    });
    expect(searchRes.hits.some((h) => h.page_path === 'wiki/eng/payments-service.md')).toBe(true);

    // 2. Re-projecting unchanged state is a byte-identical no-op (no duplicate Git commit)
    const noopRun = await projector.projectEntity('eng', entityId);
    expect(noopRun.action).toBe('unchanged');
    expect(noopRun.commit_sha).toBeNull();
    expect(await gitStore.getFileRevision('wiki/eng/payments-service.md')).toBe(firstSha);

    // 3. Crash recovery: simulate stuck 'processing' row with old updated_at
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
    expect(store.listOutboxForTarget('eng', 'project_entity', entityId, 'done').length).toBe(2);

    // 4. Rebuildability: manually strip the fenced section and rebuild from state.db
    await knowledge.updatePage(humanPrincipal, {
      page_path: 'wiki/eng/payments-service.md',
      expected_revision: firstSha,
      content_markdown: originalBody,
      actor: 'alice',
      client: 'web',
      authorization_basis: basis,
    });
    const rebuilt = await projector.rebuildWorkspaceProjections('eng');
    expect(rebuilt[0]?.action).toBe('updated');
    const pageRebuilt = await gitStore.readPageFile('wiki/eng/payments-service.md');
    expect(pageRebuilt.body).toBe(pageAfterFirst.body);

    // 5. Missing linked page skips cleanly unless auto_create_entity_pages is enabled
    const missingEnt = await pipeline.ingestAndReconcile(agentA, {
      workspace: 'eng',
      source_kind: 'ai_agent',
      actor: 'claude',
      claims: [
        {
          entity: {
            canonical_name: 'Billing Cron',
            entity_type: 'service',
            wiki_page_path: 'wiki/eng/billing-cron.md',
          },
          predicate: 'owner_team',
          value: 'platform',
        },
      ],
      authorization_basis: basis,
    });
    const missingEntId = missingEnt.claims[0]!.entity_id;
    const skipped = await projector.projectEntity('eng', missingEntId);
    expect(skipped.action).toBe('skipped_missing_page');

    const created = await projector.projectEntity('eng', missingEntId, { allowAutoCreate: true });
    expect(created.action).toBe('created');
    expect(await gitStore.pageExists('wiki/eng/billing-cron.md')).toBe(true);

    // 5b. Unlinked entity auto-creates under wiki/<ws>/entities/<slug>.md when enabled in workspace-policy.yaml
    const policyYaml = await gitStore.readRawRepoFile('_schema/workspace-policy.yaml');
    await gitStore.commitFilesAtomic(
      [
        {
          relPath: '_schema/workspace-policy.yaml',
          content: `${policyYaml.trimEnd()}\nreconciliation:\n  auto_create_entity_pages: true\n`,
        },
      ],
      {
        operation: 'update',
        summary: 'Enable auto_create_entity_pages',
        actor: 'alice',
        client: 'web',
        pageIds: [],
      },
    );
    const unlinkedEnt = await pipeline.ingestAndReconcile(agentA, {
      workspace: 'eng',
      source_kind: 'ai_agent',
      actor: 'claude',
      claims: [
        {
          entity: { canonical_name: 'Webhook Relay', entity_type: 'service' },
          predicate: 'owner_team',
          value: 'integrations',
        },
      ],
      authorization_basis: basis,
    });
    const autoCreated = await projector.projectEntity('eng', unlinkedEnt.claims[0]!.entity_id);
    expect(autoCreated.action).toBe('created');
    expect(autoCreated.wiki_page_path).toBe('wiki/eng/entities/webhook-relay.md');
    expect(await gitStore.pageExists('wiki/eng/entities/webhook-relay.md')).toBe(true);

    // 6. Overlapping <!-- human:lock --> guard refuses to mutate the protected block
    const malformedBody = [
      `<!-- distral:reconciled:start entity=${entityId} -->`,
      '<!-- human:lock -->',
      'Protected line',
      '<!-- /human:lock -->',
      '<!-- distral:reconciled:end -->',
    ].join('\n');
    expect(() =>
      spliceReconciledSection(
        malformedBody,
        entityId,
        `<!-- distral:reconciled:start entity=${entityId} -->\nUpdated\n<!-- distral:reconciled:end -->`,
      ),
    ).toThrow(/human:lock/i);

    // Keep governance import checked in this scenario (rejecting obsolete claim triggers projection queue)
    const missingClaim = missingEnt.claims[0]!.claim_id;
    const rejected = governance.rejectClaim(humanPrincipal, {
      workspace: 'eng',
      claimId: missingClaim,
      expectedVersion: 1,
      reason: 'Deprecated cron service',
    });
    expect(rejected.state).toBe('obsolete');
  });
});
