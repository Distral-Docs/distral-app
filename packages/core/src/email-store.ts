import type { DatabaseSync } from 'node:sqlite';
import { migrate, type Migration } from './migrations.js';
import type { NotificationKind } from './notification-store.js';

/**
 * Email preferences and the queue of notifications waiting to be emailed. Sending lives in the
 * server (apps/server/src/email); this only stores.
 */

/** Schema history for notification email. Append only; see migrations.ts. */
export const EMAIL_MIGRATIONS: readonly Migration[] = [
  {
    version: 1,
    name: 'baseline (notification email)',
    up: (db) =>
      db.exec(`
      CREATE TABLE IF NOT EXISTS notification_prefs (
        recipient TEXT PRIMARY KEY,
        prefs_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS email_queue (
        notification_id TEXT PRIMARY KEY,
        recipient TEXT NOT NULL,
        category TEXT NOT NULL,
        due_at TEXT NOT NULL,
        sent_at TEXT,
        attempts INTEGER NOT NULL DEFAULT 0,
        last_error TEXT
      );

      CREATE INDEX IF NOT EXISTS idx_email_queue_due ON email_queue(sent_at, due_at);
      `),
  },
];

/** Groups of notifications that share one email setting. */
export const EMAIL_CATEGORIES = ['direct', 'reviews', 'watching'] as const;
export type EmailCategory = (typeof EMAIL_CATEGORIES)[number];
export type EmailMode = 'instant' | 'digest' | 'off';
export type EmailPrefs = Record<EmailCategory, EmailMode>;

/** Mentions and replies come at once; reviews too; pages you watch once a day. */
export const DEFAULT_EMAIL_PREFS: EmailPrefs = { direct: 'instant', reviews: 'instant', watching: 'digest' };

export function emailCategoryOf(kind: NotificationKind): EmailCategory {
  switch (kind) {
    case 'review_requested':
    case 'proposal_created':
    case 'proposal_resolved':
      return 'reviews';
    case 'page_updated':
    case 'page_comment':
      return 'watching';
    default:
      return 'direct';
  }
}

export interface QueuedEmail {
  notification_id: string;
  recipient: string;
  category: EmailCategory;
  due_at: string;
  attempts: number;
}

export class EmailStore {
  constructor(private readonly db: DatabaseSync) {}

  init(): void {
    migrate(this.db, 'notification_email', EMAIL_MIGRATIONS);
  }

  prefs(recipient: string): EmailPrefs {
    const row = this.db.prepare('SELECT prefs_json FROM notification_prefs WHERE recipient = ?').get(recipient) as
      | { prefs_json: string }
      | undefined;
    if (!row) return { ...DEFAULT_EMAIL_PREFS };
    const saved = JSON.parse(String(row.prefs_json)) as Partial<EmailPrefs>;
    const out = { ...DEFAULT_EMAIL_PREFS };
    for (const c of EMAIL_CATEGORIES) {
      const v = saved[c];
      if (v === 'instant' || v === 'digest' || v === 'off') out[c] = v;
    }
    return out;
  }

  setPrefs(recipient: string, prefs: Partial<EmailPrefs>): EmailPrefs {
    const next = { ...this.prefs(recipient), ...prefs };
    this.db
      .prepare(
        `INSERT INTO notification_prefs (recipient, prefs_json, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(recipient) DO UPDATE SET prefs_json = excluded.prefs_json, updated_at = excluded.updated_at`,
      )
      .run(recipient, JSON.stringify(next), new Date().toISOString());
    // Anything already waiting in a category now turned off won't be sent.
    for (const c of EMAIL_CATEGORIES) {
      if (next[c] === 'off') {
        this.db
          .prepare(`UPDATE email_queue SET sent_at = ?, last_error = 'turned off' WHERE recipient = ? AND category = ? AND sent_at IS NULL`)
          .run(new Date().toISOString(), recipient, c);
      }
    }
    return next;
  }

  enqueue(notificationId: string, recipient: string, category: EmailCategory, dueAt: Date): void {
    this.db
      .prepare(
        `INSERT OR IGNORE INTO email_queue (notification_id, recipient, category, due_at) VALUES (?, ?, ?, ?)`,
      )
      .run(notificationId, recipient, category, dueAt.toISOString());
  }

  /** Makes queued, unsent notifications due now (for a test email). */
  bringForward(ids: string[], now: Date): void {
    const stmt = this.db.prepare('UPDATE email_queue SET due_at = ? WHERE notification_id = ? AND sent_at IS NULL');
    for (const id of ids) stmt.run(now.toISOString(), id);
  }

  /** Unsent emails due by `now`, oldest first. */
  due(now: Date, limit = 500): QueuedEmail[] {
    return (
      this.db
        .prepare('SELECT * FROM email_queue WHERE sent_at IS NULL AND due_at <= ? ORDER BY due_at LIMIT ?')
        .all(now.toISOString(), limit) as Record<string, unknown>[]
    ).map((r) => ({
      notification_id: String(r.notification_id),
      recipient: String(r.recipient),
      category: String(r.category) as EmailCategory,
      due_at: String(r.due_at),
      attempts: Number(r.attempts),
    }));
  }

  markSent(ids: string[], note: string | null = null): void {
    const stmt = this.db.prepare('UPDATE email_queue SET sent_at = ?, last_error = ? WHERE notification_id = ?');
    const now = new Date().toISOString();
    for (const id of ids) stmt.run(now, note, id);
  }

  /** Records a failed attempt and tries again later; gives up after `maxAttempts`. */
  markFailed(ids: string[], error: string, retryAt: Date, maxAttempts = 5): void {
    const now = new Date().toISOString();
    for (const id of ids) {
      this.db
        .prepare(
          `UPDATE email_queue SET attempts = attempts + 1, last_error = ?, due_at = ?,
             sent_at = CASE WHEN attempts + 1 >= ? THEN ? ELSE NULL END
           WHERE notification_id = ?`,
        )
        .run(error.slice(0, 500), retryAt.toISOString(), maxAttempts, now, id);
    }
  }

  /** Removes sent rows older than `days`. */
  prune(days = 30): void {
    const cutoff = new Date(Date.now() - days * 86_400_000).toISOString();
    this.db.prepare('DELETE FROM email_queue WHERE sent_at IS NOT NULL AND sent_at < ?').run(cutoff);
  }
}
