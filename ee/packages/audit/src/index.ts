// Copyright (c) Distral. Commercial license — see ee/LICENSE.
import { createHmac } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { Hono, type Context } from 'hono';
import { FeatureNotLicensedError, requireFeature, type AuthPrincipal, type FeatureSet } from '@distral/shared';
import type { AuditRecord, AuditStore } from '@distral/core';

function escapeCef(val: string): string {
  return val.replace(/\\/g, '\\\\').replace(/=/g, '\\=').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}

export function formatAuditAsNdjson(records: AuditRecord[]): string {
  return records.map((r) => JSON.stringify(r)).join('\n') + (records.length ? '\n' : '');
}

export function formatAuditAsCef(records: AuditRecord[]): string {
  return (
    records
      .map((r) => {
        const severity = r.outcome === 'rejected' ? 7 : r.outcome === 'conflict' ? 5 : 3;
        const ext = [
          `rt=${escapeCef(r.timestamp)}`,
          `suser=${escapeCef(r.subject)}`,
          `act=${escapeCef(r.operation)}`,
          `outcome=${escapeCef(r.outcome)}`,
          `cs1=${escapeCef(r.workspace)}`,
          `cs1Label=workspace`,
          ...(r.policyId ? [`cs2=${escapeCef(r.policyId)}`, `cs2Label=policyId`] : []),
          ...(r.commitSha ? [`cs3=${escapeCef(r.commitSha)}`, `cs3Label=commitSha`] : []),
          `msg=${escapeCef(r.summary)}`,
        ].join(' ');
        return `CEF:0|Distral|DistralDocs|0.31.0|${escapeCef(r.operation)}|${escapeCef(r.summary)}|${severity}|${ext}`;
      })
      .join('\n') + (records.length ? '\n' : '')
  );
}

/**
 * Audit log export (NDJSON / CEF) and cursor-tracked SIEM webhook shipper with HMAC signature.
 * Gated behind `audit_log_export` (402 FEATURE_NOT_LICENSED under Community).
 */
export class EnterpriseAuditExporter {
  constructor(
    private readonly db: DatabaseSync,
    private readonly auditStore: AuditStore,
    private readonly features: FeatureSet,
  ) {}

  init(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS ee_audit_ship_cursors (
        sink_id TEXT PRIMARY KEY,
        last_seq INTEGER NOT NULL,
        updated_at TEXT NOT NULL
      );
    `);
  }

  exportRecords(options: { format?: 'ndjson' | 'cef'; workspace?: string; limit?: number } = {}) {
    requireFeature(this.features, 'audit_log_export');
    const records = this.auditStore.query({
      workspace: options.workspace,
      limit: options.limit ?? 100,
    });
    const chain = this.auditStore.verifyChain();
    const format = options.format ?? 'ndjson';
    const body = format === 'cef' ? formatAuditAsCef(records) : formatAuditAsNdjson(records);
    return {
      format,
      count: records.length,
      chain_valid: chain.valid,
      head_hash: chain.head_hash,
      body,
    };
  }

  async shipBatch(params: {
    sinkId: string;
    webhookUrl: string;
    signingSecret: string;
    fetch?: typeof fetch;
  }): Promise<{ sent: number; last_seq: number }> {
    requireFeature(this.features, 'audit_log_export');
    const row = this.db
      .prepare('SELECT last_seq FROM ee_audit_ship_cursors WHERE sink_id = ?')
      .get(params.sinkId) as { last_seq: number } | undefined;
    const afterSeq = row?.last_seq ?? 0;

    const rawRows = this.db
      .prepare('SELECT * FROM audit_log WHERE seq > ? ORDER BY seq ASC LIMIT 100')
      .all(afterSeq) as Array<Record<string, unknown>>;
    if (rawRows.length === 0) return { sent: 0, last_seq: afterSeq };

    const lastSeq = Number(rawRows[rawRows.length - 1]!.seq);
    const payload = JSON.stringify({
      sink_id: params.sinkId,
      count: rawRows.length,
      records: rawRows,
    });
    const sig = createHmac('sha256', params.signingSecret).update(payload, 'utf8').digest('hex');
    const fetchImpl = params.fetch ?? fetch;
    const res = await fetchImpl(params.webhookUrl, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-distral-audit-signature': `sha256=${sig}`,
      },
      body: payload,
    });
    if (!res.ok) throw new Error(`SIEM sink rejected audit batch (${res.status})`);

    this.db
      .prepare(
        `INSERT INTO ee_audit_ship_cursors (sink_id, last_seq, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(sink_id) DO UPDATE SET last_seq = excluded.last_seq, updated_at = excluded.updated_at`,
      )
      .run(params.sinkId, lastSeq, new Date().toISOString());

    return { sent: rawRows.length, last_seq: lastSeq };
  }
}

export function registerAuditExportRoutes(
  api: Hono,
  exporter: EnterpriseAuditExporter,
  getPrincipal: (c: Context) => AuthPrincipal,
): void {
  api.get('/admin/audit/export', (c) => {
    try {
      const p = getPrincipal(c);
      if (!p.scopes.includes('admin')) return c.json({ code: 'INSUFFICIENT_SCOPE', message: 'Admin required' }, 403);
      const format = c.req.query('format') === 'cef' ? 'cef' : 'ndjson';
      const workspace = c.req.query('workspace') || undefined;
      const limit = Number.parseInt(c.req.query('limit') ?? '100', 10) || 100;
      const out = exporter.exportRecords({ format, workspace, limit });
      return new Response(out.body, {
        status: 200,
        headers: {
          'content-type': format === 'cef' ? 'text/plain; charset=utf-8' : 'application/x-ndjson; charset=utf-8',
          'x-distral-audit-chain-valid': String(out.chain_valid),
          ...(out.head_hash ? { 'x-distral-audit-head-hash': out.head_hash } : {}),
        },
      });
    } catch (err) {
      if (err instanceof FeatureNotLicensedError) return c.json(err.toJSON(), 402);
      throw err;
    }
  });
}
