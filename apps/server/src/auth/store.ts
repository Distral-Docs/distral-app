import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import type { Scope } from '@distral/shared';
import { migrate, type Migration } from '@distral/core';
import { UserStore } from './user-store.js';

/** Schema history for auth.db. Append only; see packages/core/src/migrations.ts. */
export const AUTH_MIGRATIONS: readonly Migration[] = [
  {
    version: 1,
    name: 'baseline (v0.1.0)',
    up: (db) =>
      db.exec(`
      CREATE TABLE IF NOT EXISTS oauth_clients (
        client_id TEXT PRIMARY KEY,
        client_secret_hash TEXT,
        client_name TEXT NOT NULL,
        redirect_uris_json TEXT NOT NULL,
        grant_types_json TEXT NOT NULL,
        token_endpoint_auth_method TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS oauth_auth_codes (
        code_hash TEXT PRIMARY KEY,
        client_id TEXT NOT NULL,
        redirect_uri TEXT NOT NULL,
        subject TEXT NOT NULL,
        scopes_json TEXT NOT NULL,
        workspaces_json TEXT NOT NULL,
        code_challenge TEXT NOT NULL,
        code_challenge_method TEXT NOT NULL,
        resource TEXT NOT NULL,
        expires_at INTEGER NOT NULL,
        used_at INTEGER
      );

      CREATE TABLE IF NOT EXISTS oauth_refresh_tokens (
        token_hash TEXT PRIMARY KEY,
        family_id TEXT NOT NULL,
        client_id TEXT NOT NULL,
        subject TEXT NOT NULL,
        scopes_json TEXT NOT NULL,
        workspaces_json TEXT NOT NULL,
        resource TEXT NOT NULL,
        expires_at INTEGER NOT NULL,
        revoked_at INTEGER,
        replaced_by_hash TEXT
      );

      CREATE INDEX IF NOT EXISTS idx_rt_family ON oauth_refresh_tokens(family_id);

      CREATE TABLE IF NOT EXISTS oauth_pending_oidc (
        state TEXT PRIMARY KEY,
        nonce TEXT NOT NULL,
        oidc_code_verifier TEXT NOT NULL,
        client_id TEXT NOT NULL,
        redirect_uri TEXT NOT NULL,
        client_state TEXT,
        client_code_challenge TEXT NOT NULL,
        scopes_json TEXT NOT NULL,
        resource TEXT NOT NULL,
        expires_at INTEGER NOT NULL
      );


      CREATE TABLE IF NOT EXISTS personal_access_tokens (
        id TEXT PRIMARY KEY,
        token_hash TEXT UNIQUE NOT NULL,
        label TEXT NOT NULL,
        subject TEXT NOT NULL,
        client_id TEXT NOT NULL,
        scopes_json TEXT NOT NULL,
        workspaces_json TEXT NOT NULL,
        task_policy_id TEXT,
        actor_type TEXT NOT NULL DEFAULT 'agent',
        created_at TEXT NOT NULL,
        expires_at INTEGER,
        revoked_at INTEGER
      );
      `),
  },
  {
    version: 2,
    name: 'web sessions (revocable sign-in)',
    up: (db) =>
      db.exec(`
      CREATE TABLE IF NOT EXISTS web_sessions (
        id TEXT PRIMARY KEY,
        subject TEXT NOT NULL,
        pat_id TEXT,
        password_fp TEXT,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        revoked_at INTEGER
      );
      CREATE INDEX IF NOT EXISTS idx_web_sessions_subject ON web_sessions(subject);
      `),
  },
  {
    version: 3,
    name: 'users, roles and workspace grants',
    up: (db) =>
      db.exec(`
        CREATE TABLE users (
          id TEXT PRIMARY KEY,
          subject TEXT UNIQUE,
          email TEXT,
          display_name TEXT,
          role TEXT NOT NULL CHECK (role IN ('owner', 'admin', 'editor', 'viewer')),
          status TEXT NOT NULL CHECK (status IN ('invited', 'active', 'deactivated')),
          invited_by TEXT,
          created_at TEXT NOT NULL,
          last_sign_in_at TEXT
        );
        CREATE UNIQUE INDEX idx_users_email ON users(lower(email)) WHERE email IS NOT NULL;

        CREATE TABLE workspace_grants (
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          workspace TEXT NOT NULL,
          access TEXT NOT NULL CHECK (access IN ('read', 'write')),
          PRIMARY KEY (user_id, workspace)
        );
      `),
  },
  {
    version: 4,
    name: 'server settings (admin switches such as the Distral Connect relay)',
    up: (db) =>
      db.exec(`
        CREATE TABLE server_settings (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          updated_by TEXT
        );
      `),
  },
  {
    version: 5,
    name: 'passwords for members added without a sign-in provider',
    up: (db) =>
      db.exec(`
        CREATE TABLE user_passwords (
          user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
          password_hash TEXT NOT NULL,
          must_change INTEGER NOT NULL,
          -- When someone else last set it, in epoch ms. AI tools linked before then stop working.
          reset_at INTEGER,
          updated_at TEXT NOT NULL
        );
      `),
  },
  {
    version: 6,
    name: 'pinned snapshot id on personal access tokens',
    up: (db) =>
      db.exec(`
        ALTER TABLE personal_access_tokens ADD COLUMN pinned_snapshot_id TEXT;
      `),
  },
];


/** Client ids issued from the admin screen (confidential clients for connectors such as Gemini Enterprise). */
export const ADMIN_CLIENT_PREFIX = 'dst_app_';

export interface OAuthClientRecord {
  client_id: string;
  client_secret_hash: string | null;
  client_name: string;
  redirect_uris: string[];
  grant_types: string[];
  token_endpoint_auth_method: 'none' | 'client_secret_post' | 'client_secret_basic';
  created_at: string;
}

export interface AuthCodeRecord {
  code_hash: string;
  client_id: string;
  redirect_uri: string;
  subject: string;
  scopes: Scope[];
  workspaces: string[];
  code_challenge: string;
  code_challenge_method: 'S256';
  resource: string;
  expires_at: number;
  used_at: number | null;
}

export interface RefreshTokenRecord {
  token_hash: string;
  family_id: string;
  client_id: string;
  subject: string;
  scopes: Scope[];
  workspaces: string[];
  resource: string;
  expires_at: number;
  revoked_at: number | null;
  replaced_by_hash: string | null;
}

export interface PendingOidcRecord {
  state: string;
  nonce: string;
  oidc_code_verifier: string;
  client_id: string;
  redirect_uri: string;
  client_state: string | null;
  client_code_challenge: string;
  scopes: Scope[];
  resource: string;
  expires_at: number;
}

export interface WebSessionRecord {
  id: string;
  subject: string;
  /** Set when the session was opened with a PAT. */
  pat_id: string | null;
  /** Set when the session was opened with the local admin password: a keyed hash of that password. */
  password_fp: string | null;
  created_at: number;
  expires_at: number;
  revoked_at: number | null;
}

export interface PatRecord {
  id: string;
  token_hash: string;
  label: string;
  subject: string;
  client_id: string;
  scopes: Scope[];
  workspaces: string[];
  task_policy_id: string | null;
  pinned_snapshot_id: string | null;
  actor_type: 'agent' | 'human';
  created_at: string;
  expires_at: number | null;
  revoked_at: number | null;
}

export class AuthStore {
  readonly db: DatabaseSync;

  constructor(dbPath: string) {
    if (dbPath !== ':memory:') {
      fs.mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    this.users = new UserStore(this.db);
  }

  /** People who can sign in, their roles and workspace grants. */
  readonly users: UserStore;

  init(): void {
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;
    `);
    migrate(this.db, 'auth', AUTH_MIGRATIONS);
  }

  saveClient(client: OAuthClientRecord): void {
    this.db
      .prepare(
        `INSERT INTO oauth_clients (client_id, client_secret_hash, client_name, redirect_uris_json, grant_types_json, token_endpoint_auth_method, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        client.client_id,
        client.client_secret_hash,
        client.client_name,
        JSON.stringify(client.redirect_uris),
        JSON.stringify(client.grant_types),
        client.token_endpoint_auth_method,
        client.created_at,
      );
  }

  /** Insert or refresh a client record (used for metadata-document clients, keyed by their URL). */
  upsertClient(client: OAuthClientRecord): void {
    this.db
      .prepare(
        `INSERT INTO oauth_clients (client_id, client_secret_hash, client_name, redirect_uris_json, grant_types_json, token_endpoint_auth_method, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(client_id) DO UPDATE SET client_name = excluded.client_name, redirect_uris_json = excluded.redirect_uris_json,
           grant_types_json = excluded.grant_types_json, token_endpoint_auth_method = excluded.token_endpoint_auth_method`,
      )
      .run(
        client.client_id,
        client.client_secret_hash,
        client.client_name,
        JSON.stringify(client.redirect_uris),
        JSON.stringify(client.grant_types),
        client.token_endpoint_auth_method,
        client.created_at,
      );
  }

  countClientsCreatedSince(sinceIso: string): number {
    const row = this.db.prepare('SELECT COUNT(*) AS n FROM oauth_clients WHERE created_at >= ?').get(sinceIso) as
      | { n: number }
      | undefined;
    return Number(row?.n ?? 0);
  }

  getClient(clientId: string): OAuthClientRecord | null {
    const row = this.db
      .prepare('SELECT * FROM oauth_clients WHERE client_id = ?')
      .get(clientId) as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      client_id: String(row.client_id),
      client_secret_hash: row.client_secret_hash ? String(row.client_secret_hash) : null,
      client_name: String(row.client_name),
      redirect_uris: JSON.parse(String(row.redirect_uris_json)) as string[],
      grant_types: JSON.parse(String(row.grant_types_json)) as string[],
      token_endpoint_auth_method: String(
        row.token_endpoint_auth_method,
      ) as OAuthClientRecord['token_endpoint_auth_method'],
      created_at: String(row.created_at),
    };
  }

  /** Clients whose id starts with `prefix`, newest first. Secrets are never returned. */
  listClients(prefix: string): Array<Omit<OAuthClientRecord, 'client_secret_hash'>> {
    const rows = this.db
      .prepare(
        "SELECT * FROM oauth_clients WHERE substr(client_id, 1, length(?)) = ? ORDER BY created_at DESC",
      )
      .all(prefix, prefix) as Array<Record<string, unknown>>;
    return rows.map((row) => ({
      client_id: String(row.client_id),
      client_name: String(row.client_name),
      redirect_uris: JSON.parse(String(row.redirect_uris_json)) as string[],
      grant_types: JSON.parse(String(row.grant_types_json)) as string[],
      token_endpoint_auth_method: String(
        row.token_endpoint_auth_method,
      ) as OAuthClientRecord['token_endpoint_auth_method'],
      created_at: String(row.created_at),
    }));
  }

  /**
   * Remove a client along with its pending authorization codes and refresh tokens, so it can
   * neither finish a sign-in nor refresh. Access tokens already issued run out at their expiry.
   */
  deleteClient(clientId: string): boolean {
    this.db.exec('BEGIN');
    try {
      this.db.prepare('DELETE FROM oauth_auth_codes WHERE client_id = ?').run(clientId);
      this.db.prepare('DELETE FROM oauth_refresh_tokens WHERE client_id = ?').run(clientId);
      const res = this.db.prepare('DELETE FROM oauth_clients WHERE client_id = ?').run(clientId);
      this.db.exec('COMMIT');
      return Number(res.changes) > 0;
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  saveAuthCode(record: Omit<AuthCodeRecord, 'used_at'>): void {
    this.db
      .prepare(
        `INSERT INTO oauth_auth_codes (code_hash, client_id, redirect_uri, subject, scopes_json, workspaces_json, code_challenge, code_challenge_method, resource, expires_at, used_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
      )
      .run(
        record.code_hash,
        record.client_id,
        record.redirect_uri,
        record.subject,
        JSON.stringify(record.scopes),
        JSON.stringify(record.workspaces),
        record.code_challenge,
        record.code_challenge_method,
        record.resource,
        record.expires_at,
      );
  }

  consumeAuthCode(codeHash: string): AuthCodeRecord | null {
    const row = this.db
      .prepare('SELECT * FROM oauth_auth_codes WHERE code_hash = ?')
      .get(codeHash) as Record<string, unknown> | undefined;
    if (!row) return null;

    if (row.used_at !== null && row.used_at !== undefined) {
      return {
        code_hash: String(row.code_hash),
        client_id: String(row.client_id),
        redirect_uri: String(row.redirect_uri),
        subject: String(row.subject),
        scopes: JSON.parse(String(row.scopes_json)) as Scope[],
        workspaces: JSON.parse(String(row.workspaces_json)) as string[],
        code_challenge: String(row.code_challenge),
        code_challenge_method: 'S256',
        resource: String(row.resource),
        expires_at: Number(row.expires_at),
        used_at: Number(row.used_at),
      };
    }

    const now = Date.now();
    this.db
      .prepare('UPDATE oauth_auth_codes SET used_at = ? WHERE code_hash = ? AND used_at IS NULL')
      .run(now, codeHash);

    return {
      code_hash: String(row.code_hash),
      client_id: String(row.client_id),
      redirect_uri: String(row.redirect_uri),
      subject: String(row.subject),
      scopes: JSON.parse(String(row.scopes_json)) as Scope[],
      workspaces: JSON.parse(String(row.workspaces_json)) as string[],
      code_challenge: String(row.code_challenge),
      code_challenge_method: 'S256',
      resource: String(row.resource),
      expires_at: Number(row.expires_at),
      used_at: null,
    };
  }

  saveRefreshToken(record: Omit<RefreshTokenRecord, 'revoked_at' | 'replaced_by_hash'>): void {
    this.db
      .prepare(
        `INSERT INTO oauth_refresh_tokens (token_hash, family_id, client_id, subject, scopes_json, workspaces_json, resource, expires_at, revoked_at, replaced_by_hash)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL)`,
      )
      .run(
        record.token_hash,
        record.family_id,
        record.client_id,
        record.subject,
        JSON.stringify(record.scopes),
        JSON.stringify(record.workspaces),
        record.resource,
        record.expires_at,
      );
  }

  getRefreshToken(tokenHash: string): RefreshTokenRecord | null {
    const row = this.db
      .prepare('SELECT * FROM oauth_refresh_tokens WHERE token_hash = ?')
      .get(tokenHash) as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      token_hash: String(row.token_hash),
      family_id: String(row.family_id),
      client_id: String(row.client_id),
      subject: String(row.subject),
      scopes: JSON.parse(String(row.scopes_json)) as Scope[],
      workspaces: JSON.parse(String(row.workspaces_json)) as string[],
      resource: String(row.resource),
      expires_at: Number(row.expires_at),
      revoked_at: row.revoked_at !== null && row.revoked_at !== undefined ? Number(row.revoked_at) : null,
      replaced_by_hash: row.replaced_by_hash ? String(row.replaced_by_hash) : null,
    };
  }

  /** Every client's id and redirect URIs, for policies that match clients by where they send people. */
  listClientRedirects(): Array<{ client_id: string; redirect_uris: string[] }> {
    const rows = this.db.prepare('SELECT client_id, redirect_uris_json FROM oauth_clients').all() as Array<Record<string, unknown>>;
    return rows.map((row) => ({ client_id: String(row.client_id), redirect_uris: JSON.parse(String(row.redirect_uris_json)) as string[] }));
  }

  /** Revokes every live refresh token of these clients. Returns how many were revoked. */
  revokeRefreshTokensForClients(clientIds: string[]): number {
    let n = 0;
    const stmt = this.db.prepare('UPDATE oauth_refresh_tokens SET revoked_at = ? WHERE client_id = ? AND revoked_at IS NULL');
    for (const id of clientIds) n += Number(stmt.run(Date.now(), id).changes);
    return n;
  }

  /** Disconnects every AI tool someone linked. Returns how many tokens that ended. */
  revokeRefreshTokensForSubject(subject: string): number {
    this.db.prepare('DELETE FROM oauth_auth_codes WHERE subject = ?').run(subject);
    const res = this.db
      .prepare('UPDATE oauth_refresh_tokens SET revoked_at = ? WHERE subject = ? AND revoked_at IS NULL')
      .run(Date.now(), subject);
    return Number(res.changes);
  }

  getSetting(key: string): { value: string; updated_at: string; updated_by: string | null } | null {
    const row = this.db.prepare('SELECT value, updated_at, updated_by FROM server_settings WHERE key = ?').get(key) as
      | Record<string, unknown>
      | undefined;
    if (!row) return null;
    return { value: String(row.value), updated_at: String(row.updated_at), updated_by: row.updated_by == null ? null : String(row.updated_by) };
  }

  setSetting(key: string, value: string, updatedBy: string | null): void {
    this.db
      .prepare(
        `INSERT INTO server_settings (key, value, updated_at, updated_by) VALUES (?, ?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
      )
      .run(key, value, new Date().toISOString(), updatedBy);
  }

  rotateRefreshToken(oldHash: string, newHash: string): void {
    this.db
      .prepare('UPDATE oauth_refresh_tokens SET revoked_at = ?, replaced_by_hash = ? WHERE token_hash = ?')
      .run(Date.now(), newHash, oldHash);
  }

  revokeRefreshTokenFamily(familyId: string): void {
    this.db
      .prepare('UPDATE oauth_refresh_tokens SET revoked_at = COALESCE(revoked_at, ?) WHERE family_id = ?')
      .run(Date.now(), familyId);
  }

  revokeRefreshToken(tokenHash: string): void {
    this.db
      .prepare('UPDATE oauth_refresh_tokens SET revoked_at = COALESCE(revoked_at, ?) WHERE token_hash = ?')
      .run(Date.now(), tokenHash);
  }

  savePendingOidc(record: PendingOidcRecord): void {
    this.db
      .prepare(
        `INSERT INTO oauth_pending_oidc (state, nonce, oidc_code_verifier, client_id, redirect_uri, client_state, client_code_challenge, scopes_json, resource, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        record.state,
        record.nonce,
        record.oidc_code_verifier,
        record.client_id,
        record.redirect_uri,
        record.client_state,
        record.client_code_challenge,
        JSON.stringify(record.scopes),
        record.resource,
        record.expires_at,
      );
  }

  consumePendingOidc(state: string): PendingOidcRecord | null {
    const row = this.db
      .prepare('SELECT * FROM oauth_pending_oidc WHERE state = ?')
      .get(state) as Record<string, unknown> | undefined;
    if (!row) return null;
    this.db.prepare('DELETE FROM oauth_pending_oidc WHERE state = ?').run(state);
    return {
      state: String(row.state),
      nonce: String(row.nonce),
      oidc_code_verifier: String(row.oidc_code_verifier),
      client_id: String(row.client_id),
      redirect_uri: String(row.redirect_uri),
      client_state: row.client_state ? String(row.client_state) : null,
      client_code_challenge: String(row.client_code_challenge),
      scopes: JSON.parse(String(row.scopes_json)) as Scope[],
      resource: String(row.resource),
      expires_at: Number(row.expires_at),
    };
  }

  savePat(record: Omit<PatRecord, 'revoked_at'>): void {
    this.db
      .prepare(
        `INSERT OR IGNORE INTO personal_access_tokens (id, token_hash, label, subject, client_id, scopes_json, workspaces_json, task_policy_id, pinned_snapshot_id, actor_type, created_at, expires_at, revoked_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
      )
      .run(
        record.id,
        record.token_hash,
        record.label,
        record.subject,
        record.client_id,
        JSON.stringify(record.scopes),
        JSON.stringify(record.workspaces),
        record.task_policy_id,
        record.pinned_snapshot_id,
        record.actor_type,
        record.created_at,
        record.expires_at,
      );
  }

  findPatByHash(tokenHash: string): PatRecord | null {
    const row = this.db
      .prepare('SELECT * FROM personal_access_tokens WHERE token_hash = ?')
      .get(tokenHash) as Record<string, unknown> | undefined;
    return row ? this.rowToPat(row) : null;
  }

  findPatById(id: string): PatRecord | null {
    const row = this.db
      .prepare('SELECT * FROM personal_access_tokens WHERE id = ?')
      .get(id) as Record<string, unknown> | undefined;
    return row ? this.rowToPat(row) : null;
  }

  private rowToPat(row: Record<string, unknown>): PatRecord {
    return {
      id: String(row.id),
      token_hash: String(row.token_hash),
      label: String(row.label),
      subject: String(row.subject),
      client_id: String(row.client_id),
      scopes: JSON.parse(String(row.scopes_json)) as Scope[],
      workspaces: JSON.parse(String(row.workspaces_json)) as string[],
      task_policy_id: row.task_policy_id ? String(row.task_policy_id) : null,
      pinned_snapshot_id: row.pinned_snapshot_id ? String(row.pinned_snapshot_id) : null,
      actor_type: (row.actor_type === 'human' ? 'human' : 'agent'),
      created_at: String(row.created_at),
      expires_at: row.expires_at !== null && row.expires_at !== undefined ? Number(row.expires_at) : null,
      revoked_at: row.revoked_at !== null && row.revoked_at !== undefined ? Number(row.revoked_at) : null,
    };
  }

  listPats(): Array<Omit<PatRecord, 'token_hash'>> {
    const rows = this.db
      .prepare(
        'SELECT id, label, subject, client_id, scopes_json, workspaces_json, task_policy_id, pinned_snapshot_id, actor_type, created_at, expires_at, revoked_at FROM personal_access_tokens ORDER BY created_at DESC',
      )
      .all() as Array<Record<string, unknown>>;
    return rows.map((row) => ({
      id: String(row.id),
      label: String(row.label),
      subject: String(row.subject),
      client_id: String(row.client_id),
      scopes: JSON.parse(String(row.scopes_json)) as Scope[],
      workspaces: JSON.parse(String(row.workspaces_json)) as string[],
      task_policy_id: row.task_policy_id ? String(row.task_policy_id) : null,
      pinned_snapshot_id: row.pinned_snapshot_id ? String(row.pinned_snapshot_id) : null,
      actor_type: row.actor_type === 'human' ? 'human' : 'agent',
      created_at: String(row.created_at),
      expires_at:
        row.expires_at !== null && row.expires_at !== undefined ? Number(row.expires_at) : null,
      revoked_at:
        row.revoked_at !== null && row.revoked_at !== undefined ? Number(row.revoked_at) : null,
    }));
  }

  revokePat(id: string): boolean {
    const res = this.db
      .prepare(
        'UPDATE personal_access_tokens SET revoked_at = COALESCE(revoked_at, ?) WHERE id = ?',
      )
      .run(Date.now(), id);
    return Number(res.changes) > 0;
  }

  saveWebSession(record: Omit<WebSessionRecord, 'revoked_at'>): void {
    // Drop sessions that ended more than a day ago so the table stays small.
    this.db.prepare('DELETE FROM web_sessions WHERE expires_at < ?').run(Date.now() - 24 * 60 * 60 * 1000);
    this.db
      .prepare(
        `INSERT INTO web_sessions (id, subject, pat_id, password_fp, created_at, expires_at, revoked_at)
         VALUES (?, ?, ?, ?, ?, ?, NULL)`,
      )
      .run(record.id, record.subject, record.pat_id, record.password_fp, record.created_at, record.expires_at);
  }

  findWebSession(id: string): WebSessionRecord | null {
    const row = this.db.prepare('SELECT * FROM web_sessions WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    if (!row) return null;
    return {
      id: String(row.id),
      subject: String(row.subject),
      pat_id: row.pat_id ? String(row.pat_id) : null,
      password_fp: row.password_fp ? String(row.password_fp) : null,
      created_at: Number(row.created_at),
      expires_at: Number(row.expires_at),
      revoked_at: row.revoked_at !== null && row.revoked_at !== undefined ? Number(row.revoked_at) : null,
    };
  }

  revokeWebSession(id: string): boolean {
    const res = this.db
      .prepare('UPDATE web_sessions SET revoked_at = COALESCE(revoked_at, ?) WHERE id = ?')
      .run(Date.now(), id);
    return Number(res.changes) > 0;
  }

  /** Ends every open session of one person ("sign out everywhere"). Returns how many were open. */
  /** Revokes every access token issued to `subject`; returns how many. */
  revokePatsForSubject(subject: string): number {
    const res = this.db
      .prepare('UPDATE personal_access_tokens SET revoked_at = ? WHERE subject = ? AND revoked_at IS NULL')
      .run(Date.now(), subject);
    return Number(res.changes);
  }

  revokeWebSessionsForSubject(subject: string): number {
    const res = this.db
      .prepare('UPDATE web_sessions SET revoked_at = ? WHERE subject = ? AND revoked_at IS NULL AND expires_at > ?')
      .run(Date.now(), subject, Date.now());
    return Number(res.changes);
  }

  close(): void {
    this.db.close();
  }
}
