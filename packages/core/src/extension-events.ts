import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import {
  EXTENSION_API_VERSION,
  NotFoundError,
  type EventHandlerContribution,
  type ExtensionEvent,
  type ExtensionEventType,
} from '@distral/shared';
import type { AuditRecord, AuditStore } from './audit-store.js';
import { ExtensionCallError, type ExtensionCaller } from './extension-caller.js';
import type { ExtensionTokenIssuer } from './extension-mcp.js';
import type { ActiveExtension, ExtensionRegistry } from './extension-registry.js';
import { migrate, type Migration } from './migrations.js';

/**
 * Delivers Distral's events to extensions' event handlers.
 *
 * Every committed change is already written to the audit log, so events come
 * from there: one hook, nothing to forget when a new kind of write is added.
 * Each matching handler gets a row in a delivery queue in state.db, which a
 * timer works through: signed POST, then retries with growing gaps until it
 * succeeds or gives up. The queue survives restarts, and admins can see and
 * retry deliveries from the Extensions settings.
 *
 * What an extension sees is what it was granted: page metadata needs
 * events:metadata, page Markdown also needs events:content and a handler that
 * asked for it. An extension never gets events about its own writes, so a sync
 * extension can't loop on itself.
 */

/** Schema history for the extension delivery queue. Append only; see migrations.ts. */
export const EXTENSION_DELIVERY_MIGRATIONS: readonly Migration[] = [
  {
    version: 1,
    name: 'baseline (extension deliveries)',
    up: (db) =>
      db.exec(`
      CREATE TABLE IF NOT EXISTS extension_deliveries (
        id TEXT PRIMARY KEY,
        extension_id TEXT NOT NULL,
        handler TEXT NOT NULL,
        event_id TEXT NOT NULL,
        event_type TEXT NOT NULL,
        event_json TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('pending', 'delivered', 'failed', 'skipped')),
        attempts INTEGER NOT NULL DEFAULT 0,
        next_attempt_at TEXT NOT NULL,
        last_error TEXT,
        last_status INTEGER,
        created_at TEXT NOT NULL,
        delivered_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_extension_deliveries_due
        ON extension_deliveries(status, next_attempt_at);
      CREATE INDEX IF NOT EXISTS idx_extension_deliveries_ext
        ON extension_deliveries(extension_id, created_at DESC);
      `),
  },
];

/** Gaps between attempts; after the last one a delivery is marked failed. */
export const DELIVERY_RETRY_DELAYS_MS = [60_000, 5 * 60_000, 30 * 60_000, 2 * 3600_000, 6 * 3600_000] as const;
/** Delivered and given-up rows older than this are deleted. */
const KEEP_FINISHED_MS = 14 * 24 * 3600_000;

const OPERATION_EVENTS: Record<string, ExtensionEventType> = {
  create: 'page.created',
  update: 'page.updated',
  link: 'page.linked',
  supersede: 'page.linked',
  move: 'page.moved',
  delete: 'page.deleted',
  restore: 'page.restored',
  verify: 'page.verified',
};

/**
 * The event an audit record stands for, or null when it isn't one extensions
 * hear about (reads, rejected writes, uploads, raw captures).
 */
export function auditRecordToEvent(record: AuditRecord): ExtensionEvent | null {
  if (record.outcome !== 'committed') return null;
  const type = OPERATION_EVENTS[record.operation];
  if (!type) return null;
  const pagePath = record.pagePaths[0];
  const client = record.client || 'unknown';
  return {
    api_version: EXTENSION_API_VERSION,
    id: `evt_${record.id.replace(/^aud_/, '')}`,
    type,
    occurred_at: record.timestamp,
    workspace: record.workspace,
    actor: {
      subject: record.subject || record.actor,
      client,
      // The web app writes as `distral-web-ui` (older records and tests say `web`): a person.
      type: record.subject?.startsWith('extension:') ? 'agent' : client === 'web' || client === 'distral-web-ui' ? 'human' : 'agent',
    },
    data: {
      ...(record.pageIds[0] ? { page_id: record.pageIds[0] } : {}),
      ...(pagePath ? { page_path: pagePath } : {}),
      ...(record.commitSha ? { commit_sha: record.commitSha } : {}),
      ...(type === 'page.moved' && record.pagePaths[1] ? { previous_path: record.pagePaths[1] } : {}),
      summary: record.summary,
    },
  };
}

export type DeliveryStatus = 'pending' | 'delivered' | 'failed' | 'skipped';

export interface ExtensionDelivery {
  id: string;
  extension_id: string;
  handler: string;
  event_id: string;
  event_type: ExtensionEventType;
  status: DeliveryStatus;
  attempts: number;
  next_attempt_at: string;
  last_error: string | null;
  last_status: number | null;
  created_at: string;
  delivered_at: string | null;
}

interface DeliveryRow extends ExtensionDelivery {
  event_json: string;
}

/** Reads a page's title (and Markdown when asked) for an event, or null when it's gone. */
export type PageReader = (pagePath: string) => Promise<{ title: string; markdown: string } | null>;

function handlerWants(ext: ActiveExtension, handler: EventHandlerContribution, event: ExtensionEvent): boolean {
  if (!handler.events.includes(event.type)) return false;
  if (!ext.granted_permissions.includes('events:metadata')) return false;
  if (!ext.workspaces.includes('*') && !ext.workspaces.includes(event.workspace)) return false;
  // Never tell an extension about its own writes, so a sync can't feed itself.
  if (event.actor.subject === `extension:${ext.id}`) return false;
  return true;
}

export class ExtensionEventDispatcher {
  private readonly db: DatabaseSync;
  private readonly registry: ExtensionRegistry;
  private readonly caller: ExtensionCaller;
  private readonly readPage: PageReader;
  private readonly issueToken: ExtensionTokenIssuer | undefined;
  private readonly distralUrl: string;
  private readonly now: () => number;
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<void> | null = null;
  private stopped = false;

  constructor(deps: {
    db: DatabaseSync;
    registry: ExtensionRegistry;
    caller: ExtensionCaller;
    readPage: PageReader;
    distralUrl: string;
    issueToken?: ExtensionTokenIssuer;
    /** Replaces the clock (tests). */
    now?: () => number;
  }) {
    this.db = deps.db;
    this.registry = deps.registry;
    this.caller = deps.caller;
    this.readPage = deps.readPage;
    this.issueToken = deps.issueToken;
    this.distralUrl = deps.distralUrl;
    this.now = deps.now ?? Date.now;
  }

  init(): void {
    migrate(this.db, 'extension_deliveries', EXTENSION_DELIVERY_MIGRATIONS);
  }

  /** Listens to the audit log. Records arrive on a microtask after they are stored. */
  attach(audit: AuditStore): void {
    audit.onRecord((record) => {
      const event = auditRecordToEvent(record);
      if (event) this.enqueue(event);
    });
  }

  /** Queues `event` for every enabled handler that wants it. Returns how many deliveries were queued. */
  enqueue(event: ExtensionEvent): number {
    let queued = 0;
    const at = new Date(this.now()).toISOString();
    const insert = this.db.prepare(
      `INSERT INTO extension_deliveries (id, extension_id, handler, event_id, event_type, event_json, status, next_attempt_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?)`,
    );
    for (const ext of this.registry.active()) {
      if (!ext.manifest.runtime) continue;
      for (const handler of ext.manifest.contributes.event_handlers) {
        if (!handlerWants(ext, handler, event)) continue;
        insert.run(`dlv_${randomUUID()}`, ext.id, handler.name, event.id, event.type, JSON.stringify(event), at, at);
        queued += 1;
      }
    }
    if (queued > 0) this.kick();
    return queued;
  }

  /** Starts the timer that works through the queue. */
  start(intervalMs = 2_000): void {
    this.stopped = false;
    if (this.timer) return;
    this.timer = setInterval(() => this.kick(), intervalMs);
    this.timer.unref();
  }

  /** Stops sending; queued deliveries wait for the next start. */
  stop(): void {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** Runs one pass now unless one is already running. */
  kick(): void {
    if (this.running || this.stopped) return;
    this.running = this.processDue()
      .catch(() => undefined)
      .finally(() => {
        this.running = null;
      });
  }

  /** Waits for the current pass, then runs one more (tests). */
  async drain(): Promise<void> {
    await Promise.resolve(); // let audit listeners queued on a microtask enqueue first
    if (this.running) await this.running;
    await this.processDue();
  }

  /** Delivers every due row once. */
  async processDue(limit = 50): Promise<void> {
    const due = this.db
      .prepare(
        `SELECT * FROM extension_deliveries WHERE status = 'pending' AND next_attempt_at <= ?
         ORDER BY next_attempt_at LIMIT ?`,
      )
      .all(new Date(this.now()).toISOString(), limit) as unknown as DeliveryRow[];
    for (const row of due) await this.deliver(row);
    this.prune();
  }

  private async deliver(row: DeliveryRow): Promise<void> {
    const ext = this.registry.active().find((e) => e.id === row.extension_id);
    const handler = ext?.manifest.contributes.event_handlers.find((h) => h.name === row.handler);
    const secret = this.registry.signingSecret(row.extension_id);
    const event = JSON.parse(row.event_json) as ExtensionEvent;
    if (!ext || !handler || !secret || !ext.manifest.runtime || !handlerWants(ext, handler, event)) {
      this.finish(row.id, 'skipped', null, 'The extension was switched off, changed, or no longer has this permission');
      return;
    }

    // Fill in what the extension may see, as of now.
    if (event.data.page_path && event.type !== 'page.deleted') {
      const page = await this.readPage(event.data.page_path).catch(() => null);
      if (page) {
        event.data.title = page.title;
        if (handler.include_content && ext.granted_permissions.includes('events:content')) event.data.markdown = page.markdown;
      }
    }
    event.distral_url = this.distralUrl;
    const token = this.issueToken ? await this.issueToken(ext).catch(() => null) : null;
    if (token) {
      event.distral_token = token.token;
      event.distral_token_expires_at = token.expires_at;
    }

    try {
      const res = await this.caller.post({
        extensionId: ext.id,
        baseUrl: ext.manifest.runtime.base_url,
        endpoint: handler.endpoint,
        secret,
        payload: event,
        requestId: `req_${row.id.slice(4)}_${row.attempts + 1}`,
      });
      this.db
        .prepare(
          `UPDATE extension_deliveries SET status = 'delivered', attempts = attempts + 1, last_status = ?, last_error = NULL,
             delivered_at = ? WHERE id = ?`,
        )
        .run(res.status, new Date(this.now()).toISOString(), row.id);
    } catch (err) {
      const attempts = row.attempts + 1;
      const status = err instanceof ExtensionCallError ? Number(err.details?.status ?? 0) || null : null;
      const message = err instanceof Error ? err.message : String(err);
      const delay = DELIVERY_RETRY_DELAYS_MS[attempts - 1];
      if (delay === undefined) {
        this.db
          .prepare(`UPDATE extension_deliveries SET status = 'failed', attempts = ?, last_status = ?, last_error = ? WHERE id = ?`)
          .run(attempts, status, message.slice(0, 500), row.id);
      } else {
        this.db
          .prepare(
            `UPDATE extension_deliveries SET attempts = ?, last_status = ?, last_error = ?, next_attempt_at = ? WHERE id = ?`,
          )
          .run(attempts, status, message.slice(0, 500), new Date(this.now() + delay).toISOString(), row.id);
      }
    }
  }

  private finish(id: string, status: DeliveryStatus, httpStatus: number | null, error: string | null): void {
    this.db
      .prepare('UPDATE extension_deliveries SET status = ?, last_status = ?, last_error = ? WHERE id = ?')
      .run(status, httpStatus, error, id);
  }

  private prune(): void {
    const before = new Date(this.now() - KEEP_FINISHED_MS).toISOString();
    this.db.prepare(`DELETE FROM extension_deliveries WHERE status != 'pending' AND created_at < ?`).run(before);
  }

  /** Recent deliveries for one extension, newest first, with counts by status. */
  listDeliveries(extensionId: string, limit = 20): { deliveries: ExtensionDelivery[]; counts: Record<DeliveryStatus, number> } {
    const rows = this.db
      .prepare(
        `SELECT id, extension_id, handler, event_id, event_type, status, attempts, next_attempt_at, last_error, last_status,
                created_at, delivered_at
           FROM extension_deliveries WHERE extension_id = ? ORDER BY created_at DESC, id LIMIT ?`,
      )
      .all(extensionId, limit) as unknown as ExtensionDelivery[];
    const counts: Record<DeliveryStatus, number> = { pending: 0, delivered: 0, failed: 0, skipped: 0 };
    for (const r of this.db
      .prepare('SELECT status, COUNT(*) AS n FROM extension_deliveries WHERE extension_id = ? GROUP BY status')
      .all(extensionId) as Array<{ status: DeliveryStatus; n: number }>) {
      counts[r.status] = Number(r.n);
    }
    return { deliveries: rows, counts };
  }

  /** Sends a failed or skipped delivery again, now. */
  retry(deliveryId: string): ExtensionDelivery {
    const row = this.db.prepare('SELECT * FROM extension_deliveries WHERE id = ?').get(deliveryId) as unknown as
      | DeliveryRow
      | undefined;
    if (!row) throw new NotFoundError(`No delivery "${deliveryId}"`);
    this.db
      .prepare(
        `UPDATE extension_deliveries SET status = 'pending', attempts = 0, next_attempt_at = ?, last_error = NULL WHERE id = ?`,
      )
      .run(new Date(this.now()).toISOString(), deliveryId);
    this.kick();
    const { event_json: _e, ...rest } = { ...row, status: 'pending' as const, attempts: 0 };
    return rest;
  }
}
