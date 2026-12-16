import pg from 'pg';
import type { AuthRequestRecord, BackendClientRecord, ClientRecord, CodeRecord, GatewayStore, LinkRecord, RefreshRecord } from './store.js';
import { rowToAuthRequest, rowToBackendClient, rowToClient, rowToCode, rowToLink, rowToRefresh, type Row } from './store-rows.js';

/** Key for the advisory lock that keeps two instances from creating the schema at the same time. */
const SCHEMA_LOCK = 0x6469_7374; // "dist"

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS gateway_clients (
    client_id TEXT PRIMARY KEY,
    client_secret_hash TEXT,
    client_name TEXT NOT NULL,
    redirect_uris_json TEXT NOT NULL,
    token_endpoint_auth_method TEXT NOT NULL,
    created_at BIGINT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS gateway_auth_requests (
    id TEXT PRIMARY KEY,
    client_id TEXT NOT NULL,
    redirect_uri TEXT NOT NULL,
    code_challenge TEXT NOT NULL,
    client_state TEXT,
    expires_at BIGINT NOT NULL,
    workspace TEXT,
    backend_base TEXT,
    backend_state TEXT UNIQUE,
    backend_verifier_enc TEXT
  );
  CREATE INDEX IF NOT EXISTS gateway_auth_requests_expires ON gateway_auth_requests(expires_at);
  CREATE TABLE IF NOT EXISTS gateway_backend_clients (
    backend_base TEXT PRIMARY KEY,
    client_id TEXT NOT NULL,
    client_secret_enc TEXT,
    registered_at BIGINT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS gateway_links (
    id TEXT PRIMARY KEY,
    client_id TEXT NOT NULL,
    backend_base TEXT NOT NULL,
    workspace TEXT NOT NULL,
    refresh_token_enc TEXT NOT NULL,
    access_token_enc TEXT,
    access_expires_at BIGINT,
    created_at BIGINT NOT NULL,
    last_used_at BIGINT
  );
  CREATE TABLE IF NOT EXISTS gateway_codes (
    code_hash TEXT PRIMARY KEY,
    client_id TEXT NOT NULL,
    redirect_uri TEXT NOT NULL,
    code_challenge TEXT NOT NULL,
    link_id TEXT NOT NULL REFERENCES gateway_links(id) ON DELETE CASCADE,
    expires_at BIGINT NOT NULL,
    used_at BIGINT
  );
  CREATE TABLE IF NOT EXISTS gateway_refresh_tokens (
    token_hash TEXT PRIMARY KEY,
    family_id TEXT NOT NULL,
    client_id TEXT NOT NULL,
    link_id TEXT NOT NULL REFERENCES gateway_links(id) ON DELETE CASCADE,
    expires_at BIGINT NOT NULL,
    revoked_at BIGINT
  );
  CREATE INDEX IF NOT EXISTS gateway_refresh_family ON gateway_refresh_tokens(family_id);
  CREATE TABLE IF NOT EXISTS gateway_refresh_families (
    family_id TEXT PRIMARY KEY,
    revoked_at BIGINT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS gateway_codes_link ON gateway_codes(link_id);
  CREATE INDEX IF NOT EXISTS gateway_refresh_link ON gateway_refresh_tokens(link_id);
`;

type Param = string | number | null;

/**
 * Postgres store for the hosted front door, where Cloud Run runs several gateway instances
 * against one database (Neon for now, through its pooled, transaction-mode endpoint).
 * Only transaction-scoped features are used, so a transaction-mode pooler is safe. Tables are prefixed `gateway_` so they can share a database
 * with the control plane. Link locks are transaction-scoped advisory locks.
 */
export class PostgresGatewayStore implements GatewayStore {
  private constructor(
    private readonly pool: pg.Pool,
    /** Separate connections for link locks, so lock holders can never starve fn of a query connection. */
    private readonly lockPool: pg.Pool,
  ) {}

  /** Connects and creates the tables if they are missing. */
  static async connect(connectionString: string, opts: { max?: number } = {}): Promise<PostgresGatewayStore> {
    const pool = new pg.Pool({ connectionString, max: opts.max ?? 10 });
    const lockPool = new pg.Pool({ connectionString, max: 4 });
    for (const p of [pool, lockPool]) {
      p.on('error', (err) => console.error(JSON.stringify({ level: 'error', msg: 'postgres pool error', error: String(err) })));
    }
    try {
      // Transaction-scoped lock: session locks don't survive a transaction-mode pooler such as Neon's.
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query('SELECT pg_advisory_xact_lock($1)', [SCHEMA_LOCK]);
        await client.query(SCHEMA);
        await client.query('COMMIT');
        client.release();
      } catch (err) {
        await client.query('ROLLBACK').catch(() => undefined);
        client.release(true);
        throw err;
      }
    } catch (err) {
      await Promise.all([pool.end(), lockPool.end()]);
      throw err;
    }
    return new PostgresGatewayStore(pool, lockPool);
  }

  private async one(sql: string, args: Param[]): Promise<Row | undefined> {
    const r = await this.pool.query(sql, args);
    return r.rows[0] as Row | undefined;
  }

  private async run(sql: string, args: Param[]): Promise<void> {
    await this.pool.query(sql, args);
  }

  async close(): Promise<void> {
    await Promise.all([this.pool.end(), this.lockPool.end()]);
  }

  async saveClient(c: ClientRecord): Promise<void> {
    await this.run(
      'INSERT INTO gateway_clients (client_id, client_secret_hash, client_name, redirect_uris_json, token_endpoint_auth_method, created_at) VALUES ($1, $2, $3, $4, $5, $6)',
      [c.client_id, c.client_secret_hash, c.client_name, JSON.stringify(c.redirect_uris), c.token_endpoint_auth_method, c.created_at],
    );
  }

  async getClient(clientId: string): Promise<ClientRecord | null> {
    return rowToClient(await this.one('SELECT * FROM gateway_clients WHERE client_id = $1', [clientId]));
  }

  async saveAuthRequest(r: AuthRequestRecord): Promise<void> {
    await this.run('DELETE FROM gateway_auth_requests WHERE expires_at < $1', [Date.now()]);
    await this.run(
      `INSERT INTO gateway_auth_requests (id, client_id, redirect_uri, code_challenge, client_state, expires_at, workspace, backend_base, backend_state, backend_verifier_enc)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [r.id, r.client_id, r.redirect_uri, r.code_challenge, r.client_state, r.expires_at, r.workspace, r.backend_base, r.backend_state, r.backend_verifier_enc],
    );
  }

  async getAuthRequest(id: string): Promise<AuthRequestRecord | null> {
    return rowToAuthRequest(await this.one('SELECT * FROM gateway_auth_requests WHERE id = $1', [id]));
  }

  async setAuthRequestBackend(id: string, v: { workspace: string; backend_base: string; backend_state: string; backend_verifier_enc: string }): Promise<void> {
    await this.run(
      'UPDATE gateway_auth_requests SET workspace = $1, backend_base = $2, backend_state = $3, backend_verifier_enc = $4 WHERE id = $5',
      [v.workspace, v.backend_base, v.backend_state, v.backend_verifier_enc, id],
    );
  }

  async takeAuthRequestByBackendState(state: string): Promise<AuthRequestRecord | null> {
    return rowToAuthRequest(await this.one('DELETE FROM gateway_auth_requests WHERE backend_state = $1 RETURNING *', [state]));
  }

  async getBackendClient(base: string): Promise<BackendClientRecord | null> {
    return rowToBackendClient(await this.one('SELECT * FROM gateway_backend_clients WHERE backend_base = $1', [base]));
  }

  async saveBackendClientIfAbsent(r: BackendClientRecord): Promise<BackendClientRecord> {
    await this.run(
      'INSERT INTO gateway_backend_clients (backend_base, client_id, client_secret_enc, registered_at) VALUES ($1, $2, $3, $4) ON CONFLICT (backend_base) DO NOTHING',
      [r.backend_base, r.client_id, r.client_secret_enc, r.registered_at],
    );
    return (await this.getBackendClient(r.backend_base)) ?? r;
  }

  async deleteBackendClient(base: string): Promise<void> {
    await this.run('DELETE FROM gateway_backend_clients WHERE backend_base = $1', [base]);
  }

  async saveLink(l: LinkRecord): Promise<void> {
    await this.run(
      `INSERT INTO gateway_links (id, client_id, backend_base, workspace, refresh_token_enc, access_token_enc, access_expires_at, created_at, last_used_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [l.id, l.client_id, l.backend_base, l.workspace, l.refresh_token_enc, l.access_token_enc, l.access_expires_at, l.created_at, l.last_used_at],
    );
  }

  async getLink(id: string): Promise<LinkRecord | null> {
    return rowToLink(await this.one('SELECT * FROM gateway_links WHERE id = $1', [id]));
  }

  async updateLinkTokens(id: string, v: { refresh_token_enc: string; access_token_enc: string; access_expires_at: number }): Promise<void> {
    await this.run('UPDATE gateway_links SET refresh_token_enc = $1, access_token_enc = $2, access_expires_at = $3 WHERE id = $4', [
      v.refresh_token_enc,
      v.access_token_enc,
      v.access_expires_at,
      id,
    ]);
  }

  async touchLink(id: string): Promise<void> {
    await this.run('UPDATE gateway_links SET last_used_at = $1 WHERE id = $2', [Date.now(), id]);
  }

  async deleteLink(id: string): Promise<void> {
    await this.run('DELETE FROM gateway_links WHERE id = $1', [id]);
  }

  async withLinkLock<T>(id: string, fn: () => Promise<T>): Promise<T> {
    // Hold a transaction-scoped advisory lock on one pooled connection while fn runs. fn's own
    // queries use the main pool; the lock only serialises callers of withLinkLock.
    const client = await this.lockPool.connect();
    let done = false;
    try {
      await client.query('BEGIN');
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended('gateway-link:' || $1, 0))", [id]);
      const result = await fn();
      done = true;
      return result;
    } finally {
      // The transaction writes nothing; ending it releases the lock. A connection that fails here is discarded.
      try {
        await client.query(done ? 'COMMIT' : 'ROLLBACK');
        client.release();
      } catch {
        client.release(true);
      }
    }
  }

  async saveCode(c: Omit<CodeRecord, 'used_at'>): Promise<void> {
    await this.run(
      'INSERT INTO gateway_codes (code_hash, client_id, redirect_uri, code_challenge, link_id, expires_at, used_at) VALUES ($1, $2, $3, $4, $5, $6, NULL)',
      [c.code_hash, c.client_id, c.redirect_uri, c.code_challenge, c.link_id, c.expires_at],
    );
  }

  async consumeCode(hash: string): Promise<CodeRecord | null> {
    const first = await this.one('UPDATE gateway_codes SET used_at = $1 WHERE code_hash = $2 AND used_at IS NULL RETURNING *', [Date.now(), hash]);
    if (first) return { ...rowToCode(first)!, used_at: null };
    return rowToCode(await this.one('SELECT * FROM gateway_codes WHERE code_hash = $1', [hash]));
  }

  async saveRefresh(r: Omit<RefreshRecord, 'revoked_at'>): Promise<void> {
    await this.run(
      'INSERT INTO gateway_refresh_tokens (token_hash, family_id, client_id, link_id, expires_at, revoked_at) VALUES ($1, $2, $3, $4, $5, NULL)',
      [r.token_hash, r.family_id, r.client_id, r.link_id, r.expires_at],
    );
  }

  async getRefresh(hash: string): Promise<RefreshRecord | null> {
    return rowToRefresh(
      await this.one(
        `SELECT r.token_hash, r.family_id, r.client_id, r.link_id, r.expires_at, COALESCE(r.revoked_at, f.revoked_at) AS revoked_at
         FROM gateway_refresh_tokens r LEFT JOIN gateway_refresh_families f ON f.family_id = r.family_id WHERE r.token_hash = $1`,
        [hash],
      ),
    );
  }

  async claimRefresh(hash: string): Promise<boolean> {
    return !!(await this.one(
      `UPDATE gateway_refresh_tokens SET revoked_at = $1 WHERE token_hash = $2 AND revoked_at IS NULL
       AND NOT EXISTS (SELECT 1 FROM gateway_refresh_families f WHERE f.family_id = gateway_refresh_tokens.family_id) RETURNING token_hash`,
      [Date.now(), hash],
    ));
  }

  async revokeRefreshFamily(familyId: string): Promise<void> {
    const now = Date.now();
    // The family mark also covers a token that a concurrent rotation is still about to save.
    await this.run('INSERT INTO gateway_refresh_families (family_id, revoked_at) VALUES ($1, $2) ON CONFLICT (family_id) DO NOTHING', [familyId, now]);
    await this.run('UPDATE gateway_refresh_tokens SET revoked_at = COALESCE(revoked_at, $1) WHERE family_id = $2', [now, familyId]);
  }
}
