import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { migrate, type Migration } from './migrations.js';

/**
 * Tables that hold state nothing else can rebuild: the audit log, review
 * proposals and page comments. They live in `state.db`, apart from the
 * search index (`index.db`), which can always be rebuilt from Git and so can
 * be deleted freely.
 */
export const STATE_TABLES = ['audit_log', 'proposals', 'page_comments'] as const;

/** Schema history for state.db's own bookkeeping. Append only; see migrations.ts. */
export const STATE_META_MIGRATIONS: readonly Migration[] = [
  {
    version: 1,
    name: 'baseline (state.db)',
    up: (db) =>
      db.exec(`
        CREATE TABLE IF NOT EXISTS state_meta (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL
        );
      `),
  },
];

const LEGACY_IMPORT_KEY = 'legacy_index_import';

/** Opens (or creates) the state database in WAL mode with foreign keys and busy timeout enabled. */
export function openStateDb(dbPath: string): DatabaseSync {
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true });
  }
  const db = new DatabaseSync(dbPath);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;
  `);
  migrate(db, 'state_meta', STATE_META_MIGRATIONS);
  return db;
}

export interface LegacyImportResult {
  /** True when this call copied data; false when it had already run or there was nothing to copy. */
  imported: boolean;
  rows: Record<string, number>;
}

function tableColumns(db: DatabaseSync, schema: string, table: string): string[] {
  const rows = db.prepare(`PRAGMA ${schema}.table_info(${table})`).all() as Array<{ name: string }>;
  return rows.map((r) => String(r.name));
}

function quoteIdent(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

/**
 * Before state.db existed, the audit log, proposals and comments were kept in
 * index.db. Copies them into state.db once, the first time a server with
 * state.db starts. Call it after the stores have created their tables.
 *
 * The legacy tables are left in index.db untouched, so a downgrade still finds
 * them; they are ignored from then on.
 */
export function importLegacyStateFromIndex(stateDb: DatabaseSync, indexDbPath: string): LegacyImportResult {
  const rows: Record<string, number> = {};
  const done = stateDb.prepare('SELECT value FROM state_meta WHERE key = ?').get(LEGACY_IMPORT_KEY);
  if (done) return { imported: false, rows };

  const markDone = (value: string) =>
    stateDb
      .prepare('INSERT OR REPLACE INTO state_meta (key, value) VALUES (?, ?)')
      .run(LEGACY_IMPORT_KEY, value);

  if (indexDbPath === ':memory:' || !fs.existsSync(indexDbPath)) {
    markDone(JSON.stringify({ at: new Date().toISOString(), rows }));
    return { imported: false, rows };
  }

  stateDb.prepare('ATTACH DATABASE ? AS legacy').run(path.resolve(indexDbPath));
  try {
    stateDb.exec('BEGIN');
    try {
      for (const table of STATE_TABLES) {
        const legacyCols = tableColumns(stateDb, 'legacy', table);
        if (legacyCols.length === 0) continue;
        const stateCols = new Set(tableColumns(stateDb, 'main', table));
        const cols = legacyCols.filter((c) => stateCols.has(c)).map(quoteIdent).join(', ');
        if (!cols) continue;
        const res = stateDb
          .prepare(`INSERT OR IGNORE INTO main.${table} (${cols}) SELECT ${cols} FROM legacy.${table}`)
          .run();
        rows[table] = Number(res.changes);
      }
      markDone(JSON.stringify({ at: new Date().toISOString(), rows }));
      stateDb.exec('COMMIT');
    } catch (err) {
      stateDb.exec('ROLLBACK');
      throw err;
    }
  } finally {
    stateDb.exec('DETACH DATABASE legacy');
  }
  return { imported: Object.values(rows).some((n) => n > 0), rows };
}
