import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { ValidationError } from '@distral/shared';
import { migrate, type Migration } from './migrations.js';

/**
 * In-app notifications: what someone should know about, waiting until they read it.
 *
 * A recipient is a key, not an account row, so that agents can have an inbox too:
 * - `user:<subject>`   a person, by the subject they sign in with;
 * - `client:<id>`      an agent, by its OAuth client id or `pat:<label>` access-token client.
 *
 * This store only keeps and serves notifications. Who gets one, and whether they may see the
 * page it points at, is decided by the caller (see apps/server/src/collaboration.ts) before it
 * calls `add`; reading also re-checks the workspace, since access can change later.
 */

/** Schema history for notifications. Append only; see migrations.ts. */
export const NOTIFICATION_MIGRATIONS: readonly Migration[] = [
  {
    version: 1,
    name: 'baseline (notifications)',
    up: (db) =>
      db.exec(`
      CREATE TABLE IF NOT EXISTS notifications (
        id TEXT PRIMARY KEY,
        recipient TEXT NOT NULL,
        kind TEXT NOT NULL,
        actor TEXT NOT NULL,
        actor_type TEXT NOT NULL DEFAULT 'human',
        actor_client TEXT,
        workspace TEXT NOT NULL,
        page_path TEXT,
        comment_id TEXT,
        thread_id TEXT,
        proposal_id TEXT,
        excerpt TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        read_at TEXT
      );

      CREATE INDEX IF NOT EXISTS idx_notifications_recipient
        ON notifications(recipient, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_notifications_unread
        ON notifications(recipient, read_at);
      `),
  },
];

export const NOTIFICATION_KINDS = [
  /** Someone @mentioned the recipient in a comment. */
  'mention',
  /** Someone replied in a thread the recipient started or wrote in. */
  'reply',
  /** A thread the recipient started was resolved or merged into the page. */
  'thread_resolved',
  /** Someone started a comment thread on a page the recipient watches. */
  'page_comment',
  /** Someone changed, moved, deleted or restored a page the recipient watches. */
  'page_updated',
  /** Someone asked the recipient to review a proposed change. */
  'review_requested',
  /** A change was proposed to a page the recipient watches (or, with no watchers, administers). */
  'proposal_created',
  /** A proposed change the recipient made or was asked to review was approved or rejected. */
  'proposal_resolved',
  /** Someone started a discussion on a proposed change the recipient made or reviews. */
  'proposal_comment',
] as const;
export type NotificationKind = (typeof NOTIFICATION_KINDS)[number];

/** Longest excerpt kept with a notification, in characters. */
export const NOTIFICATION_EXCERPT_MAX = 280;
/** Notifications older than this are deleted when new ones are added. */
export const NOTIFICATION_RETENTION_DAYS = 90;

export interface Notification {
  id: string;
  recipient: string;
  kind: NotificationKind;
  actor: string;
  actor_type: 'human' | 'agent';
  actor_client: string | null;
  workspace: string;
  page_path: string | null;
  comment_id: string | null;
  thread_id: string | null;
  proposal_id: string | null;
  excerpt: string;
  created_at: string;
  read_at: string | null;
}

export interface NewNotification {
  kind: NotificationKind;
  actor: string;
  actor_type?: 'human' | 'agent';
  actor_client?: string | null;
  workspace: string;
  page_path?: string | null;
  comment_id?: string | null;
  thread_id?: string | null;
  proposal_id?: string | null;
  excerpt?: string;
}

export function userRecipient(subject: string): string {
  return `user:${subject}`;
}

export function clientRecipient(clientId: string): string {
  return `client:${clientId}`;
}

/** Shortens text for a notification: one line, at most NOTIFICATION_EXCERPT_MAX characters. */
export function notificationExcerpt(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > NOTIFICATION_EXCERPT_MAX ? `${flat.slice(0, NOTIFICATION_EXCERPT_MAX - 1)}…` : flat;
}

function rowToNotification(row: Record<string, unknown>): Notification {
  const str = (v: unknown) => (v === null || v === undefined ? null : String(v));
  return {
    id: String(row.id),
    recipient: String(row.recipient),
    kind: String(row.kind) as NotificationKind,
    actor: String(row.actor),
    actor_type: row.actor_type === 'agent' ? 'agent' : 'human',
    actor_client: str(row.actor_client),
    workspace: String(row.workspace),
    page_path: str(row.page_path),
    comment_id: str(row.comment_id),
    thread_id: str(row.thread_id),
    proposal_id: str(row.proposal_id),
    excerpt: String(row.excerpt ?? ''),
    created_at: String(row.created_at),
    read_at: str(row.read_at),
  };
}

export class NotificationStore {
  private readonly listeners: Array<(recipient: string, n: Notification) => void> = [];

  constructor(private readonly db: DatabaseSync) {}

  init(): void {
    migrate(this.db, 'notifications', NOTIFICATION_MIGRATIONS);
  }

  /** Called once per notification written, after it is stored (email and webhooks hook in here). */
  onAdded(listener: (recipient: string, n: Notification) => void): void {
    this.listeners.push(listener);
  }

  /**
   * Writes one notification per recipient (duplicates removed) and returns them. Callers have
   * already dropped the actor and anyone who can't read the workspace.
   */
  add(recipients: Iterable<string>, input: NewNotification): Notification[] {
    const unique = [...new Set(recipients)].filter(Boolean);
    if (unique.length === 0) return [];
    const now = new Date();
    const created: Notification[] = [];
    const insert = this.db.prepare(
      `INSERT INTO notifications (id, recipient, kind, actor, actor_type, actor_client, workspace,
         page_path, comment_id, thread_id, proposal_id, excerpt, created_at, read_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
    );
    this.db.exec('BEGIN IMMEDIATE');
    try {
      for (const recipient of unique) {
        const n: Notification = {
          id: `ntf_${randomUUID().replace(/-/g, '').slice(0, 16)}`,
          recipient,
          kind: input.kind,
          actor: input.actor,
          actor_type: input.actor_type ?? 'human',
          actor_client: input.actor_client ?? null,
          workspace: input.workspace,
          page_path: input.page_path ?? null,
          comment_id: input.comment_id ?? null,
          thread_id: input.thread_id ?? null,
          proposal_id: input.proposal_id ?? null,
          excerpt: notificationExcerpt(input.excerpt ?? ''),
          created_at: now.toISOString(),
          read_at: null,
        };
        insert.run(
          n.id,
          n.recipient,
          n.kind,
          n.actor,
          n.actor_type,
          n.actor_client,
          n.workspace,
          n.page_path,
          n.comment_id,
          n.thread_id,
          n.proposal_id,
          n.excerpt,
          n.created_at,
        );
        created.push(n);
      }
      const cutoff = new Date(now.getTime() - NOTIFICATION_RETENTION_DAYS * 86_400_000).toISOString();
      this.db.prepare('DELETE FROM notifications WHERE created_at < ?').run(cutoff);
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
    for (const n of created) {
      for (const listener of this.listeners) {
        try {
          listener(n.recipient, n);
        } catch {
          // A failing listener (email, webhook) never undoes or blocks the notification.
        }
      }
    }
    return created;
  }

  /**
   * A recipient's notifications, newest first. `canRead` filters out pages the reader can
   * no longer open, so a notification never outlives the access it was sent under.
   */
  list(
    recipients: string[],
    options: { unreadOnly?: boolean; limit?: number; before?: string; canRead: (workspace: string, pagePath: string | null) => boolean },
  ): Notification[] {
    if (recipients.length === 0) return [];
    const limit = Math.min(Math.max(options.limit ?? 30, 1), 100);
    const marks = recipients.map(() => '?').join(', ');
    const clauses = [`recipient IN (${marks})`];
    const params: string[] = [...recipients];
    if (options.unreadOnly) clauses.push('read_at IS NULL');
    if (options.before) {
      clauses.push('created_at < ?');
      params.push(options.before);
    }
    const rows = this.db
      .prepare(`SELECT * FROM notifications WHERE ${clauses.join(' AND ')} ORDER BY created_at DESC, rowid DESC LIMIT ?`)
      .all(...params, limit * 2) as Record<string, unknown>[];
    return rows
      .map(rowToNotification)
      .filter((n) => options.canRead(n.workspace, n.page_path))
      .slice(0, limit);
  }

  unreadCount(recipients: string[], canRead: (workspace: string, pagePath: string | null) => boolean): number {
    if (recipients.length === 0) return 0;
    const marks = recipients.map(() => '?').join(', ');
    const rows = this.db
      .prepare(
        `SELECT workspace, page_path, COUNT(*) AS n FROM notifications WHERE recipient IN (${marks}) AND read_at IS NULL GROUP BY workspace, page_path`,
      )
      .all(...recipients) as Array<{ workspace: string; page_path: string | null; n: number }>;
    return rows.filter((r) => canRead(String(r.workspace), r.page_path)).reduce((sum, r) => sum + Number(r.n), 0);
  }

  /** Marks the given notifications (or all, when `ids` is 'all') read. Only the recipient's own. */
  markRead(recipients: string[], ids: string[] | 'all'): number {
    if (recipients.length === 0) return 0;
    if (ids !== 'all' && ids.length === 0) return 0;
    if (ids !== 'all' && ids.length > 500) throw new ValidationError('Mark at most 500 notifications at once.');
    const marks = recipients.map(() => '?').join(', ');
    const now = new Date().toISOString();
    if (ids === 'all') {
      return Number(
        this.db
          .prepare(`UPDATE notifications SET read_at = ? WHERE recipient IN (${marks}) AND read_at IS NULL`)
          .run(now, ...recipients).changes,
      );
    }
    const idMarks = ids.map(() => '?').join(', ');
    return Number(
      this.db
        .prepare(
          `UPDATE notifications SET read_at = ? WHERE recipient IN (${marks}) AND id IN (${idMarks}) AND read_at IS NULL`,
        )
        .run(now, ...recipients, ...ids).changes,
    );
  }

  /**
   * Like `add` for one recipient, but folds repeats: when the recipient already has an unread
   * notification of this kind about this page from this actor, it is refreshed (moved to the
   * top with the new excerpt) instead of adding another. Keeps a burst of saves to one line.
   */
  addOrRefresh(recipient: string, input: NewNotification): Notification | null {
    const existing = this.db
      .prepare(
        `SELECT id FROM notifications WHERE recipient = ? AND kind = ? AND page_path IS ? AND actor = ? AND read_at IS NULL
         ORDER BY created_at DESC LIMIT 1`,
      )
      .get(recipient, input.kind, input.page_path ?? null, input.actor) as { id: string } | undefined;
    if (!existing) return this.add([recipient], input)[0] ?? null;
    this.db
      .prepare('UPDATE notifications SET created_at = ?, excerpt = ?, workspace = ? WHERE id = ?')
      .run(new Date().toISOString(), notificationExcerpt(input.excerpt ?? ''), input.workspace, existing.id);
    return null;
  }

  /** Notifications by id, in no particular order; missing ids are skipped. */
  getMany(ids: string[]): Notification[] {
    if (ids.length === 0) return [];
    const out: Notification[] = [];
    for (let i = 0; i < ids.length; i += 200) {
      const chunk = ids.slice(i, i + 200);
      const rows = this.db
        .prepare(`SELECT * FROM notifications WHERE id IN (${chunk.map(() => '?').join(', ')})`)
        .all(...chunk) as Record<string, unknown>[];
      out.push(...rows.map(rowToNotification));
    }
    return out;
  }

  /** Removes notifications that point at a deleted comment or thread. */
  forgetComment(commentId: string): void {
    this.db.prepare('DELETE FROM notifications WHERE comment_id = ? OR thread_id = ?').run(commentId, commentId);
  }

  /** Keeps notifications pointing at a page after it moves. */
  followMovedPage(from: string, to: string, workspace: string): void {
    this.db.prepare('UPDATE notifications SET page_path = ?, workspace = ? WHERE page_path = ?').run(to, workspace, from);
  }
}
