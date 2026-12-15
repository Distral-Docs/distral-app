/**
 * Freshness SLA evaluation and status stamp formatting for page headers.
 *
 * When a page has an explicit `verified_at` timestamp, freshness is measured
 * against its `review_interval_days` (default 60d). Pages without human
 * verification fall back to age since last update (90d stale threshold).
 */

export const DEFAULT_SLA_DAYS = 60;
export const DUE_SOON_DAYS = 7;
export const STALE_AFTER_DAYS = 90;

export type FreshnessTone = 'green' | 'amber' | 'gray';

export interface Freshness {
  label: string;
  tone: FreshnessTone;
  /** One sentence for the tooltip and screen readers. */
  detail: string;
}

const DAY_MS = 24 * 60 * 60 * 1000;

export function ageInDays(iso: string, now: Date = new Date()): number | null {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return null;
  return Math.max(0, Math.floor((now.getTime() - t) / DAY_MS));
}

export function describeAge(days: number): string {
  if (days === 0) return 'today';
  if (days === 1) return 'yesterday';
  if (days < 30) return `${days} days ago`;
  const months = Math.floor(days / 30);
  if (months < 12) return months === 1 ? 'a month ago' : `${months} months ago`;
  const years = Math.floor(days / 365);
  return years <= 1 ? 'a year ago' : `${years} years ago`;
}

export function describeFreshness(
  fm: {
    status: string;
    updated_at: string;
    superseded_by?: string | null;
    verified_at?: string;
    verified_by?: string;
    review_interval_days?: number;
  },
  now: Date = new Date(),
): Freshness {
  switch (fm.status) {
    case 'superseded':
      return {
        label: 'Superseded',
        tone: 'amber',
        detail: fm.superseded_by
          ? `A newer page replaces this one: ${fm.superseded_by}.`
          : 'A newer page replaces this one.',
      };
    case 'archived':
      return { label: 'Archived', tone: 'gray', detail: 'This page is archived and no longer maintained.' };
    case 'draft':
      return { label: 'Draft', tone: 'gray', detail: 'This page is a draft and not yet part of the canon.' };
  }

  const interval = fm.review_interval_days ?? DEFAULT_SLA_DAYS;
  if (fm.verified_at) {
    const verifiedMs = Date.parse(fm.verified_at);
    if (!Number.isNaN(verifiedMs)) {
      const expiresMs = verifiedMs + interval * DAY_MS;
      const remaining = Math.ceil((expiresMs - now.getTime()) / DAY_MS);
      const verifier = fm.verified_by ? `by ${fm.verified_by}` : 'by reviewer';
      const verifiedAge = ageInDays(fm.verified_at, now) ?? 0;

      if (remaining < 0) {
        const overdue = Math.abs(remaining);
        return {
          label: `Stale · ${overdue}d overdue`,
          tone: 'amber',
          detail: `Verification ${verifier} expired ${overdue} day${overdue === 1 ? '' : 's'} ago (SLA: ${interval}d). Re-verify to confirm accuracy.`,
        };
      }
      if (remaining <= DUE_SOON_DAYS) {
        return {
          label: remaining === 0 ? 'Due today' : `Due soon · ${remaining}d`,
          tone: 'amber',
          detail: `Verified ${verifier} ${describeAge(verifiedAge)}. Next SLA review due in ${remaining} day${remaining === 1 ? '' : 's'}.`,
        };
      }
      return {
        label: `Verified · valid ${remaining}d`,
        tone: 'green',
        detail: `Verified ${verifier} ${describeAge(verifiedAge)}. Valid for ${remaining} more days (SLA: ${interval}d).`,
      };
    }
  }

  const threshold = fm.review_interval_days ?? STALE_AFTER_DAYS;
  const days = ageInDays(fm.updated_at, now);
  if (days === null) {
    return { label: 'Active', tone: 'green', detail: 'Active page. Its last update time is unknown.' };
  }
  if (days > threshold) {
    return {
      label: 'Stale',
      tone: 'amber',
      detail: `Active page, but nobody has changed it in ${days} days (last update ${describeAge(days)}).`,
    };
  }
  return { label: 'Active', tone: 'green', detail: `Active page, last updated ${describeAge(days)}.` };
}
