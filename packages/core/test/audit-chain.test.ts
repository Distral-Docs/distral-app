import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { AuditStore } from '@distral/core';

describe('AuditStore hash-chained receipts (ATR-116)', () => {
  it('links records in a verifiable SHA-256 chain and detects payload edits or deletions', () => {
    const db = new DatabaseSync(':memory:');
    const audit = new AuditStore(db);
    audit.init();

    expect(audit.verifyChain()).toEqual({
      valid: true,
      total_records: 0,
      head_seq: 0,
      head_hash: null,
      first_broken_id: null,
    });

    const r1 = audit.record({
      actor: 'alice',
      client: 'web',
      subject: 'alice@local',
      operation: 'create',
      workspace: 'eng',
      pageIds: ['pg_1'],
      pagePaths: ['wiki/eng/a.md'],
      sources: [],
      outcome: 'committed',
      summary: 'Created A',
    });
    const r2 = audit.record({
      actor: 'claude',
      client: 'claude-desktop',
      subject: 'claude@local',
      operation: 'mcp:read_page',
      workspace: 'eng',
      pageIds: ['pg_1'],
      pagePaths: ['wiki/eng/a.md'],
      sources: [],
      outcome: 'read',
      summary: 'MCP read_page wiki/eng/a.md',
      queryHash: 'a'.repeat(64),
      snapshotSha: 'deadbeef',
      returnedPages: [
        { page_id: 'pg_1', page_path: 'wiki/eng/a.md', content_hash: 'b'.repeat(64) },
      ],
    });

    expect(r1.seq).toBe(1);
    expect(r1.prevHash).toBe('GENESIS');
    expect(r2.seq).toBe(2);
    expect(r2.prevHash).toBe(r1.receiptHash);
    expect(audit.verifyChain()).toEqual({
      valid: true,
      total_records: 2,
      head_seq: 2,
      head_hash: r2.receiptHash,
      first_broken_id: null,
    });

    // Tamper with a historical row's summary.
    db.prepare('UPDATE audit_log SET summary = ? WHERE id = ?').run('Forged', r1.id);
    const tampered = audit.verifyChain();
    expect(tampered.valid).toBe(false);
    expect(tampered.first_broken_id).toBe(r1.id);
    db.close();
  });

  it('detects deleted records via sequence gap verification', () => {
    const db = new DatabaseSync(':memory:');
    const audit = new AuditStore(db);
    audit.init();
    const r1 = audit.record({
      actor: 'a',
      client: 'c',
      subject: 's',
      operation: 'create',
      workspace: 'w',
      pageIds: [],
      pagePaths: [],
      sources: [],
      outcome: 'committed',
      summary: 'one',
    });
    const r2 = audit.record({
      actor: 'a',
      client: 'c',
      subject: 's',
      operation: 'create',
      workspace: 'w',
      pageIds: [],
      pagePaths: [],
      sources: [],
      outcome: 'committed',
      summary: 'two',
    });
    db.prepare('DELETE FROM audit_log WHERE id = ?').run(r1.id);
    const check = audit.verifyChain();
    expect(check.valid).toBe(false);
    expect(check.first_broken_id).toBe(r2.id);
    db.close();
  });

  it('backfills existing v1 audit_log rows cleanly on upgrade to v2', () => {
    const db = new DatabaseSync(':memory:');
    db.exec(`
      CREATE TABLE schema_migrations (
        component TEXT NOT NULL,
        version INTEGER NOT NULL,
        name TEXT NOT NULL,
        applied_at TEXT NOT NULL,
        PRIMARY KEY (component, version)
      );
      CREATE TABLE audit_log (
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
      INSERT INTO schema_migrations VALUES ('audit_log', 1, 'baseline (v0.1.0)', '2026-01-01T00:00:00.000Z');
      INSERT INTO audit_log VALUES ('aud_old_1', '2026-01-01T00:00:00.000Z', 'alice', 'web', 'alice@local', 'create', 'default', '[]', '[]', '[]', NULL, 'committed', NULL, 'legacy row 1');
      INSERT INTO audit_log VALUES ('aud_old_2', '2026-01-02T00:00:00.000Z', 'alice', 'web', 'alice@local', 'update', 'default', '[]', '[]', '[]', NULL, 'committed', NULL, 'legacy row 2');
    `);

    const audit = new AuditStore(db);
    audit.init();
    const check = audit.verifyChain();
    expect(check.valid).toBe(true);
    expect(check.total_records).toBe(2);
    expect(check.head_seq).toBe(2);

    const r3 = audit.record({
      actor: 'bob',
      client: 'cli',
      subject: 'bob@local',
      operation: 'read',
      workspace: 'default',
      pageIds: [],
      pagePaths: [],
      sources: [],
      outcome: 'read',
      summary: 'post-upgrade read',
    });
    expect(r3.seq).toBe(3);
    expect(r3.prevHash).toBe(check.head_hash);
    expect(audit.verifyChain().valid).toBe(true);
    db.close();
  });

  it('works safely inside an outer SQLite transaction via SAVEPOINT', () => {
    const db = new DatabaseSync(':memory:');
    const audit = new AuditStore(db);
    audit.init();

    db.exec('BEGIN IMMEDIATE');
    const r1 = audit.record({
      actor: 'alice',
      client: 'web',
      subject: 'alice@local',
      operation: 'reconciliation_pipeline',
      workspace: 'eng',
      pageIds: [],
      pagePaths: [],
      sources: [],
      outcome: 'committed',
      summary: 'inside tx',
    });
    db.exec('COMMIT');

    expect(r1.seq).toBe(1);
    expect(audit.verifyChain().valid).toBe(true);
    db.close();
  });

  it('excludes matching outcomes before applying limit without breaking the chain', () => {
    const db = new DatabaseSync(':memory:');
    const audit = new AuditStore(db);
    audit.init();

    const base = {
      actor: 'alice',
      client: 'mcp',
      subject: 'alice@local',
      workspace: 'eng',
      pageIds: ['pg_1'],
      pagePaths: ['wiki/eng/a.md'],
      sources: [],
    };
    const r1 = audit.record({ ...base, operation: 'create', outcome: 'committed', summary: 'first edit' });
    const r2 = audit.record({ ...base, operation: 'update', outcome: 'rejected', summary: 'blocked edit' });
    audit.record({ ...base, operation: 'mcp:search_knowledge', outcome: 'read', summary: 'read 1' });
    audit.record({ ...base, operation: 'mcp:read_page', outcome: 'read', summary: 'read 2' });
    audit.record({ ...base, operation: 'mcp:list_pages', outcome: 'read', summary: 'read 3' });

    const withoutReads = audit.query({ excludeOutcome: 'read', limit: 2 });
    expect(withoutReads.map((r) => r.id)).toEqual([r2.id, r1.id]);

    const withReads = audit.query({ limit: 5 });
    expect(withReads).toHaveLength(5);
    expect(withReads.filter((r) => r.outcome === 'read')).toHaveLength(3);
    expect(audit.verifyChain().valid).toBe(true);
    db.close();
  });
});
