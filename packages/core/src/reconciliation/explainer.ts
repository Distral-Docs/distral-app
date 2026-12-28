import {
  NotFoundError,
  type AuthPrincipal,
  type BeliefDiffEntry,
  type BeliefDiffReport,
  type Claim,
  type ClaimBeliefSnapshot,
  type ClaimExplanation,
  type Conflict,
  type Entity,
  type EntityAlias,
  type HistoricalBeliefReport,
  type Observation,
  type Relationship,
  type SupersessionLinkSummary,
} from '@distral/shared';
import type { PolicyEngine } from '../policy.js';
import { summarizeClaimEvidenceProfile } from './evidence-eval.js';
import type { ReconciliationStore } from './store.js';

const ACTIVE_CONFLICT_STATUSES = new Set<Conflict['status']>(['open', 'under_review', 'reopened']);

function snapshotsEqual(a: ClaimBeliefSnapshot, b: ClaimBeliefSnapshot): boolean {
  return (
    a.state === b.state &&
    a.value_hash === b.value_hash &&
    a.valid_until === b.valid_until &&
    a.human_locked === b.human_locked &&
    a.superseded_by_claim_id === b.superseded_by_claim_id
  );
}

function plural(n: number, one: string): string {
  return `${n} ${one}${n === 1 ? '' : 's'}`;
}

/**
 * Auditable explainability and bi-temporal belief reconstruction service.
 * Answers "Why does Distral believe this?" and "What changed between T1 and T2?"
 * purely from canonical `rec_*` tables without requiring an internal LLM.
 */
export class KnowledgeExplainer {
  private readonly store: ReconciliationStore;
  private readonly policy: PolicyEngine;

  constructor(deps: { store: ReconciliationStore; policy: PolicyEngine }) {
    this.store = deps.store;
    this.policy = deps.policy;
  }

  explainClaim(
    principal: AuthPrincipal,
    input: { workspace: string; claimId: string; asOf?: string },
  ): ClaimExplanation {
    this.policy.assertScope(principal, 'knowledge:read');
    this.policy.assertWorkspaceAccess(principal, input.workspace);

    const claim = this.store.getClaim(input.workspace, input.claimId);
    if (!claim) {
      throw new NotFoundError(`Claim not found in workspace "${input.workspace}": ${input.claimId}`, {
        workspace: input.workspace,
        claim_id: input.claimId,
      });
    }
    const entity = this.store.getEntity(input.workspace, claim.entity_id);
    if (!entity) {
      throw new NotFoundError(`Entity not found for claim "${claim.id}": ${claim.entity_id}`, {
        workspace: input.workspace,
        entity_id: claim.entity_id,
      });
    }

    const aliases = this.store.listEntityAliases(input.workspace, entity.id);
    const evidenceLinks = this.store.listEvidenceForClaim(input.workspace, claim.id);
    const evidenceProfile = summarizeClaimEvidenceProfile({
      claim,
      evidenceLinks,
      asOf: input.asOf,
    });

    const relationships = this.store.listRelationshipsForObject(input.workspace, 'claim', claim.id);
    const timeline = this.store.listEvents({
      workspace: input.workspace,
      claimId: claim.id,
      limit: 500,
    });

    // Collect unique source observations from evidence links and timeline events.
    const observationsById = new Map<string, Observation>();
    for (const link of evidenceLinks) {
      if (link.evidence.observation_id && !observationsById.has(link.evidence.observation_id)) {
        const obs = this.store.getObservation(input.workspace, link.evidence.observation_id);
        if (obs) observationsById.set(obs.id, obs);
      }
    }
    for (const ev of timeline) {
      if (ev.observation_id && !observationsById.has(ev.observation_id)) {
        const obs = this.store.getObservation(input.workspace, ev.observation_id);
        if (obs) observationsById.set(obs.id, obs);
      }
    }

    const originalObservations = [...observationsById.values()]
      .sort((a, b) => a.recorded_at.localeCompare(b.recorded_at) || a.id.localeCompare(b.id))
      .map((obs) => ({
        id: obs.id,
        intake_mode: obs.intake_mode,
        source_kind: obs.source_kind,
        actor: obs.actor,
        client: obs.client,
        observed_at: obs.observed_at,
        recorded_at: obs.recorded_at,
        content_sha256: obs.content_sha256,
        status: obs.status,
        pipeline_stage_reached: obs.pipeline_stage_reached,
      }));

    const sourceSeen = new Set<string>();
    const contributingSources: ClaimExplanation['contributing_sources'] = [];
    for (const link of evidenceLinks) {
      const obs = link.evidence.observation_id
        ? observationsById.get(link.evidence.observation_id) ?? null
        : null;
      const key = `${link.evidence.actor}|${link.evidence.client}|${link.evidence.observation_id ?? ''}`;
      if (sourceSeen.has(key)) continue;
      sourceSeen.add(key);
      contributingSources.push({
        actor: link.evidence.actor,
        client: link.evidence.client,
        source_kind: obs?.source_kind ?? null,
        observation_id: link.evidence.observation_id,
        recorded_at: link.evidence.recorded_at,
      });
    }
    contributingSources.sort((a, b) => a.recorded_at.localeCompare(b.recorded_at));

    const previousClaims = this.collectPreviousClaims(input.workspace, claim.id);
    const supersededBy = this.buildSupersededBySummary(input.workspace, claim, relationships);

    const policiesApplied = timeline
      .filter((ev): ev is typeof ev & { policy_id: string } => ev.policy_id !== null)
      .map((ev) => ({
        seq: ev.seq,
        event_type: ev.event_type,
        policy_id: ev.policy_id,
        from_state: ev.from_state,
        to_state: ev.to_state,
        actor: ev.actor,
        recorded_at: ev.recorded_at,
        details: ev.details,
      }));

    const humanApproved =
      claim.human_locked ||
      evidenceProfile.items.some(
        (item) =>
          item.stance === 'supports' &&
          item.evidence.evidence_kind === 'human_confirmation' &&
          item.evidence.origin_kind === 'primary',
      );

    const openConflicts = this.store
      .listConflicts({
        allowedWorkspaces: [input.workspace],
        workspace: input.workspace,
        limit: 200,
      })
      .filter(
        (conflict) =>
          ACTIVE_CONFLICT_STATUSES.has(conflict.status) && conflict.claim_ids.includes(claim.id),
      );

    const warnings: string[] = [];
    if (claim.state === 'proposed' || claim.state === 'unknown') {
      warnings.push(
        'Nobody has confirmed this yet: no person, and no first-hand source trusted to report it.',
      );
    }
    if (evidenceProfile.has_echo_chamber_warning) {
      warnings.push(
        `The ${plural(evidenceProfile.supporting_total, 'record')} that support this come from ${plural(evidenceProfile.supporting_independent_lineages, 'source')}, so they don’t confirm each other.`,
      );
    }
    if (
      evidenceProfile.items.some(
        (item) => item.stance === 'supports' && item.dimensions.recency.bucket === 'stale',
      )
    ) {
      warnings.push('Some of the records that support this are old for this kind of fact.');
    }
    if (evidenceProfile.contradicting_total > 0) {
      warnings.push(
        `${plural(evidenceProfile.contradicting_total, 'record')} from ${plural(evidenceProfile.contradicting_independent_lineages, 'source')} ${evidenceProfile.contradicting_total === 1 ? 'says' : 'say'} otherwise.`,
      );
    }
    if (openConflicts.length > 0) {
      warnings.push(`${plural(openConflicts.length, 'open conflict')} ${openConflicts.length === 1 ? 'is' : 'are'} about this fact.`);
    }

    const summary = this.buildSummary({
      entity,
      claim,
      evidenceProfile,
      humanApproved,
      previousClaims,
      supersededBy,
      openConflicts,
    });

    return {
      claim,
      entity,
      entity_aliases: aliases,
      summary,
      evidence_profile: evidenceProfile,
      contributing_sources: contributingSources,
      original_observations: originalObservations,
      supersession_chain: {
        previous_claims: previousClaims,
        superseded_by: supersededBy,
      },
      relationships,
      policies_applied: policiesApplied,
      human_governance: {
        human_locked: claim.human_locked,
        locked_by: claim.locked_by,
        locked_at: claim.locked_at,
        lock_reason: claim.lock_reason,
        verified_by: claim.verified_by,
        verified_at: claim.verified_at,
        human_approved: humanApproved,
      },
      uncertainties: {
        open_conflicts: openConflicts,
        warnings,
      },
      timeline,
    };
  }

  explainEntity(
    principal: AuthPrincipal,
    input: { workspace: string; entityId: string; asOf?: string; includeSuperseded?: boolean },
  ): {
    entity: Entity;
    aliases: EntityAlias[];
    claims: ClaimExplanation[];
    open_conflicts: Conflict[];
  } {
    this.policy.assertScope(principal, 'knowledge:read');
    this.policy.assertWorkspaceAccess(principal, input.workspace);

    const entity = this.store.getEntity(input.workspace, input.entityId);
    if (!entity) {
      throw new NotFoundError(`Entity not found in workspace "${input.workspace}": ${input.entityId}`, {
        workspace: input.workspace,
        entity_id: input.entityId,
      });
    }
    const aliases = this.store.listEntityAliases(input.workspace, entity.id);
    const claims = this.store.listClaims({
      allowedWorkspaces: [input.workspace],
      workspace: input.workspace,
      entityId: entity.id,
      includeSuperseded: input.includeSuperseded === true,
      limit: 500,
    });
    const openConflicts = this.store
      .listConflicts({
        allowedWorkspaces: [input.workspace],
        workspace: input.workspace,
        entityId: entity.id,
        limit: 200,
      })
      .filter((conflict) => ACTIVE_CONFLICT_STATUSES.has(conflict.status));

    return {
      entity,
      aliases,
      claims: claims.map((c) =>
        this.explainClaim(principal, {
          workspace: input.workspace,
          claimId: c.id,
          asOf: input.asOf,
        }),
      ),
      open_conflicts: openConflicts,
    };
  }

  reconstructBelief(
    principal: AuthPrincipal,
    input: {
      workspace: string;
      asOfRecorded: string;
      entityId?: string;
      predicate?: string;
      scopeKey?: string;
      includeSuperseded?: boolean;
    },
  ): HistoricalBeliefReport {
    this.policy.assertScope(principal, 'knowledge:read');
    this.policy.assertWorkspaceAccess(principal, input.workspace);

    return {
      workspace: input.workspace,
      as_of_recorded: input.asOfRecorded,
      beliefs: this.store.reconstructBeliefAt(input.workspace, input.asOfRecorded, {
        entityId: input.entityId,
        predicate: input.predicate,
        scopeKey: input.scopeKey,
        includeSuperseded: input.includeSuperseded,
      }),
    };
  }

  diffBeliefs(
    principal: AuthPrincipal,
    input: {
      workspace: string;
      fromRecordedAt: string;
      toRecordedAt: string;
      entityId?: string;
      predicate?: string;
      scopeKey?: string;
    },
  ): BeliefDiffReport {
    this.policy.assertScope(principal, 'knowledge:read');
    this.policy.assertWorkspaceAccess(principal, input.workspace);

    const filter = {
      entityId: input.entityId,
      predicate: input.predicate,
      scopeKey: input.scopeKey,
      includeSuperseded: true,
    };
    const beforeList = this.store.reconstructBeliefAt(input.workspace, input.fromRecordedAt, filter);
    const afterList = this.store.reconstructBeliefAt(input.workspace, input.toRecordedAt, filter);

    const beforeMap = new Map(beforeList.map((b) => [b.claim_id, b]));
    const afterMap = new Map(afterList.map((b) => [b.claim_id, b]));

    const added: ClaimBeliefSnapshot[] = [];
    const removed: ClaimBeliefSnapshot[] = [];
    const changed: BeliefDiffEntry[] = [];
    const relevantClaimIds = new Set<string>([...beforeMap.keys(), ...afterMap.keys()]);

    for (const [claimId, after] of afterMap) {
      const before = beforeMap.get(claimId);
      if (!before) {
        added.push(after);
      } else if (!snapshotsEqual(before, after)) {
        changed.push({ claim_id: claimId, before, after });
      }
    }
    for (const [claimId, before] of beforeMap) {
      if (!afterMap.has(claimId)) {
        removed.push(before);
      }
    }

    const fromMs = Date.parse(input.fromRecordedAt);
    const toMs = Date.parse(input.toRecordedAt);
    const eventsBetween = this.store
      .listEvents({
        workspace: input.workspace,
        entityId: input.entityId,
        limit: 1000,
      })
      .filter((ev) => {
        const ms = Date.parse(ev.recorded_at);
        if (Number.isNaN(ms) || ms <= fromMs || ms > toMs) return false;
        if (input.predicate || input.scopeKey) {
          return ev.claim_id !== null && relevantClaimIds.has(ev.claim_id);
        }
        return true;
      });

    return {
      workspace: input.workspace,
      from_recorded_at: input.fromRecordedAt,
      to_recorded_at: input.toRecordedAt,
      added: added.sort((a, b) => a.claim_id.localeCompare(b.claim_id)),
      removed: removed.sort((a, b) => a.claim_id.localeCompare(b.claim_id)),
      changed: changed.sort((a, b) => a.claim_id.localeCompare(b.claim_id)),
      events_between: eventsBetween,
    };
  }

  private collectPreviousClaims(workspace: string, rootClaimId: string): SupersessionLinkSummary[] {
    const visited = new Set<string>([rootClaimId]);
    const results: SupersessionLinkSummary[] = [];
    const queue: string[] = [rootClaimId];

    while (queue.length > 0) {
      const curId = queue.shift()!;
      const viaColumn = this.store.listClaimsSupersededBy(workspace, curId);
      const curRels = this.store.listRelationshipsForObject(workspace, 'claim', curId);
      const relRationales = new Map<string, string>();
      const viaRelIds: string[] = [];
      for (const rel of curRels) {
        if (rel.rel_type === 'supersedes' && rel.from_kind === 'claim' && rel.from_id === curId && rel.to_kind === 'claim') {
          viaRelIds.push(rel.to_id);
          if (rel.rationale) relRationales.set(rel.to_id, rel.rationale);
        }
      }

      const candidateMap = new Map<string, Claim>();
      for (const c of viaColumn) candidateMap.set(c.id, c);
      for (const prevId of viaRelIds) {
        if (!candidateMap.has(prevId)) {
          const prev = this.store.getClaim(workspace, prevId);
          if (prev) candidateMap.set(prev.id, prev);
        }
      }

      const ordered = [...candidateMap.values()].sort(
        (a, b) => a.recorded_at.localeCompare(b.recorded_at) || a.id.localeCompare(b.id),
      );
      for (const prev of ordered) {
        if (visited.has(prev.id)) continue;
        visited.add(prev.id);
        const supEvent = [...this.store.listEvents({ workspace, claimId: prev.id, limit: 200 })]
          .reverse()
          .find((ev) => ev.event_type === 'claim_superseded');
        const eventReason =
          typeof supEvent?.details.reason === 'string' ? supEvent.details.reason : null;
        results.push({
          claim_id: prev.id,
          value: prev.value,
          state: prev.state,
          valid_from: prev.valid_from,
          valid_until: prev.valid_until,
          superseded_at: prev.superseded_at,
          policy_id: supEvent?.policy_id ?? null,
          reason: eventReason ?? relRationales.get(prev.id) ?? null,
        });
        queue.push(prev.id);
      }
    }

    return results;
  }

  private buildSupersededBySummary(
    workspace: string,
    claim: Claim,
    relationships: Relationship[],
  ): SupersessionLinkSummary | null {
    if (!claim.superseded_by_claim_id) return null;
    const nextClaim = this.store.getClaim(workspace, claim.superseded_by_claim_id);
    if (!nextClaim) return null;
    const supEvent = [...this.store.listEvents({ workspace, claimId: claim.id, limit: 200 })]
      .reverse()
      .find((ev) => ev.event_type === 'claim_superseded');
    const rel = relationships.find(
      (r) =>
        r.rel_type === 'supersedes' &&
        r.from_kind === 'claim' &&
        r.from_id === nextClaim.id &&
        r.to_kind === 'claim' &&
        r.to_id === claim.id,
    );
    const eventReason = typeof supEvent?.details.reason === 'string' ? supEvent.details.reason : null;
    return {
      claim_id: nextClaim.id,
      value: nextClaim.value,
      state: nextClaim.state,
      valid_from: nextClaim.valid_from,
      valid_until: nextClaim.valid_until,
      superseded_at: nextClaim.superseded_at,
      policy_id: supEvent?.policy_id ?? null,
      reason: eventReason ?? (rel?.rationale || null),
    };
  }

  private buildSummary(params: {
    entity: Entity;
    claim: Claim;
    evidenceProfile: ClaimExplanation['evidence_profile'];
    humanApproved: boolean;
    previousClaims: SupersessionLinkSummary[];
    supersededBy: SupersessionLinkSummary | null;
    openConflicts: Conflict[];
  }): string {
    const { entity, claim, evidenceProfile, humanApproved, previousClaims, supersededBy, openConflicts } =
      params;
    const valStr = typeof claim.value === 'string' ? claim.value : JSON.stringify(claim.value);
    const parts: string[] = [
      `${entity.canonical_name} ${claim.predicate} = ${valStr} (scope: ${claim.scope_key}) is currently "${claim.state}".`,
      `Backed by ${plural(evidenceProfile.supporting_total, 'record')} from ${plural(evidenceProfile.supporting_independent_lineages, 'source')}` +
        (evidenceProfile.highest_supporting_authority
          ? ` (highest authority: ${evidenceProfile.highest_supporting_authority.replace(/_/g, ' ')}).`
          : '.'),
    ];
    if (humanApproved) {
      parts.push(
        claim.human_locked
          ? `Human-locked by ${claim.locked_by ?? 'unknown'}.`
          : `Human-confirmed by ${claim.verified_by ?? 'unknown'}.`,
      );
    }
    if (previousClaims.length > 0) {
      parts.push(`Replaces ${plural(previousClaims.length, 'earlier answer')}.`);
    }
    if (supersededBy) {
      parts.push(`Replaced by claim ${supersededBy.claim_id}.`);
    }
    if (openConflicts.length > 0) {
      parts.push(`${plural(openConflicts.length, 'conflict')} still ${openConflicts.length === 1 ? 'waits' : 'wait'} for review.`);
    }
    return parts.join(' ');
  }
}
