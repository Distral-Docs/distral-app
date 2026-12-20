/**
 * Formats the freshness stamp shown in a page header.
 *
 * The state itself (verified, due soon, stale, active) is decided once, on the
 * server, by `evaluatePageFreshness` with the workspace policy's default review
 * interval. This module only turns that result into words, so the page header and
 * the Activity inbox can never disagree.
 */
import type { FreshnessEvaluation } from '../api';

export type FreshnessTone = 'green' | 'amber' | 'gray';

export interface Freshness {
  label: string;
  tone: FreshnessTone;
  /** One sentence for the tooltip and screen readers. */
  detail: string;
}

/** Developer mode names the server's freshness states; Simple mode says Verified or Needs review. */
export type FreshnessWording = 'developer' | 'simple';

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
  },
  evaluation: FreshnessEvaluation | null | undefined,
  now: Date = new Date(),
  wording: FreshnessWording = 'developer',
): Freshness {
  const simple = wording === 'simple';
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

  const days = ageInDays(fm.updated_at, now);
  if (!evaluation) {
    // An older server that sends no freshness: say only what is certain.
    return days === null
      ? { label: 'Active', tone: 'green', detail: 'Active page. Its last update time is unknown.' }
      : { label: 'Active', tone: 'green', detail: `Active page, last updated ${describeAge(days)}.` };
  }

  const interval = evaluation.review_interval_days;
  const remaining = evaluation.days_remaining ?? 0;

  if (evaluation.verified && evaluation.verified_at) {
    const verifier = evaluation.verified_by ? `by ${evaluation.verified_by}` : 'by reviewer';
    const verifiedAge = ageInDays(evaluation.verified_at, now) ?? 0;
    if (evaluation.state === 'stale') {
      const overdue = Math.abs(remaining);
      if (simple) {
        return {
          label: 'Needs review',
          tone: 'amber',
          detail: `Last checked ${verifier} ${describeAge(verifiedAge)}; its review date passed ${overdue} day${overdue === 1 ? '' : 's'} ago.`,
        };
      }
      return {
        label: `Stale · ${overdue}d overdue`,
        tone: 'amber',
        detail: `Verification ${verifier} expired ${overdue} day${overdue === 1 ? '' : 's'} ago (SLA: ${interval}d). Re-verify to confirm accuracy.`,
      };
    }
    if (evaluation.state === 'due_soon') {
      if (simple) {
        return {
          label: 'Needs review',
          tone: 'amber',
          detail: `Checked ${verifier} ${describeAge(verifiedAge)}. ${remaining === 0 ? 'Due for another look today.' : `Due for another look in ${remaining} day${remaining === 1 ? '' : 's'}.`}`,
        };
      }
      return {
        label: remaining === 0 ? 'Due today' : `Due soon · ${remaining}d`,
        tone: 'amber',
        detail: `Verified ${verifier} ${describeAge(verifiedAge)}. Next SLA review due in ${remaining} day${remaining === 1 ? '' : 's'}.`,
      };
    }
    if (simple) {
      return {
        label: 'Verified',
        tone: 'green',
        detail: `Checked ${verifier} ${describeAge(verifiedAge)}. Next review in ${remaining} day${remaining === 1 ? '' : 's'}.`,
      };
    }
    return {
      label: `Verified · valid ${remaining}d`,
      tone: 'green',
      detail: `Verified ${verifier} ${describeAge(verifiedAge)}. Valid for ${remaining} more days (SLA: ${interval}d).`,
    };
  }

  if (days === null) {
    return { label: 'Active', tone: 'green', detail: 'Active page. Its last update time is unknown.' };
  }
  if (evaluation.state === 'stale') {
    return {
      label: simple ? 'Needs review' : 'Stale',
      tone: 'amber',
      detail: `Active page, but nobody has changed it in ${days} days (last update ${describeAge(days)}).`,
    };
  }
  return { label: 'Active', tone: 'green', detail: `Active page, last updated ${describeAge(days)}.` };
}
