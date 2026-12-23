import type { Claim, ClaimState, NormalizedClaimCandidate } from '@distral/shared';

export type ClaimMatchResult =
  | { kind: 'new_claim' }
  | { kind: 'corroborate'; target: Claim }
  | { kind: 'contextualize'; target: Claim }
  | { kind: 'contradict'; target: Claim }
  | { kind: 'competing_value'; targets: Claim[] };

const STATE_PRIORITY: Record<ClaimState, number> = {
  verified: 0,
  disputed: 1,
  proposed: 2,
  unknown: 3,
  superseded: 4,
  obsolete: 5,
};

/**
 * Half-open interval overlap check for `[from, until)` where `null` means unbounded.
 */
export function intervalsOverlap(
  aFrom: string | null,
  aUntil: string | null,
  bFrom: string | null,
  bUntil: string | null,
): boolean {
  if (aUntil !== null && bFrom !== null && Date.parse(aUntil) <= Date.parse(bFrom)) {
    return false;
  }
  if (bUntil !== null && aFrom !== null && Date.parse(bUntil) <= Date.parse(aFrom)) {
    return false;
  }
  return true;
}

function sortByPrecedence(claims: Claim[]): Claim[] {
  return [...claims].sort((a, b) => {
    const rankDiff = STATE_PRIORITY[a.state] - STATE_PRIORITY[b.state];
    if (rankDiff !== 0) return rankDiff;
    const effDiff =
      Date.parse(b.valid_from ?? b.recorded_at) - Date.parse(a.valid_from ?? a.recorded_at);
    if (!Number.isNaN(effDiff) && effDiff !== 0) return effDiff;
    const recDiff = Date.parse(b.recorded_at) - Date.parse(a.recorded_at);
    if (recDiff !== 0) return recDiff;
    return a.id.localeCompare(b.id);
  });
}

/**
 * Pure Stage 4 claim matcher.
 * Compares a normalized claim candidate against existing claims for the same `(entity_id, predicate)`.
 */
export function matchClaimCandidate(
  candidate: NormalizedClaimCandidate,
  existingClaims: Claim[],
): ClaimMatchResult {
  const overlapping = sortByPrecedence(
    existingClaims.filter(
      (claim) =>
        claim.state !== 'superseded' &&
        claim.state !== 'obsolete' &&
        claim.scope_key === candidate.scope_key &&
        intervalsOverlap(
          candidate.valid_from,
          candidate.valid_until,
          claim.valid_from,
          claim.valid_until,
        ),
    ),
  );

  if (overlapping.length === 0) {
    return { kind: 'new_claim' };
  }

  // 1. Exact value_hash match
  const sameValue = overlapping.find((claim) => claim.value_hash === candidate.value_hash);
  if (sameValue) {
    if (candidate.stance === 'supports') {
      return { kind: 'corroborate', target: sameValue };
    }
    if (candidate.stance === 'contradicts') {
      return { kind: 'contradict', target: sameValue };
    }
    return { kind: 'contextualize', target: sameValue };
  }

  // 2. Different value_hash
  if (candidate.stance === 'contradicts') {
    return { kind: 'contradict', target: overlapping[0]! };
  }

  if (
    candidate.cardinality === 'multi_valued' &&
    overlapping.every((c) => c.cardinality === 'multi_valued')
  ) {
    return { kind: 'new_claim' };
  }

  if (candidate.stance === 'supports') {
    const competingSingleValued = overlapping.filter(
      (c) => c.cardinality === 'single_valued' || candidate.cardinality === 'single_valued',
    );
    if (competingSingleValued.length > 0) {
      return { kind: 'competing_value', targets: competingSingleValued };
    }
  }

  return { kind: 'new_claim' };
}
