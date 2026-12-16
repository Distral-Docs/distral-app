import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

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
`;

const num = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));
const str = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));

export class GatewayStore {
  readonly db: DatabaseSync;

  constructor(dbPath: string) {
    if (dbPath !== ':memory:') fs.mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true });
    this.db = new DatabaseSync(dbPath);
    this.db.exec(SCHEMA);
  }

  close(): void {
    this.db.close();
  }

  // ---- clients ----
  saveClient(c: ClientRecord): void {
    this.db
      .prepare(
        'INSERT INTO clients (client_id, client_secret_hash, client_name, redirect_uris_json, token_endpoint_auth_method, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      )
      .run(c.client_id, c.client_secret_hash, c.client_name, JSON.stringify(c.redirect_uris), c.token_endpoint_auth_method, c.created_at);
  }

  getClient(clientId: string): ClientRecord | null {
    const r = this.db.prepare('SELECT * FROM clients WHERE client_id = ?').get(clientId) as Record<string, unknown> | undefined;
    if (!r) return null;
    return {
      client_id: String(r.client_id),
      client_secret_hash: str(r.client_secret_hash),
      client_name: String(r.client_name),
      redirect_uris: JSON.parse(String(r.redirect_uris_json)) as string[],
      token_endpoint_auth_method: String(r.token_endpoint_auth_method) as ClientRecord['token_endpoint_auth_method'],
      created_at: Number(r.created_at),
    };
  }

  // ---- sign-ins in progress ----
  saveAuthRequest(r: AuthRequestRecord): void {
    this.db.prepare('DELETE FROM auth_requests WHERE expires_at < ?').run(Date.now());
    this.db
      .prepare(
        `INSERT INTO auth_requests (id, client_id, redirect_uri, code_challenge, client_state, expires_at, workspace, backend_base, backend_state, backend_verifier_enc)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(r.id, r.client_id, r.redirect_uri, r.code_challenge, r.client_state, r.expires_at, r.workspace, r.backend_base, r.backend_state, r.backend_verifier_enc);
  }

  private authRequest(r: Record<string, unknown> | undefined): AuthRequestRecord | null {
    if (!r || Number(r.expires_at) < Date.now()) return null;
    return {
      id: String(r.id),
      client_id: String(r.client_id),
      redirect_uri: String(r.redirect_uri),
      code_challenge: String(r.code_challenge),
      client_state: str(r.client_state),
      expires_at: Number(r.expires_at),
      workspace: str(r.workspace),
      backend_base: str(r.backend_base),
      backend_state: str(r.backend_state),
      backend_verifier_enc: str(r.backend_verifier_enc),
    };
  }

  getAuthRequest(id: string): AuthRequestRecord | null {
    return this.authRequest(this.db.prepare('SELECT * FROM auth_requests WHERE id = ?').get(id) as Record<string, unknown> | undefined);
  }

  setAuthRequestBackend(id: string, v: { workspace: string; backend_base: string; backend_state: string; backend_verifier_enc: string }): void {
    this.db
      .prepare('UPDATE auth_requests SET workspace = ?, backend_base = ?, backend_state = ?, backend_verifier_enc = ? WHERE id = ?')
      .run(v.workspace, v.backend_base, v.backend_state, v.backend_verifier_enc, id);
  }

  /** Looks up a sign-in by the state the gateway sent to Distral, and removes it so it can't be replayed. */
  takeAuthRequestByBackendState(state: string): AuthRequestRecord | null {
    const row = this.db.prepare('SELECT * FROM auth_requests WHERE backend_state = ?').get(state) as Record<string, unknown> | undefined;
    if (row) this.db.prepare('DELETE FROM auth_requests WHERE id = ?').run(String(row.id));
    return this.authRequest(row);
  }

  // ---- the gateway's registrations at Distral servers ----
  getBackendClient(base: string): BackendClientRecord | null {
    const r = this.db.prepare('SELECT * FROM backend_clients WHERE backend_base = ?').get(base) as Record<string, unknown> | undefined;
    if (!r) return null;
    return {
      backend_base: String(r.backend_base),
      client_id: String(r.client_id),
      client_secret_enc: str(r.client_secret_enc),
      registered_at: Number(r.registered_at),
    };
  }

  saveBackendClient(r: BackendClientRecord): void {
    this.db
      .prepare(
        `INSERT INTO backend_clients (backend_base, client_id, client_secret_enc, registered_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(backend_base) DO UPDATE SET client_id = excluded.client_id, client_secret_enc = excluded.client_secret_enc, registered_at = excluded.registered_at`,
      )
      .run(r.backend_base, r.client_id, r.client_secret_enc, r.registered_at);
  }

  deleteBackendClient(base: string): void {
    this.db.prepare('DELETE FROM backend_clients WHERE backend_base = ?').run(base);
  }

  // ---- links ----
  saveLink(l: LinkRecord): void {
    this.db
      .prepare('INSERT INTO links (id, client_id, backend_base, workspace, refresh_token_enc, created_at, last_used_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(l.id, l.client_id, l.backend_base, l.workspace, l.refresh_token_enc, l.created_at, l.last_used_at);
  }

  getLink(id: string): LinkRecord | null {
    const r = this.db.prepare('SELECT * FROM links WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    if (!r) return null;
    return {
      id: String(r.id),
      client_id: String(r.client_id),
      backend_base: String(r.backend_base),
      workspace: String(r.workspace),
      refresh_token_enc: String(r.refresh_token_enc),
      created_at: Number(r.created_at),
      last_used_at: num(r.last_used_at),
    };
  }

  updateLinkRefreshToken(id: string, refreshTokenEnc: string): void {
    this.db.prepare('UPDATE links SET refresh_token_enc = ? WHERE id = ?').run(refreshTokenEnc, id);
  }

  touchLink(id: string): void {
    this.db.prepare('UPDATE links SET last_used_at = ? WHERE id = ?').run(Date.now(), id);
  }

  /** Removes a link; its gateway codes and refresh tokens go with it. */
  deleteLink(id: string): void {
    this.db.prepare('DELETE FROM links WHERE id = ?').run(id);
  }

  // ---- the gateway's own codes and refresh tokens ----
  saveCode(c: Omit<CodeRecord, 'used_at'>): void {
    this.db
      .prepare('INSERT INTO codes (code_hash, client_id, redirect_uri, code_challenge, link_id, expires_at, used_at) VALUES (?, ?, ?, ?, ?, ?, NULL)')
      .run(c.code_hash, c.client_id, c.redirect_uri, c.code_challenge, c.link_id, c.expires_at);
  }

  /** Marks a code used and returns it as it was, or null if it is unknown. A second use sees used_at set. */
  consumeCode(hash: string): CodeRecord | null {
    const r = this.db.prepare('SELECT * FROM codes WHERE code_hash = ?').get(hash) as Record<string, unknown> | undefined;
    if (!r) return null;
    this.db.prepare('UPDATE codes SET used_at = COALESCE(used_at, ?) WHERE code_hash = ?').run(Date.now(), hash);
    return {
      code_hash: String(r.code_hash),
      client_id: String(r.client_id),
      redirect_uri: String(r.redirect_uri),
      code_challenge: String(r.code_challenge),
      link_id: String(r.link_id),
      expires_at: Number(r.expires_at),
      used_at: num(r.used_at),
    };
  }

  saveRefresh(r: Omit<RefreshRecord, 'revoked_at'>): void {
    this.db
      .prepare('INSERT INTO refresh_tokens (token_hash, family_id, client_id, link_id, expires_at, revoked_at) VALUES (?, ?, ?, ?, ?, NULL)')
      .run(r.token_hash, r.family_id, r.client_id, r.link_id, r.expires_at);
  }

  getRefresh(hash: string): RefreshRecord | null {
    const r = this.db.prepare('SELECT * FROM refresh_tokens WHERE token_hash = ?').get(hash) as Record<string, unknown> | undefined;
    if (!r) return null;
    return {
      token_hash: String(r.token_hash),
      family_id: String(r.family_id),
      client_id: String(r.client_id),
      link_id: String(r.link_id),
      expires_at: Number(r.expires_at),
      revoked_at: num(r.revoked_at),
    };
  }

  revokeRefresh(hash: string): void {
    this.db.prepare('UPDATE refresh_tokens SET revoked_at = COALESCE(revoked_at, ?) WHERE token_hash = ?').run(Date.now(), hash);
  }

  revokeRefreshFamily(familyId: string): void {
    this.db.prepare('UPDATE refresh_tokens SET revoked_at = COALESCE(revoked_at, ?) WHERE family_id = ?').run(Date.now(), familyId);
  }
}
