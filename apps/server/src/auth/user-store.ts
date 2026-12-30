import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { UserRole } from '@distral/shared';

export type UserStatus = 'invited' | 'active' | 'deactivated';
export type GrantAccess = 'read' | 'write';

export interface WorkspaceGrant {
  workspace: string;
  access: GrantAccess;
}

export interface UserRecord {
  id: string;
  /** The identity this user signs in with: their username on this server, or the OIDC email (or `sub`). Null until an invite is accepted. */
  subject: string | null;
  email: string | null;
  display_name: string | null;
  role: UserRole;
  status: UserStatus;
  invited_by: string | null;
  created_at: string;
  last_sign_in_at: string | null;
  /** Empty means the role applies to every workspace. */
  grants: WorkspaceGrant[];
}

function rowToUser(row: Record<string, unknown>, grants: WorkspaceGrant[]): UserRecord {
  return {
    id: String(row.id),
    subject: row.subject === null ? null : String(row.subject),
    email: row.email === null ? null : String(row.email),
    display_name: row.display_name === null ? null : String(row.display_name),
    role: String(row.role) as UserRole,
    status: String(row.status) as UserStatus,
    invited_by: row.invited_by === null ? null : String(row.invited_by),
    created_at: String(row.created_at),
    last_sign_in_at: row.last_sign_in_at === null ? null : String(row.last_sign_in_at),
    grants,
  };
}

/** Storage for users and their workspace grants, in auth.db. */
export class UserStore {
  constructor(private readonly db: DatabaseSync) {}

  private grantsFor(userId: string): WorkspaceGrant[] {
    return (
      this.db
        .prepare('SELECT workspace, access FROM workspace_grants WHERE user_id = ? ORDER BY workspace')
        .all(userId) as Array<{ workspace: string; access: string }>
    ).map((g) => ({ workspace: String(g.workspace), access: g.access === 'write' ? 'write' : 'read' }));
  }

  private one(sql: string, ...params: Array<string | null>): UserRecord | null {
    const row = this.db.prepare(sql).get(...params) as Record<string, unknown> | undefined;
    return row ? rowToUser(row, this.grantsFor(String(row.id))) : null;
  }

  findById(id: string): UserRecord | null {
    return this.one('SELECT * FROM users WHERE id = ?', id);
  }

  findBySubject(subject: string): UserRecord | null {
    return this.one('SELECT * FROM users WHERE subject = ?', subject);
  }

  findByEmail(email: string): UserRecord | null {
    return this.one('SELECT * FROM users WHERE lower(email) = lower(?)', email);
  }

  list(): UserRecord[] {
    const rows = this.db.prepare('SELECT * FROM users ORDER BY created_at').all() as Record<string, unknown>[];
    return rows.map((r) => rowToUser(r, this.grantsFor(String(r.id))));
  }

  count(): number {
    return Number((this.db.prepare('SELECT COUNT(*) AS n FROM users').get() as { n: number }).n);
  }

  countActiveOwners(): number {
    return Number(
      (this.db.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'owner' AND status = 'active'").get() as {
        n: number;
      }).n,
    );
  }

  create(input: {
    subject: string | null;
    email?: string | null;
    display_name?: string | null;
    role: UserRole;
    status: UserStatus;
    invited_by?: string | null;
  }): UserRecord {
    const id = `usr_${randomUUID().replace(/-/g, '').slice(0, 16)}`;
    this.db
      .prepare(
        `INSERT INTO users (id, subject, email, display_name, role, status, invited_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.subject,
        input.email ?? null,
        input.display_name ?? null,
        input.role,
        input.status,
        input.invited_by ?? null,
        new Date().toISOString(),
      );
    return this.findById(id)!;
  }

  update(
    id: string,
    patch: Partial<Pick<UserRecord, 'subject' | 'email' | 'display_name' | 'role' | 'status'>>,
  ): UserRecord {
    const fields = Object.entries(patch).filter(([, v]) => v !== undefined);
    if (fields.length > 0) {
      this.db
        .prepare(`UPDATE users SET ${fields.map(([k]) => `${k} = ?`).join(', ')} WHERE id = ?`)
        .run(...fields.map(([, v]) => v as string | null), id);
    }
    return this.findById(id)!;
  }

  /** The scrypt hash of a member's password, for sign-in without a provider. Null when they have none. */
  getPassword(userId: string): { hash: string; mustChange: boolean } | null {
    const row = this.db.prepare('SELECT password_hash, must_change FROM user_passwords WHERE user_id = ?').get(userId) as
      | { password_hash: string; must_change: number }
      | undefined;
    return row ? { hash: String(row.password_hash), mustChange: Number(row.must_change) === 1 } : null;
  }

  /** `mustChange` marks a password someone else picked: its owner replaces it when they sign in. */
  setPassword(userId: string, hash: string, mustChange: boolean): void {
    this.db
      .prepare(
        `INSERT INTO user_passwords (user_id, password_hash, must_change, reset_at, updated_at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET password_hash = excluded.password_hash, must_change = excluded.must_change,
           reset_at = COALESCE(excluded.reset_at, reset_at), updated_at = excluded.updated_at`,
      )
      .run(userId, hash, mustChange ? 1 : 0, mustChange ? Date.now() : null, new Date().toISOString());
  }

  /** When someone else last set this member's password (epoch ms), or null. */
  passwordResetAt(userId: string): number | null {
    const row = this.db.prepare('SELECT reset_at FROM user_passwords WHERE user_id = ?').get(userId) as { reset_at: number | null } | undefined;
    return row?.reset_at == null ? null : Number(row.reset_at);
  }

  /** Forgets someone who never signed in. People who have are deactivated instead. */
  removeInvited(id: string): boolean {
    this.db.prepare("DELETE FROM workspace_grants WHERE user_id = (SELECT id FROM users WHERE id = ? AND status = 'invited')").run(id);
    return Number(this.db.prepare("DELETE FROM users WHERE id = ? AND status = 'invited'").run(id).changes) > 0;
  }

  recordSignIn(id: string): void {
    this.db.prepare('UPDATE users SET last_sign_in_at = ? WHERE id = ?').run(new Date().toISOString(), id);
  }

  /** Replaces all of a user's grants. An empty list means "every workspace". */
  setGrants(userId: string, grants: WorkspaceGrant[]): void {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.prepare('DELETE FROM workspace_grants WHERE user_id = ?').run(userId);
      const insert = this.db.prepare('INSERT INTO workspace_grants (user_id, workspace, access) VALUES (?, ?, ?)');
      for (const g of grants) insert.run(userId, g.workspace, g.access);
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }
}
