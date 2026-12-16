import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { rowToAuthRequest, rowToBackendClient, rowToClient, rowToCode, rowToLink, rowToRefresh, type Row } from './store-rows.js';

/** An AI client (Claude, ChatGPT, ...) registered with the gateway through dynamic registration. */
export interface ClientRecord {
  client_id: string;
  client_secret_hash: string | null;
  client_name: string;
  redirect_uris: string[];
  token_endpoint_auth_method: 'none' | 'client_secret_post' | 'client_secret_basic';
  created_at: number;
}

/** A sign-in in progress: the client's request, then the gateway's own request to the person's Distral. */
export interface AuthRequestRecord {
  id: string;
  client_id: string;
  redirect_uri: string;
  code_challenge: string;
  client_state: string | null;
  expires_at: number;
  workspace: string | null;
  backend_base: string | null;
  backend_state: string | null;
  backend_verifier_enc: string | null;
}

/** The gateway's own registration at one Distral server. */
export interface BackendClientRecord {
  backend_base: string;
  client_id: string;
  client_secret_enc: string | null;
  registered_at: number;
}

/** One person's connection from one AI client to one Distral server. Bodies are never stored. */
export interface LinkRecord {
  id: string;
  client_id: string;
  backend_base: string;
  workspace: string;
  refresh_token_enc: string;
  /** The current Distral access token, sealed like the refresh token, so every gateway instance can use it. */
  access_token_enc: string | null;
  access_expires_at: number | null;
  created_at: number;
  last_used_at: number | null;
}

export interface CodeRecord {
  code_hash: string;
  client_id: string;
  redirect_uri: string;
  code_challenge: string;
  link_id: string;
  expires_at: number;
  used_at: number | null;
}

export interface RefreshRecord {
  token_hash: string;
  family_id: string;
  client_id: string;
  link_id: string;
  expires_at: number;
  revoked_at: number | null;
}

/**
 * Where the gateway keeps clients, sign-ins in progress, links and its own tokens. SQLite serves
 * one instance (tests, self-hosting); Postgres serves Cloud Run, where many instances share it.
 * Every method that decides "first one wins" (codes, refresh rotation, callbacks, registrations)
 * does so in a single statement, so it stays correct across instances.
 */
export interface GatewayStore {
  close(): Promise<void>;

  saveClient(c: ClientRecord): Promise<void>;
  getClient(clientId: string): Promise<ClientRecord | null>;

  saveAuthRequest(r: AuthRequestRecord): Promise<void>;
  getAuthRequest(id: string): Promise<AuthRequestRecord | null>;
  setAuthRequestBackend(id: string, v: { workspace: string; backend_base: string; backend_state: string; backend_verifier_enc: string }): Promise<void>;
  /** Looks up a sign-in by the state the gateway sent to Distral, and removes it so it can't be replayed. */
  takeAuthRequestByBackendState(state: string): Promise<AuthRequestRecord | null>;

  getBackendClient(base: string): Promise<BackendClientRecord | null>;
  /** Saves a registration unless one already exists, and returns whichever is stored. */
  saveBackendClientIfAbsent(r: BackendClientRecord): Promise<BackendClientRecord>;
  deleteBackendClient(base: string): Promise<void>;

  saveLink(l: LinkRecord): Promise<void>;
  getLink(id: string): Promise<LinkRecord | null>;
  updateLinkTokens(id: string, v: { refresh_token_enc: string; access_token_enc: string; access_expires_at: number }): Promise<void>;
  touchLink(id: string): Promise<void>;
  /** Removes a link; its gateway codes and refresh tokens go with it. */
  deleteLink(id: string): Promise<void>;
  /**
   * Runs fn while no other caller, in this instance or another, holds the same link. The relay
   * refreshes a link's Distral token inside it, so two instances never spend one refresh token.
   */
  withLinkLock<T>(id: string, fn: () => Promise<T>): Promise<T>;

  saveCode(c: Omit<CodeRecord, 'used_at'>): Promise<void>;
  /** Marks a code used and returns it as it was before, or null if unknown. Only one caller ever sees used_at null. */
  consumeCode(hash: string): Promise<CodeRecord | null>;

  saveRefresh(r: Omit<RefreshRecord, 'revoked_at'>): Promise<void>;
  /** A refresh token; revoked_at is also set when its whole family was revoked. */
  getRefresh(hash: string): Promise<RefreshRecord | null>;
  /** Revokes a live refresh token and returns true, or returns false if it or its family was already revoked. */
  claimRefresh(hash: string): Promise<boolean>;
  /** Revokes every token in the family, including any a concurrent rotation saves afterwards. */
  revokeRefreshFamily(familyId: string): Promise<void>;
}

const SCHEMA = `
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;
  CREATE TABLE IF NOT EXISTS clients (
    client_id TEXT PRIMARY KEY,
    client_secret_hash TEXT,
    client_name TEXT NOT NULL,
    redirect_uris_json TEXT NOT NULL,
    token_endpoint_auth_method TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS auth_requests (
    id TEXT PRIMARY KEY,
    client_id TEXT NOT NULL,
    redirect_uri TEXT NOT NULL,
    code_challenge TEXT NOT NULL,
    client_state TEXT,
    expires_at INTEGER NOT NULL,
    workspace TEXT,
    backend_base TEXT,
    backend_state TEXT UNIQUE,
    backend_verifier_enc TEXT
  );
  CREATE TABLE IF NOT EXISTS backend_clients (
    backend_base TEXT PRIMARY KEY,
    client_id TEXT NOT NULL,
    client_secret_enc TEXT,
    registered_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS links (
    id TEXT PRIMARY KEY,
    client_id TEXT NOT NULL,
    backend_base TEXT NOT NULL,
    workspace TEXT NOT NULL,
    refresh_token_enc TEXT NOT NULL,
    access_token_enc TEXT,
    access_expires_at INTEGER,
    created_at INTEGER NOT NULL,
    last_used_at INTEGER
  );
  CREATE TABLE IF NOT EXISTS codes (
    code_hash TEXT PRIMARY KEY,
    client_id TEXT NOT NULL,
    redirect_uri TEXT NOT NULL,
    code_challenge TEXT NOT NULL,
    link_id TEXT NOT NULL REFERENCES links(id) ON DELETE CASCADE,
    expires_at INTEGER NOT NULL,
    used_at INTEGER
  );
  CREATE TABLE IF NOT EXISTS refresh_tokens (
    token_hash TEXT PRIMARY KEY,
    family_id TEXT NOT NULL,
    client_id TEXT NOT NULL,
    link_id TEXT NOT NULL REFERENCES links(id) ON DELETE CASCADE,
    expires_at INTEGER NOT NULL,
    revoked_at INTEGER
  );
  CREATE INDEX IF NOT EXISTS idx_refresh_family ON refresh_tokens(family_id);
  CREATE TABLE IF NOT EXISTS refresh_families (
    family_id TEXT PRIMARY KEY,
    revoked_at INTEGER NOT NULL
  );
`;

/** SQLite store for a single gateway instance. Locks are in-process, which is enough with one writer. */
export class SqliteGatewayStore implements GatewayStore {
  readonly db: DatabaseSync;
  private readonly locks = new Map<string, Promise<unknown>>();

  constructor(dbPath: string) {
    if (dbPath !== ':memory:') fs.mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true });
    this.db = new DatabaseSync(dbPath);
    this.db.exec(SCHEMA);
    // Databases made before the shared access token columns existed.
    const cols = (this.db.prepare('PRAGMA table_info(links)').all() as Row[]).map((r) => String(r.name));
    if (!cols.includes('access_token_enc')) this.db.exec('ALTER TABLE links ADD COLUMN access_token_enc TEXT');
    if (!cols.includes('access_expires_at')) this.db.exec('ALTER TABLE links ADD COLUMN access_expires_at INTEGER');
  }

  private one(sql: string, ...args: (string | number | null)[]): Row | undefined {
    return this.db.prepare(sql).get(...args) as Row | undefined;
  }

  private run(sql: string, ...args: (string | number | null)[]): void {
    this.db.prepare(sql).run(...args);
  }

  async close(): Promise<void> {
    this.db.close();
  }

  async saveClient(c: ClientRecord): Promise<void> {
    this.run(
      'INSERT INTO clients (client_id, client_secret_hash, client_name, redirect_uris_json, token_endpoint_auth_method, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      c.client_id, c.client_secret_hash, c.client_name, JSON.stringify(c.redirect_uris), c.token_endpoint_auth_method, c.created_at,
    );
  }

  async getClient(clientId: string): Promise<ClientRecord | null> {
    return rowToClient(this.one('SELECT * FROM clients WHERE client_id = ?', clientId));
  }

  async saveAuthRequest(r: AuthRequestRecord): Promise<void> {
    this.run('DELETE FROM auth_requests WHERE expires_at < ?', Date.now());
    this.run(
      `INSERT INTO auth_requests (id, client_id, redirect_uri, code_challenge, client_state, expires_at, workspace, backend_base, backend_state, backend_verifier_enc)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      r.id, r.client_id, r.redirect_uri, r.code_challenge, r.client_state, r.expires_at, r.workspace, r.backend_base, r.backend_state, r.backend_verifier_enc,
    );
  }

  async getAuthRequest(id: string): Promise<AuthRequestRecord | null> {
    return rowToAuthRequest(this.one('SELECT * FROM auth_requests WHERE id = ?', id));
  }

  async setAuthRequestBackend(id: string, v: { workspace: string; backend_base: string; backend_state: string; backend_verifier_enc: string }): Promise<void> {
    this.run(
      'UPDATE auth_requests SET workspace = ?, backend_base = ?, backend_state = ?, backend_verifier_enc = ? WHERE id = ?',
      v.workspace, v.backend_base, v.backend_state, v.backend_verifier_enc, id,
    );
  }

  async takeAuthRequestByBackendState(state: string): Promise<AuthRequestRecord | null> {
    return rowToAuthRequest(this.one('DELETE FROM auth_requests WHERE backend_state = ? RETURNING *', state));
  }

  async getBackendClient(base: string): Promise<BackendClientRecord | null> {
    return rowToBackendClient(this.one('SELECT * FROM backend_clients WHERE backend_base = ?', base));
  }

  async saveBackendClientIfAbsent(r: BackendClientRecord): Promise<BackendClientRecord> {
    this.run(
      'INSERT INTO backend_clients (backend_base, client_id, client_secret_enc, registered_at) VALUES (?, ?, ?, ?) ON CONFLICT(backend_base) DO NOTHING',
      r.backend_base, r.client_id, r.client_secret_enc, r.registered_at,
    );
    return (await this.getBackendClient(r.backend_base)) ?? r;
  }

  async deleteBackendClient(base: string): Promise<void> {
    this.run('DELETE FROM backend_clients WHERE backend_base = ?', base);
  }

  async saveLink(l: LinkRecord): Promise<void> {
    this.run(
      `INSERT INTO links (id, client_id, backend_base, workspace, refresh_token_enc, access_token_enc, access_expires_at, created_at, last_used_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      l.id, l.client_id, l.backend_base, l.workspace, l.refresh_token_enc, l.access_token_enc, l.access_expires_at, l.created_at, l.last_used_at,
    );
  }

  async getLink(id: string): Promise<LinkRecord | null> {
    return rowToLink(this.one('SELECT * FROM links WHERE id = ?', id));
  }

  async updateLinkTokens(id: string, v: { refresh_token_enc: string; access_token_enc: string; access_expires_at: number }): Promise<void> {
    this.run('UPDATE links SET refresh_token_enc = ?, access_token_enc = ?, access_expires_at = ? WHERE id = ?', v.refresh_token_enc, v.access_token_enc, v.access_expires_at, id);
  }

  async touchLink(id: string): Promise<void> {
    this.run('UPDATE links SET last_used_at = ? WHERE id = ?', Date.now(), id);
  }

  async deleteLink(id: string): Promise<void> {
    this.run('DELETE FROM links WHERE id = ?', id);
  }

  async withLinkLock<T>(id: string, fn: () => Promise<T>): Promise<T> {
    const before = this.locks.get(id) ?? Promise.resolve();
    const run = before.catch(() => undefined).then(fn);
    const tail = run.catch(() => undefined);
    this.locks.set(id, tail);
    try {
      return await run;
    } finally {
      if (this.locks.get(id) === tail) this.locks.delete(id);
    }
  }

  async saveCode(c: Omit<CodeRecord, 'used_at'>): Promise<void> {
    this.run(
      'INSERT INTO codes (code_hash, client_id, redirect_uri, code_challenge, link_id, expires_at, used_at) VALUES (?, ?, ?, ?, ?, ?, NULL)',
      c.code_hash, c.client_id, c.redirect_uri, c.code_challenge, c.link_id, c.expires_at,
    );
  }

  async consumeCode(hash: string): Promise<CodeRecord | null> {
    const first = this.one('UPDATE codes SET used_at = ? WHERE code_hash = ? AND used_at IS NULL RETURNING *', Date.now(), hash);
    if (first) return { ...rowToCode(first)!, used_at: null };
    return rowToCode(this.one('SELECT * FROM codes WHERE code_hash = ?', hash));
  }

  async saveRefresh(r: Omit<RefreshRecord, 'revoked_at'>): Promise<void> {
    this.run(
      'INSERT INTO refresh_tokens (token_hash, family_id, client_id, link_id, expires_at, revoked_at) VALUES (?, ?, ?, ?, ?, NULL)',
      r.token_hash, r.family_id, r.client_id, r.link_id, r.expires_at,
    );
  }

  async getRefresh(hash: string): Promise<RefreshRecord | null> {
    return rowToRefresh(
      this.one(
        `SELECT r.token_hash, r.family_id, r.client_id, r.link_id, r.expires_at, COALESCE(r.revoked_at, f.revoked_at) AS revoked_at
         FROM refresh_tokens r LEFT JOIN refresh_families f ON f.family_id = r.family_id WHERE r.token_hash = ?`,
        hash,
      ),
    );
  }

  async claimRefresh(hash: string): Promise<boolean> {
    return !!this.one(
      `UPDATE refresh_tokens SET revoked_at = ? WHERE token_hash = ? AND revoked_at IS NULL
       AND NOT EXISTS (SELECT 1 FROM refresh_families f WHERE f.family_id = refresh_tokens.family_id) RETURNING token_hash`,
      Date.now(),
      hash,
    );
  }

  async revokeRefreshFamily(familyId: string): Promise<void> {
    const now = Date.now();
    // The family mark also covers a token that a concurrent rotation is still about to save.
    this.run('INSERT INTO refresh_families (family_id, revoked_at) VALUES (?, ?) ON CONFLICT(family_id) DO NOTHING', familyId, now);
    this.run('UPDATE refresh_tokens SET revoked_at = COALESCE(revoked_at, ?) WHERE family_id = ?', now, familyId);
  }
}
