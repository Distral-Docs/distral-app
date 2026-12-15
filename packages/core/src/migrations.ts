import type { DatabaseSync } from 'node:sqlite';

/**
 * Numbered schema migrations for Distral's SQLite databases.
 *
 * Each part of the schema (a "component", such as `proposals` or `auth`) owns
 * an ordered list of migrations. Applied versions are recorded per component in
 * a `schema_migrations` table inside the same database, so components that
 * share a database (state.db holds the audit log, proposals and comments) are
 * versioned independently. PRAGMA user_version is set to the number of applied
 * migrations across all components, so `sqlite3 x.db 'PRAGMA user_version'`
 * shows at a glance whether a database has changed.
 *
 * Rules for adding a migration:
 * - Append it with the next version number. Never edit or reorder one that has
 *   shipped in a release; write a new one instead.
 * - `up` runs inside a transaction with the version bookkeeping, so a failed
 *   migration leaves the database as it was.
 * - Version 1 of every component is the schema as of v0.1.0, written with
 *   IF NOT EXISTS so that databases created before migrations existed adopt
 *   it without changes.
 */
export interface Migration {
  version: number;
  name: string;
  up: (db: DatabaseSync) => void;
}

export interface MigrationResult {
  component: string;
  from: number;
  to: number;
  applied: string[];
}

export class SchemaTooNewError extends Error {
  constructor(
    readonly component: string,
    readonly databaseVersion: number,
    readonly knownVersion: number,
  ) {
    super(
      `The ${component} schema in this database is at version ${databaseVersion}, but this ` +
        `server only knows versions up to ${knownVersion}. It was written by a newer Distral ` +
        `release. Upgrade the server, or restore a backup taken before the upgrade.`,
    );
    this.name = 'SchemaTooNewError';
  }
}

function ensureLedger(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      component TEXT NOT NULL,
      version INTEGER NOT NULL,
      name TEXT NOT NULL,
      applied_at TEXT NOT NULL,
      PRIMARY KEY (component, version)
    );
  `);
}

function assertWellFormed(component: string, migrations: readonly Migration[]): void {
  migrations.forEach((m, i) => {
    if (m.version !== i + 1) {
      throw new Error(
        `Migrations for ${component} must be numbered 1, 2, 3… in order; entry ${i} has version ${m.version}.`,
      );
    }
  });
}

/** Version of `component` recorded in `db`, or 0 if it has never been migrated. */
export function schemaVersion(db: DatabaseSync, component: string): number {
  ensureLedger(db);
  const row = db
    .prepare('SELECT MAX(version) AS v FROM schema_migrations WHERE component = ?')
    .get(component) as { v: number | null } | undefined;
  return Number(row?.v ?? 0);
}

/** Applies every migration of `component` that `db` has not seen yet. */
export function migrate(db: DatabaseSync, component: string, migrations: readonly Migration[]): MigrationResult {
  assertWellFormed(component, migrations);
  const from = schemaVersion(db, component);
  const known = migrations.length;
  if (from > known) throw new SchemaTooNewError(component, from, known);

  const applied: string[] = [];
  const record = db.prepare(
    'INSERT INTO schema_migrations (component, version, name, applied_at) VALUES (?, ?, ?, ?)',
  );
  for (const m of migrations.slice(from)) {
    db.exec('BEGIN IMMEDIATE');
    try {
      m.up(db);
      record.run(component, m.version, m.name, new Date().toISOString());
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw new Error(`Migration ${component} #${m.version} (${m.name}) failed: ${(err as Error).message}`, {
        cause: err,
      });
    }
    applied.push(`${m.version}:${m.name}`);
  }
  if (applied.length > 0) {
    const total = db.prepare('SELECT COUNT(*) AS n FROM schema_migrations').get() as { n: number };
    db.exec(`PRAGMA user_version = ${Number(total.n)}`);
  }
  return { component, from, to: known, applied };
}
