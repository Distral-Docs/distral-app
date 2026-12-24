import type { DatabaseSync } from 'node:sqlite';
import { migrate, type Migration } from './migrations.js';

/**
 * Who follows which page. A watcher is a notification recipient key (see notification-store).
 *
 * People start watching a page on their own (the Watch button) or automatically when they
 * create, edit or comment on it. Choosing Unwatch leaves a muted row behind, so later edits and
 * comments don't quietly start watching it again.
 */

/** Schema history for page_watches. Append only; see migrations.ts. */
export const WATCH_MIGRATIONS: readonly Migration[] = [
  {
    version: 1,
    name: 'baseline (page watches)',
    up: (db) =>
      db.exec(`
      CREATE TABLE IF NOT EXISTS page_watches (
        recipient TEXT NOT NULL,
        page_path TEXT NOT NULL,
        workspace TEXT NOT NULL,
        reason TEXT NOT NULL,
        muted INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        PRIMARY KEY (recipient, page_path)
      );

      CREATE INDEX IF NOT EXISTS idx_page_watches_page ON page_watches(page_path);
      `),
  },
];

export type WatchReason = 'manual' | 'created' | 'edited' | 'commented';

export interface PageWatch {
  recipient: string;
  page_path: string;
  workspace: string;
  reason: WatchReason;
  muted: boolean;
  created_at: string;
}

function rowToWatch(row: Record<string, unknown>): PageWatch {
  return {
    recipient: String(row.recipient),
    page_path: String(row.page_path),
    workspace: String(row.workspace),
    reason: String(row.reason) as WatchReason,
    muted: Number(row.muted) === 1,
    created_at: String(row.created_at),
  };
}

export class WatchStore {
  constructor(private readonly db: DatabaseSync) {}

  init(): void {
    migrate(this.db, 'page_watches', WATCH_MIGRATIONS);
  }

  get(recipient: string, pagePath: string): PageWatch | null {
    const row = this.db
      .prepare('SELECT * FROM page_watches WHERE recipient = ? AND page_path = ?')
      .get(recipient, pagePath) as Record<string, unknown> | undefined;
    return row ? rowToWatch(row) : null;
  }

  isWatching(recipient: string, pagePath: string): boolean {
    const w = this.get(recipient, pagePath);
    return Boolean(w && !w.muted);
  }

  /** Starts watching on request. Clears an earlier Unwatch. */
  watch(recipient: string, pagePath: string, workspace: string): PageWatch {
    this.db
      .prepare(
        `INSERT INTO page_watches (recipient, page_path, workspace, reason, muted, created_at)
         VALUES (?, ?, ?, 'manual', 0, ?)
         ON CONFLICT(recipient, page_path) DO UPDATE SET muted = 0, reason = 'manual', workspace = excluded.workspace`,
      )
      .run(recipient, pagePath, workspace, new Date().toISOString());
    return this.get(recipient, pagePath)!;
  }

  /** Starts watching because of something the recipient did, unless they chose Unwatch before. */
  autoWatch(recipient: string, pagePath: string, workspace: string, reason: Exclude<WatchReason, 'manual'>): void {
    this.db
      .prepare(
        `INSERT INTO page_watches (recipient, page_path, workspace, reason, muted, created_at)
         VALUES (?, ?, ?, ?, 0, ?)
         ON CONFLICT(recipient, page_path) DO NOTHING`,
      )
      .run(recipient, pagePath, workspace, reason, new Date().toISOString());
  }

  /** Stops watching and remembers it, so automatic watching won't start again. */
  unwatch(recipient: string, pagePath: string, workspace: string): void {
    this.db
      .prepare(
        `INSERT INTO page_watches (recipient, page_path, workspace, reason, muted, created_at)
         VALUES (?, ?, ?, 'manual', 1, ?)
         ON CONFLICT(recipient, page_path) DO UPDATE SET muted = 1`,
      )
      .run(recipient, pagePath, workspace, new Date().toISOString());
  }

  /** Everyone watching a page (not muted). */
  watchers(pagePath: string): string[] {
    return (
      this.db
        .prepare('SELECT recipient FROM page_watches WHERE page_path = ? AND muted = 0')
        .all(pagePath) as Array<{ recipient: string }>
    ).map((r) => String(r.recipient));
  }

  /** The pages a recipient watches, newest first. */
  watchedBy(recipient: string, limit = 500): PageWatch[] {
    return (
      this.db
        .prepare('SELECT * FROM page_watches WHERE recipient = ? AND muted = 0 ORDER BY created_at DESC LIMIT ?')
        .all(recipient, limit) as Record<string, unknown>[]
    ).map(rowToWatch);
  }

  followMovedPage(from: string, to: string, workspace: string): void {
    // A watch already on the target path wins; the rest move.
    this.db
      .prepare(
        `UPDATE OR IGNORE page_watches SET page_path = ?, workspace = ? WHERE page_path = ?`,
      )
      .run(to, workspace, from);
    this.db.prepare('DELETE FROM page_watches WHERE page_path = ?').run(from);
  }
}
