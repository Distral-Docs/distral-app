import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { SchemaTooNewError, migrate, schemaVersion, type Migration } from '../src/migrations.js';

const createT: Migration = { version: 1, name: 'create t', up: (db) => db.exec('CREATE TABLE t (a TEXT)') };
const addB: Migration = { version: 2, name: 'add b', up: (db) => db.exec('ALTER TABLE t ADD COLUMN b TEXT') };

function columns(db: DatabaseSync, table: string): string[] {
  return (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map((r) => r.name);
}

describe('migrate', () => {
  it('applies pending migrations once, in order, and records them', () => {
    const db = new DatabaseSync(':memory:');
    expect(migrate(db, 'demo', [createT]).applied).toEqual(['1:create t']);
    expect(migrate(db, 'demo', [createT]).applied).toEqual([]);
    expect(migrate(db, 'demo', [createT, addB])).toMatchObject({ from: 1, to: 2, applied: ['2:add b'] });
    expect(columns(db, 't')).toEqual(['a', 'b']);
    expect(schemaVersion(db, 'demo')).toBe(2);
    expect((db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version).toBe(2);
  });

  it('versions components that share a database independently', () => {
    const db = new DatabaseSync(':memory:');
    migrate(db, 'one', [createT, addB]);
    migrate(db, 'two', [{ version: 1, name: 'u', up: (d) => d.exec('CREATE TABLE u (x)') }]);
    expect(schemaVersion(db, 'one')).toBe(2);
    expect(schemaVersion(db, 'two')).toBe(1);
    expect((db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version).toBe(3);
  });

  it('rolls back a failed migration and leaves the version unchanged', () => {
    const db = new DatabaseSync(':memory:');
    migrate(db, 'demo', [createT]);
    const broken: Migration = {
      version: 2,
      name: 'half done',
      up: (d) => {
        d.exec('ALTER TABLE t ADD COLUMN b TEXT');
        d.exec('THIS IS NOT SQL');
      },
    };
    expect(() => migrate(db, 'demo', [createT, broken])).toThrow(/demo #2 \(half done\) failed/);
    expect(columns(db, 't')).toEqual(['a']);
    expect(schemaVersion(db, 'demo')).toBe(1);
  });

  it('refuses a database written by a newer release', () => {
    const db = new DatabaseSync(':memory:');
    migrate(db, 'demo', [createT, addB]);
    expect(() => migrate(db, 'demo', [createT])).toThrow(SchemaTooNewError);
  });

  it('rejects gaps and reordering in the migration list', () => {
    const db = new DatabaseSync(':memory:');
    expect(() => migrate(db, 'demo', [addB])).toThrow(/numbered 1, 2, 3/);
    expect(() => migrate(db, 'demo', [addB, createT])).toThrow(/numbered 1, 2, 3/);
  });
});
