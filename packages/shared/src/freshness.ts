export const DEFAULT_REVIEW_INTERVAL_DAYS = 60;
export const DUE_SOON_WINDOW_DAYS = 7;
export const UNVERIFIED_STALE_DAYS = 90;

export type FreshnessState = 'verified' | 'due_soon' | 'stale' | 'active' | 'inactive';

export type VerificationStatus = 'verified' | 'expired' | 'unverified' | 'pending_proposal';

export interface FreshnessEvaluation {
  state: FreshnessState;
  verified: boolean;
  verified_at: string | null;
  verified_by: string | null;
  review_interval_days: number;
  expires_at: string | null;
  /** Positive or 0 days until due; negative when overdue. */
  days_remaining: number | null;
  days_since_update: number | null;
}

export function deriveVerificationStatus(
  freshness: Pick<FreshnessEvaluation, 'verified' | 'state' | 'days_remaining'>,
  hasPendingProposal = false,
): VerificationStatus {
  if (hasPendingProposal) return 'pending_proposal';
  if (!freshness.verified) return 'unverified';
  if (freshness.state === 'stale' || (freshness.days_remaining !== null && freshness.days_remaining < 0)) {
    return 'expired';
  }
  return 'verified';
}

const DAY_MS = 24 * 60 * 60 * 1000;

export function evaluatePageFreshness(
  frontmatter: {
    status: string;
    updated_at: string;
    verified_at?: string;
    verified_by?: string;
    review_interval_days?: number;
  },
  defaultIntervalDays = DEFAULT_REVIEW_INTERVAL_DAYS,
  now: Date = new Date(),
): FreshnessEvaluation {
  const interval = frontmatter.review_interval_days ?? defaultIntervalDays;
  const updatedMs = Date.parse(frontmatter.updated_at);
  const daysSinceUpdate = Number.isNaN(updatedMs)
    ? null
    : Math.max(0, Math.floor((now.getTime() - updatedMs) / DAY_MS));

  const verifiedMs = frontmatter.verified_at ? Date.parse(frontmatter.verified_at) : Number.NaN;
  const hasVerifiedAt = Boolean(frontmatter.verified_at && !Number.isNaN(verifiedMs));
  const expiresMs = hasVerifiedAt ? verifiedMs + interval * DAY_MS : null;
  const expiresAt = expiresMs !== null ? new Date(expiresMs).toISOString() : null;

  if (frontmatter.status !== 'active') {
    return {
      state: 'inactive',
      verified: hasVerifiedAt,
      verified_at: hasVerifiedAt ? frontmatter.verified_at! : null,
      verified_by: frontmatter.verified_by ?? null,
      review_interval_days: interval,
      expires_at: expiresAt,
      days_remaining: expiresMs !== null ? Math.ceil((expiresMs - now.getTime()) / DAY_MS) : null,
      days_since_update: daysSinceUpdate,
    };
  }

  if (hasVerifiedAt && expiresMs !== null) {
    const daysRemaining = Math.ceil((expiresMs - now.getTime()) / DAY_MS);
    const state: FreshnessState =
      daysRemaining < 0 ? 'stale' : daysRemaining <= DUE_SOON_WINDOW_DAYS ? 'due_soon' : 'verified';
    return {
      state,
      verified: true,
      verified_at: frontmatter.verified_at!,
      verified_by: frontmatter.verified_by ?? null,
      review_interval_days: interval,
      expires_at: expiresAt,
      days_remaining: daysRemaining,
      days_since_update: daysSinceUpdate,
    };
  }

  const threshold = frontmatter.review_interval_days ?? UNVERIFIED_STALE_DAYS;
  const daysRemaining = daysSinceUpdate !== null ? threshold - daysSinceUpdate : null;
  const state: FreshnessState =
    daysSinceUpdate !== null && daysSinceUpdate > threshold ? 'stale' : 'active';

  return {
    state,
    verified: false,
    verified_at: null,
    verified_by: null,
    review_interval_days: interval,
    expires_at: null,
    days_remaining: daysRemaining,
    days_since_update: daysSinceUpdate,
  };
}
