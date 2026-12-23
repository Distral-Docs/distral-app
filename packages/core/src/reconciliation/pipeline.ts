import {
  NotFoundError,
  ValidationError,
  type AuthPrincipal,
  type Claim,
  type Conflict,
  type Entity,
  type Evidence,
  type EvidenceStance,
  type ExtractionInstructions,
  type NormalizedClaimCandidate,
  type NormalizedObservation,
  type Observation,
} from '@distral/shared';
import type { AuditStore } from '../audit-store.js';
import type { PolicyEngine } from '../policy.js';
import { intervalsOverlap, matchClaimCandidate } from './claim-matcher.js';
import { resolveEntityCandidate, type EntityResolutionResult } from './entity-resolver.js';
import { evaluateEvidenceForClaim } from './evidence-eval.js';
import type { IngestionService } from './ingest.js';
import {
  decideCompetingValueAction,
  decideCorroborationAction,
  decideInitialClaimState,
  resolveAgentPredicateCategory,
} from './policy-engine.js';
import type { ReconciliationStore } from './store.js';

export interface ReconciledClaimOutcome {
  claim_id: string;
  entity_id: string;
  predicate: string;
  scope_key: string;
  outcome:
    | 'created'
    | 'corroborated'
    | 'promoted_verified'
    | 'contextualized'
    | 'disputed'
    | 'superseded_existing'
    | 'blocked_by_lock';
  state: Claim['state'];
  policy_id: string;
  superseded_claim_ids: string[];
  conflict_id: string | null;
}

export interface ReconcileObservationResult {
  observation: Observation;
  deduplicated: boolean;
  reconciled: boolean;
  extraction_required: boolean;
  extraction_instructions: ExtractionInstructions | null;
  needs_clarification: boolean;
  entities: EntityResolutionResult[];
  claims: ReconciledClaimOutcome[];
  conflicts: Conflict[];
  outbox_enqueued: string[];
}

const ACTIVE_CONFLICT_STATUSES = new Set<Conflict['status']>(['open', 'under_review', 'reopened']);

function findOpenContradictionForClaims(
  store: ReconciliationStore,
  workspace: string,
  entityId: string,
  predicate: string,
  scopeKey: string,
  claimIds: string[],
): Conflict | null {
  const activeConflicts = store
    .listConflicts({
      allowedWorkspaces: [workspace],
      workspace,
      entityId,
      conflictKind: 'contradiction',
      limit: 100,
    })
    .filter((c) => ACTIVE_CONFLICT_STATUSES.has(c.status));
  const wanted = new Set(claimIds);
  return (
    activeConflicts.find(
      (c) =>
        c.predicate === predicate &&
        c.scope_key === scopeKey &&
        c.claim_ids.some((id) => wanted.has(id)),
    ) ?? null
  );
}

/**
 * Stages 1–4 & 6 orchestration:
 * ingests via M002 `IngestionService`, resolves entities (Stage 3), matches claims
 * (Stage 4), and applies deterministic conflict policies (Stage 6) inside a single
 * SQLite transaction with transactional outbox enqueueing for Stage 7 projection.
 */
export class ReconciliationPipeline {
  private readonly store: ReconciliationStore;
  private readonly ingestion: IngestionService;
  private readonly policy: PolicyEngine;
  private readonly audit: AuditStore;

  constructor(deps: {
    store: ReconciliationStore;
    ingestion: IngestionService;
    policy: PolicyEngine;
    audit: AuditStore;
  }) {
    this.store = deps.store;
    this.ingestion = deps.ingestion;
    this.policy = deps.policy;
    this.audit = deps.audit;
  }

  async ingestAndReconcile(
    principal: AuthPrincipal,
    rawInput: unknown,
  ): Promise<ReconcileObservationResult> {
    const ingestRes = await this.ingestion.ingestObservation(principal, rawInput);

    // End-to-end idempotent replay: return stored reconciliation result without mutations.
    if (ingestRes.deduplicated) {
      const storedSummary = ingestRes.observation.result?.reconciliation;
      if (storedSummary && typeof storedSummary === 'object') {
        return {
          ...(storedSummary as ReconcileObservationResult),
          observation: ingestRes.observation,
          deduplicated: true,
        };
      }
      return {
        observation: ingestRes.observation,
        deduplicated: true,
        reconciled: ingestRes.observation.status === 'reconciled',
        extraction_required: ingestRes.extraction_required,
        extraction_instructions: ingestRes.extraction_instructions,
        needs_clarification: ingestRes.observation.status === 'needs_clarification',
        entities: [],
        claims: [],
        conflicts: [],
        outbox_enqueued: [],
      };
    }

    // Conditional execution: raw-text-only observations stop at extraction_required.
    if (ingestRes.extraction_required) {
      return {
        observation: ingestRes.observation,
        deduplicated: false,
        reconciled: false,
        extraction_required: true,
        extraction_instructions: ingestRes.extraction_instructions,
        needs_clarification: false,
        entities: [],
        claims: [],
        conflicts: [],
        outbox_enqueued: [],
      };
    }

    return this.executeReconciliation({
      principal,
      observation: ingestRes.observation,
      normalized: ingestRes.normalized,
      claimEvidenceIds: ingestRes.claim_evidence_ids,
    });
  }

  async reconcileNormalizedObservation(
    principal: AuthPrincipal,
    input: { workspace: string; observationId: string },
  ): Promise<ReconcileObservationResult> {
    this.policy.assertScope(principal, 'knowledge:write');
    this.policy.assertWorkspaceWrite(principal, input.workspace);

    const observation = this.store.getObservation(input.workspace, input.observationId);
    if (!observation) {
      throw new NotFoundError(`Observation not found: ${input.observationId}`, {
        observation_id: input.observationId,
      });
    }
    if (observation.status === 'extraction_required') {
      throw new ValidationError(
        `Observation "${observation.id}" requires claim extraction before reconciliation.`,
        { observation_id: observation.id, status: observation.status },
      );
    }
    if (observation.status === 'reconciled' && observation.result?.reconciliation) {
      return {
        ...(observation.result.reconciliation as ReconcileObservationResult),
        observation,
        deduplicated: true,
      };
    }
    const normalized = observation.result?.normalized as NormalizedObservation | undefined;
    if (!normalized) {
      throw new ValidationError(
        `Observation "${observation.id}" has no normalized payload to reconcile.`,
        { observation_id: observation.id },
      );
    }
    const claimEvidenceIds = (observation.result?.claim_evidence_ids ?? {}) as Record<
      string,
      string[]
    >;
    return this.executeReconciliation({
      principal,
      observation,
      normalized,
      claimEvidenceIds,
    });
  }

  private executeReconciliation(params: {
    principal: AuthPrincipal;
    observation: Observation;
    normalized: NormalizedObservation;
    claimEvidenceIds: Record<string, string[]>;
  }): ReconcileObservationResult {
    const { principal, observation, normalized, claimEvidenceIds } = params;
    const workspace = observation.workspace;
    const isHuman = principal.actorType === 'human';
    const actorCtx = {
      actor: observation.actor,
      subject: principal.subject,
      client: observation.client,
      observationId: observation.id,
      recordedAt: new Date().toISOString(),
    };
    const now = actorCtx.recordedAt;

    return this.store.inTransaction(() => {
      const entityResultsByKey = new Map<string, EntityResolutionResult>();
      const entityResults: EntityResolutionResult[] = [];
      const ambiguousConflictsByKey = new Map<string, Conflict>();
      const openedOrUpdatedConflicts: Conflict[] = [];
      const claimOutcomes: ReconciledClaimOutcome[] = [];
      const mutatedEntities = new Map<string, Entity>();
      let hadAmbiguity = false;

      const attachWithEvaluation = (
        claim: Claim,
        evList: Evidence[],
        stance: EvidenceStance,
        policyId?: string | null,
      ): void => {
        if (evList.length === 0) return;
        const existingForStance = this.store
          .listEvidenceForClaim(workspace, claim.id)
          .filter((item) => item.stance === stance)
          .map((item) => item.evidence);
        const peerById = new Map<string, Evidence>();
        for (const ev of [...existingForStance, ...evList]) {
          peerById.set(ev.id, ev);
        }
        const peers = [...peerById.values()];
        for (const ev of evList) {
          const evaluation = evaluateEvidenceForClaim({
            predicateCategory: claim.predicate_category,
            evidence: ev,
            peerEvidenceForStance: peers,
            asOf: now,
          });
          this.store.attachEvidenceToClaim({
            workspace,
            claimId: claim.id,
            evidenceId: ev.id,
            stance,
            evaluation,
            policyId: policyId ?? null,
            actor: actorCtx.actor,
            subject: actorCtx.subject,
            client: actorCtx.client,
            linkedAt: now,
          });
        }
      };

      // Stage 3: Entity resolution
      for (const candidateEntity of normalized.entities) {
        const res = resolveEntityCandidate(this.store, workspace, candidateEntity, actorCtx);
        entityResultsByKey.set(candidateEntity.match_key, res);
        entityResults.push(res);

        if (res.outcome === 'ambiguous') {
          hadAmbiguity = true;
          const conflict = this.store.createConflict({
            workspace,
            conflictKind: 'ambiguous_entity',
            candidateEntityIds: res.candidate_entity_ids,
            policyId: 'pol_ambiguous_entity_refusal',
            actor: actorCtx.actor,
            subject: actorCtx.subject,
            client: actorCtx.client,
            details: {
              observation_id: observation.id,
              canonical_name: candidateEntity.canonical_name,
              matched_aliases: res.matched_aliases,
            },
            createdAt: now,
          });
          ambiguousConflictsByKey.set(candidateEntity.match_key, conflict);
          openedOrUpdatedConflicts.push(conflict);
        }
      }

      const hasOperationalAuthority =
        isHuman ||
        principal.scopes.includes('evidence:operational') ||
        principal.scopes.includes('admin');

      // Stages 4 & 6: Claim matching and deterministic conflict resolution
      for (const submittedClaim of normalized.claims) {
        const claimCandidate: NormalizedClaimCandidate = isHuman
          ? submittedClaim
          : {
              ...submittedClaim,
              predicate_category: resolveAgentPredicateCategory(
                submittedClaim.predicate,
                submittedClaim.predicate_category,
              ),
            };
        const entityRes = entityResultsByKey.get(claimCandidate.entity_match_key);
        if (!entityRes || entityRes.outcome === 'ambiguous') {
          continue;
        }
        const entity = entityRes.entity;
        const evidenceIds = claimEvidenceIds[claimCandidate.dedupe_key] ?? [];
        const evidenceList = evidenceIds
          .map((id) => this.store.getEvidence(workspace, id))
          .filter((ev): ev is Evidence => ev !== null);

        const existingClaims = this.store.listClaims({
          allowedWorkspaces: [workspace],
          workspace,
          entityId: entity.id,
          predicate: claimCandidate.predicate,
          includeSuperseded: false,
          limit: 200,
        });

        const match = matchClaimCandidate(claimCandidate, existingClaims);

        if (match.kind === 'new_claim') {
          const decision = decideInitialClaimState({
            predicateCategory: claimCandidate.predicate_category,
            evidenceList,
            isHuman,
            hasOperationalAuthority,
          });
          const created = this.store.createClaim({
            workspace,
            entityId: entity.id,
            predicate: claimCandidate.predicate,
            predicateCategory: claimCandidate.predicate_category,
            cardinality: claimCandidate.cardinality,
            value: claimCandidate.value,
            scope: claimCandidate.scope,
            state: decision.state,
            validFrom: claimCandidate.valid_from,
            validUntil: claimCandidate.valid_until,
            recordedAt: now,
            verifiedBy: decision.state === 'verified' ? actorCtx.subject : null,
            verifiedAt: decision.state === 'verified' ? now : null,
            policyId: decision.policy_id,
            observationId: observation.id,
            actor: actorCtx.actor,
            subject: actorCtx.subject,
            client: actorCtx.client,
          });
          attachWithEvaluation(created, evidenceList, claimCandidate.stance, decision.policy_id);
          mutatedEntities.set(entity.id, entity);
          claimOutcomes.push({
            claim_id: created.id,
            entity_id: entity.id,
            predicate: created.predicate,
            scope_key: created.scope_key,
            outcome: 'created',
            state: created.state,
            policy_id: decision.policy_id,
            superseded_claim_ids: [],
            conflict_id: null,
          });
          continue;
        }

        if (match.kind === 'contextualize') {
          attachWithEvaluation(match.target, evidenceList, 'contextualizes');
          claimOutcomes.push({
            claim_id: match.target.id,
            entity_id: entity.id,
            predicate: match.target.predicate,
            scope_key: match.target.scope_key,
            outcome: 'contextualized',
            state: match.target.state,
            policy_id: 'pol_contextualize',
            superseded_claim_ids: [],
            conflict_id: null,
          });
          continue;
        }

        if (match.kind === 'corroborate') {
          let target = match.target;
          attachWithEvaluation(target, evidenceList, 'supports');
          const corrobDecision = decideCorroborationAction({
            existing: target,
            evidenceList,
            isHuman,
            hasOperationalAuthority,
          });

          const supersededClaimIds: string[] = [];
          let resolvedConflictId: string | null = null;
          let outcome: ReconciledClaimOutcome['outcome'] = 'corroborated';
          let policyId = corrobDecision.policy_id;

          if (corrobDecision.action === 'promote_verified') {
            const openConflict = findOpenContradictionForClaims(
              this.store,
              workspace,
              entity.id,
              target.predicate,
              target.scope_key,
              [target.id],
            );
            const competitorIds = openConflict
              ? openConflict.claim_ids.filter((id) => id !== target.id)
              : [];
            // Every rival value counts here, not only those in the open conflict: a person may have
            // dismissed that conflict, and their fact still stands.
            const rivals = isHuman
              ? []
              : existingClaims.filter(
                  (claim) =>
                    claim.id !== target.id &&
                    claim.state !== 'superseded' &&
                    claim.state !== 'obsolete' &&
                    claim.scope_key === target.scope_key &&
                    claim.value_hash !== target.value_hash &&
                    (claim.cardinality === 'single_valued' || target.cardinality === 'single_valued') &&
                    intervalsOverlap(
                      target.valid_from,
                      target.valid_until,
                      claim.valid_from,
                      claim.valid_until,
                    ),
                );

            if (rivals.some((claim) => claim.human_locked)) {
              outcome = 'blocked_by_lock';
              policyId = 'pol_human_lock_guard';
              resolvedConflictId = openConflict?.id ?? null;
            } else if (rivals.some((claim) => this.store.isClaimHumanVerified(workspace, claim.id))) {
              policyId = 'pol_human_verified_guard';
              resolvedConflictId = openConflict?.id ?? null;
            } else {
              target = this.store.transitionClaimState({
                workspace,
                claimId: target.id,
                expectedVersion: target.version,
                toState: 'verified',
                isHuman,
                verifiedBy: actorCtx.subject,
                verifiedAt: now,
                policyId: corrobDecision.policy_id,
                observationId: observation.id,
                actor: actorCtx.actor,
                subject: actorCtx.subject,
                client: actorCtx.client,
                recordedAt: now,
              });
              outcome = 'promoted_verified';

              // If this promoted claim was disputing another claim in an open contradiction,
              // evaluate whether its new authoritative evidence supersedes the competitor(s).
              if (openConflict) {
                const allSuperseded = this.trySupersedeCompetitors({
                  workspace,
                  winner: target,
                  competitorIds,
                  claimCandidate,
                  evidenceList,
                  isHuman,
                  hasOperationalAuthority,
                  observationId: observation.id,
                  actorCtx,
                  now,
                });
                if (allSuperseded.supersededIds.length > 0) {
                  supersededClaimIds.push(...allSuperseded.supersededIds);
                  policyId = allSuperseded.policyId;
                  outcome = 'superseded_existing';
                }
                if (allSuperseded.allResolved && competitorIds.length > 0) {
                  const resolved = this.store.transitionConflictState({
                    workspace,
                    conflictId: openConflict.id,
                    toState: 'resolved',
                    resolutionSummary: allSuperseded.reason,
                    policyId: allSuperseded.policyId,
                    actor: actorCtx.actor,
                    subject: actorCtx.subject,
                    client: actorCtx.client,
                    recordedAt: now,
                  });
                  resolvedConflictId = resolved.id;
                  openedOrUpdatedConflicts.push(resolved);
                }
              }
            }
          }

          mutatedEntities.set(entity.id, entity);
          claimOutcomes.push({
            claim_id: target.id,
            entity_id: entity.id,
            predicate: target.predicate,
            scope_key: target.scope_key,
            outcome,
            state: target.state,
            policy_id: policyId,
            superseded_claim_ids: supersededClaimIds,
            conflict_id: resolvedConflictId,
          });
          continue;
        }

        if (match.kind === 'contradict') {
          let target = match.target;
          attachWithEvaluation(target, evidenceList, 'contradicts');
          // A lock keeps the claim's state; the contradiction is still recorded for a person to review.
          const keepsState = target.human_locked && !isHuman;
          if (!keepsState && (target.state === 'proposed' || target.state === 'verified')) {
            target = this.store.transitionClaimState({
              workspace,
              claimId: target.id,
              expectedVersion: target.version,
              toState: 'disputed',
              isHuman,
              policyId: 'pol_explicit_contradiction',
              observationId: observation.id,
              actor: actorCtx.actor,
              subject: actorCtx.subject,
              client: actorCtx.client,
              recordedAt: now,
            });
          }
          const existingConflict = findOpenContradictionForClaims(
            this.store,
            workspace,
            entity.id,
            target.predicate,
            target.scope_key,
            [target.id],
          );
          const conflict = existingConflict
            ? this.store.addClaimsToConflict({
                workspace,
                conflictId: existingConflict.id,
                claimIds: [target.id],
                actor: actorCtx.actor,
                subject: actorCtx.subject,
                client: actorCtx.client,
                recordedAt: now,
              })
            : this.store.createConflict({
                workspace,
                conflictKind: 'contradiction',
                entityId: entity.id,
                predicate: target.predicate,
                scopeKey: target.scope_key,
                claimIds: [target.id],
                policyId: 'pol_explicit_contradiction',
                actor: actorCtx.actor,
                subject: actorCtx.subject,
                client: actorCtx.client,
                createdAt: now,
              });
          if (!existingConflict || conflict.claim_ids.length > existingConflict.claim_ids.length) {
            openedOrUpdatedConflicts.push(conflict);
          }
          mutatedEntities.set(entity.id, entity);
          claimOutcomes.push({
            claim_id: target.id,
            entity_id: entity.id,
            predicate: target.predicate,
            scope_key: target.scope_key,
            outcome: 'disputed',
            state: target.state,
            policy_id: 'pol_explicit_contradiction',
            superseded_claim_ids: [],
            conflict_id: conflict.id,
          });
          continue;
        }

        // match.kind === 'competing_value'
        const targetDecisions = match.targets.map((target) => ({
          target,
          decision: decideCompetingValueAction({
            existing: target,
            candidate: claimCandidate,
            evidenceList,
            isHuman,
            hasOperationalAuthority,
            existingHumanVerified: this.store.isClaimHumanVerified(workspace, target.id),
          }),
        }));
        const blockingLock = targetDecisions.find(
          (d) => d.decision.action === 'human_lock_blocked',
        );
        const blockingStale = targetDecisions.find(
          (d) => d.decision.policy_id === 'pol_stale_evidence_guard',
        );
        const blockingDispute = targetDecisions.find((d) => d.decision.action === 'dispute');
        const selected = blockingLock ?? blockingStale ?? blockingDispute ?? targetDecisions[0]!;
        const decision = selected.decision;

        const incoming = this.store.createClaim({
          workspace,
          entityId: entity.id,
          predicate: claimCandidate.predicate,
          predicateCategory: claimCandidate.predicate_category,
          cardinality: claimCandidate.cardinality,
          value: claimCandidate.value,
          scope: claimCandidate.scope,
          state: decision.incomingState,
          validFrom: claimCandidate.valid_from,
          validUntil: claimCandidate.valid_until,
          recordedAt: now,
          verifiedBy: decision.incomingState === 'verified' ? actorCtx.subject : null,
          verifiedAt: decision.incomingState === 'verified' ? now : null,
          policyId: decision.policy_id,
          observationId: observation.id,
          actor: actorCtx.actor,
          subject: actorCtx.subject,
          client: actorCtx.client,
        });
        attachWithEvaluation(incoming, evidenceList, 'supports', decision.policy_id);

        if (decision.action === 'supersede') {
          const supersededIds: string[] = [];
          const validUntil = claimCandidate.valid_from ?? now;
          for (const target of match.targets) {
            if (target.state === 'superseded' || target.state === 'obsolete') continue;
            const targetDecision = decideCompetingValueAction({
              existing: target,
              candidate: claimCandidate,
              evidenceList,
              isHuman,
              hasOperationalAuthority,
              existingHumanVerified: this.store.isClaimHumanVerified(workspace, target.id),
            });
            if (targetDecision.action !== 'supersede') continue;
            this.store.transitionClaimState({
              workspace,
              claimId: target.id,
              expectedVersion: target.version,
              toState: 'superseded',
              isHuman,
              supersededByClaimId: incoming.id,
              validUntil,
              policyId: targetDecision.policy_id,
              observationId: observation.id,
              actor: actorCtx.actor,
              subject: actorCtx.subject,
              client: actorCtx.client,
              details: { reason: targetDecision.reason },
              recordedAt: now,
            });
            this.store.createRelationship({
              workspace,
              fromKind: 'claim',
              fromId: incoming.id,
              relType: 'supersedes',
              toKind: 'claim',
              toId: target.id,
              rationale: targetDecision.reason,
              createdBy: actorCtx.actor,
              subject: actorCtx.subject,
              client: actorCtx.client,
              recordedAt: now,
            });
            supersededIds.push(target.id);
          }

          const openConflict = findOpenContradictionForClaims(
            this.store,
            workspace,
            entity.id,
            claimCandidate.predicate,
            claimCandidate.scope_key,
            supersededIds,
          );
          let resolvedConflictId: string | null = null;
          if (openConflict) {
            const allCompetitorsTerminal = openConflict.claim_ids
              .filter((id) => id !== incoming.id)
              .every((id) => {
                const competitor = this.store.getClaim(workspace, id);
                return (
                  competitor === null ||
                  competitor.state === 'superseded' ||
                  competitor.state === 'obsolete'
                );
              });
            if (allCompetitorsTerminal) {
              const resolved = this.store.transitionConflictState({
                workspace,
                conflictId: openConflict.id,
                toState: 'resolved',
                resolutionSummary: decision.reason,
                policyId: decision.policy_id,
                actor: actorCtx.actor,
                subject: actorCtx.subject,
                client: actorCtx.client,
                recordedAt: now,
              });
              resolvedConflictId = resolved.id;
              openedOrUpdatedConflicts.push(resolved);
            }
          }

          mutatedEntities.set(entity.id, entity);
          claimOutcomes.push({
            claim_id: incoming.id,
            entity_id: entity.id,
            predicate: incoming.predicate,
            scope_key: incoming.scope_key,
            outcome: 'superseded_existing',
            state: incoming.state,
            policy_id: decision.policy_id,
            superseded_claim_ids: supersededIds,
            conflict_id: resolvedConflictId,
          });
          continue;
        }

        if (decision.action === 'human_lock_blocked') {
          const lockedTargets = match.targets.filter((t) => t.human_locked);
          const blockedClaimIds = [...new Set([...lockedTargets.map((t) => t.id), incoming.id])];
          const conflict = this.store.createConflict({
            workspace,
            conflictKind: 'human_lock_blocked',
            entityId: entity.id,
            predicate: claimCandidate.predicate,
            scopeKey: claimCandidate.scope_key,
            claimIds: blockedClaimIds,
            policyId: decision.policy_id,
            actor: actorCtx.actor,
            subject: actorCtx.subject,
            client: actorCtx.client,
            details: { reason: decision.reason },
            createdAt: now,
          });
          for (const target of lockedTargets) {
            this.store.createRelationship({
              workspace,
              fromKind: 'claim',
              fromId: incoming.id,
              relType: 'contradicts',
              toKind: 'claim',
              toId: target.id,
              rationale: decision.reason,
              createdBy: actorCtx.actor,
              subject: actorCtx.subject,
              client: actorCtx.client,
              recordedAt: now,
            });
          }
          openedOrUpdatedConflicts.push(conflict);
          mutatedEntities.set(entity.id, entity);
          claimOutcomes.push({
            claim_id: incoming.id,
            entity_id: entity.id,
            predicate: incoming.predicate,
            scope_key: incoming.scope_key,
            outcome: 'blocked_by_lock',
            state: incoming.state,
            policy_id: decision.policy_id,
            superseded_claim_ids: [],
            conflict_id: conflict.id,
          });
          continue;
        }

        // decision.action === 'dispute'
        const conflictClaimIds = [incoming.id];
        for (const target of match.targets) {
          if (target.state === 'proposed' || target.state === 'verified') {
            this.store.transitionClaimState({
              workspace,
              claimId: target.id,
              expectedVersion: target.version,
              toState: 'disputed',
              isHuman,
              policyId: decision.policy_id,
              observationId: observation.id,
              actor: actorCtx.actor,
              subject: actorCtx.subject,
              client: actorCtx.client,
              details: { reason: decision.reason },
              recordedAt: now,
            });
          }
          this.store.createRelationship({
            workspace,
            fromKind: 'claim',
            fromId: incoming.id,
            relType: 'contradicts',
            toKind: 'claim',
            toId: target.id,
            rationale: decision.reason,
            createdBy: actorCtx.actor,
            subject: actorCtx.subject,
            client: actorCtx.client,
            recordedAt: now,
          });
          conflictClaimIds.push(target.id);
        }

        const existingConflict = findOpenContradictionForClaims(
          this.store,
          workspace,
          entity.id,
          claimCandidate.predicate,
          claimCandidate.scope_key,
          conflictClaimIds,
        );
        const conflict = existingConflict
          ? this.store.addClaimsToConflict({
              workspace,
              conflictId: existingConflict.id,
              claimIds: conflictClaimIds,
              actor: actorCtx.actor,
              subject: actorCtx.subject,
              client: actorCtx.client,
              recordedAt: now,
            })
          : this.store.createConflict({
              workspace,
              conflictKind: 'contradiction',
              entityId: entity.id,
              predicate: claimCandidate.predicate,
              scopeKey: claimCandidate.scope_key,
              claimIds: conflictClaimIds,
              policyId: decision.policy_id,
              actor: actorCtx.actor,
              subject: actorCtx.subject,
              client: actorCtx.client,
              details: { reason: decision.reason },
              createdAt: now,
            });
        if (!existingConflict || conflict.claim_ids.length > existingConflict.claim_ids.length) {
          openedOrUpdatedConflicts.push(conflict);
        }

        mutatedEntities.set(entity.id, entity);
        claimOutcomes.push({
          claim_id: incoming.id,
          entity_id: entity.id,
          predicate: incoming.predicate,
          scope_key: incoming.scope_key,
          outcome: 'disputed',
          state: incoming.state,
          policy_id: decision.policy_id,
          superseded_claim_ids: [],
          conflict_id: conflict.id,
        });
      }

      // Queue Stage 7 projection outbox events for mutated entities linked to a wiki page.
      const outboxEnqueued: string[] = [];
      for (const entity of mutatedEntities.values()) {
        if (entity.wiki_page_path) {
          const obx = this.store.enqueueOutbox({
            workspace,
            eventKind: 'project_entity',
            targetId: entity.id,
            payload: { wiki_page_path: entity.wiki_page_path, observation_id: observation.id },
            createdAt: now,
          });
          outboxEnqueued.push(obx.id);
        }
      }

      const summary: ReconcileObservationResult = {
        observation,
        deduplicated: false,
        reconciled: !hadAmbiguity,
        extraction_required: false,
        extraction_instructions: null,
        needs_clarification: hadAmbiguity,
        entities: entityResults,
        claims: claimOutcomes,
        conflicts: openedOrUpdatedConflicts,
        outbox_enqueued: outboxEnqueued,
      };

      const existingResult = observation.result ?? {};
      const updatedObs = this.store.updateObservationProgress(workspace, observation.id, {
        status: hadAmbiguity ? 'needs_clarification' : 'reconciled',
        pipelineStageReached: hadAmbiguity ? 'entity_resolved' : 'conflict_resolved',
        result: {
          ...existingResult,
          reconciliation: summary,
        },
        actor: actorCtx.actor,
        subject: actorCtx.subject,
        client: actorCtx.client,
        recordedAt: now,
      });

      this.audit.record({
        actor: actorCtx.actor,
        client: actorCtx.client,
        subject: actorCtx.subject,
        operation: 'reconciliation_pipeline',
        workspace,
        pageIds: [],
        pagePaths: [],
        sources: [],
        outcome: 'committed',
        summary: hadAmbiguity
          ? `Observation ${observation.id} needs clarification (${ambiguousConflictsByKey.size} ambiguous entity match(es))`
          : `Reconciled observation ${observation.id}: ${claimOutcomes.length} claim(s), ${openedOrUpdatedConflicts.length} conflict event(s)`,
      });

      return {
        ...summary,
        observation: updatedObs,
      };
    });
  }

  private trySupersedeCompetitors(params: {
    workspace: string;
    winner: Claim;
    competitorIds: string[];
    claimCandidate: NormalizedClaimCandidate;
    evidenceList: Evidence[];
    isHuman: boolean;
    hasOperationalAuthority: boolean;
    observationId: string;
    actorCtx: { actor: string; subject: string; client: string };
    now: string;
  }): { supersededIds: string[]; allResolved: boolean; policyId: string; reason: string } {
    const supersededIds: string[] = [];
    let allResolved = true;
    let lastPolicyId = 'pol_authoritative_promotion';
    let lastReason = 'Promoted claim superseded competing claim(s).';

    for (const competitorId of params.competitorIds) {
      const competitor = this.store.getClaim(params.workspace, competitorId);
      if (!competitor || competitor.state === 'superseded' || competitor.state === 'obsolete') {
        continue;
      }
      const decision = decideCompetingValueAction({
        existing: competitor,
        candidate: params.claimCandidate,
        evidenceList: params.evidenceList,
        isHuman: params.isHuman,
        hasOperationalAuthority: params.hasOperationalAuthority,
        existingHumanVerified: this.store.isClaimHumanVerified(params.workspace, competitor.id),
      });
      if (decision.action !== 'supersede') {
        allResolved = false;
        lastPolicyId = decision.policy_id;
        lastReason = decision.reason;
        continue;
      }

      const validUntil = params.claimCandidate.valid_from ?? params.now;
      this.store.transitionClaimState({
        workspace: params.workspace,
        claimId: competitor.id,
        expectedVersion: competitor.version,
        toState: 'superseded',
        isHuman: params.isHuman,
        supersededByClaimId: params.winner.id,
        validUntil,
        policyId: decision.policy_id,
        observationId: params.observationId,
        actor: params.actorCtx.actor,
        subject: params.actorCtx.subject,
        client: params.actorCtx.client,
        details: { reason: decision.reason },
        recordedAt: params.now,
      });
      this.store.createRelationship({
        workspace: params.workspace,
        fromKind: 'claim',
        fromId: params.winner.id,
        relType: 'supersedes',
        toKind: 'claim',
        toId: competitor.id,
        rationale: decision.reason,
        createdBy: params.actorCtx.actor,
        subject: params.actorCtx.subject,
        client: params.actorCtx.client,
        recordedAt: params.now,
      });
      supersededIds.push(competitor.id);
      lastPolicyId = decision.policy_id;
      lastReason = decision.reason;
    }

    return { supersededIds, allResolved, policyId: lastPolicyId, reason: lastReason };
  }
}
