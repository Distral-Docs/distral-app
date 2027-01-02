import { createHmac, timingSafeEqual } from 'node:crypto';
import {
  emailCategoryOf,
  type EmailCategory,
  type EmailStore,
  type Notification,
  type NotificationStore,
  type PolicyEngine,
} from '@distral/core';
import type { AuthStore } from '../auth/store.js';
import { userWorkspaces } from '../auth/users.js';
import { logger } from '../observability/logger.js';
import { createNameResolver, type NameResolver } from '../web/people.js';
import type { EmailMessage } from './message.js';
import type { EmailTransport } from './transport.js';

/** Instant emails wait this long, so a burst of activity becomes one email. */
export const INSTANT_DELAY_MS = 2 * 60_000;
const TICK_MS = 30_000;

/** The next digest time: today at `hour` UTC, or tomorrow when that has passed. */
export function nextDigestAt(now: Date, hourUtc: number): Date {
  const at = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), hourUtc, 0, 0));
  if (at.getTime() <= now.getTime()) at.setUTCDate(at.getUTCDate() + 1);
  return at;
}

/** A token that lets an email's unsubscribe link work without signing in, for one recipient. */
export function unsubscribeToken(secret: string, recipient: string): string {
  return createHmac('sha256', secret).update(`email-unsubscribe:${recipient}`).digest('base64url');
}

export function checkUnsubscribeToken(secret: string, recipient: string, token: string): boolean {
  const want = Buffer.from(unsubscribeToken(secret, recipient));
  const got = Buffer.from(token);
  return want.length === got.length && timingSafeEqual(want, got);
}

function describe(n: Notification, names: NameResolver): string {
  const who = n.actor_type === 'agent' && n.actor_client ? names.clientName(n.actor_client) : names.userName(n.actor);
  switch (n.kind) {
    case 'mention':
      return `${who} mentioned you`;
    case 'reply':
      return `${who} replied in a thread you're in`;
    case 'thread_resolved':
      return `${who} resolved your thread`;
    case 'page_comment':
      return `${who} commented on a page you watch`;
    case 'page_updated':
      return `${who} changed a page you watch`;
    case 'review_requested':
      return `${who} asked you to review a change`;
    case 'proposal_created':
      return `${who} proposed a change to review`;
    case 'proposal_resolved':
      return `${who} finished reviewing a change`;
    case 'proposal_comment':
      return `${who} commented on a proposed change`;
    default:
      return who;
  }
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

function pageTitle(path: string): string {
  const slug = path.replace(/^wiki\//, '').replace(/\.md$/, '').split('/').pop() ?? path;
  return slug.replace(/[-_]+/g, ' ').replace(/^\w/, (c) => c.toUpperCase());
}

/** Builds the email for one person's notifications (newest first). */
export function renderNotificationEmail(input: {
  notifications: Notification[];
  names: NameResolver;
  baseUrl: string;
  unsubscribeUrl: string;
  digest: boolean;
  /** Page titles by path; falls back to a name made from the file name. */
  titles?: ReadonlyMap<string, string>;
}): EmailMessage & { to: '' } {
  const { notifications, names, baseUrl } = input;
  const link = (n: Notification) =>
    n.proposal_id && n.kind !== 'reply' && n.kind !== 'mention'
      ? `${baseUrl}/activity`
      : n.page_path
        ? `${baseUrl}/?page=${encodeURIComponent(n.page_path)}`
        : baseUrl;
  const items = notifications.map((n) => ({
    line: describe(n, names),
    where: n.page_path ? `on ${input.titles?.get(n.page_path) ?? pageTitle(n.page_path)}` : '',
    excerpt: n.excerpt,
    url: link(n),
  }));
  const subject =
    notifications.length === 1
      ? `${items[0]!.line}${items[0]!.where ? ` ${items[0]!.where}` : ''}`
      : input.digest
        ? `Your Distral digest: ${notifications.length} updates`
        : `${notifications.length} new notifications in Distral`;

  const text = [
    ...items.flatMap((i) => [`${i.line}${i.where ? ` ${i.where}` : ''}`, ...(i.excerpt ? [`  "${i.excerpt}"`] : []), `  ${i.url}`, '']),
    '—',
    'You get these emails because of your Distral notification settings.',
    `Change them in Distral under Notifications, or stop all emails: ${input.unsubscribeUrl}`,
  ].join('\n');

  const html = `<!doctype html><html><body style="margin:0;padding:24px;background:#f6f6f7;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;color:#1d1d1f">
<table role="presentation" width="100%" style="max-width:560px;margin:0 auto;background:#fff;border:1px solid #e5e5e7;border-radius:8px"><tr><td style="padding:20px 24px">
<p style="margin:0 0 16px;font-size:13px;color:#6e6e73">${input.digest ? 'Your daily digest' : 'Distral'}</p>
${items
  .map(
    (i) => `<div style="padding:12px 0;border-top:1px solid #f0f0f2">
<div style="font-size:14px;font-weight:600">${escapeHtml(i.line)}${i.where ? ` <span style="font-weight:400;color:#6e6e73">${escapeHtml(i.where)}</span>` : ''}</div>
${i.excerpt ? `<div style="margin-top:4px;font-size:13px;color:#3a3a3c">${escapeHtml(i.excerpt)}</div>` : ''}
<div style="margin-top:6px"><a href="${escapeHtml(i.url)}" style="font-size:13px;color:#5b3fd9">Open in Distral</a></div>
</div>`,
  )
  .join('\n')}
</td></tr></table>
<p style="max-width:560px;margin:12px auto 0;font-size:12px;color:#8e8e93">Change what you get under Notifications in Distral, or <a href="${escapeHtml(input.unsubscribeUrl)}" style="color:#8e8e93">stop all notification emails</a>.</p>
</body></html>`;
  return { to: '', subject, text, html };
}

/**
 * Queues notifications for email by each person's settings and sends them on a timer. Only
 * people with an email address and an active account get email; agents never do. A notification
 * already read in the app by send time is skipped, and so is one for a workspace the person can
 * no longer read.
 */
export class EmailNotifier {
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(
    private readonly deps: {
      notifications: NotificationStore;
      emails: EmailStore;
      authStore: AuthStore;
      transport: EmailTransport;
      baseUrl: string;
      secret: string;
      policy: PolicyEngine;
      digestHourUtc: number;
      now?: () => Date;
      /** Looks up a page's title for the email; null when it can't be read. */
      pageTitle?: (path: string) => Promise<string | null>;
    },
  ) {}

  /** Which transport sends, and whether email is on at all. */
  get transport(): { kind: EmailTransport['kind']; enabled: boolean } {
    return { kind: this.deps.transport.kind, enabled: this.deps.transport.enabled };
  }

  private now(): Date {
    return this.deps.now?.() ?? new Date();
  }

  /** Hooks into the notification store and starts the send timer, when email is on. */
  start(): void {
    if (!this.deps.transport.enabled) return;
    this.deps.notifications.onAdded((recipient, n) => this.enqueue(recipient, n));
    this.timer = setInterval(() => void this.tick(), TICK_MS);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private userFor(recipient: string) {
    if (!recipient.startsWith('user:')) return null;
    const user = this.deps.authStore.users.findBySubject(recipient.slice(5));
    return user && user.status === 'active' && user.email ? user : null;
  }

  /** Whether a person may read a page right now. */
  private readerOf(recipient: string): (workspace: string, pagePath: string | null) => boolean {
    const user = this.userFor(recipient);
    if (!user) return () => false;
    const reader = {
      subject: user.subject!,
      clientId: 'distral-web-ui',
      actorType: 'human' as const,
      role: user.role,
      workspaces: userWorkspaces(user).read,
    };
    return (workspace, pagePath) => this.deps.policy.opensPath(reader, workspace, pagePath);
  }

  enqueue(recipient: string, n: Notification): void {
    if (!this.userFor(recipient)) return;
    const category: EmailCategory = emailCategoryOf(n.kind);
    const mode = this.deps.emails.prefs(recipient)[category];
    if (mode === 'off') return;
    const now = this.now();
    const due = mode === 'instant' ? new Date(now.getTime() + INSTANT_DELAY_MS) : nextDigestAt(now, this.deps.digestHourUtc);
    this.deps.emails.enqueue(n.id, recipient, category, due);
  }

  unsubscribeUrl(recipient: string): string {
    const qs = new URLSearchParams({ r: recipient, t: unsubscribeToken(this.deps.secret, recipient) });
    return `${this.deps.baseUrl}/api/notifications/unsubscribe?${qs}`;
  }

  /**
   * Queues the person's unread notifications (up to 20) to go now and sends them. Returns
   * whether an email went out; false when nothing was unread.
   */
  async sendTest(recipient: string): Promise<boolean> {
    const unread = this.deps.notifications.list([recipient], { unreadOnly: true, limit: 20, canRead: this.readerOf(recipient) });
    if (unread.length === 0) {
      const user = this.userFor(recipient);
      if (!user) return false;
      await this.deps.transport.send({
        to: user.email!,
        subject: 'Distral email works',
        text: 'This is a test email from your Distral server. Notifications will arrive like this.',
      });
      return true;
    }
    const now = this.now();
    for (const n of unread) this.deps.emails.enqueue(n.id, recipient, emailCategoryOf(n.kind), now);
    this.deps.emails.bringForward(unread.map((n) => n.id), now);
    return (await this.tick()) > 0;
  }

  /** Sends everything due. Returns how many emails went out. */
  async tick(): Promise<number> {
    if (this.running) return 0;
    this.running = true;
    let sent = 0;
    try {
      const due = this.deps.emails.due(this.now());
      const byRecipient = new Map<string, typeof due>();
      for (const q of due) byRecipient.set(q.recipient, [...(byRecipient.get(q.recipient) ?? []), q]);
      for (const [recipient, rows] of byRecipient) {
        const ids = rows.map((r) => r.notification_id);
        const user = this.userFor(recipient);
        if (!user) {
          this.deps.emails.markSent(ids, 'no email address or account not active');
          continue;
        }
        const canRead = this.readerOf(recipient);
        const live = this.deps.notifications
          .getMany(ids)
          .filter((n) => !n.read_at && canRead(n.workspace, n.page_path))
          .sort((a, b) => b.created_at.localeCompare(a.created_at));
        if (live.length === 0) {
          this.deps.emails.markSent(ids, 'read in the app first');
          continue;
        }
        const titles = new Map<string, string>();
        for (const path of new Set(live.map((n) => n.page_path).filter((p): p is string => Boolean(p)))) {
          const title = await this.deps.pageTitle?.(path).catch(() => null);
          if (title) titles.set(path, title);
        }
        const message = renderNotificationEmail({
          titles,
          notifications: live,
          names: createNameResolver(this.deps.authStore),
          baseUrl: this.deps.baseUrl,
          unsubscribeUrl: this.unsubscribeUrl(recipient),
          digest: rows.every((r) => this.deps.emails.prefs(recipient)[r.category] === 'digest'),
        });
        try {
          await this.deps.transport.send({
            ...message,
            to: user.email!,
            headers: {
              'List-Unsubscribe': `<${this.unsubscribeUrl(recipient)}>`,
              'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
            },
          });
          this.deps.emails.markSent(ids);
          sent += 1;
        } catch (err) {
          const attempts = Math.max(...rows.map((r) => r.attempts)) + 1;
          logger.warn('notification email failed', { recipient, error: (err as Error).message, attempts });
          this.deps.emails.markFailed(ids, (err as Error).message, new Date(this.now().getTime() + attempts * 5 * 60_000));
        }
      }
      this.deps.emails.prune();
    } finally {
      this.running = false;
    }
    return sent;
  }
}
