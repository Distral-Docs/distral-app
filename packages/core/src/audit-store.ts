import type { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import type { SourceRef } from '@distral/shared';
import { migrate, type Migration } from './migrations.js';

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
  outcome: 'committed' | 'rejected' | 'conflict' | 'staged';
  errorCode?: string;
  summary: string;
}

export interface AuditRecord extends AuditEntryInput {
  id: string;
  timestamp: string;
}

export class AuditStore {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  init(): void {
    migrate(this.db, 'audit_log', AUDIT_LOG_MIGRATIONS);
  }

  record(entry: AuditEntryInput): AuditRecord {
    const id = `aud_${randomUUID()}`;
    const timestamp = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO audit_log (id, timestamp, actor, client, subject, operation, workspace, page_ids_json, page_paths_json, source_refs_json, commit_sha, outcome, error_code, summary)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
      );
    return { id, timestamp, ...entry };
  }

  query(options?: { commitSha?: string; workspace?: string; limit?: number }): AuditRecord[] {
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

    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = this.db
      .prepare(`SELECT * FROM audit_log ${whereSql} ORDER BY timestamp DESC LIMIT ?`)
      .all(...params, limit) as Array<Record<string, unknown>>;

    return rows.map((r) => ({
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
    }));
  }
}
