import {
  NotFoundError,
  PolicyError,
  ValidationError,
  inferWorkspaceFromPath,
  normalizeWikiPath,
  type AuthPrincipal,
  type Claim,
  type Conflict,
  type Entity,
  type Evidence,
} from '@distral/shared';
import type { AuditStore } from '../audit-store.js';
import type { PolicyEngine } from '../policy.js';
import { evaluateEvidenceForClaim } from './evidence-eval.js';
import type { ReconciliationStore } from './store.js';

/**
 * Human-only governance service for reconciliation claims, conflicts, and wiki-page links.
 * Kept off the MCP tool surface by ADR-0002; intended for authenticated REST/Web UI endpoints.
 */
export class ReconciliationGovernanceService {
  private readonly store: ReconciliationStore;
  private readonly policy: PolicyEngine;
  private readonly audit: AuditStore;

  constructor(deps: {
    store: ReconciliationStore;
    policy: PolicyEngine;
    audit: AuditStore;
  }) {
    this.store = deps.store;
    this.policy = deps.policy;
    this.audit = deps.audit;
  }

  lockClaim(
    principal: AuthPrincipal,
    input: { workspace: string; claimId: string; expectedVersion: number; reason?: string },
  ): Claim {
    this.assertHumanWriter(principal, input.workspace);
    const now = new Date().toISOString();
    const updated = this.store.inTransaction(() => {
      const claim = this.store.setClaimHumanLock({
        workspace: input.workspace,
        claimId: input.claimId,
        expectedVersion: input.expectedVersion,
        locked: true,
        isHuman: true,
        reason: input.reason ?? null,
        actor: principal.subject,
        subject: principal.subject,
        client: principal.clientId,
        recordedAt: now,
      });
      this.enqueueProjectionIfLinked(input.workspace, claim.entity_id, now);
      return claim;
    });

    this.audit.record({
      actor: principal.subject,
      client: principal.clientId,
      subject: principal.subject,
      operation: 'reconciliation_governance',
      workspace: input.workspace,
      pageIds: [],
      pagePaths: [],
      sources: [],
      outcome: 'committed',
      summary: `Locked claim ${updated.id}${input.reason ? `: ${input.reason}` : ''}`,
    });
    return updated;
  }

  unlockClaim(
    principal: AuthPrincipal,
    input: { workspace: string; claimId: string; expectedVersion: number },
  ): Claim {
    this.assertHumanWriter(principal, input.workspace);
    const now = new Date().toISOString();
    const updated = this.store.inTransaction(() => {
      const claim = this.store.setClaimHumanLock({
        workspace: input.workspace,
        claimId: input.claimId,
        expectedVersion: input.expectedVersion,
        locked: false,
        isHuman: true,
        actor: principal.subject,
        subject: principal.subject,
        client: principal.clientId,
        recordedAt: now,
      });
      this.enqueueProjectionIfLinked(input.workspace, claim.entity_id, now);
      return claim;
    });

    this.audit.record({
      actor: principal.subject,
      client: principal.clientId,
      subject: principal.subject,
      operation: 'reconciliation_governance',
      workspace: input.workspace,
      pageIds: [],
      pagePaths: [],
      sources: [],
      outcome: 'committed',
      summary: `Unlocked claim ${updated.id}`,
    });
    return updated;
  }

  verifyClaim(
    principal: AuthPrincipal,
    input: {
      workspace: string;
      claimId: string;
      expectedVersion: number;
      note?: string;
      supersedeCompetitors?: boolean;
    },
  ): {
    claim: Claim;
    evidence: Evidence;
    superseded_claim_ids: string[];
    resolved_conflict_ids: string[];
  } {
    this.assertHumanWriter(principal, input.workspace);
    const now = new Date().toISOString();

    const result = this.store.inTransaction(() => {
      const current = this.store.getClaim(input.workspace, input.claimId);
      if (!current) {
        throw new NotFoundError(`Claim not found in workspace "${input.workspace}": ${input.claimId}`, {
          workspace: input.workspace,
          claim_id: input.claimId,
        });
      }
      if (current.version !== input.expectedVersion) {
        // Trigger VersionConflictError consistently through transitionClaimState if needed,
        // or guard here before inserting evidence.
        this.store.transitionClaimState({
          workspace: input.workspace,
          claimId: current.id,
          expectedVersion: input.expectedVersion,
          toState: 'verified',
          isHuman: true,
          actor: principal.subject,
          subject: principal.subject,
          client: principal.clientId,
          recordedAt: now,
        });
      }

      const evidence = this.attachHumanConfirmationEvidence({
        workspace: input.workspace,
        claim: current,
        excerpt: input.note ?? 'Verified by human reviewer',
        policyId: 'pol_human_confirmation_verified',
        principal,
        now,
      });

      const verified =
        current.state === 'verified'
          ? current
          : this.store.transitionClaimState({
              workspace: input.workspace,
              claimId: current.id,
              expectedVersion: input.expectedVersion,
              toState: 'verified',
              isHuman: true,
              verifiedBy: principal.subject,
              verifiedAt: now,
              policyId: 'pol_human_confirmation_verified',
              actor: principal.subject,
              subject: principal.subject,
              client: principal.clientId,
              details: input.note ? { note: input.note } : {},
              recordedAt: now,
            });

      const supersededClaimIds: string[] = [];
      const resolvedConflictIds: string[] = [];

      if (input.supersedeCompetitors) {
        const activeConflicts = this.store
          .listConflicts({
            allowedWorkspaces: [input.workspace],
            workspace: input.workspace,
            entityId: verified.entity_id,
            limit: 200,
          })
          .filter(
            (c) =>
              (c.status === 'open' || c.status === 'under_review' || c.status === 'reopened') &&
              (c.conflict_kind === 'contradiction' || c.conflict_kind === 'human_lock_blocked') &&
              c.claim_ids.includes(verified.id),
          );

        for (const conflict of activeConflicts) {
          for (const competitorId of conflict.claim_ids) {
            if (competitorId === verified.id) continue;
            const competitor = this.store.getClaim(input.workspace, competitorId);
            if (
              !competitor ||
              competitor.state === 'superseded' ||
              competitor.state === 'obsolete'
            ) {
              continue;
            }
            this.store.transitionClaimState({
              workspace: input.workspace,
              claimId: competitor.id,
              expectedVersion: competitor.version,
              toState: 'superseded',
              isHuman: true,
              supersededByClaimId: verified.id,
              validUntil: verified.valid_from ?? now,
              policyId: 'pol_human_supersession',
              conflictId: conflict.id,
              actor: principal.subject,
              subject: principal.subject,
              client: principal.clientId,
              details: { reason: input.note ?? 'Superseded by human verification.' },
              recordedAt: now,
            });
            this.store.createRelationship({
              workspace: input.workspace,
              fromKind: 'claim',
              fromId: verified.id,
              relType: 'supersedes',
              toKind: 'claim',
              toId: competitor.id,
              rationale: input.note ?? 'Superseded by human verification.',
              createdBy: principal.subject,
              subject: principal.subject,
              client: principal.clientId,
              recordedAt: now,
            });
            supersededClaimIds.push(competitor.id);
          }

          const resolved = this.store.transitionConflictState({
            workspace: input.workspace,
            conflictId: conflict.id,
            toState: 'resolved',
            resolutionSummary: input.note ?? `Resolved in favor of claim ${verified.id}.`,
            policyId: 'pol_human_supersession',
            actor: principal.subject,
            subject: principal.subject,
            client: principal.clientId,
            recordedAt: now,
          });
          resolvedConflictIds.push(resolved.id);
        }
      }

      this.enqueueProjectionIfLinked(input.workspace, verified.entity_id, now);
      return {
        claim: verified,
        evidence,
        superseded_claim_ids: [...new Set(supersededClaimIds)],
        resolved_conflict_ids: resolvedConflictIds,
      };
    });

    this.audit.record({
      actor: principal.subject,
      client: principal.clientId,
      subject: principal.subject,
      operation: 'reconciliation_governance',
      workspace: input.workspace,
      pageIds: [],
      pagePaths: [],
      sources: [],
      outcome: 'committed',
      summary: `Verified claim ${result.claim.id} (superseded ${result.superseded_claim_ids.length} competitor(s))`,
    });
    return result;
  }

  rejectClaim(
    principal: AuthPrincipal,
    input: { workspace: string; claimId: string; expectedVersion: number; reason: string },
  ): Claim {
    this.assertHumanWriter(principal, input.workspace);
    const now = new Date().toISOString();

    const updated = this.store.inTransaction(() => {
      const claim = this.store.transitionClaimState({
        workspace: input.workspace,
        claimId: input.claimId,
        expectedVersion: input.expectedVersion,
        toState: 'obsolete',
        isHuman: true,
        policyId: 'pol_human_rejection',
        actor: principal.subject,
        subject: principal.subject,
        client: principal.clientId,
        details: { reason: input.reason },
        recordedAt: now,
      });
      this.enqueueProjectionIfLinked(input.workspace, claim.entity_id, now);
      return claim;
    });

    this.audit.record({
      actor: principal.subject,
      client: principal.clientId,
      subject: principal.subject,
      operation: 'reconciliation_governance',
      workspace: input.workspace,
      pageIds: [],
      pagePaths: [],
      sources: [],
      outcome: 'committed',
      summary: `Rejected claim ${updated.id}: ${input.reason}`,
    });
    return updated;
  }

  resolveConflict(
    principal: AuthPrincipal,
    input: {
      workspace: string;
      conflictId: string;
      action: 'resolve' | 'dismiss';
      winningClaimId?: string;
      resolutionSummary: string;
    },
  ): {
    conflict: Conflict;
    winning_claim: Claim | null;
    superseded_claim_ids: string[];
  } {
    this.assertHumanWriter(principal, input.workspace);
    const now = new Date().toISOString();

    const result = this.store.inTransaction(() => {
      const existing = this.store.getConflict(input.workspace, input.conflictId);
      if (!existing) {
        throw new NotFoundError(
          `Conflict not found in workspace "${input.workspace}": ${input.conflictId}`,
          { workspace: input.workspace, conflict_id: input.conflictId },
        );
      }

      if (input.action === 'dismiss') {
        const dismissed = this.store.transitionConflictState({
          workspace: input.workspace,
          conflictId: existing.id,
          toState: 'dismissed',
          resolutionSummary: input.resolutionSummary,
          policyId: 'pol_human_resolution',
          actor: principal.subject,
          subject: principal.subject,
          client: principal.clientId,
          recordedAt: now,
        });
        return {
          conflict: dismissed,
          winning_claim: null,
          superseded_claim_ids: [] as string[],
        };
      }

      let winningClaim: Claim | null = null;
      const supersededClaimIds: string[] = [];

      if (input.winningClaimId) {
        if (
          (existing.conflict_kind === 'contradiction' ||
            existing.conflict_kind === 'human_lock_blocked') &&
          existing.claim_ids.length > 0 &&
          !existing.claim_ids.includes(input.winningClaimId)
        ) {
          throw new ValidationError(
            `Winning claim "${input.winningClaimId}" is not a member of conflict "${existing.id}".`,
            { conflict_id: existing.id, winning_claim_id: input.winningClaimId, claim_ids: existing.claim_ids },
          );
        }
        const rawWinner = this.store.getClaim(input.workspace, input.winningClaimId);
        if (!rawWinner) {
          throw new NotFoundError(
            `Winning claim not found in workspace "${input.workspace}": ${input.winningClaimId}`,
            { workspace: input.workspace, claim_id: input.winningClaimId },
          );
        }

        this.attachHumanConfirmationEvidence({
          workspace: input.workspace,
          claim: rawWinner,
          excerpt: input.resolutionSummary,
          policyId: 'pol_human_resolution',
          principal,
          now,
        });

        winningClaim =
          rawWinner.state === 'verified'
            ? rawWinner
            : this.store.transitionClaimState({
                workspace: input.workspace,
                claimId: rawWinner.id,
                expectedVersion: rawWinner.version,
                toState: 'verified',
                isHuman: true,
                verifiedBy: principal.subject,
                verifiedAt: now,
                conflictId: existing.id,
                policyId: 'pol_human_resolution',
                actor: principal.subject,
                subject: principal.subject,
                client: principal.clientId,
                details: { reason: input.resolutionSummary },
                recordedAt: now,
              });

        for (const memberId of existing.claim_ids) {
          if (memberId === winningClaim.id) continue;
          const loser = this.store.getClaim(input.workspace, memberId);
          if (!loser || loser.state === 'superseded' || loser.state === 'obsolete') {
            continue;
          }
          this.store.transitionClaimState({
            workspace: input.workspace,
            claimId: loser.id,
            expectedVersion: loser.version,
            toState: 'superseded',
            isHuman: true,
            supersededByClaimId: winningClaim.id,
            validUntil: winningClaim.valid_from ?? now,
            conflictId: existing.id,
            policyId: 'pol_human_resolution',
            actor: principal.subject,
            subject: principal.subject,
            client: principal.clientId,
            details: { reason: input.resolutionSummary },
            recordedAt: now,
          });
          this.store.createRelationship({
            workspace: input.workspace,
            fromKind: 'claim',
            fromId: winningClaim.id,
            relType: 'supersedes',
            toKind: 'claim',
            toId: loser.id,
            rationale: input.resolutionSummary,
            createdBy: principal.subject,
            subject: principal.subject,
            client: principal.clientId,
            recordedAt: now,
          });
          supersededClaimIds.push(loser.id);
        }

        this.enqueueProjectionIfLinked(input.workspace, winningClaim.entity_id, now);
      }

      const resolved = this.store.transitionConflictState({
        workspace: input.workspace,
        conflictId: existing.id,
        toState: 'resolved',
        resolutionSummary: input.resolutionSummary,
        policyId: 'pol_human_resolution',
        actor: principal.subject,
        subject: principal.subject,
        client: principal.clientId,
        details: winningClaim ? { winning_claim_id: winningClaim.id } : {},
        recordedAt: now,
      });
      return {
        conflict: resolved,
        winning_claim: winningClaim,
        superseded_claim_ids: supersededClaimIds,
      };
    });

    this.audit.record({
      actor: principal.subject,
      client: principal.clientId,
      subject: principal.subject,
      operation: 'reconciliation_governance',
      workspace: input.workspace,
      pageIds: [],
      pagePaths: [],
      sources: [],
      outcome: 'committed',
      summary: `${input.action === 'dismiss' ? 'Dismissed' : 'Resolved'} conflict ${result.conflict.id}: ${input.resolutionSummary}`,
    });
    return result;
  }

  linkEntityToWikiPage(
    principal: AuthPrincipal,
    input: {
      workspace: string;
      entityId: string;
      expectedVersion: number;
      wikiPagePath: string | null;
    },
  ): Entity {
    this.assertHumanWriter(principal, input.workspace);
    const now = new Date().toISOString();

    let normalizedPath: string | null = null;
    if (input.wikiPagePath !== null) {
      normalizedPath = normalizeWikiPath(input.wikiPagePath);
      const pathWorkspace = inferWorkspaceFromPath(normalizedPath);
      if (pathWorkspace !== input.workspace) {
        throw new ValidationError(
          `Wiki page path "${normalizedPath}" belongs to workspace "${pathWorkspace}", not "${input.workspace}".`,
          { workspace: input.workspace, path_workspace: pathWorkspace, wiki_page_path: normalizedPath },
        );
      }
    }

    const updated = this.store.inTransaction(() => {
      const entity = this.store.updateEntity({
        workspace: input.workspace,
        id: input.entityId,
        expectedVersion: input.expectedVersion,
        wikiPagePath: normalizedPath,
        actor: principal.subject,
        subject: principal.subject,
        client: principal.clientId,
        recordedAt: now,
      });
      if (normalizedPath !== null) {
        this.store.enqueueOutbox({
          workspace: input.workspace,
          eventKind: 'project_entity',
          targetId: entity.id,
          payload: { wiki_page_path: normalizedPath },
          createdAt: now,
        });
      }
      return entity;
    });

    this.audit.record({
      actor: principal.subject,
      client: principal.clientId,
      subject: principal.subject,
      operation: 'reconciliation_governance',
      workspace: input.workspace,
      pageIds: [],
      pagePaths: normalizedPath ? [normalizedPath] : [],
      sources: [],
      outcome: 'committed',
      summary: normalizedPath
        ? `Linked entity ${updated.id} to ${normalizedPath}`
        : `Unlinked entity ${updated.id} from wiki page`,
    });
    return updated;
  }

  private assertHumanWriter(principal: AuthPrincipal, workspace: string): void {
    if (principal.actorType !== 'human') {
      throw new PolicyError(
        'POLICY_VIOLATION',
        'Human governance operations require a human actor.',
        { actor_type: principal.actorType ?? 'unknown', workspace },
      );
    }
    this.policy.assertScope(principal, 'knowledge:write');
    this.policy.assertWorkspaceWrite(principal, workspace);
  }

  private enqueueProjectionIfLinked(workspace: string, entityId: string, now: string): void {
    const entity = this.store.getEntity(workspace, entityId);
    if (entity?.wiki_page_path) {
      this.store.enqueueOutbox({
        workspace,
        eventKind: 'project_entity',
        targetId: entity.id,
        payload: { wiki_page_path: entity.wiki_page_path },
        createdAt: now,
      });
    }
  }

  private attachHumanConfirmationEvidence(params: {
    workspace: string;
    claim: Claim;
    excerpt: string;
    policyId: string;
    principal: AuthPrincipal;
    now: string;
  }): Evidence {
    const evidence = this.store.insertEvidence({
      workspace: params.workspace,
      originKind: 'primary',
      evidenceKind: 'human_confirmation',
      excerpt: params.excerpt,
      actor: params.principal.subject,
      subject: params.principal.subject,
      client: params.principal.clientId,
      occurredAt: params.now,
      recordedAt: params.now,
    });
    const existingPeers = this.store
      .listEvidenceForClaim(params.workspace, params.claim.id)
      .filter((item) => item.stance === 'supports')
      .map((item) => item.evidence);
    const evaluation = evaluateEvidenceForClaim({
      predicateCategory: params.claim.predicate_category,
      evidence,
      peerEvidenceForStance: [...existingPeers, evidence],
      asOf: params.now,
    });
    this.store.attachEvidenceToClaim({
      workspace: params.workspace,
      claimId: params.claim.id,
      evidenceId: evidence.id,
      stance: 'supports',
      evaluation,
      policyId: params.policyId,
      actor: params.principal.subject,
      subject: params.principal.subject,
      client: params.principal.clientId,
      linkedAt: params.now,
    });
    return evidence;
  }
}
