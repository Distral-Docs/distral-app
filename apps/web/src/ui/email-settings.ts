import type { EmailCategory, EmailMode } from '../api';

export const EMAIL_CATEGORY_LABELS: Record<EmailCategory, { title: string; detail: string }> = {
  direct: {
    title: 'Mentions and replies',
    detail: '@mentions, replies in your threads, threads you started being resolved',
  },
  reviews: {
    title: 'Reviews',
    detail: 'Review requests and what happens to changes you proposed or review',
  },
  watching: {
    title: 'Pages you watch',
    detail: 'Edits and new comments on watched pages',
  },
};

export const EMAIL_MODE_LABELS: Record<EmailMode, string> = {
  instant: 'Right away',
  digest: 'Daily digest',
  off: 'Off',
};

/** "8:00 AM" style local time for the digest hour, which the server keeps in UTC. */
export function digestTimeLabel(hourUtc: number, now: Date = new Date(), locale?: string): string {
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), hourUtc, 0, 0));
  return d.toLocaleTimeString(locale, { hour: 'numeric', minute: '2-digit' });
}

/** The line under the settings that says where email goes, or why it doesn't. */
export function emailStatusLine(s: { email_enabled: boolean; email: string | null; transport: string }): string {
  if (!s.email_enabled) return 'Email is off on this server. An admin can turn it on with EMAIL_TRANSPORT.';
  if (!s.email) return 'Your account has no email address, so nothing is sent.';
  if (s.transport === 'log' || s.transport === 'file')
    return `Emails to ${s.email} are kept on the server for testing (EMAIL_TRANSPORT=${s.transport}), not sent.`;
  return `Emails go to ${s.email}. You'll only get one if you haven't already seen the notification here.`;
}
