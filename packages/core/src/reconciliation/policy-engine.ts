import type {
  Claim,
  Evidence,
  EvidenceKind,
  NormalizedClaimCandidate,
  PredicateCategory,
} from '@distral/shared';
import { inferPredicateCategory } from './normalize.js';

const AUTHORITATIVE_BY_CATEGORY: Readonly<Record<PredicateCategory, readonly EvidenceKind[]>> = {
  runtime_state: ['deployment_event', 'monitoring_event', 'api_response'],
  health: ['monitoring_event'],
  code_fact: ['git_commit', 'pull_request'],
  decision: ['human_confirmation'],
  requirement: ['human_confirmation'],
  ownership: ['human_confirmation'],
  architecture: ['human_confirmation'],
  general: ['human_confirmation'],
};

const OPERATIONAL_CATEGORIES = new Set<PredicateCategory>([
  'runtime_state',
  'health',
  'code_fact',
]);

/**
 * The category an agent's claim is judged under. An agent can't label a predicate that reads as a
 * decision, requirement, ownership or architecture fact as operational state, because operational
 * evidence would then verify a fact that only a person can confirm.
 */
export function resolveAgentPredicateCategory(
  predicate: string,
  declared: PredicateCategory,
): PredicateCategory {
  if (!OPERATIONAL_CATEGORIES.has(declared)) return declared;
  const inferred = inferPredicateCategory(predicate);
  return inferred === 'general' || OPERATIONAL_CATEGORIES.has(inferred) ? declared : inferred;
}

/**
 * Returns true only when `evidence` is primary AND directly authoritative
 * for the given `predicateCategory`.
 *
 * Agent observations are never directly authoritative.
 * Git commits are authoritative for `code_fact` only, never `runtime_state` or `decision`.
 */
export function isDirectAuthoritativeEvidence(
  predicateCategory: PredicateCategory,
  evidence: Pick<Evidence, 'evidence_kind' | 'origin_kind'>,
): boolean {
  if (evidence.origin_kind !== 'primary') {
    return false;
  }
  return AUTHORITATIVE_BY_CATEGORY[predicateCategory].includes(evidence.evidence_kind);
}

export function decideInitialClaimState(params: {
  predicateCategory: PredicateCategory;
  evidenceList: Array<Pick<Evidence, 'evidence_kind' | 'origin_kind'>>;
  isHuman: boolean;
  /** True when the caller holds `evidence:operational` (or `admin`). Defaults to false for untrusted agents. */
  hasOperationalAuthority?: boolean;
}): { state: 'proposed' | 'verified'; policy_id: string } {
  const hasHumanConfirmation =
    params.isHuman && params.evidenceList.some((ev) => ev.evidence_kind === 'human_confirmation');
  if (hasHumanConfirmation) {
    return { state: 'verified', policy_id: 'pol_human_confirmation_verified' };
  }

  const hasDirectAuthority = params.evidenceList.some((ev) =>
    isDirectAuthoritativeEvidence(params.predicateCategory, ev),
  );
  if (hasDirectAuthority) {
    const operationalTrusted = Boolean(params.isHuman || params.hasOperationalAuthority);
    if (!operationalTrusted) {
      return { state: 'proposed', policy_id: 'pol_untrusted_operational_evidence' };
    }
    return { state: 'verified', policy_id: 'pol_authoritative_primary_verified' };
  }
  return { state: 'proposed', policy_id: 'pol_default_proposed' };
}

export function decideCorroborationAction(params: {
  existing: Pick<Claim, 'state' | 'predicate_category'>;
  evidenceList: Array<Pick<Evidence, 'evidence_kind' | 'origin_kind'>>;
  isHuman: boolean;
  /** True when the caller holds `evidence:operational` (or `admin`). Defaults to false for untrusted agents. */
  hasOperationalAuthority?: boolean;
  /** Disabled by default per ADR-0002 to avoid shared-hallucination auto-verification. */
  autoVerifyOnCorroboration?: boolean;
}): { action: 'keep' | 'promote_verified'; policy_id: string } {
  if (
    params.existing.state === 'proposed' ||
    params.existing.state === 'unknown' ||
    params.existing.state === 'disputed'
  ) {
    const hasHumanConfirmation =
      params.isHuman && params.evidenceList.some((ev) => ev.evidence_kind === 'human_confirmation');
    if (hasHumanConfirmation) {
      return { action: 'promote_verified', policy_id: 'pol_human_confirmation_verified' };
    }
    const hasDirectAuthority = params.evidenceList.some((ev) =>
      isDirectAuthoritativeEvidence(params.existing.predicate_category, ev),
    );
    if (hasDirectAuthority) {
      const operationalTrusted = Boolean(params.isHuman || params.hasOperationalAuthority);
      if (!operationalTrusted) {
        return { action: 'keep', policy_id: 'pol_untrusted_operational_evidence' };
      }
      return { action: 'promote_verified', policy_id: 'pol_authoritative_promotion' };
    }
  }
  void params.autoVerifyOnCorroboration;
  return { action: 'keep', policy_id: 'pol_corroborate_keep_state' };
}

function latestEvidenceOccurredMs(
  evidenceList: Array<Pick<Evidence, 'occurred_at' | 'recorded_at'>>,
): number | null {
  let maxMs: number | null = null;
  for (const ev of evidenceList) {
    const ts = ev.occurred_at ?? ev.recorded_at;
    const ms = Date.parse(ts);
    if (!Number.isNaN(ms) && (maxMs === null || ms > maxMs)) {
      maxMs = ms;
    }
  }
  return maxMs;
}

export interface CompetingValueDecision {
  action: 'supersede' | 'dispute' | 'human_lock_blocked';
  incomingState: 'verified' | 'proposed';
  policy_id: string;
  reason: string;
}

export function decideCompetingValueAction(params: {
  existing: Pick<Claim, 'state' | 'human_locked' | 'valid_from' | 'recorded_at' | 'predicate_category'>;
  candidate: Pick<NormalizedClaimCandidate, 'predicate_category' | 'valid_from'>;
  evidenceList: Array<Pick<Evidence, 'evidence_kind' | 'origin_kind' | 'occurred_at' | 'recorded_at'>>;
  isHuman: boolean;
  /** True when the caller holds `evidence:operational` (or `admin`). Defaults to false for untrusted agents. */
  hasOperationalAuthority?: boolean;
  /** True when a person confirmed the existing claim (see `ReconciliationStore.isClaimHumanVerified`). */
  existingHumanVerified: boolean;
}): CompetingValueDecision {
  const { existing, candidate, evidenceList, isHuman, existingHumanVerified } = params;
  const operationalTrusted = Boolean(isHuman || params.hasOperationalAuthority);

  if (existing.human_locked && !isHuman) {
    return {
      action: 'human_lock_blocked',
      incomingState: 'proposed',
      policy_id: 'pol_human_lock_guard',
      reason: 'Existing claim is human-locked and cannot be auto-superseded by a non-human actor.',
    };
  }

  // Evidence kinds are declared by the caller, so an agent's evidence never outranks a person.
  if (existingHumanVerified && !isHuman) {
    return {
      action: 'dispute',
      incomingState: 'proposed',
      policy_id: 'pol_human_verified_guard',
      reason: 'A person verified the existing claim, so only a person can replace it.',
    };
  }

  const hasHumanConfirmation =
    isHuman && evidenceList.some((ev) => ev.evidence_kind === 'human_confirmation');
  // The existing claim's category counts too, so relabelling a fact can't change who may replace it.
  const existingAllowsOperationalEvidence =
    existing.predicate_category === 'general' || OPERATIONAL_CATEGORIES.has(existing.predicate_category);
  const hasOperationalEvidence =
    existingAllowsOperationalEvidence &&
    evidenceList.some((ev) => isDirectAuthoritativeEvidence(candidate.predicate_category, ev));

  // Temporal non-regression: stale older evidence arriving late must never auto-supersede newer facts.
  const incomingEffectiveMs = candidate.valid_from
    ? Date.parse(candidate.valid_from)
    : latestEvidenceOccurredMs(evidenceList);
  const existingEffectiveMs = Date.parse(existing.valid_from ?? existing.recorded_at);

  if (
    incomingEffectiveMs !== null &&
    !Number.isNaN(incomingEffectiveMs) &&
    !Number.isNaN(existingEffectiveMs) &&
    incomingEffectiveMs < existingEffectiveMs
  ) {
    return {
      action: 'dispute',
      incomingState: 'proposed',
      policy_id: 'pol_stale_evidence_guard',
      reason: 'Incoming evidence predates the existing claim and cannot automatically supersede it.',
    };
  }

  if (!hasHumanConfirmation && hasOperationalEvidence && !operationalTrusted) {
    return {
      action: 'dispute',
      incomingState: 'proposed',
      policy_id: 'pol_untrusted_operational_evidence',
      reason: 'Caller lacks evidence:operational scope; operational evidence recorded as proposed and disputed for review.',
    };
  }

  const hasDirectAuthority = operationalTrusted && hasOperationalEvidence;

  if (hasHumanConfirmation || hasDirectAuthority) {
    if (existing.state === 'proposed' || existing.state === 'unknown') {
      return {
        action: 'supersede',
        incomingState: 'verified',
        policy_id: 'pol_authoritative_supersedes_proposed',
        reason: 'Authoritative evidence superseded an unverified competing claim.',
      };
    }

    if (existing.state === 'verified' || existing.state === 'disputed') {
      if (hasHumanConfirmation) {
        return {
          action: 'supersede',
          incomingState: 'verified',
          policy_id: 'pol_human_supersession',
          reason: 'Explicit human confirmation superseded the competing claim.',
        };
      }
      if (hasDirectAuthority && OPERATIONAL_CATEGORIES.has(candidate.predicate_category)) {
        return {
          action: 'supersede',
          incomingState: 'verified',
          policy_id: 'pol_authoritative_runtime_supersession',
          reason: 'Direct primary operational evidence superseded the competing claim.',
        };
      }
    }
  }

  return {
    action: 'dispute',
    incomingState: 'proposed',
    policy_id: 'pol_conservative_dispute',
    reason: 'Insufficient direct authority to auto-supersede; conflict persisted for review.',
  };
}
