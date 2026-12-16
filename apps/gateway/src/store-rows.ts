import type { AuthRequestRecord, BackendClientRecord, ClientRecord, CodeRecord, LinkRecord, RefreshRecord } from './store.js';

/** A database row as SQLite or Postgres returns it. Postgres BIGINT arrives as a string. */
export type Row = Record<string, unknown>;

const num = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));
const str = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));

export function rowToClient(r: Row | undefined): ClientRecord | null {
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

/** Expired sign-ins read as missing. */
export function rowToAuthRequest(r: Row | undefined): AuthRequestRecord | null {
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

export function rowToBackendClient(r: Row | undefined): BackendClientRecord | null {
  if (!r) return null;
  return {
    backend_base: String(r.backend_base),
    client_id: String(r.client_id),
    client_secret_enc: str(r.client_secret_enc),
    registered_at: Number(r.registered_at),
  };
}

export function rowToLink(r: Row | undefined): LinkRecord | null {
  if (!r) return null;
  return {
    id: String(r.id),
    client_id: String(r.client_id),
    backend_base: String(r.backend_base),
    workspace: String(r.workspace),
    refresh_token_enc: String(r.refresh_token_enc),
    access_token_enc: str(r.access_token_enc),
    access_expires_at: num(r.access_expires_at),
    created_at: Number(r.created_at),
    last_used_at: num(r.last_used_at),
  };
}

export function rowToCode(r: Row | undefined): CodeRecord | null {
  if (!r) return null;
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

export function rowToRefresh(r: Row | undefined): RefreshRecord | null {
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
