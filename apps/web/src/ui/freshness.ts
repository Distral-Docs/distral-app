/**
 * The status stamp in a page header.
 *
 * Distral does not record human verification yet, so the stamp never says
 * "Verified". It reports what the page's own frontmatter shows: its status,
 * and for active pages how long since anyone changed it.
 */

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
  fm: { status: string; updated_at: string; superseded_by?: string | null },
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

  const days = ageInDays(fm.updated_at, now);
  if (days === null) {
    return { label: 'Active', tone: 'green', detail: 'Active page. Its last update time is unknown.' };
  }
  if (days > STALE_AFTER_DAYS) {
    return {
      label: 'Stale',
      tone: 'amber',
      detail: `Active page, but nobody has changed it in ${days} days (last update ${describeAge(days)}).`,
    };
  }
  return { label: 'Active', tone: 'green', detail: `Active page, last updated ${describeAge(days)}.` };
}
