import { createRemoteJWKSet, jwtVerify } from 'jose';
import { UserRoleSchema, type UserRole } from '@distral/shared';
import { computePkceS256 } from './tokens.js';
import type { WorkspaceGrant } from './user-store.js';

const GROUP_ROLE_RANK: Record<UserRole, number> = { viewer: 0, editor: 1, admin: 2, owner: 3 };

/** Reads string group names from an OIDC claim (array of strings or comma/space-separated string). */
export function groupsFromClaim(claims: Record<string, unknown>, claimName = 'groups'): string[] {
  const raw = claims[claimName];
  if (Array.isArray(raw)) {
    return [...new Set(raw.filter((v): v is string => typeof v === 'string').map((v) => v.trim()).filter(Boolean))];
  }
  if (typeof raw === 'string' && raw.trim()) {
    return [...new Set(raw.split(/[\s,]+/).map((v) => v.trim()).filter(Boolean))];
  }
  return [];
}

/** Picks the highest-ranked Distral role matching any of the user's OIDC groups. */
export function roleFromGroups(
  groups: readonly string[],
  map: Record<string, UserRole> | undefined,
): UserRole | undefined {
  if (!map || groups.length === 0) return undefined;
  let best: UserRole | undefined;
  for (const g of groups) {
    const r = map[g];
    if (!r) continue;
    if (!best || GROUP_ROLE_RANK[r] > GROUP_ROLE_RANK[best]) best = r;
  }
  return best;
}

/** Merges workspace grants from all matching OIDC groups (`write` upgrades `read`). */
export function grantsFromGroups(
  groups: readonly string[],
  map: Record<string, WorkspaceGrant[]> | undefined,
): WorkspaceGrant[] {
  if (!map || groups.length === 0) return [];
  const merged = new Map<string, 'read' | 'write'>();
  for (const g of groups) {
    for (const grant of map[g] ?? []) {
      const prev = merged.get(grant.workspace);
      if (prev === 'write') continue;
      merged.set(grant.workspace, grant.access);
    }
  }
  return [...merged.entries()].map(([workspace, access]) => ({ workspace, access }));
}

/**
 * Reads a Distral role from a claim (`owner`, `admin`, `editor` or `viewer`, any case). Anything
 * else, or a missing claim, gives undefined, and the server's own role rules apply.
 */
export function roleFromClaim(claims: Record<string, unknown>, claimName: string | undefined): UserRole | undefined {
  if (!claimName) return undefined;
  const raw = claims[claimName];
  if (typeof raw !== 'string') return undefined;
  const parsed = UserRoleSchema.safeParse(raw.trim().toLowerCase());
  return parsed.success ? parsed.data : undefined;
}

export interface OidcDiscoveryDoc {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  jwks_uri: string;
  userinfo_endpoint?: string;
  /** OpenID Connect RP-Initiated Logout 1.0. */
  end_session_endpoint?: string;
  /**
   * Distral Cloud's own: where a workspace tells it who was invited and with which role, because
   * there the provider decides who may open the workspace. Other providers don't have it.
   */
  distral_members_endpoint?: string;
  /** The provider emails the people it hears about there. */
  distral_emails_invites?: boolean;
}

/** The sign-in provider didn't accept a member change, or couldn't be asked. `message` is for people. */
export class MemberSyncError extends Error {
  /** `code`: the provider's own word for why it refused, such as `last_owner`. */
  constructor(message: string, readonly unreachable = false, readonly code?: string) {
    super(message);
    this.name = 'MemberSyncError';
  }
}

export interface OidcBridgeConfig {
  issuerUrl: string;
  clientId: string;
  clientSecret?: string;
  scopes: string;
  callbackUrl: string;
  /** Claim that carries the person's Distral role (OIDC_ROLE_CLAIM), e.g. `distral_role`. */
  roleClaim?: string;
  /** Claim that carries group memberships (OIDC_GROUPS_CLAIM), default `groups`. */
  groupsClaim?: string;
}

export class OidcBridge {
  private readonly cfg: OidcBridgeConfig;
  private discoveryCache: OidcDiscoveryDoc | null = null;
  private jwksCache: ReturnType<typeof createRemoteJWKSet> | null = null;

  constructor(cfg: OidcBridgeConfig) {
    this.cfg = cfg;
  }

  async getDiscovery(): Promise<OidcDiscoveryDoc> {
    if (this.discoveryCache) {
      return this.discoveryCache;
    }
    const url = `${this.cfg.issuerUrl.replace(/\/+$/, '')}/.well-known/openid-configuration`;
    const res = await fetch(url);
    if (!res.ok) {
      throw new Error(`OIDC discovery failed (${res.status}) at ${url}`);
    }
    const doc = (await res.json()) as OidcDiscoveryDoc;
    if (!doc.authorization_endpoint || !doc.token_endpoint || !doc.jwks_uri) {
      throw new Error('OIDC discovery response is missing required endpoints');
    }
    this.discoveryCache = doc;
    this.jwksCache = createRemoteJWKSet(new URL(doc.jwks_uri));
    return doc;
  }

  async buildAuthorizationUrl(params: {
    state: string;
    nonce: string;
    codeVerifier: string;
  }): Promise<string> {
    const doc = await this.getDiscovery();
    const url = new URL(doc.authorization_endpoint);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('client_id', this.cfg.clientId);
    url.searchParams.set('redirect_uri', this.cfg.callbackUrl);
    url.searchParams.set('scope', this.cfg.scopes);
    url.searchParams.set('state', params.state);
    url.searchParams.set('nonce', params.nonce);
    url.searchParams.set('code_challenge', computePkceS256(params.codeVerifier));
    url.searchParams.set('code_challenge_method', 'S256');
    return url.toString();
  }

  /**
   * Where to send the browser so the provider ends its own session too (RP-initiated logout), or null
   * when the provider doesn't offer that. Without it, "Continue with …" signs people straight back in.
   */
  async buildLogoutUrl(postLogoutRedirectUri: string): Promise<string | null> {
    const doc = await this.getDiscovery();
    if (!doc.end_session_endpoint) return null;
    const url = new URL(doc.end_session_endpoint);
    url.searchParams.set('client_id', this.cfg.clientId);
    url.searchParams.set('post_logout_redirect_uri', postLogoutRedirectUri);
    return url.toString();
  }

  async exchangeCode(params: {
    code: string;
    codeVerifier: string;
    expectedNonce: string;
  }): Promise<{ subject: string; email?: string; emailVerified?: boolean; name?: string; role?: UserRole; groups?: string[] }> {
    const doc = await this.getDiscovery();
    const body = new URLSearchParams({
      grant_type: 'authorization_code',
      code: params.code,
      redirect_uri: this.cfg.callbackUrl,
      client_id: this.cfg.clientId,
      code_verifier: params.codeVerifier,
    });
    if (this.cfg.clientSecret) {
      body.set('client_secret', this.cfg.clientSecret);
    }

    const tokenRes = await fetch(doc.token_endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    });
    if (!tokenRes.ok) {
      const errText = await tokenRes.text();
      throw new Error(`Upstream OIDC token exchange failed (${tokenRes.status}): ${errText}`);
    }

    const tokenJson = (await tokenRes.json()) as {
      id_token?: string;
      access_token?: string;
    };

    if (tokenJson.id_token && this.jwksCache) {
      const { payload } = await jwtVerify(tokenJson.id_token, this.jwksCache, {
        issuer: doc.issuer,
        audience: this.cfg.clientId,
      });
      if (payload.nonce !== params.expectedNonce) {
        throw new Error('Upstream OIDC ID token nonce mismatch');
      }
      const emailVerified = typeof payload.email_verified === 'boolean' ? payload.email_verified : undefined;
      const trustedEmail = typeof payload.email === 'string' && emailVerified !== false ? payload.email : undefined;
      const subject = String(trustedEmail ?? payload.sub ?? '');
      if (!subject) {
        throw new Error('Upstream OIDC ID token missing sub/email');
      }
      return {
        subject,
        email: typeof payload.email === 'string' ? payload.email : undefined,
        emailVerified,
        name: typeof payload.name === 'string' ? payload.name : undefined,
        // Only from the verified ID token: its signature and audience are checked above.
        role: roleFromClaim(payload, this.cfg.roleClaim),
        groups: groupsFromClaim(payload, this.cfg.groupsClaim ?? 'groups'),
      };
    }

    if (tokenJson.access_token && doc.userinfo_endpoint) {
      const uiRes = await fetch(doc.userinfo_endpoint, {
        headers: { authorization: `Bearer ${tokenJson.access_token}` },
      });
      if (!uiRes.ok) {
        throw new Error(`Upstream OIDC userinfo failed (${uiRes.status})`);
      }
      const ui = (await uiRes.json()) as { sub?: string; email?: string; email_verified?: boolean; name?: string } & Record<string, unknown>;
      const emailVerified = typeof ui.email_verified === 'boolean' ? ui.email_verified : undefined;
      const trustedEmail = typeof ui.email === 'string' && emailVerified !== false ? ui.email : undefined;
      const subject = String(trustedEmail ?? ui.sub ?? '');
      if (!subject) {
        throw new Error('Upstream OIDC userinfo missing sub/email');
      }
      return {
        subject,
        email: ui.email,
        emailVerified,
        name: typeof ui.name === 'string' ? ui.name : undefined,
        // userinfo came over TLS from the provider's own endpoint with its access token.
        role: roleFromClaim(ui, this.cfg.roleClaim),
        groups: groupsFromClaim(ui, this.cfg.groupsClaim ?? 'groups'),
      };
    }

    throw new Error('Upstream OIDC response contained neither verifiable id_token nor userinfo');
  }

  /** Where member changes go, or null when this provider leaves members to Distral. */
  private async membersEndpoint(): Promise<string | null> {
    if (!this.cfg.clientSecret) return null;
    let doc = await this.getDiscovery();
    if (!doc.distral_members_endpoint) {
      // The provider may have gained it since this server started. Invites are rare, so look again.
      this.discoveryCache = null;
      doc = await this.getDiscovery().catch(() => (this.discoveryCache = doc));
    }
    const endpoint = doc.distral_members_endpoint;
    // It gets the client secret, so only ever the issuer's own host.
    return endpoint && new URL(endpoint).origin === new URL(this.cfg.issuerUrl).origin ? endpoint : null;
  }

  /** Whether the provider emails the people invited here, as Distral Cloud does once it can send email. */
  async emailsInvites(): Promise<boolean> {
    return (await this.getDiscovery().catch(() => null))?.distral_emails_invites === true;
  }

  /**
   * Tells a provider that decides who may sign in here (Distral Cloud) about an invite, a changed
   * role, a cancelled invite or someone who was removed. Null when this provider doesn't take member changes. `emailed`:
   * it sent the invited person an email itself. `resend` asks for that again. Throws
   * MemberSyncError when it refuses or can't be reached, so nothing is promised that won't work.
   */
  async syncMember(change: { action: 'set'; email: string; role: UserRole; invitedBy?: string; resend?: boolean } | { action: 'cancel' | 'remove'; email: string }): Promise<{ emailed: boolean } | null> {
    const unreachable = () => new MemberSyncError('Could not reach the sign-in provider, so nothing was changed. Try again in a minute.', true);
    let endpoint: string | null;
    let res: Response;
    try {
      endpoint = await this.membersEndpoint();
      if (!endpoint) return null;
      const body = new URLSearchParams({ client_id: this.cfg.clientId, client_secret: this.cfg.clientSecret!, action: change.action, email: change.email });
      if (change.action === 'set') {
        body.set('role', change.role);
        if (change.invitedBy) body.set('invited_by', change.invitedBy);
        if (change.resend) body.set('resend', '1');
      }
      res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: body.toString(),
        redirect: 'error',
        signal: AbortSignal.timeout(10_000),
      });
    } catch {
      throw unreachable();
    }
    if (res.status >= 500) throw unreachable();
    const answer = (await res.json().catch(() => null)) as { message?: unknown; error?: unknown; emailed?: unknown } | null;
    if (res.ok) return { emailed: answer?.emailed === true };
    throw new MemberSyncError(
      typeof answer?.message === 'string' ? answer.message : 'The sign-in provider refused this change.',
      false,
      typeof answer?.error === 'string' ? answer.error : undefined,
    );
  }

  /**
   * Verifies a short-lived sync token minted by the upstream OIDC provider (e.g. Distral Cloud
   * forwarding a GitHub App webhook to a tenant workspace).
   */
  async verifySyncToken(token: string): Promise<{ subject: string; workspace?: string } | null> {
    try {
      const doc = await this.getDiscovery();
      if (!this.jwksCache) return null;
      const { payload } = await jwtVerify(token, this.jwksCache, {
        issuer: doc.issuer,
        audience: this.cfg.clientId,
        typ: 'distral-sync+jwt',
      });
      if (payload.scope !== 'github_sync' || typeof payload.sub !== 'string' || !payload.sub) {
        return null;
      }
      return {
        subject: payload.sub,
        ...(typeof payload.distral_workspace === 'string'
          ? { workspace: payload.distral_workspace }
          : {}),
      };
    } catch {
      return null;
    }
  }
}
