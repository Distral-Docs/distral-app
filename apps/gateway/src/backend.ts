import type { GatewayConfig } from './config.js';
import { trimTrailingSlashes, type FetchLike } from './egress.js';
import type { SecretBox } from './crypto.js';
import type { GatewayStore } from './store.js';

/**
 * The gateway as an OAuth client of each Distral server. It registers itself once per server
 * (dynamic client registration, confidential client), then signs people in with PKCE and keeps
 * their refresh token, encrypted, to mint short-lived access tokens for the relay.
 */

export interface BackendMetadata {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  registration_endpoint: string;
}

export interface BackendTokens {
  access_token: string;
  refresh_token: string;
  expires_in: number;
}

export class BackendError extends Error {
  constructor(
    message: string,
    /** True when the server refused the grant itself (revoked, expired), as opposed to being unreachable. */
    readonly grantRefused = false,
  ) {
    super(message);
  }
}

/** A Cloud router response before the tenant received the OAuth request, not a refused grant. */
export class WorkspaceUnavailable extends BackendError {
  constructor(
    readonly code: 'workspace_waking' | 'workspace_starting' | 'workspace_error',
    message: string,
    readonly retryAfter: string | null,
  ) {
    super(message);
  }
}

const TIMEOUT_MS = 10_000;
const SCOPES = 'knowledge:read knowledge:write';

/**
 * Where a Distral's OAuth metadata lives (RFC 8414 §3.1). A self-hosted server is an origin; a Cloud
 * workspace is a path on the Cloud host (`https://cloud.distral.app/w/acme`), whose metadata is at
 * `/.well-known/oauth-authorization-server/w/acme`.
 */
export function metadataUrl(base: string): string {
  const u = new URL(base);
  const path = trimTrailingSlashes(u.pathname);
  return `${u.origin}/.well-known/oauth-authorization-server${path}`;
}

export class BackendClient {
  private readonly metadataCache = new Map<string, { value: BackendMetadata; until: number }>();

  constructor(
    private readonly config: GatewayConfig,
    private readonly store: GatewayStore,
    private readonly box: SecretBox,
    /** The fetch to use for a given Distral: fenced for self-hosted servers, plain for Distral Cloud. */
    readonly fetchFor: (base: string) => FetchLike = () => (url, init) => fetch(url, init),
  ) {}

  get callbackUrl(): string {
    return `${this.config.baseUrl}/oauth/callback`;
  }

  resourceFor(base: string): string {
    return `${base}/mcp`;
  }

  isCloudWorkspace(base: string): boolean {
    return this.config.cloudUrl !== null && base.startsWith(`${this.config.cloudUrl}/w/`);
  }

  private async getJson(base: string, url: string, init?: RequestInit) {
    let res: Response;
    try {
      res = await this.fetchFor(base)(url, { ...init, redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT_MS) });
    } catch (err) {
      throw new BackendError(`Could not reach ${new URL(url).host}: ${err instanceof Error ? err.message : String(err)}`);
    }
    if (res.status >= 300 && res.status < 400) {
      await res.body?.cancel();
      throw new BackendError(`${url} answered with a redirect, which the gateway never follows`);
    }
    const text = await res.text();
    let body: Record<string, unknown>;
    try {
      body = text ? (JSON.parse(text) as Record<string, unknown>) : {};
    } catch {
      throw new BackendError(`${url} did not return JSON (HTTP ${res.status})`);
    }
    if (res.status === 503 && this.isCloudWorkspace(base)) {
      const code = body?.error;
      if (code === 'workspace_waking' || code === 'workspace_starting' || code === 'workspace_error') {
        const message = typeof body.message === 'string' ? body.message : 'Workspace unavailable. Try again shortly.';
        throw new WorkspaceUnavailable(code, message, res.headers.get('retry-after'));
      }
    }
    return { status: res.status, body };
  }

  async metadata(base: string): Promise<BackendMetadata> {
    const hit = this.metadataCache.get(base);
    if (hit && hit.until > Date.now()) return hit.value;
    const { status, body } = await this.getJson(base, metadataUrl(base));
    if (status !== 200) throw new BackendError(`Distral at ${base} has no OAuth metadata (HTTP ${status})`);
    const need = ['issuer', 'authorization_endpoint', 'token_endpoint', 'registration_endpoint'] as const;
    for (const k of need) {
      if (typeof body[k] !== 'string') throw new BackendError(`Distral at ${base} is missing ${k} in its OAuth metadata`);
    }
    const value = body as unknown as BackendMetadata;
    // The gateway only ever talks to the server it was pointed at.
    const origin = new URL(base).origin;
    for (const k of need) {
      if (new URL(String(body[k])).origin !== origin) throw new BackendError(`Distral at ${base} lists ${k} on another host`);
    }
    this.metadataCache.set(base, { value, until: Date.now() + 10 * 60 * 1000 });
    return value;
  }

  /** The gateway's client id and secret at this Distral, registering on first use. */
  async credentials(base: string): Promise<{ clientId: string; clientSecret: string | null }> {
    const known = await this.store.getBackendClient(base);
    if (known) {
      return {
        clientId: known.client_id,
        clientSecret: known.client_secret_enc ? this.box.decrypt(known.client_secret_enc, `backend:${base}`) : null,
      };
    }
    const meta = await this.metadata(base);
    const { status, body } = await this.getJson(base, meta.registration_endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        client_name: this.config.clientName,
        redirect_uris: [this.callbackUrl],
        grant_types: ['authorization_code', 'refresh_token'],
        token_endpoint_auth_method: 'client_secret_post',
      }),
    });
    if (status !== 201 || typeof body.client_id !== 'string') {
      throw new BackendError(`Registering with Distral at ${base} failed (HTTP ${status})`);
    }
    const secret = typeof body.client_secret === 'string' ? body.client_secret : null;
    // Another instance may have registered at the same moment. Keep whichever registration was
    // stored first, so every link at this Distral is tied to the same client.
    const kept = await this.store.saveBackendClientIfAbsent({
      backend_base: base,
      client_id: body.client_id,
      client_secret_enc: secret ? this.box.encrypt(secret, `backend:${base}`) : null,
      registered_at: Date.now(),
    });
    return {
      clientId: kept.client_id,
      clientSecret: kept.client_secret_enc ? this.box.decrypt(kept.client_secret_enc, `backend:${base}`) : null,
    };
  }

  async authorizeUrl(base: string, state: string, codeChallenge: string): Promise<string> {
    const meta = await this.metadata(base);
    const { clientId } = await this.credentials(base);
    const u = new URL(meta.authorization_endpoint);
    u.search = new URLSearchParams({
      response_type: 'code',
      client_id: clientId,
      redirect_uri: this.callbackUrl,
      code_challenge: codeChallenge,
      code_challenge_method: 'S256',
      scope: SCOPES,
      state,
      resource: this.resourceFor(base),
    }).toString();
    return u.toString();
  }

  private async token(base: string, params: Record<string, string>): Promise<BackendTokens> {
    const meta = await this.metadata(base);
    const { clientId, clientSecret } = await this.credentials(base);
    const form = new URLSearchParams({ ...params, client_id: clientId, resource: this.resourceFor(base) });
    if (clientSecret) form.set('client_secret', clientSecret);
    const { status, body } = await this.getJson(base, meta.token_endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: form.toString(),
    });
    if (status !== 200) {
      const refused = body.error === 'invalid_grant' || body.error === 'invalid_client';
      // A forgotten registration (the server's admin removed it) re-registers on the next sign-in.
      if (body.error === 'invalid_client') await this.store.deleteBackendClient(base);
      throw new BackendError(`Distral token request failed: ${String(body.error ?? status)}`, refused);
    }
    if (typeof body.access_token !== 'string' || typeof body.refresh_token !== 'string') {
      throw new BackendError('Distral token response is missing tokens');
    }
    return {
      access_token: body.access_token,
      refresh_token: body.refresh_token,
      expires_in: typeof body.expires_in === 'number' ? body.expires_in : 3600,
    };
  }

  exchangeCode(base: string, code: string, codeVerifier: string): Promise<BackendTokens> {
    return this.token(base, {
      grant_type: 'authorization_code',
      code,
      redirect_uri: this.callbackUrl,
      code_verifier: codeVerifier,
    });
  }

  refresh(base: string, refreshToken: string): Promise<BackendTokens> {
    return this.token(base, { grant_type: 'refresh_token', refresh_token: refreshToken });
  }

  /**
   * Checks that a self-hosted address is a Distral server that lets the relay link to it:
   * /health names Distral Docs and reports connect_relay "allow", and its OAuth metadata is
   * complete and served by that same origin. Returns a message for the person, or null if fine.
   */
  async checkSelfHosted(base: string): Promise<string | null> {
    let health: { status: number; body: Record<string, unknown> };
    try {
      health = await this.getJson(base, `${base}/health`);
    } catch (err) {
      // A server that answers with something other than JSON (or a redirect) is not a Distral.
      if (err instanceof BackendError && !err.message.startsWith('Could not reach')) return `${new URL(base).host} doesn't look like a Distral server.`;
      return `We couldn't reach a Distral server at ${new URL(base).host}. Check the address, and that the server is online and public.`;
    }
    if (health.status !== 200 || health.body.service !== 'distral-docs') {
      return `${new URL(base).host} doesn't look like a Distral server.`;
    }
    const relay = health.body.connect_relay;
    if (relay === 'deny') {
      return `The admin of ${new URL(base).host} has turned off Distral Connect. Add the server's own address to your app instead.`;
    }
    if (relay !== 'allow') {
      return `${new URL(base).host} runs a Distral version that's too old for Distral Connect. Ask its admin to update it.`;
    }
    try {
      await this.metadata(base);
    } catch (err) {
      return `${new URL(base).host} has an incomplete sign-in setup (${err instanceof Error ? err.message : 'no OAuth metadata'}).`;
    }
    return null;
  }
}
