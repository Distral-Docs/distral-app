import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import type { AuthPrincipal, ObservationClaimInput } from '@distral/shared';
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
  openStateDb,
} from '../../src/index.js';
import {
  buildReconciliationBenchmarkDataset,
  getBenchmarkBasis,
  type BenchmarkObservationSpec,
} from './dataset.js';

export interface ReconciliationBenchmarkMetrics {
  entities_total: number;
  observations_total: number;
  entity_resolution_precision: number;
  claim_matching_precision: number;
  contradiction_detection_recall: number;
  false_supersession_rate: number;
  evidence_provenance_completeness: number;
  temporal_accuracy: number;
  conflict_resolution_accuracy: number;
  idempotency_accuracy: number;
  recovery_accuracy: number;
  counts: {
    entity_resolved_ok: number;
    entity_resolved_total: number;
    claim_match_ok: number;
    claim_match_total: number;
    contradictions_detected: number;
    contradictions_expected: number;
    false_supersessions: number;
    supersession_opportunities: number;
    claims_explained_complete: number;
    claims_total: number;
    temporal_checks_ok: number;
    temporal_checks_total: number;
    conflicts_resolved_ok: number;
    conflicts_resolved_total: number;
    idempotent_ok: number;
    idempotent_total: number;
    recovery_ok: number;
    recovery_total: number;
    echo_warnings_ok: number;
    echo_warnings_total: number;
    ambiguous_ok: number;
    ambiguous_total: number;
    raw_ok: number;
    raw_total: number;
    human_locks_ok: number;
    human_locks_total: number;
    stale_guards_ok: number;
    stale_guards_total: number;
  };
  performance: {
    total_duration_ms: number;
    ingest_reconcile_p50_ms: number;
    ingest_reconcile_p95_ms: number;
    ingest_reconcile_mean_ms: number;
    explain_claim_p50_ms: number;
    explain_claim_p95_ms: number;
    query_current_p50_ms: number;
    temporal_reconstruct_p50_ms: number;
    projection_duration_ms: number;
  };
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return round2(sorted[idx]!);
}

function mean(values: number[]): number {
  if (values.length === 0) return 0;
  return round2(values.reduce((acc, v) => acc + v, 0) / values.length);
}

function safeRatio(num: number, den: number): number {
  if (den === 0) return 1;
  return Math.round((num / den) * 10000) / 10000;
}

export async function runReconciliationBenchmark(): Promise<ReconciliationBenchmarkMetrics> {
  const totalStart = performance.now();
  const dataset = buildReconciliationBenchmarkDataset();
  const workspace = dataset.workspace;
  const basis = getBenchmarkBasis();

  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'distral-rec-bench-'));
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

  const humanPrincipal: AuthPrincipal = {
    subject: 'alice@local',
    clientId: 'distral-web-ui',
    scopes: ['knowledge:read', 'knowledge:write'],
    workspaces: ['*'],
    authType: 'oauth',
    actorType: 'human',
    role: 'owner',
  };

  const agentPrincipal = (actor: string, client: string, operational = false): AuthPrincipal => ({
    subject: `${actor}@local`,
    clientId: client,
    scopes: operational
      ? ['knowledge:read', 'knowledge:write', 'evidence:operational']
      : ['knowledge:read', 'knowledge:write'],
    workspaces: [workspace],
    writeWorkspaces: [workspace],
    authType: 'pat',
    actorType: 'agent',
  });

  try {
    // 1. Seed all 50 canonical entities with aliases + wiki pages for wiki-linked entities.
    const entityIdByKey = new Map<string, string>();
    const entityKeyById = new Map<string, string>();
    for (const seed of dataset.entities) {
      const ent = store.createEntity({
        workspace,
        entityType: seed.entity_type,
        canonicalName: seed.canonical_name,
        externalKey: seed.external_key,
        wikiPagePath: seed.wiki_page_path ?? null,
        actor: 'alice@local',
        subject: 'alice@local',
        client: 'seed',
      });
      for (const alias of seed.aliases) {
        store.addEntityAlias({
          workspace,
          entityId: ent.id,
          alias,
          aliasKind: 'name',
          confidenceSource: 'seed',
        });
      }
      entityIdByKey.set(seed.key, ent.id);
      entityKeyById.set(ent.id, seed.key);

      if (seed.wiki_page_path) {
        await knowledge.createPage(humanPrincipal, {
          page_path: seed.wiki_page_path,
          title: seed.canonical_name,
          workspace,
          page_type: 'architecture',
          content_markdown: `# ${seed.canonical_name}\n\nHuman prose preserved across projections.\n\n<!-- human:lock -->\nImmutable benchmark lock line for ${seed.key}.\n<!-- /human:lock -->`,
          actor: 'alice',
          client: 'distral-web-ui',
          authorization_basis: basis,
        });
      }
    }

    const ingestLatencies: number[] = [];
    const obsClaimId = new Map<string, string>();
    const obsRootEvidenceId = new Map<string, string>();
    const lockedClaimIds: string[] = [];
    const concurrentResultsByKey = new Map<
      string,
      Array<{ deduplicated: boolean; claimId: string | null }>
    >();

    let entityResolvedOk = 0;
    let entityResolvedTotal = 0;
    let claimMatchOk = 0;
    let claimMatchTotal = 0;
    let idempotentOk = 0;
    let idempotentTotal = 0;
    let ambiguousOk = 0;
    let ambiguousTotal = 0;
    let rawOk = 0;
    let rawTotal = 0;
    let humanLocksOk = 0;
    let humanLocksTotal = 0;
    let staleGuardsOk = 0;
    let staleGuardsTotal = 0;
    let falseSupersessions = 0;
    let supersessionOpportunities = 0;

    const executeOne = async (spec: BenchmarkObservationSpec) => {
      const isOperationalSource =
        spec.source_kind === 'external_integration' || spec.source_kind === 'git';
      const principal = spec.is_human
        ? humanPrincipal
        : agentPrincipal(spec.actor, spec.client, isOperationalSource);
      let claims: ObservationClaimInput[] | undefined = spec.claims;
      if (spec.derive_from_obs_id && spec.claims) {
        const rootEvId = obsRootEvidenceId.get(spec.derive_from_obs_id);
        claims = spec.claims.map((c) => ({
          ...c,
          evidence: c.evidence?.map((ev) => ({
            ...ev,
            derived_from_evidence_id: rootEvId,
          })),
        }));
      }

      const start = performance.now();
      const res = await pipeline.ingestAndReconcile(principal, {
        workspace,
        ...(spec.idempotency_key ? { idempotency_key: spec.idempotency_key } : {}),
        source_kind: spec.source_kind,
        actor: spec.actor,
        client: spec.client,
        observed_at: spec.observed_at,
        ...(spec.raw_text !== undefined ? { raw_text: spec.raw_text } : {}),
        ...(claims ? { claims } : {}),
        authorization_basis: basis,
      });
      ingestLatencies.push(performance.now() - start);

      if (res.claims[0]) {
        obsClaimId.set(spec.id, res.claims[0].claim_id);
        const evList = store.listEvidenceForObservation(workspace, res.observation.id);
        if (evList[0]) obsRootEvidenceId.set(spec.id, evList[0].id);
      }

      // Score idempotency replay (sequential replays scored inline; concurrent pairs scored by key below)
      if (spec.group === 'concurrent_update' && spec.idempotency_key) {
        const list = concurrentResultsByKey.get(spec.idempotency_key) ?? [];
        list.push({ deduplicated: res.deduplicated, claimId: res.claims[0]?.claim_id ?? null });
        concurrentResultsByKey.set(spec.idempotency_key, list);
      } else if (spec.expect_deduplicated) {
        idempotentTotal += 1;
        const origClaimId = spec.replay_of_obs_id ? obsClaimId.get(spec.replay_of_obs_id) : undefined;
        if (res.deduplicated && (!origClaimId || res.claims[0]?.claim_id === origClaimId)) {
          idempotentOk += 1;
        }
      }

      // Score raw extraction_required
      if (spec.expect_extraction_required) {
        rawTotal += 1;
        if (res.extraction_required && !res.reconciled && res.observation.status === 'extraction_required') {
          rawOk += 1;
        }
      }

      // Score ambiguous entity refusal
      if (spec.expect_ambiguous) {
        ambiguousTotal += 1;
        if (
          res.needs_clarification &&
          !res.reconciled &&
          res.conflicts.some((c) => c.conflict_kind === 'ambiguous_entity')
        ) {
          ambiguousOk += 1;
        }
      }

      // Score entity resolution precision
      if (spec.expected_entity_key && !spec.expect_deduplicated && res.entities[0]) {
        entityResolvedTotal += 1;
        const resolved = res.entities[0];
        if (
          resolved.outcome === 'resolved' &&
          entityKeyById.get(resolved.entity.id) === spec.expected_entity_key
        ) {
          entityResolvedOk += 1;
        }
      }

      // Score claim matching precision (conflict/guard/supersession behavior)
      if (spec.claims && !spec.expect_ambiguous && !spec.expect_deduplicated && res.claims[0]) {
        const outcome = res.claims[0];
        claimMatchTotal += 1;
        let ok = true;
        if (spec.expect_conflict && outcome.outcome !== 'disputed' && outcome.outcome !== 'blocked_by_lock') {
          ok = false;
        }
        if (spec.expect_human_lock_blocked) {
          humanLocksTotal += 1;
          if (outcome.outcome === 'blocked_by_lock' && outcome.policy_id === 'pol_human_lock_guard') {
            humanLocksOk += 1;
          } else {
            ok = false;
          }
        }
        if (spec.expect_stale_guard) {
          staleGuardsTotal += 1;
          if (outcome.outcome === 'disputed' && outcome.policy_id === 'pol_stale_evidence_guard') {
            staleGuardsOk += 1;
          } else {
            ok = false;
          }
        }
        if (spec.expect_supersedes && outcome.outcome !== 'superseded_existing') {
          ok = false;
        }
        if (
          !spec.expect_supersedes &&
          (spec.group === 'unresolved_contradiction' ||
            spec.group === 'stale_evidence' ||
            spec.group === 'wrong_cat_missing_incorrect' ||
            spec.group === 'human_locked' ||
            spec.group === 'disjoint_temporal' ||
            spec.group === 'multi_env_baseline')
        ) {
          supersessionOpportunities += 1;
          if (outcome.superseded_claim_ids.length > 0) {
            falseSupersessions += outcome.superseded_claim_ids.length;
            ok = false;
          }
        }
        if (ok) claimMatchOk += 1;
      }

      // Apply post-ingest governance actions
      if (spec.post_action === 'lock_claim' && res.claims[0]) {
        const locked = governance.lockClaim(humanPrincipal, {
          workspace,
          claimId: res.claims[0].claim_id,
          expectedVersion: 1,
          reason: 'Benchmark policy freeze',
        });
        lockedClaimIds.push(locked.id);
      } else if (spec.post_action === 'reject_claim' && res.claims[0]) {
        governance.rejectClaim(humanPrincipal, {
          workspace,
          claimId: res.claims[0].claim_id,
          expectedVersion: 1,
          reason: 'Incorrect synthetic claim',
        });
      }
    };

    // Execute non-concurrent observations first in deterministic order.
    const concurrentSpecs = dataset.observations.filter((o) => o.group === 'concurrent_update');
    const sequentialSpecs = dataset.observations.filter((o) => o.group !== 'concurrent_update');

    for (const spec of sequentialSpecs) {
      await executeOne(spec);
    }

    // Capture a mid-run snapshot timestamp for recorded-time historical belief checks.
    const tRecordedAfterSequential = new Date().toISOString();

    // Execute concurrent batch via real Promise.all (roots first? Mix roots & duplicates concurrently!).
    await Promise.all(concurrentSpecs.map((spec) => executeOne(spec)));

    // Score concurrent idempotency pairs regardless of which racer won the first insert
    for (const entries of concurrentResultsByKey.values()) {
      idempotentTotal += 1;
      const freshCount = entries.filter((e) => !e.deduplicated).length;
      const dupCount = entries.filter((e) => e.deduplicated).length;
      const uniqueClaimIds = new Set(entries.map((e) => e.claimId).filter(Boolean));
      if (entries.length === 2 && freshCount === 1 && dupCount === 1 && uniqueClaimIds.size === 1) {
        idempotentOk += 1;
      }
    }

    // ---- Verify recovery (transactional rollback + stale processing outbox recovery) ----
    let recoveryOk = 0;
    let recoveryTotal = 0;

    // 1. Transactional rollback check
    recoveryTotal += 1;
    const beforeObsCount = (
      db.prepare('SELECT COUNT(*) AS n FROM rec_observations WHERE workspace = ?').get(workspace) as { n: number }
    ).n;
    let threw = false;
    try {
      store.inTransaction(() => {
        store.insertObservation({
          workspace,
          intakeMode: 'unstructured_raw',
          rawPayload: { raw_text: 'must roll back' },
          sourceKind: 'ai_agent',
          actor: 'rollback-test',
          subject: 'rollback-test',
          client: 'bench',
        });
        throw new Error('Simulated mid-transaction crash');
      });
    } catch {
      threw = true;
    }
    const afterObsCount = (
      db.prepare('SELECT COUNT(*) AS n FROM rec_observations WHERE workspace = ?').get(workspace) as { n: number }
    ).n;
    if (threw && afterObsCount === beforeObsCount) {
      recoveryOk += 1;
    }

    // 2. Stale 'processing' outbox crash recovery & wiki projection
    const projStart = performance.now();
    const staleDate = '2026-12-01T00:00:00.000Z';
    const pendingBefore = store.listPendingOutbox(200);
    for (const row of pendingBefore) {
      store.markOutboxStatus(row.id, 'processing', { updatedAt: staleDate });
    }
    const recoveredProj = await projector.processPendingOutbox({
      limit: 200,
      staleProcessingMs: 1000,
      now: '2026-12-20T00:00:00.000Z',
    });
    const projectionDurationMs = round2(performance.now() - projStart);

    recoveryTotal += dataset.wiki_linked_entity_keys.length;
    for (const key of dataset.wiki_linked_entity_keys) {
      const ent = store.getEntity(workspace, entityIdByKey.get(key)!)!;
      const doneCount = store.listOutboxForTarget(workspace, 'project_entity', ent.id, 'done').length;
      const page = await gitStore.readPageFile(ent.wiki_page_path!);
      const lockIntact = page.body.includes(`Immutable benchmark lock line for ${key}.`);
      const sectionPresent = page.body.includes(`<!-- distral:reconciled:start entity=${ent.id} -->`);
      if (doneCount > 0 && lockIntact && sectionPresent && recoveredProj.failed === 0) {
        recoveryOk += 1;
      }
    }

    // ---- Verify echo-chamber warnings ----
    let echoWarningsOk = 0;
    for (const rootObsId of dataset.expected_echo_root_obs_ids) {
      const cId = obsClaimId.get(rootObsId);
      if (!cId) continue;
      const exp = explainer.explainClaim(humanPrincipal, { workspace, claimId: cId });
      if (
        exp.evidence_profile.has_echo_chamber_warning &&
        exp.evidence_profile.supporting_independent_lineages === 1 &&
        exp.evidence_profile.supporting_total === 5
      ) {
        echoWarningsOk += 1;
      }
    }

    // ---- Verify contradiction detection recall & resolution accuracy ----
    const allConflicts = store.listConflicts({
      allowedWorkspaces: [workspace],
      workspace,
      limit: 500,
    });
    let contradictionsDetected = 0;
    for (const expectedKey of dataset.expected_open_contradiction_keys) {
      const entId = entityIdByKey.get(expectedKey.entity_key)!;
      const found = allConflicts.some(
        (c) =>
          c.conflict_kind === 'contradiction' &&
          c.status === 'open' &&
          c.entity_id === entId &&
          c.predicate === expectedKey.predicate &&
          c.scope_key === expectedKey.scope_key,
      );
      if (found) contradictionsDetected += 1;
    }

    const resolvedContradictions = allConflicts.filter(
      (c) => c.conflict_kind === 'contradiction' && c.status === 'resolved',
    ).length;
    const conflictsResolvedOk = Math.min(resolvedContradictions, dataset.expected_total_conflicts_resolved);

    // ---- Verify locked claims stayed verified and human_locked ----
    for (const id of lockedClaimIds) {
      const c = store.getClaim(workspace, id);
      if (!c || c.state !== 'verified' || !c.human_locked) {
        falseSupersessions += 1;
      }
    }

    // ---- Verify evidence provenance completeness across every claim ----
    const allClaims = store.listClaims({
      allowedWorkspaces: [workspace],
      workspace,
      includeSuperseded: true,
      limit: 500,
    });
    const explainLatencies: number[] = [];
    let claimsExplainedComplete = 0;
    for (const claim of allClaims) {
      const start = performance.now();
      const exp = explainer.explainClaim(humanPrincipal, { workspace, claimId: claim.id });
      explainLatencies.push(performance.now() - start);
      const hasTimeline = exp.timeline.length > 0;
      const hasEntity = exp.entity.id === claim.entity_id;
      const hasPolicies = exp.policies_applied.length > 0;
      const hasSummary = exp.summary.length > 0;
      if (hasTimeline && hasEntity && hasPolicies && hasSummary) {
        claimsExplainedComplete += 1;
      }
    }

    // ---- Verify bi-temporal accuracy (valid time + recorded time) ----
    let temporalChecksOk = 0;
    let temporalChecksTotal = 0;
    const tempLatencies: number[] = [];
    for (const check of dataset.temporal_valid_checks) {
      temporalChecksTotal += 1;
      const entId = entityIdByKey.get(check.entity_key)!;
      const start = performance.now();
      const claims = store.queryClaimsValidAt(workspace, check.as_of_valid, {
        entityId: entId,
        predicate: check.predicate,
        scopeKey: check.scope_key,
      });
      tempLatencies.push(performance.now() - start);
      const values = claims.map((c) => String(c.value)).sort();
      if (JSON.stringify(values) === JSON.stringify([...check.expected_values].sort())) {
        temporalChecksOk += 1;
      }
    }
    for (const sup of dataset.expected_supersession_entities) {
      const entId = entityIdByKey.get(sup.entity_key)!;
      temporalChecksTotal += 2;
      const before = store.queryClaimsValidAt(workspace, sup.valid_at_before, {
        entityId: entId,
        predicate: sup.predicate,
        scopeKey: sup.scope_key,
      });
      const after = store.queryClaimsValidAt(workspace, sup.valid_at_after, {
        entityId: entId,
        predicate: sup.predicate,
        scopeKey: sup.scope_key,
        includeSuperseded: false,
      });
      if (before.length === 1 && before[0]?.value === sup.old_value) temporalChecksOk += 1;
      if (after.length === 1 && after[0]?.value === sup.new_value && after[0]?.state === 'verified') {
        temporalChecksOk += 1;
      }
    }

    // Recorded-time belief reconstruction latency check
    const queryLatencies: number[] = [];
    for (let i = 0; i < 20; i += 1) {
      const entId = entityIdByKey.get(`e${String(i).padStart(2, '0')}`)!;
      const qStart = performance.now();
      store.queryCurrentClaims(workspace, { entityId: entId });
      queryLatencies.push(performance.now() - qStart);
    }
    temporalChecksTotal += 1;
    const recStart = performance.now();
    const reconstructed = store.reconstructBeliefAt(workspace, tRecordedAfterSequential, {
      entityId: entityIdByKey.get('e28')!,
      predicate: 'runs_in_env_on',
      scopeKey: 'env=production',
      includeSuperseded: true,
    });
    tempLatencies.push(performance.now() - recStart);
    if (reconstructed.some((b) => b.value === 'CloudSQL-28' && b.state === 'verified')) {
      temporalChecksOk += 1;
    }

    return {
      entities_total: dataset.entities.length,
      observations_total: dataset.observations.length,
      entity_resolution_precision: safeRatio(entityResolvedOk, entityResolvedTotal),
      claim_matching_precision: safeRatio(claimMatchOk, claimMatchTotal),
      contradiction_detection_recall: safeRatio(
        contradictionsDetected,
        dataset.expected_open_contradiction_keys.length,
      ),
      false_supersession_rate: safeRatio(falseSupersessions, Math.max(supersessionOpportunities, 1)),
      evidence_provenance_completeness: safeRatio(claimsExplainedComplete, allClaims.length),
      temporal_accuracy: safeRatio(temporalChecksOk, temporalChecksTotal),
      conflict_resolution_accuracy: safeRatio(
        conflictsResolvedOk,
        dataset.expected_total_conflicts_resolved,
      ),
      idempotency_accuracy: safeRatio(idempotentOk, idempotentTotal),
      recovery_accuracy: safeRatio(recoveryOk, recoveryTotal),
      counts: {
        entity_resolved_ok: entityResolvedOk,
        entity_resolved_total: entityResolvedTotal,
        claim_match_ok: claimMatchOk,
        claim_match_total: claimMatchTotal,
        contradictions_detected: contradictionsDetected,
        contradictions_expected: dataset.expected_open_contradiction_keys.length,
        false_supersessions: falseSupersessions,
        supersession_opportunities: supersessionOpportunities,
        claims_explained_complete: claimsExplainedComplete,
        claims_total: allClaims.length,
        temporal_checks_ok: temporalChecksOk,
        temporal_checks_total: temporalChecksTotal,
        conflicts_resolved_ok: conflictsResolvedOk,
        conflicts_resolved_total: dataset.expected_total_conflicts_resolved,
        idempotent_ok: idempotentOk,
        idempotent_total: idempotentTotal,
        recovery_ok: recoveryOk,
        recovery_total: recoveryTotal,
        echo_warnings_ok: echoWarningsOk,
        echo_warnings_total: dataset.expected_echo_root_obs_ids.length,
        ambiguous_ok: ambiguousOk,
        ambiguous_total: ambiguousTotal,
        raw_ok: rawOk,
        raw_total: rawTotal,
        human_locks_ok: humanLocksOk,
        human_locks_total: humanLocksTotal,
        stale_guards_ok: staleGuardsOk,
        stale_guards_total: staleGuardsTotal,
      },
      performance: {
        total_duration_ms: round2(performance.now() - totalStart),
        ingest_reconcile_p50_ms: percentile(ingestLatencies, 50),
        ingest_reconcile_p95_ms: percentile(ingestLatencies, 95),
        ingest_reconcile_mean_ms: mean(ingestLatencies),
        explain_claim_p50_ms: percentile(explainLatencies, 50),
        explain_claim_p95_ms: percentile(explainLatencies, 95),
        query_current_p50_ms: percentile(queryLatencies, 50),
        temporal_reconstruct_p50_ms: percentile(tempLatencies, 50),
        projection_duration_ms: projectionDurationMs,
      },
    };
  } finally {
    searchIndex.close();
    db.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
}

export function formatBenchmarkReport(m: ReconciliationBenchmarkMetrics): string {
  const pct = (v: number) => `${(v * 100).toFixed(2)}%`;
  const lines = [
    '# Reconciliation Engine Benchmark (M006)',
    '',
    `- **Entities:** ${m.entities_total}`,
    `- **Observations:** ${m.observations_total}`,
    `- **Total runtime:** ${m.performance.total_duration_ms} ms`,
    '',
    '## Quality & Safety Metrics',
    '',
    '| Metric | Result | Counts |',
    '| --- | --- | --- |',
    `| Entity resolution precision | ${pct(m.entity_resolution_precision)} | ${m.counts.entity_resolved_ok}/${m.counts.entity_resolved_total} |`,
    `| Claim matching precision | ${pct(m.claim_matching_precision)} | ${m.counts.claim_match_ok}/${m.counts.claim_match_total} |`,
    `| Contradiction detection recall | ${pct(m.contradiction_detection_recall)} | ${m.counts.contradictions_detected}/${m.counts.contradictions_expected} |`,
    `| False supersession rate | ${pct(m.false_supersession_rate)} | ${m.counts.false_supersessions}/${m.counts.supersession_opportunities} |`,
    `| Evidence provenance completeness | ${pct(m.evidence_provenance_completeness)} | ${m.counts.claims_explained_complete}/${m.counts.claims_total} |`,
    `| Temporal accuracy | ${pct(m.temporal_accuracy)} | ${m.counts.temporal_checks_ok}/${m.counts.temporal_checks_total} |`,
    `| Conflict resolution accuracy | ${pct(m.conflict_resolution_accuracy)} | ${m.counts.conflicts_resolved_ok}/${m.counts.conflicts_resolved_total} |`,
    `| Idempotency accuracy | ${pct(m.idempotency_accuracy)} | ${m.counts.idempotent_ok}/${m.counts.idempotent_total} |`,
    `| Failure recovery accuracy | ${pct(m.recovery_accuracy)} | ${m.counts.recovery_ok}/${m.counts.recovery_total} |`,
    `| Echo-chamber warnings | ${pct(safeRatio(m.counts.echo_warnings_ok, m.counts.echo_warnings_total))} | ${m.counts.echo_warnings_ok}/${m.counts.echo_warnings_total} |`,
    `| Ambiguous entity refusal | ${pct(safeRatio(m.counts.ambiguous_ok, m.counts.ambiguous_total))} | ${m.counts.ambiguous_ok}/${m.counts.ambiguous_total} |`,
    `| Raw extraction_required gate | ${pct(safeRatio(m.counts.raw_ok, m.counts.raw_total))} | ${m.counts.raw_ok}/${m.counts.raw_total} |`,
    `| Human-lock guard | ${pct(safeRatio(m.counts.human_locks_ok, m.counts.human_locks_total))} | ${m.counts.human_locks_ok}/${m.counts.human_locks_total} |`,
    `| Stale-evidence guard | ${pct(safeRatio(m.counts.stale_guards_ok, m.counts.stale_guards_total))} | ${m.counts.stale_guards_ok}/${m.counts.stale_guards_total} |`,
    '',
    '## Performance',
    '',
    '| Operation | Latency |',
    '| --- | --- |',
    `| Ingest + reconcile (p50 / p95 / mean) | ${m.performance.ingest_reconcile_p50_ms} / ${m.performance.ingest_reconcile_p95_ms} / ${m.performance.ingest_reconcile_mean_ms} ms |`,
    `| \`explainClaim\` (p50 / p95) | ${m.performance.explain_claim_p50_ms} / ${m.performance.explain_claim_p95_ms} ms |`,
    `| \`queryCurrentClaims\` (p50) | ${m.performance.query_current_p50_ms} ms |`,
    `| Temporal reconstruction / valid-at (p50) | ${m.performance.temporal_reconstruct_p50_ms} ms |`,
    `| Option A outbox recovery + projection | ${m.performance.projection_duration_ms} ms |`,
  ];
  return lines.join('\n');
}
