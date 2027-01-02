// Copyright Distral. Licensed under the Distral Commercial License (ee/LICENSE).
// Not covered by the Apache-2.0 license of the rest of the repository.

import { Hono, type Context } from 'hono';
import { DistralError, ValidationError, requireFeature, type AuthPrincipal, type FeatureSet } from '@distral/shared';
import type { AuditRecord, AuditStore } from '@distral/core';

/** Records read at a time, so an export of any length needs little memory. */
const BATCH = 500;

export type AuditFormat = 'ndjson' | 'cef';

const oneLine = (text: string): string => text.replace(/\r\n|[\r\n]/g, '\\n');
const cefHeader = (text: string): string => oneLine(text.replace(/[\\|]/g, '\\$&'));
const cefValue = (text: string): string => oneLine(text.replace(/[\\=]/g, '\\$&'));

const CEF_SEVERITY: Partial<Record<AuditRecord['outcome'], number>> = { rejected: 7, conflict: 5 };

/** One line of Common Event Format, which most SIEMs read. */
export function toCef(record: AuditRecord, version: string): string {
  const fields: Array<[string, string | undefined]> = [
    ['rt', String(Date.parse(record.timestamp))],
    ['externalId', record.id],
    ['suser', record.subject],
    ['requestClientApplication', record.client],
    ['act', record.operation],
    ['outcome', record.outcome],
    ['filePath', record.pagePaths.join(',') || undefined],
    ['cs1Label', 'workspace'],
    ['cs1', record.workspace],
    ...(record.commitSha ? ([['cs2Label', 'commit'], ['cs2', record.commitSha]] as Array<[string, string]>) : []),
    ...(record.receiptHash ? ([['cs3Label', 'receiptHash'], ['cs3', record.receiptHash]] as Array<[string, string]>) : []),
    ['cn1Label', record.seq === undefined ? undefined : 'seq'],
    ['cn1', record.seq === undefined ? undefined : String(record.seq)],
    ['msg', record.summary],
  ];
  const head = ['CEF:0', 'Distral', 'Distral Docs', version, record.operation, record.summary.slice(0, 512)];
  const extension = fields.flatMap(([key, value]) => (value === undefined ? [] : [`${key}=${cefValue(value)}`])).join(' ');
  return `${head.map((part, i) => (i === 0 ? part : cefHeader(part))).join('|')}|${CEF_SEVERITY[record.outcome] ?? 3}|${extension}`;
}

/** Every record after `after`, oldest first, one line each. */
export function* auditLines(
  store: AuditStore,
  options: { format: AuditFormat; version: string; after?: number; until?: number; workspaces?: string[] },
): Generator<string> {
  let after = options.after ?? 0;
  const until = options.until ?? Number.MAX_SAFE_INTEGER;
  for (;;) {
    const records = store.listAfter(after, { limit: BATCH, workspaces: options.workspaces });
    for (const record of records) {
      if (record.seq! > until) return;
      yield `${options.format === 'cef' ? toCef(record, options.version) : JSON.stringify(record)}\n`;
    }
    if (records.length < BATCH) return;
    after = records.at(-1)!.seq!;
  }
}

/** GET /admin/audit/export: the whole audit log for an admin, as NDJSON or CEF. */
export function createAuditExportRoutes(deps: {
  features: FeatureSet;
  auditStore: AuditStore;
  version: string;
  principalOf: (c: Context) => AuthPrincipal;
}): Hono {
  const app = new Hono();
  app.get('/admin/audit/export', (c) => {
    try {
      requireFeature(deps.features, 'audit_log_export');
      const principal = deps.principalOf(c);
      if (!principal.scopes.includes('admin')) {
        return c.json({ code: 'INSUFFICIENT_SCOPE', message: 'Only an admin can export the audit log.' }, 403);
      }
      const format = c.req.query('format') ?? 'ndjson';
      if (format !== 'ndjson' && format !== 'cef') throw new ValidationError('format must be ndjson or cef.');
      const after = Number(c.req.query('after') ?? 0);
      if (!Number.isSafeInteger(after) || after < 0) throw new ValidationError('after must be the seq of a record.');

      // A token can be narrowed to some spaces, and its export with it.
      const readable = principal.workspaces.includes('*') ? undefined : principal.workspaces;
      const workspace = c.req.query('workspace') || undefined;
      const workspaces = workspace ? (readable && !readable.includes(workspace) ? [] : [workspace]) : readable;

      const chain = deps.auditStore.verifyChain();
      const lines = auditLines(deps.auditStore, {
        format,
        version: deps.version,
        after,
        // The export ends where the check did, even while people keep working.
        until: chain.valid ? chain.head_seq : undefined,
        workspaces,
      });
      const encoder = new TextEncoder();
      const body = new ReadableStream<Uint8Array>({
        pull(controller) {
          for (let i = 0; i < BATCH; i += 1) {
            const next = lines.next();
            if (next.done) return controller.close();
            controller.enqueue(encoder.encode(next.value));
          }
        },
      });
      return new Response(body, {
        headers: {
          'content-type': format === 'cef' ? 'text/plain; charset=utf-8' : 'application/x-ndjson; charset=utf-8',
          'content-disposition': `attachment; filename="distral-audit.${format === 'cef' ? 'cef' : 'ndjson'}"`,
          'cache-control': 'no-store',
          // Whether each record still matches the hash of the one before it, over the whole log.
          'x-distral-audit-chain-valid': String(chain.valid),
          'x-distral-audit-head-seq': String(chain.head_seq),
          ...(chain.head_hash ? { 'x-distral-audit-head-hash': chain.head_hash } : {}),
        },
      });
    } catch (err) {
      if (err instanceof DistralError) return c.json(err.toJSON(), err.httpStatus as 400 | 402);
      throw err;
    }
  });
  return app;
}
