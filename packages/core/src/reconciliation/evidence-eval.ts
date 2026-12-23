import type {
  Claim,
  ClaimEvidenceProfile,
  EvaluatedEvidenceItem,
  Evidence,
  EvidenceDimensions,
  EvidenceStance,
  PredicateCategory,
} from '@distral/shared';
import { isDirectAuthoritativeEvidence } from './policy-engine.js';

const AUTHORITY_RANK: Readonly<Record<EvidenceDimensions['authority'], number>> = {
  authoritative: 3,
  high: 2,
  medium: 1,
  low: 0,
};

const RECENCY_THRESHOLDS_DAYS: Readonly<Record<PredicateCategory, readonly [number, number]>> = {
  health: [1, 7],
  runtime_state: [14, 60],
  code_fact: [30, 120],
  decision: [90, 365],
  ownership: [90, 365],
  architecture: [90, 365],
  requirement: [90, 365],
  general: [90, 365],
};

const HIGH_SIGNAL_PRIMARY_KINDS = new Set<Evidence['evidence_kind']>([
  'human_confirmation',
  'deployment_event',
  'monitoring_event',
  'api_response',
  'git_commit',
  'pull_request',
]);

const DECISION_LIKE_CATEGORIES = new Set<PredicateCategory>([
  'decision',
  'requirement',
  'architecture',
]);

function evaluateAuthority(
  predicateCategory: PredicateCategory,
  evidence: Pick<Evidence, 'evidence_kind' | 'origin_kind'>,
): EvidenceDimensions['authority'] {
  if (evidence.origin_kind === 'agent_restatement') {
    return 'low';
  }
  if (isDirectAuthoritativeEvidence(predicateCategory, evidence)) {
    return 'authoritative';
  }
  if (
    evidence.origin_kind === 'primary' &&
    (HIGH_SIGNAL_PRIMARY_KINDS.has(evidence.evidence_kind) ||
      (evidence.evidence_kind === 'document' && DECISION_LIKE_CATEGORIES.has(predicateCategory)))
  ) {
    return 'high';
  }
  if (
    ((evidence.origin_kind === 'secondary' || evidence.origin_kind === 'derived') &&
      evidence.evidence_kind !== 'agent_observation') ||
    evidence.evidence_kind === 'external_integration' ||
    evidence.evidence_kind === 'document'
  ) {
    return 'medium';
  }
  return 'low';
}

function evaluateDirectness(
  predicateCategory: PredicateCategory,
  evidence: Pick<Evidence, 'evidence_kind' | 'origin_kind'>,
): EvidenceDimensions['directness'] {
  if (isDirectAuthoritativeEvidence(predicateCategory, evidence)) {
    return 'direct';
  }
  if (
    evidence.origin_kind === 'derived' ||
    evidence.origin_kind === 'agent_restatement' ||
    evidence.evidence_kind === 'agent_observation'
  ) {
    return 'inferred';
  }
  return 'indirect';
}

function evaluateRecency(
  predicateCategory: PredicateCategory,
  evidence: Pick<Evidence, 'occurred_at' | 'recorded_at'>,
  asOfIso: string,
): EvidenceDimensions['recency'] {
  const evMs = Date.parse(evidence.occurred_at ?? evidence.recorded_at);
  const asOfMs = Date.parse(asOfIso);
  if (Number.isNaN(evMs) || Number.isNaN(asOfMs)) {
    return { bucket: 'stale', age_days: null };
  }
  const ageDays = Math.round((Math.max(0, asOfMs - evMs) / 86_400_000) * 100) / 100;
  const [freshMax, agingMax] = RECENCY_THRESHOLDS_DAYS[predicateCategory];
  const bucket: EvidenceDimensions['recency']['bucket'] =
    ageDays <= freshMax ? 'fresh' : ageDays <= agingMax ? 'aging' : 'stale';
  return { bucket, age_days: ageDays };
}

/**
 * Pure Stage 5 contextual 5-dimension evidence evaluator.
 * Deliberately avoids collapsing independent dimensions into a single confidence score.
 */
export function evaluateEvidenceForClaim(params: {
  predicateCategory: PredicateCategory;
  evidence: Evidence;
  peerEvidenceForStance: Evidence[];
  asOf?: string;
}): EvidenceDimensions {
  const { predicateCategory, evidence, peerEvidenceForStance } = params;
  const asOfIso = params.asOf ?? new Date().toISOString();

  const peerMap = new Map<string, Evidence>();
  for (const peer of peerEvidenceForStance) {
    peerMap.set(peer.id, peer);
  }
  peerMap.set(evidence.id, evidence);

  const rootHashes = new Set<string>();
  const actors = new Set<string>();
  const clients = new Set<string>();
  for (const item of peerMap.values()) {
    rootHashes.add(item.root_source_hash);
    actors.add(item.actor);
    clients.add(item.client);
  }

  return {
    authority: evaluateAuthority(predicateCategory, evidence),
    directness: evaluateDirectness(predicateCategory, evidence),
    recency: evaluateRecency(predicateCategory, evidence, asOfIso),
    corroboration: {
      independent_lineages: rootHashes.size,
      distinct_actors: actors.size,
      distinct_clients: clients.size,
    },
    integrity: {
      status: evidence.integrity_status,
      has_external_ref: evidence.source_ref !== null,
    },
  };
}

/**
 * Computes a claim's complete 5D evidence profile across all attached evidence links,
 * flagging echo-chamber duplication whenever raw supporting rows exceed distinct lineages.
 */
export function summarizeClaimEvidenceProfile(params: {
  claim: Pick<Claim, 'predicate_category'>;
  evidenceLinks: Array<{
    evidence: Evidence;
    stance: EvidenceStance;
    evaluation: EvidenceDimensions | null;
    linked_at: string;
  }>;
  asOf?: string;
}): ClaimEvidenceProfile {
  const asOfIso = params.asOf ?? new Date().toISOString();
  const byStance: Record<EvidenceStance, Evidence[]> = {
    supports: [],
    contradicts: [],
    contextualizes: [],
  };
  for (const link of params.evidenceLinks) {
    byStance[link.stance].push(link.evidence);
  }

  const items: EvaluatedEvidenceItem[] = params.evidenceLinks.map((link) => ({
    evidence: link.evidence,
    stance: link.stance,
    linked_at: link.linked_at,
    dimensions: evaluateEvidenceForClaim({
      predicateCategory: params.claim.predicate_category,
      evidence: link.evidence,
      peerEvidenceForStance: byStance[link.stance],
      asOf: asOfIso,
    }),
  }));

  const supportingRootHashes = new Set<string>();
  const supportingActors = new Set<string>();
  const supportingClients = new Set<string>();
  const contradictingRootHashes = new Set<string>();
  let supportingTotal = 0;
  let contradictingTotal = 0;
  let contextualizingTotal = 0;
  let highestAuthority: EvidenceDimensions['authority'] | null = null;
  let hasDirectAuthoritativeSupport = false;

  for (const item of items) {
    if (item.stance === 'supports') {
      supportingTotal += 1;
      supportingRootHashes.add(item.evidence.root_source_hash);
      supportingActors.add(item.evidence.actor);
      supportingClients.add(item.evidence.client);
      if (
        highestAuthority === null ||
        AUTHORITY_RANK[item.dimensions.authority] > AUTHORITY_RANK[highestAuthority]
      ) {
        highestAuthority = item.dimensions.authority;
      }
      if (
        item.dimensions.authority === 'authoritative' &&
        item.dimensions.directness === 'direct'
      ) {
        hasDirectAuthoritativeSupport = true;
      }
    } else if (item.stance === 'contradicts') {
      contradictingTotal += 1;
      contradictingRootHashes.add(item.evidence.root_source_hash);
    } else {
      contextualizingTotal += 1;
    }
  }

  return {
    supporting_total: supportingTotal,
    supporting_independent_lineages: supportingRootHashes.size,
    supporting_distinct_actors: supportingActors.size,
    supporting_distinct_clients: supportingClients.size,
    contradicting_total: contradictingTotal,
    contradicting_independent_lineages: contradictingRootHashes.size,
    contextualizing_total: contextualizingTotal,
    highest_supporting_authority: highestAuthority,
    has_direct_authoritative_support: hasDirectAuthoritativeSupport,
    has_echo_chamber_warning: supportingTotal > supportingRootHashes.size,
    items,
  };
}
