import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { SignJWT, jwtVerify } from 'jose';
import { ScopeSchema, ValidationError, type AuthPrincipal, type Scope } from '@distral/shared';
import type { ServerConfig } from '../config.js';
import { ADMIN_CLIENT_PREFIX, type AuthStore, type PatRecord } from './store.js';

export const ACCESS_TOKEN_TTL_SECONDS = 6 * 60 * 60; // 6 hours
export const REFRESH_TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
export const AUTH_CODE_TTL_MS = 5 * 60 * 1000; // 5 minutes

export function hashToken(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

export function safeEqualStrings(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

export function computePkceS256(verifier: string): string {
  return createHash('sha256').update(verifier, 'ascii').digest('base64url');
}

export function verifyPkceS256(codeVerifier: string, expectedChallenge: string): boolean {
  if (!/^[A-Za-z0-9\-._~]{43,128}$/.test(codeVerifier)) {
    return false;
  }
  const actual = computePkceS256(codeVerifier);
  return safeEqualStrings(actual, expectedChallenge);
}

export async function mintAccessToken(
  config: ServerConfig,
  principal: AuthPrincipal,
  resource: string,
  ttlSeconds = ACCESS_TOKEN_TTL_SECONDS,
): Promise<string> {
  const key = new TextEncoder().encode(config.jwtSecret);
  return new SignJWT({
    scope: principal.scopes.join(' '),
    scopes: principal.scopes,
    workspaces: principal.workspaces,
    client_id: principal.clientId,
    actor_type: principal.actorType ?? 'agent',
    ...(principal.taskPolicyId ? { task_policy_id: principal.taskPolicyId } : {}),
    // Only extension callback tokens carry their write grant; other tokens get it from the user record.
    ...(principal.clientId.startsWith('ext:') && principal.writeWorkspaces ? { write_workspaces: principal.writeWorkspaces } : {}),
    ...(principal.clientId.startsWith('ext:') && principal.proposeOnly ? { propose_only: true } : {}),
  })
    .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
    .setIssuer(config.baseUrl)
    .setSubject(principal.subject)
    .setAudience(resource)
    .setJti(randomUUID())
    .setIssuedAt()
    .setExpirationTime(`${ttlSeconds}s`)
    .sign(key);
}

export async function verifyAccessToken(
  config: ServerConfig,
  token: string,
  expectedResource: string,
): Promise<AuthPrincipal | null> {
  try {
    const key = new TextEncoder().encode(config.jwtSecret);
    const { payload } = await jwtVerify(token, key, {
      issuer: config.baseUrl,
      audience: expectedResource,
      algorithms: ['HS256'],
    });

    const rawScopes = Array.isArray(payload.scopes)
      ? payload.scopes
      : typeof payload.scope === 'string'
        ? payload.scope.split(/\s+/).filter(Boolean)
        : [];
    // OAuth access tokens never carry `admin` or `evidence:operational`, even if forged into the claim list.
    const scopes = rawScopes
      .map((s) => ScopeSchema.safeParse(s))
      .filter((r): r is { success: true; data: Scope } => r.success)
      .map((r) => r.data)
      .filter((s) => s !== 'admin' && s !== 'evidence:operational');

    const workspaces = Array.isArray(payload.workspaces)
      ? payload.workspaces.map((w) => String(w))
      : ['*'];

    return {
      subject: String(payload.sub ?? 'unknown'),
      clientId: String(payload.client_id ?? 'oauth-client'),
      scopes,
      workspaces,
      authType: 'oauth',
      taskPolicyId: typeof payload.task_policy_id === 'string' ? payload.task_policy_id : undefined,
      actorType: payload.actor_type === 'human' ? 'human' : 'agent',
      ...(typeof payload.iat === 'number' ? { issuedAt: payload.iat } : {}),
      ...(String(payload.client_id ?? '').startsWith('ext:') && Array.isArray(payload.write_workspaces)
        ? { writeWorkspaces: payload.write_workspaces.map((w) => String(w)) }
        : {}),
      ...(String(payload.client_id ?? '').startsWith('ext:') && payload.propose_only === true ? { proposeOnly: true } : {}),
    };
  } catch {
    return null;
  }
}

export interface CreatePatInput {
  label: string;
  subject: string;
  clientId?: string;
  scopes: Scope[];
  workspaces?: string[];
  taskPolicyId?: string;
  /** Reads only this snapshot. Such a token can hold `knowledge:read` and nothing else. */
  pinnedSnapshotId?: string;
  actorType?: 'agent' | 'human';
  expiresInDays?: number;
  rawTokenOverride?: string;
}

export function createPat(
  store: AuthStore,
  input: CreatePatInput,
): { id: string; token: string; prefix: string } {
  if (input.pinnedSnapshotId && input.scopes.some((s) => s !== 'knowledge:read')) {
    throw new ValidationError('A token pinned to a snapshot can only have the knowledge:read scope');
  }
  const token = input.rawTokenOverride ?? `dst_pat_${randomBytes(24).toString('hex')}`;
  const id = `pat_${randomUUID()}`;
  const expiresAt = input.expiresInDays
    ? Date.now() + input.expiresInDays * 24 * 60 * 60 * 1000
    : null;

  store.savePat({
    id,
    token_hash: hashToken(token),
    label: input.label,
    subject: input.subject,
    client_id: input.clientId ?? `pat:${input.label}`,
    scopes: input.scopes,
    workspaces: input.workspaces && input.workspaces.length > 0 ? input.workspaces : ['*'],
    task_policy_id: input.taskPolicyId ?? null,
    pinned_snapshot_id: input.pinnedSnapshotId ?? null,
    actor_type: input.actorType ?? 'agent',
    created_at: new Date().toISOString(),
    expires_at: expiresAt,
  });

  return { id, token, prefix: token.slice(0, 14) };
}

export function isPatActive(rec: Pick<PatRecord, 'revoked_at' | 'expires_at'>): boolean {
  if (rec.revoked_at !== null) return false;
  if (rec.expires_at !== null && rec.expires_at < Date.now()) return false;
  return true;
}

export function verifyPat(store: AuthStore, rawToken: string): AuthPrincipal | null {
  if (!rawToken.startsWith('dst_pat_')) {
    return null;
  }
  const rec = store.findPatByHash(hashToken(rawToken));
  if (!rec || !isPatActive(rec)) return null;

  return {
    subject: rec.subject,
    clientId: rec.client_id,
    scopes: rec.scopes,
    workspaces: rec.workspaces,
    authType: 'pat',
    taskPolicyId: rec.task_policy_id ?? undefined,
    pinnedSnapshotId: rec.pinned_snapshot_id ?? undefined,
    actorType: rec.actor_type,
  };
}

/**
 * Access tokens are stateless JWTs, so deleting a client does not void them by itself. For clients
 * an admin created (and can delete from the admin screen), refuse tokens once the client is gone.
 */
export function dropIfClientDeleted(principal: AuthPrincipal | null, store: AuthStore): AuthPrincipal | null {
  if (!principal) return null;
  if (principal.clientId.startsWith(ADMIN_CLIENT_PREFIX) && !store.getClient(principal.clientId)) return null;
  return principal;
}

/** Client ids of extension callback tokens start with this. */
export const EXTENSION_CLIENT_PREFIX = 'ext:';
/** How long an extension callback token works. A new one comes with every call. */
export const EXTENSION_TOKEN_TTL_SECONDS = 600;

/**
 * The principal an extension acts as when it calls Distral back: exactly the page
 * permissions an admin granted, in the workspaces it is on for. Null when it was
 * granted none of them, so no token is sent.
 */
export function extensionPrincipal(ext: { id: string; granted_permissions: string[]; workspaces: string[] }): AuthPrincipal | null {
  const read = ext.granted_permissions.includes('pages:read');
  const write = ext.granted_permissions.includes('pages:write');
  const propose = ext.granted_permissions.includes('pages:propose');
  if (!read && !write && !propose) return null;
  const scopes: Scope[] = [];
  if (read) scopes.push('knowledge:read');
  if (write || propose) scopes.push('knowledge:write');
  return {
    subject: `extension:${ext.id}`,
    clientId: `${EXTENSION_CLIENT_PREFIX}${ext.id}`,
    scopes,
    workspaces: ext.workspaces,
    writeWorkspaces: write || propose ? ext.workspaces : [],
    authType: 'oauth',
    actorType: 'agent',
    ...(propose && !write ? { proposeOnly: true } : {}),
  };
}

/** A callback token for an extension, or null when it has no page permissions. */
export async function mintExtensionToken(
  config: ServerConfig,
  ext: { id: string; granted_permissions: string[]; workspaces: string[] },
): Promise<{ token: string; expires_at: string } | null> {
  const principal = extensionPrincipal(ext);
  if (!principal) return null;
  const token = await mintAccessToken(config, principal, `${config.baseUrl}/mcp`, EXTENSION_TOKEN_TTL_SECONDS);
  return { token, expires_at: new Date(Date.now() + EXTENSION_TOKEN_TTL_SECONDS * 1000).toISOString() };
}

/** Extension tokens stop working as soon as the extension is switched off or removed. */
export function dropIfExtensionOff(
  principal: AuthPrincipal | null,
  isEnabled: ((id: string) => boolean) | undefined,
): AuthPrincipal | null {
  if (!principal || !principal.clientId.startsWith(EXTENSION_CLIENT_PREFIX)) return principal;
  if (!isEnabled) return null;
  return isEnabled(principal.clientId.slice(EXTENSION_CLIENT_PREFIX.length)) ? principal : null;
}
