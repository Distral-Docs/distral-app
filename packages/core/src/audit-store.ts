import type { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { canonicalizeJson, sha256, type SourceRef } from '@distral/shared';
import { migrate, type Migration } from './migrations.js';

export interface AuditReturnedPage {
  page_id: string;
  page_path: string;
  content_hash: string;
}

export interface AuditChainVerification {
  valid: boolean;
  total_records: number;
  head_seq: number;
  head_hash: string | null;
  first_broken_id: string | null;
  reason?: string;
}

function computeAuditReceiptHash(fields: {
  seq: number;
  prev_hash: string;
  id: string;
  timestamp: string;
  actor: string;
  client: string;
  subject: string;
  operation: string;
  workspace: string;
  page_ids: string[];
  page_paths: string[];
  source_refs: SourceRef[];
  commit_sha: string | null;
  outcome: string;
  error_code: string | null;
  summary: string;
  query_hash: string | null;
  snapshot_sha: string | null;
  returned_pages: AuditReturnedPage[];
  policy_id: string | null;
}): string {
  return sha256(canonicalizeJson(fields));
}

function safeParseJson<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== 'string' || !raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

/** Schema history for audit_log. Append only; see migrations.ts. */
export const AUDIT_LOG_MIGRATIONS: readonly Migration[] = [
  {
    version: 1,
    name: 'baseline (v0.1.0)',
    up: (db) =>
      db.exec(`
      CREATE TABLE IF NOT EXISTS audit_log (
        id TEXT PRIMARY KEY,
        timestamp TEXT NOT NULL,
        actor TEXT NOT NULL,
        client TEXT NOT NULL,
        subject TEXT NOT NULL,
        operation TEXT NOT NULL,
        workspace TEXT NOT NULL,
        page_ids_json TEXT NOT NULL,
        page_paths_json TEXT NOT NULL,
        source_refs_json TEXT NOT NULL,
        commit_sha TEXT,
        outcome TEXT NOT NULL,
        error_code TEXT,
        summary TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_audit_commit ON audit_log(commit_sha);
      CREATE INDEX IF NOT EXISTS idx_audit_workspace ON audit_log(workspace, timestamp DESC);
      `),
  },
  {
    version: 2,
    name: 'hash-chained audit receipts (ATR-116)',
    up: (db) => {
      db.exec(`
        ALTER TABLE audit_log ADD COLUMN seq INTEGER;
        ALTER TABLE audit_log ADD COLUMN prev_hash TEXT;
        ALTER TABLE audit_log ADD COLUMN receipt_hash TEXT;
        ALTER TABLE audit_log ADD COLUMN query_hash TEXT;
        ALTER TABLE audit_log ADD COLUMN snapshot_sha TEXT;
        ALTER TABLE audit_log ADD COLUMN returned_pages_json TEXT;
        ALTER TABLE audit_log ADD COLUMN policy_id TEXT;
      `);

      const existing = db
        .prepare('SELECT rowid, * FROM audit_log ORDER BY rowid ASC')
        .all() as Array<Record<string, unknown>>;
      const updateStmt = db.prepare(
        `UPDATE audit_log SET seq = ?, prev_hash = ?, receipt_hash = ? WHERE id = ?`,
      );
      let prevHash = 'GENESIS';
      for (let i = 0; i < existing.length; i += 1) {
        const r = existing[i]!;
        const seq = i + 1;
        const id = String(r.id);
        const receiptHash = computeAuditReceiptHash({
          seq,
          prev_hash: prevHash,
          id,
          timestamp: String(r.timestamp),
          actor: String(r.actor),
          client: String(r.client),
          subject: String(r.subject),
          operation: String(r.operation),
          workspace: String(r.workspace),
          page_ids: safeParseJson<string[]>(r.page_ids_json, []),
          page_paths: safeParseJson<string[]>(r.page_paths_json, []),
          source_refs: safeParseJson<SourceRef[]>(r.source_refs_json, []),
          commit_sha: r.commit_sha ? String(r.commit_sha) : null,
          outcome: String(r.outcome),
          error_code: r.error_code ? String(r.error_code) : null,
          summary: String(r.summary),
          query_hash: r.query_hash ? String(r.query_hash) : null,
          snapshot_sha: r.snapshot_sha ? String(r.snapshot_sha) : null,
          returned_pages: safeParseJson<AuditReturnedPage[]>(r.returned_pages_json, []),
          policy_id: r.policy_id ? String(r.policy_id) : null,
        });
        updateStmt.run(seq, prevHash, receiptHash, id);
        prevHash = receiptHash;
      }

      db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_audit_seq ON audit_log(seq)');
    },
  },
];

export interface AuditEntryInput {
  actor: string;
  client: string;
  subject: string;
  operation: string;
  workspace: string;
  pageIds: string[];
  pagePaths: string[];
  sources: SourceRef[];
  commitSha?: string;
  outcome: 'committed' | 'rejected' | 'conflict' | 'staged' | 'read';
  errorCode?: string;
  summary: string;
  queryHash?: string;
  snapshotSha?: string;
  returnedPages?: AuditReturnedPage[];
  policyId?: string;
}

export interface AuditRecord extends AuditEntryInput {
  id: string;
  timestamp: string;
  seq?: number;
  prevHash?: string;
  receiptHash?: string;
}

function toAuditRecord(r: Record<string, unknown>): AuditRecord {
  return {
    id: String(r.id),
    timestamp: String(r.timestamp),
    actor: String(r.actor),
    client: String(r.client),
    subject: String(r.subject),
    operation: String(r.operation),
    workspace: String(r.workspace),
    pageIds: JSON.parse(String(r.page_ids_json)) as string[],
    pagePaths: JSON.parse(String(r.page_paths_json)) as string[],
    sources: JSON.parse(String(r.source_refs_json)) as SourceRef[],
    commitSha: r.commit_sha ? String(r.commit_sha) : undefined,
    outcome: r.outcome as AuditRecord['outcome'],
    errorCode: r.error_code ? String(r.error_code) : undefined,
    summary: String(r.summary),
    ...(r.seq !== null && r.seq !== undefined ? { seq: Number(r.seq) } : {}),
    ...(r.prev_hash ? { prevHash: String(r.prev_hash) } : {}),
    ...(r.receipt_hash ? { receiptHash: String(r.receipt_hash) } : {}),
    ...(r.query_hash ? { queryHash: String(r.query_hash) } : {}),
    ...(r.snapshot_sha ? { snapshotSha: String(r.snapshot_sha) } : {}),
    ...(r.returned_pages_json
      ? { returnedPages: safeParseJson<AuditReturnedPage[]>(r.returned_pages_json, []) }
      : {}),
    ...(r.policy_id ? { policyId: String(r.policy_id) } : {}),
  };
}

export class AuditStore {
  private readonly db: DatabaseSync;
  private readonly listeners: Array<(record: AuditRecord) => void> = [];

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  init(): void {
    migrate(this.db, 'audit_log', AUDIT_LOG_MIGRATIONS);
  }

  /**
   * Listens for new audit records (page watching and notifications use it). Called on a later
   * microtask, after the record is stored; a listener that throws changes nothing.
   */
  onRecord(listener: (record: AuditRecord) => void): void {
    this.listeners.push(listener);
  }

  record(entry: AuditEntryInput): AuditRecord {
    const id = `aud_${randomUUID()}`;
    const timestamp = new Date().toISOString();
    const returnedPages = entry.returnedPages ?? [];

    // Use a SAVEPOINT so chaining is atomic both standalone and inside outer SQLite transactions.
    this.db.exec('SAVEPOINT audit_rec');
    try {
      const prev = this.db
        .prepare('SELECT seq, receipt_hash FROM audit_log ORDER BY seq DESC LIMIT 1')
        .get() as { seq?: number; receipt_hash?: string } | undefined;
      const seq = Number(prev?.seq ?? 0) + 1;
      const prevHash = prev?.receipt_hash ? String(prev.receipt_hash) : 'GENESIS';
      const receiptHash = computeAuditReceiptHash({
        seq,
        prev_hash: prevHash,
        id,
        timestamp,
        actor: entry.actor,
        client: entry.client,
        subject: entry.subject,
        operation: entry.operation,
        workspace: entry.workspace,
        page_ids: entry.pageIds,
        page_paths: entry.pagePaths,
        source_refs: entry.sources,
        commit_sha: entry.commitSha ?? null,
        outcome: entry.outcome,
        error_code: entry.errorCode ?? null,
        summary: entry.summary,
        query_hash: entry.queryHash ?? null,
        snapshot_sha: entry.snapshotSha ?? null,
        returned_pages: returnedPages,
        policy_id: entry.policyId ?? null,
      });

      this.db
        .prepare(
          `INSERT INTO audit_log (
             id, timestamp, actor, client, subject, operation, workspace,
             page_ids_json, page_paths_json, source_refs_json, commit_sha,
             outcome, error_code, summary,
             seq, prev_hash, receipt_hash, query_hash, snapshot_sha, returned_pages_json, policy_id
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          timestamp,
          entry.actor,
          entry.client,
          entry.subject,
          entry.operation,
          entry.workspace,
          JSON.stringify(entry.pageIds),
          JSON.stringify(entry.pagePaths),
          JSON.stringify(entry.sources),
          entry.commitSha ?? null,
          entry.outcome,
          entry.errorCode ?? null,
          entry.summary,
          seq,
          prevHash,
          receiptHash,
          entry.queryHash ?? null,
          entry.snapshotSha ?? null,
          entry.returnedPages ? JSON.stringify(returnedPages) : null,
          entry.policyId ?? null,
        );
      this.db.exec('RELEASE SAVEPOINT audit_rec');
      const stored: AuditRecord = { id, timestamp, seq, prevHash, receiptHash, ...entry };
      if (this.listeners.length > 0) {
        queueMicrotask(() => {
          for (const listener of this.listeners) {
            try {
              listener(stored);
            } catch {
              // Best effort: the record is already in the chain.
            }
          }
        });
      }
      return stored;
    } catch (err) {
      this.db.exec('ROLLBACK TO SAVEPOINT audit_rec');
      this.db.exec('RELEASE SAVEPOINT audit_rec');
      throw err;
    }
  }

  verifyChain(): AuditChainVerification {
    const rows = this.db
      .prepare('SELECT * FROM audit_log ORDER BY seq ASC, rowid ASC')
      .all() as Array<Record<string, unknown>>;

    if (rows.length === 0) {
      return {
        valid: true,
        total_records: 0,
        head_seq: 0,
        head_hash: null,
        first_broken_id: null,
      };
    }

    let expectedPrevHash = 'GENESIS';
    let expectedSeq = 1;
    let lastSeq = 0;
    let lastHash: string | null = null;

    for (const r of rows) {
      const id = String(r.id);
      const seq = Number(r.seq);
      const prevHash = r.prev_hash ? String(r.prev_hash) : '';
      const storedHash = r.receipt_hash ? String(r.receipt_hash) : '';

      if (!Number.isInteger(seq) || seq !== expectedSeq) {
        return {
          valid: false,
          total_records: rows.length,
          head_seq: lastSeq,
          head_hash: lastHash,
          first_broken_id: id,
          reason: `Sequence gap or mismatch at record "${id}": expected seq ${expectedSeq}, found ${String(r.seq)}.`,
        };
      }
      if (prevHash !== expectedPrevHash) {
        return {
          valid: false,
          total_records: rows.length,
          head_seq: lastSeq,
          head_hash: lastHash,
          first_broken_id: id,
          reason: `Broken hash link at seq ${seq} (record "${id}"): prev_hash does not match preceding receipt_hash.`,
        };
      }

      const recomputed = computeAuditReceiptHash({
        seq,
        prev_hash: prevHash,
        id,
        timestamp: String(r.timestamp),
        actor: String(r.actor),
        client: String(r.client),
        subject: String(r.subject),
        operation: String(r.operation),
        workspace: String(r.workspace),
        page_ids: safeParseJson<string[]>(r.page_ids_json, []),
        page_paths: safeParseJson<string[]>(r.page_paths_json, []),
        source_refs: safeParseJson<SourceRef[]>(r.source_refs_json, []),
        commit_sha: r.commit_sha ? String(r.commit_sha) : null,
        outcome: String(r.outcome),
        error_code: r.error_code ? String(r.error_code) : null,
        summary: String(r.summary),
        query_hash: r.query_hash ? String(r.query_hash) : null,
        snapshot_sha: r.snapshot_sha ? String(r.snapshot_sha) : null,
        returned_pages: safeParseJson<AuditReturnedPage[]>(r.returned_pages_json, []),
        policy_id: r.policy_id ? String(r.policy_id) : null,
      });

      if (recomputed !== storedHash) {
        return {
          valid: false,
          total_records: rows.length,
          head_seq: lastSeq,
          head_hash: lastHash,
          first_broken_id: id,
          reason: `Tampered payload detected at seq ${seq} (record "${id}"): receipt_hash mismatch.`,
        };
      }

      expectedPrevHash = storedHash;
      expectedSeq += 1;
      lastSeq = seq;
      lastHash = storedHash;
    }

    return {
      valid: true,
      total_records: rows.length,
      head_seq: lastSeq,
      head_hash: lastHash,
      first_broken_id: null,
    };
  }

  query(options?: {
    commitSha?: string;
    workspace?: string;
    /** Only records in these workspaces. An empty list matches nothing. */
    workspaces?: string[];
    /** Only records that touched one of these pages. An empty list matches nothing. */
    pagePaths?: string[];
    /** Only records with this outcome, e.g. 'committed' to leave out reads. */
    outcome?: AuditRecord['outcome'];
    /** Exclude records with this outcome, e.g. 'read' to keep read receipts from crowding out edits. */
    excludeOutcome?: AuditRecord['outcome'];
    limit?: number;
    /** How many of the newest matching records to pass over, to page back in time. */
    offset?: number;
    /** Keeps only records this says yes to, before `limit` and `offset` count them. */
    only?: (record: AuditRecord) => boolean;
  }): AuditRecord[] {
    const limit = Math.min(Math.max(options?.limit ?? 25, 1), 100);
    const clauses: string[] = [];
    const params: Array<string | number> = [];

    if (options?.commitSha) {
      clauses.push('commit_sha = ?');
      params.push(options.commitSha);
    }
    if (options?.workspace) {
      clauses.push('workspace = ?');
      params.push(options.workspace);
    }
    if (options?.workspaces) {
      if (options.workspaces.length === 0) return [];
      clauses.push(`workspace IN (${options.workspaces.map(() => '?').join(', ')})`);
      params.push(...options.workspaces);
    }
    if (options?.pagePaths) {
      if (options.pagePaths.length === 0) return [];
      clauses.push(`(${options.pagePaths.map(() => 'instr(page_paths_json, ?) > 0').join(' OR ')})`);
      params.push(...options.pagePaths.map((p) => JSON.stringify(p)));
    }
    if (options?.outcome) {
      clauses.push('outcome = ?');
      params.push(options.outcome);
    }
    if (options?.excludeOutcome) {
      clauses.push('outcome != ?');
      params.push(options.excludeOutcome);
    }

    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const offset = Math.max(options?.offset ?? 0, 0);
    const sql = `SELECT * FROM audit_log ${whereSql} ORDER BY seq DESC, timestamp DESC`;
    if (options?.only) {
      const found: AuditRecord[] = [];
      let passed = 0;
      for (const row of this.db.prepare(sql).iterate(...params) as unknown as Iterable<Record<string, unknown>>) {
        const record = toAuditRecord(row);
        if (!options.only(record)) continue;
        if (passed++ < offset) continue;
        found.push(record);
        if (found.length === limit) break;
      }
      return found;
    }
    const rows = this.db.prepare(`${sql} LIMIT ? OFFSET ?`).all(...params, limit, offset) as Array<Record<string, unknown>>;
    return rows.map((r) => toAuditRecord(r));
  }

  /**
   * Records in the order they were written, for exports: those after `afterSeq`, oldest first. Ask
   * again with the last record's `seq` until fewer than `limit` come back.
   */
  listAfter(afterSeq: number, options: { limit: number; workspaces?: string[] }): AuditRecord[] {
    const { limit, workspaces } = options;
    if (workspaces?.length === 0) return [];
    const where = workspaces ? ` AND workspace IN (${workspaces.map(() => '?').join(', ')})` : '';
    const rows = this.db
      .prepare(`SELECT * FROM audit_log WHERE seq > ?${where} ORDER BY seq ASC LIMIT ?`)
      .all(afterSeq, ...(workspaces ?? []), limit) as Array<Record<string, unknown>>;
    return rows.map(toAuditRecord);
  }
}
