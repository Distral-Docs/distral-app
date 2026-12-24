import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { migrate, type Migration } from './migrations.js';

/**
 * Outgoing webhooks (and Slack channels) that admins set up, and the queue of deliveries to them.
 * Sending lives in the server (apps/server/src/webhooks); this only stores. URLs and signing
 * secrets arrive here already encrypted.
 */

/** Schema history for outgoing webhooks. Append only; see migrations.ts. */
export const WEBHOOK_MIGRATIONS: readonly Migration[] = [
  {
    version: 1,
    name: 'baseline (outgoing webhooks)',
    up: (db) =>
      db.exec(`
      CREATE TABLE IF NOT EXISTS webhooks (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        kind TEXT NOT NULL,
        url_enc TEXT NOT NULL,
        url_hint TEXT NOT NULL,
        secret_enc TEXT,
        events_json TEXT NOT NULL,
        workspaces_json TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        created_by TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        last_status TEXT,
        last_error TEXT,
        last_delivery_at TEXT,
        failures_in_a_row INTEGER NOT NULL DEFAULT 0
      );

      CREATE TABLE IF NOT EXISTS webhook_deliveries (
        id TEXT PRIMARY KEY,
        webhook_id TEXT NOT NULL,
        event_id TEXT NOT NULL,
        event_type TEXT NOT NULL,
        payload TEXT NOT NULL,
        status TEXT NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0,
        next_attempt_at TEXT NOT NULL,
        response_status INTEGER,
        error TEXT,
        created_at TEXT NOT NULL,
        finished_at TEXT,
        UNIQUE (webhook_id, event_id)
      );

      CREATE INDEX IF NOT EXISTS idx_webhook_deliveries_due ON webhook_deliveries(status, next_attempt_at);
      CREATE INDEX IF NOT EXISTS idx_webhook_deliveries_hook ON webhook_deliveries(webhook_id, created_at);
      `),
  },
];

export type WebhookKind = 'webhook' | 'slack';
export type WebhookDeliveryStatus = 'pending' | 'sent' | 'failed';

export interface Webhook {
  id: string;
  name: string;
  kind: WebhookKind;
  url_enc: string;
  /** The host and the end of the path, for showing which URL this is without revealing it. */
  url_hint: string;
  secret_enc: string | null;
  events: string[];
  /** Workspaces whose events go out, or ['*'] for every workspace. */
  workspaces: string[];
  enabled: boolean;
  created_by: string;
  created_at: string;
  updated_at: string;
  last_status: WebhookDeliveryStatus | null;
  last_error: string | null;
  last_delivery_at: string | null;
  failures_in_a_row: number;
}

export interface WebhookDelivery {
  id: string;
  webhook_id: string;
  event_id: string;
  event_type: string;
  payload: string;
  status: WebhookDeliveryStatus;
  attempts: number;
  next_attempt_at: string;
  response_status: number | null;
  error: string | null;
  created_at: string;
  finished_at: string | null;
}

export interface CreateWebhookInput {
  name: string;
  kind: WebhookKind;
  url_enc: string;
  url_hint: string;
  secret_enc: string | null;
  events: string[];
  workspaces: string[];
  created_by: string;
}

/** After this many failed deliveries in a row a webhook is switched off, so it stops piling up. */
export const WEBHOOK_DISABLE_AFTER_FAILURES = 50;

function toWebhook(r: Record<string, unknown>): Webhook {
  return {
    id: String(r.id),
    name: String(r.name),
    kind: String(r.kind) as WebhookKind,
    url_enc: String(r.url_enc),
    url_hint: String(r.url_hint),
    secret_enc: r.secret_enc == null ? null : String(r.secret_enc),
    events: JSON.parse(String(r.events_json)) as string[],
    workspaces: JSON.parse(String(r.workspaces_json)) as string[],
    enabled: Number(r.enabled) === 1,
    created_by: String(r.created_by),
    created_at: String(r.created_at),
    updated_at: String(r.updated_at),
    last_status: r.last_status == null ? null : (String(r.last_status) as WebhookDeliveryStatus),
    last_error: r.last_error == null ? null : String(r.last_error),
    last_delivery_at: r.last_delivery_at == null ? null : String(r.last_delivery_at),
    failures_in_a_row: Number(r.failures_in_a_row ?? 0),
  };
}

function toDelivery(r: Record<string, unknown>): WebhookDelivery {
  return {
    id: String(r.id),
    webhook_id: String(r.webhook_id),
    event_id: String(r.event_id),
    event_type: String(r.event_type),
    payload: String(r.payload),
    status: String(r.status) as WebhookDeliveryStatus,
    attempts: Number(r.attempts),
    next_attempt_at: String(r.next_attempt_at),
    response_status: r.response_status == null ? null : Number(r.response_status),
    error: r.error == null ? null : String(r.error),
    created_at: String(r.created_at),
    finished_at: r.finished_at == null ? null : String(r.finished_at),
  };
}

export class WebhookStore {
  constructor(private readonly db: DatabaseSync) {}

  init(): void {
    migrate(this.db, 'webhooks', WEBHOOK_MIGRATIONS);
  }

  list(): Webhook[] {
    return (this.db.prepare('SELECT * FROM webhooks ORDER BY created_at').all() as Record<string, unknown>[]).map(toWebhook);
  }

  get(id: string): Webhook | null {
    const row = this.db.prepare('SELECT * FROM webhooks WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    return row ? toWebhook(row) : null;
  }

  create(input: CreateWebhookInput): Webhook {
    const id = `whk_${randomUUID()}`;
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO webhooks (id, name, kind, url_enc, url_hint, secret_enc, events_json, workspaces_json, enabled, created_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`,
      )
      .run(
        id,
        input.name,
        input.kind,
        input.url_enc,
        input.url_hint,
        input.secret_enc,
        JSON.stringify(input.events),
        JSON.stringify(input.workspaces),
        input.created_by,
        now,
        now,
      );
    return this.get(id)!;
  }

  update(
    id: string,
    patch: Partial<Pick<Webhook, 'name' | 'events' | 'workspaces' | 'enabled' | 'url_enc' | 'url_hint' | 'secret_enc'>>,
  ): Webhook | null {
    const current = this.get(id);
    if (!current) return null;
    const next = { ...current, ...patch };
    this.db
      .prepare(
        `UPDATE webhooks SET name = ?, events_json = ?, workspaces_json = ?, enabled = ?, url_enc = ?, url_hint = ?, secret_enc = ?,
           updated_at = ?, failures_in_a_row = CASE WHEN ? = 1 AND enabled = 0 THEN 0 ELSE failures_in_a_row END
         WHERE id = ?`,
      )
      .run(
        next.name,
        JSON.stringify(next.events),
        JSON.stringify(next.workspaces),
        next.enabled ? 1 : 0,
        next.url_enc,
        next.url_hint,
        next.secret_enc,
        new Date().toISOString(),
        next.enabled ? 1 : 0,
        id,
      );
    if (!next.enabled) {
      this.db
        .prepare(`UPDATE webhook_deliveries SET status = 'failed', error = 'webhook switched off', finished_at = ? WHERE webhook_id = ? AND status = 'pending'`)
        .run(new Date().toISOString(), id);
    }
    return this.get(id);
  }

  remove(id: string): boolean {
    this.db.prepare('DELETE FROM webhook_deliveries WHERE webhook_id = ?').run(id);
    return Number(this.db.prepare('DELETE FROM webhooks WHERE id = ?').run(id).changes) > 0;
  }

  /** Queues an event for a webhook. The same event is queued once per webhook. */
  enqueue(webhookId: string, event: { id: string; type: string }, payload: string, now = new Date()): boolean {
    const result = this.db
      .prepare(
        `INSERT OR IGNORE INTO webhook_deliveries (id, webhook_id, event_id, event_type, payload, status, next_attempt_at, created_at)
         VALUES (?, ?, ?, ?, ?, 'pending', ?, ?)`,
      )
      .run(`whd_${randomUUID()}`, webhookId, event.id, event.type, payload, now.toISOString(), now.toISOString());
    return Number(result.changes) > 0;
  }

  /** Pending deliveries due by `now`, oldest first. */
  due(now: Date, limit = 100): WebhookDelivery[] {
    return (
      this.db
        .prepare(`SELECT * FROM webhook_deliveries WHERE status = 'pending' AND next_attempt_at <= ? ORDER BY next_attempt_at LIMIT ?`)
        .all(now.toISOString(), limit) as Record<string, unknown>[]
    ).map(toDelivery);
  }

  deliveries(webhookId: string, limit = 50): WebhookDelivery[] {
    return (
      this.db
        .prepare('SELECT * FROM webhook_deliveries WHERE webhook_id = ? ORDER BY created_at DESC LIMIT ?')
        .all(webhookId, limit) as Record<string, unknown>[]
    ).map(toDelivery);
  }

  getDelivery(id: string): WebhookDelivery | null {
    const row = this.db.prepare('SELECT * FROM webhook_deliveries WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    return row ? toDelivery(row) : null;
  }

  markSent(delivery: WebhookDelivery, responseStatus: number): void {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE webhook_deliveries SET status = 'sent', attempts = attempts + 1, response_status = ?, error = NULL, finished_at = ? WHERE id = ?`,
      )
      .run(responseStatus, now, delivery.id);
    this.db
      .prepare(`UPDATE webhooks SET last_status = 'sent', last_error = NULL, last_delivery_at = ?, failures_in_a_row = 0 WHERE id = ?`)
      .run(now, delivery.webhook_id);
  }

  /**
   * Records a failed attempt. Tries again at `retryAt` unless this was the last try. Returns true
   * when the webhook was switched off for failing too often.
   */
  markFailed(delivery: WebhookDelivery, error: string, responseStatus: number | null, retryAt: Date | null): boolean {
    const now = new Date().toISOString();
    const final = retryAt === null;
    this.db
      .prepare(
        `UPDATE webhook_deliveries SET status = ?, attempts = attempts + 1, response_status = ?, error = ?, next_attempt_at = ?, finished_at = ?
         WHERE id = ?`,
      )
      .run(final ? 'failed' : 'pending', responseStatus, error.slice(0, 500), (retryAt ?? new Date()).toISOString(), final ? now : null, delivery.id);
    this.db
      .prepare(
        `UPDATE webhooks SET last_status = 'failed', last_error = ?, last_delivery_at = ?, failures_in_a_row = failures_in_a_row + 1 WHERE id = ?`,
      )
      .run(error.slice(0, 500), now, delivery.webhook_id);
    const hook = this.get(delivery.webhook_id);
    if (hook && hook.enabled && hook.failures_in_a_row >= WEBHOOK_DISABLE_AFTER_FAILURES) {
      this.update(hook.id, { enabled: false });
      return true;
    }
    return false;
  }

  /** Sends a delivery again now: a finished one is queued again, a waiting retry is brought forward. */
  redeliver(id: string): WebhookDelivery | null {
    const d = this.getDelivery(id);
    if (!d) return null;
    this.db
      .prepare(`UPDATE webhook_deliveries SET status = 'pending', next_attempt_at = ?, finished_at = NULL WHERE id = ?`)
      .run(new Date().toISOString(), id);
    return this.getDelivery(id);
  }

  /** Keeps the newest 200 finished deliveries per webhook and drops finished ones older than 30 days. */
  prune(days = 30, keep = 200): void {
    const cutoff = new Date(Date.now() - days * 86_400_000).toISOString();
    this.db.prepare(`DELETE FROM webhook_deliveries WHERE status != 'pending' AND created_at < ?`).run(cutoff);
    this.db
      .prepare(
        `DELETE FROM webhook_deliveries WHERE status != 'pending' AND id IN (
           SELECT id FROM (
             SELECT id, ROW_NUMBER() OVER (PARTITION BY webhook_id ORDER BY created_at DESC) AS n FROM webhook_deliveries WHERE status != 'pending'
           ) WHERE n > ?
         )`,
      )
      .run(keep);
  }
}
