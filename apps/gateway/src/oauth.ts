import { randomUUID } from 'node:crypto';
import net from 'node:net';
import { Hono, type Context } from 'hono';
import { getCookie } from 'hono/cookie';
import { SignJWT, jwtVerify } from 'jose';
import { z } from 'zod';
import { BackendError, WorkspaceUnavailable, type BackendClient } from './backend.js';
import type { GatewayConfig } from './config.js';
import { pkceChallenge, randomToken, safeEqual, sha256, type SecretBox } from './crypto.js';
import { EgressError, isBlockedHost, normalizeServerAddress, trimTrailingSlashes } from './egress.js';
import { confirmServerPage, errorPage, pageCsp, signInPage } from './pages.js';
import { withAuthTheme } from './auth-page.js';
import type { GatewayStore } from './store.js';
import { isWorkspaceName } from './config.js';

export const ACCESS_TOKEN_TTL_S = 60 * 60;
const REFRESH_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const AUTH_REQUEST_TTL_MS = 15 * 60 * 1000;
const CODE_TTL_MS = 60 * 1000;
const MAX_REGISTRATIONS_PER_IP_PER_HOUR = 30;
const MAX_REGISTRATION_TRACKED_IPS = 10_000;
export const SCOPES = ['knowledge:read', 'knowledge:write'];

function registrationClientIp(c: Context): string {
  const xff = c.req.header('x-forwarded-for');
  if (xff) {
    const valid = xff
      .split(',')
      .map((p) => p.trim())
      .filter((p) => net.isIP(p) !== 0);
    // Cloud Run appends the connecting peer IP at the end of X-Forwarded-For.
    if (valid.length > 0) return valid.at(-1)!;
  }
  const cfIp = c.req.header('cf-connecting-ip')?.trim();
  if (cfIp && net.isIP(cfIp) !== 0) return cfIp;
  return 'unknown';
}

export interface GatewayPrincipal {
  linkId: string;
  clientId: string;
}

function allowedRedirect(uri: string): boolean {
  let u: URL;
  try {
    u = new URL(uri);
  } catch {
    return false;
  }
  if (u.hash) return false;
  if (u.protocol === 'https:') return true;
  if (u.protocol === 'http:') return u.hostname === 'localhost' || u.hostname === '127.0.0.1' || u.hostname === '[::1]';
  // Native apps' own schemes (cursor://, vscode://); never script-capable ones.
  return !['javascript:', 'data:', 'vbscript:', 'file:'].includes(u.protocol);
}

/** Hosts that belong to Distral Cloud: reached through "Continue with Distral Cloud", never typed as a self-hosted server. */
export function isCloudBase(base: string, config: GatewayConfig): boolean {
  const h = new URL(base).hostname.toLowerCase();
  return h === config.cloudHost || h.endsWith(`.${config.cloudHost}`);
}

/** Ties the Cloud workspace step to the browser that started it, so a link can't finish someone else's sign-in. */
function cloudCookieName(config: GatewayConfig): string {
  return config.baseUrl.startsWith('https://') ? '__Host-dgw_cloud' : 'dgw_cloud';
}

export class GatewayTokens {
  private readonly key: Uint8Array;
  constructor(private readonly config: GatewayConfig) {
    this.key = new TextEncoder().encode(config.jwtSecret);
  }

  get resource(): string {
    return `${this.config.baseUrl}/mcp`;
  }

  mint(p: GatewayPrincipal): Promise<string> {
    return new SignJWT({ client_id: p.clientId, scope: SCOPES.join(' ') })
      .setProtectedHeader({ alg: 'HS256', typ: 'at+jwt' })
      .setIssuer(this.config.baseUrl)
      .setAudience(this.resource)
      .setSubject(p.linkId)
      .setJti(randomUUID())
      .setIssuedAt()
      .setExpirationTime(`${ACCESS_TOKEN_TTL_S}s`)
      .sign(this.key);
  }

  async verify(token: string): Promise<GatewayPrincipal | null> {
    try {
      const { payload } = await jwtVerify(token, this.key, {
        issuer: this.config.baseUrl,
        audience: this.resource,
        algorithms: ['HS256'],
        typ: 'at+jwt',
      });
      if (typeof payload.sub !== 'string' || typeof payload.client_id !== 'string') return null;
      return { linkId: payload.sub, clientId: payload.client_id };
    } catch {
      return null;
    }
  }
}

function htmlResponse(c: Context, config: GatewayConfig, html: string, status: 200 | 400 | 403 | 404 | 502 | 503 = 200) {
  c.header('content-security-policy', pageCsp(config.baseUrl));
  c.header('cache-control', 'no-store');
  const preference = config.baseUrl === 'https://mcp.distral.app' ? getCookie(c, 'distral_theme') : undefined;
  return c.html(withAuthTheme(html, preference), status);
}

export function createOAuthRoutes(deps: {
  config: GatewayConfig;
  store: GatewayStore;
  box: SecretBox;
  backend: BackendClient;
  tokens: GatewayTokens;
  /** Hands a fresh Distral access token to the relay so the first MCP call needs no refresh. */
  primeAccessToken: (linkId: string, accessToken: string, expiresIn: number) => void;
}) {
  const { config, store, box, backend, tokens } = deps;
  const app = new Hono();
  const registrations = new Map<string, number[]>();

  /** Starts the sign-in at the person's Distral and returns where to send them. */
  const backendSignInUrl = async (requestId: string, base: string, label: string) => {
    const verifier = randomToken(48);
    const backendState = randomToken(24);
    const url = await backend.authorizeUrl(base, backendState, pkceChallenge(verifier));
    await store.setAuthRequestBackend(requestId, {
      workspace: label,
      backend_base: base,
      backend_state: backendState,
      backend_verifier_enc: box.encrypt(verifier, `auth:${requestId}`),
    });
    return url;
  };

  // Some clients (Gemini among them) take the connector's icon from logo_uri in this metadata.
  const logoUri = config.iconUrl ?? `${config.baseUrl}/icon-512.png`;
  const protectedResource = () => ({
    resource: tokens.resource,
    authorization_servers: [config.baseUrl],
    scopes_supported: SCOPES,
    bearer_methods_supported: ['header'],
    resource_name: 'Distral Docs',
    logo_uri: logoUri,
  });
  app.get('/.well-known/oauth-protected-resource', (c) => c.json(protectedResource()));
  app.get('/.well-known/oauth-protected-resource/mcp', (c) => c.json(protectedResource()));
  app.get('/.well-known/oauth-authorization-server', (c) =>
    c.json({
      issuer: config.baseUrl,
      authorization_endpoint: `${config.baseUrl}/oauth/authorize`,
      token_endpoint: `${config.baseUrl}/oauth/token`,
      registration_endpoint: `${config.baseUrl}/oauth/register`,
      response_types_supported: ['code'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none', 'client_secret_post', 'client_secret_basic'],
      scopes_supported: SCOPES,
      authorization_response_iss_parameter_supported: true,
      logo_uri: logoUri,
    }),
  );

  // ---- dynamic client registration (RFC 7591) ----
  app.post('/oauth/register', async (c) => {
    const ip = registrationClientIp(c);
    const hourAgo = Date.now() - 60 * 60 * 1000;
    const recent = (registrations.get(ip) ?? []).filter((t) => t > hourAgo);
    if (recent.length >= MAX_REGISTRATIONS_PER_IP_PER_HOUR) {
      return c.json({ error: 'slow_down', error_description: 'Too many registrations' }, 429);
    }
    const parsed = z
      .object({
        client_name: z.string().min(1).max(120).default('MCP client'),
        redirect_uris: z.array(z.string().min(1).max(2000)).min(1).max(10),
        token_endpoint_auth_method: z.enum(['none', 'client_secret_post', 'client_secret_basic']).default('none'),
      })
      .safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'invalid_client_metadata', error_description: 'Invalid registration' }, 400);
    const bad = parsed.data.redirect_uris.find((u) => !allowedRedirect(u));
    if (bad) return c.json({ error: 'invalid_redirect_uri', error_description: `Disallowed redirect_uri: ${bad}` }, 400);
    recent.push(Date.now());
    if (!registrations.has(ip) && registrations.size >= MAX_REGISTRATION_TRACKED_IPS) {
      // Prune expired buckets first; evict oldest key if still at capacity so memory stays bounded.
      for (const [k, ts] of registrations) {
        const kept = ts.filter((t) => t > hourAgo);
        if (kept.length === 0) registrations.delete(k);
        else registrations.set(k, kept);
      }
      if (registrations.size >= MAX_REGISTRATION_TRACKED_IPS) {
        const oldestKey = registrations.keys().next().value;
        if (oldestKey !== undefined) registrations.delete(oldestKey);
      }
    }
    registrations.set(ip, recent);

    const clientId = `dgw_${randomUUID().replace(/-/g, '')}`;
    const secret = parsed.data.token_endpoint_auth_method === 'none' ? null : randomToken(32);
    await store.saveClient({
      client_id: clientId,
      client_secret_hash: secret ? sha256(secret) : null,
      client_name: parsed.data.client_name,
      redirect_uris: parsed.data.redirect_uris,
      token_endpoint_auth_method: parsed.data.token_endpoint_auth_method,
      created_at: Date.now(),
    });
    return c.json(
      {
        client_id: clientId,
        ...(secret ? { client_secret: secret, client_secret_expires_at: 0 } : {}),
        client_id_issued_at: Math.floor(Date.now() / 1000),
        client_name: parsed.data.client_name,
        redirect_uris: parsed.data.redirect_uris,
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        token_endpoint_auth_method: parsed.data.token_endpoint_auth_method,
      },
      201,
    );
  });

  // ---- step 1: the AI client sends the person here ----
  app.get('/oauth/authorize', async (c) => {
    const q = c.req.query();
    const client = q.client_id ? await store.getClient(q.client_id) : null;
    if (!client) return htmlResponse(c, config, errorPage('Unknown app', 'This app is not registered with Distral. Try connecting again.'), 400);
    const redirectUri = q.redirect_uri ?? (client.redirect_uris.length === 1 ? client.redirect_uris[0] : undefined);
    if (!redirectUri || !client.redirect_uris.includes(redirectUri)) {
      return htmlResponse(c, config, errorPage('Invalid redirect', 'The app asked to return to an address it did not register.'), 400);
    }
    // From here on, errors go back to the client (RFC 6749 §4.1.2.1).
    const back = (error: string, description: string) => {
      const u = new URL(redirectUri);
      u.searchParams.set('error', error);
      u.searchParams.set('error_description', description);
      if (q.state) u.searchParams.set('state', q.state);
      u.searchParams.set('iss', config.baseUrl);
      return c.redirect(u.toString(), 302);
    };
    if (q.response_type !== 'code') return back('unsupported_response_type', 'Only response_type=code is supported');
    if (!q.code_challenge || q.code_challenge_method !== 'S256') return back('invalid_request', 'PKCE with S256 is required');
    if (q.resource && trimTrailingSlashes(q.resource) !== tokens.resource) return back('invalid_target', `resource must be ${tokens.resource}`);

    if (!config.cloudUrl && !config.selfHosted.enabled) return back('temporarily_unavailable', 'Distral Connect is not available yet');

    const id = randomToken(24);
    await store.saveAuthRequest({
      id,
      client_id: client.client_id,
      redirect_uri: redirectUri,
      code_challenge: q.code_challenge,
      client_state: q.state ?? null,
      expires_at: Date.now() + AUTH_REQUEST_TTL_MS,
      workspace: null,
      backend_base: null,
      backend_state: null,
      backend_verifier_enc: null,
    });
    return htmlResponse(
      c,
      config,
      signInPage({ requestId: id, clientName: client.client_name, cloud: config.cloudUrl !== null, selfHosted: config.selfHosted.enabled }),
    );
  });

  // ---- step 2: the person picks Distral Cloud or names their own server ----
  app.post('/oauth/authorize/continue', async (c) => {
    const form = await c.req.parseBody();
    const requestId = typeof form.request_id === 'string' ? form.request_id : '';
    const req = await store.getAuthRequest(requestId);
    if (!req) return htmlResponse(c, config, errorPage('Sign-in expired', 'Start connecting again from your app.'), 400);
    const client = await store.getClient(req.client_id);
    const clientName = client?.client_name ?? 'your app';
    const page = (extra: { error?: string; server?: string; serverError?: string }) =>
      signInPage({ requestId, clientName, cloud: config.cloudUrl !== null, selfHosted: config.selfHosted.enabled, ...extra });

    const sendToBackend = async (base: string, label: string) => c.redirect(await backendSignInUrl(requestId, base, label), 302);

    if (typeof form.server === 'string' && config.selfHosted.enabled) {
      const typed = form.server;
      let base: string;
      try {
        base = normalizeServerAddress(typed, { allowInsecure: config.selfHosted.allowInsecureTargets });
      } catch (err) {
        const msg = err instanceof EgressError ? err.message : 'That address isn’t valid.';
        return htmlResponse(c, config, page({ server: typed, serverError: msg }), 400);
      }
      const host = new URL(base).hostname;
      if (base === config.baseUrl) {
        return htmlResponse(c, config, page({ server: typed, serverError: 'Enter your own Distral server’s address, not this one.' }), 400);
      }
      if (isCloudBase(base, config)) {
        return htmlResponse(c, config, page({ server: typed, serverError: 'That’s a Distral Cloud address. Choose Continue with Distral Cloud instead.' }), 400);
      }
      if (isBlockedHost(host, config.selfHosted.blockedHosts)) {
        return htmlResponse(c, config, page({ server: typed, serverError: `Distral Connect can’t be used with ${host}.` }), 403);
      }
      const problem = await backend.checkSelfHosted(base);
      if (problem) return htmlResponse(c, config, page({ server: typed, serverError: problem }), 400);
      if (form.confirmed !== 'yes') {
        return htmlResponse(c, config, confirmServerPage({ requestId, clientName, server: base, host: new URL(base).host }));
      }
      try {
        return await sendToBackend(base, new URL(base).host);
      } catch (err) {
        console.error(JSON.stringify({ level: 'error', msg: 'backend authorize failed', backend: new URL(base).host, error: String(err) }));
        return htmlResponse(c, config, errorPage('Server unavailable', `We couldn't start signing in at ${new URL(base).host}. Try again in a minute.`), 502);
      }
    }

    if (form.cloud === 'yes' && config.cloudUrl) {
      // Distral Cloud signs the person in once and tells us which workspace is theirs.
      const u = new URL(`${config.cloudUrl}/connect/workspace`);
      u.search = new URLSearchParams({ state: requestId, redirect_uri: `${config.baseUrl}/oauth/cloud/callback` }).toString();
      const secure = config.baseUrl.startsWith('https://') ? '; Secure' : '';
      c.header('set-cookie', `${cloudCookieName(config)}=${requestId}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${AUTH_REQUEST_TTL_MS / 1000}${secure}`);
      return c.redirect(u.toString(), 302);
    }
    return htmlResponse(c, config, page({ error: 'Choose Distral Cloud or enter your own server’s address.' }), 400);
  });

  // ---- step 2b: Distral Cloud sends the person back with their workspace; send them to sign in there ----
  app.get('/oauth/cloud/callback', async (c) => {
    const q = c.req.query();
    const requestId = q.state ?? '';
    const cookie = (c.req.header('cookie') ?? '')
      .split(';')
      .map((p) => p.trim())
      .find((p) => p.startsWith(`${cloudCookieName(config)}=`))
      ?.slice(cloudCookieName(config).length + 1);
    const req = config.cloudUrl && requestId ? await store.getAuthRequest(requestId) : null;
    if (!req || !cookie || !safeEqual(cookie, requestId)) {
      return htmlResponse(c, config, errorPage('Sign-in expired', 'Start connecting again from your app.'), 400);
    }
    c.header('set-cookie', `${cloudCookieName(config)}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${config.baseUrl.startsWith('https://') ? '; Secure' : ''}`);
    const client = await store.getClient(req.client_id);
    const page = (error: string) =>
      signInPage({ requestId, clientName: client?.client_name ?? 'your app', cloud: true, selfHosted: config.selfHosted.enabled, error });
    if (q.error) return htmlResponse(c, config, page('Signing in to Distral Cloud was cancelled. Try again.'), 400);
    const workspace = (q.workspace ?? '').trim().toLowerCase();
    if (!isWorkspaceName(workspace)) return htmlResponse(c, config, page('Distral Cloud didn’t name a workspace. Try again.'), 400);
    const base = `${config.cloudUrl}/w/${workspace}`;
    try {
      return c.redirect(await backendSignInUrl(requestId, base, workspace), 302);
    } catch (err) {
      if (err instanceof WorkspaceUnavailable) {
        if (err.retryAfter) c.header('retry-after', err.retryAfter);
        return htmlResponse(c, config, page(err.message), 503);
      }
      console.error(JSON.stringify({ level: 'error', msg: 'backend authorize failed', workspace, error: String(err) }));
      return htmlResponse(c, config, errorPage('Workspace unavailable', `We couldn't reach the "${workspace}" workspace. Try again in a minute.`), 502);
    }
  });

  // ---- step 3: the person's Distral sends them back with a code ----
  app.get('/oauth/callback', async (c) => {
    const q = c.req.query();
    const req = q.state ? await store.takeAuthRequestByBackendState(q.state) : null;
    if (!req || !req.backend_base || !req.backend_verifier_enc || !req.workspace) {
      return htmlResponse(c, config, errorPage('Sign-in expired', 'Start connecting again from your app.'), 400);
    }
    const toClient = (params: Record<string, string>) => {
      const u = new URL(req.redirect_uri);
      for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
      if (req.client_state) u.searchParams.set('state', req.client_state);
      u.searchParams.set('iss', config.baseUrl);
      return c.redirect(u.toString(), 302);
    };
    if (q.error) return toClient({ error: 'access_denied', error_description: 'Sign-in to Distral was cancelled or refused' });
    try {
      const meta = await backend.metadata(req.backend_base);
      // RFC 9207: the code must come from the server we sent the person to.
      if (q.iss && q.iss !== meta.issuer) return toClient({ error: 'access_denied', error_description: 'Unexpected issuer' });
      if (!q.code) return toClient({ error: 'access_denied', error_description: 'No code from Distral' });
      const verifier = box.decrypt(req.backend_verifier_enc, `auth:${req.id}`);
      const t = await backend.exchangeCode(req.backend_base, q.code, verifier);

      const linkId = randomUUID();
      await store.saveLink({
        id: linkId,
        client_id: req.client_id,
        backend_base: req.backend_base,
        workspace: req.workspace,
        refresh_token_enc: box.encrypt(t.refresh_token, `link:${linkId}`),
        access_token_enc: box.encrypt(t.access_token, `link-at:${linkId}`),
        access_expires_at: Date.now() + t.expires_in * 1000,
        created_at: Date.now(),
        last_used_at: null,
      });
      deps.primeAccessToken(linkId, t.access_token, t.expires_in);

      const code = randomToken(32);
      await store.saveCode({
        code_hash: sha256(code),
        client_id: req.client_id,
        redirect_uri: req.redirect_uri,
        code_challenge: req.code_challenge,
        link_id: linkId,
        expires_at: Date.now() + CODE_TTL_MS,
      });
      return toClient({ code });
    } catch (err) {
      // Callback state is single-use. Let the client restart authorization rather than retry a code.
      if (err instanceof WorkspaceUnavailable) return toClient({ error: 'temporarily_unavailable', error_description: 'Workspace unavailable. Try connecting again shortly.' });
      console.error(JSON.stringify({ level: 'error', msg: 'backend code exchange failed', workspace: req.workspace, error: String(err) }));
      const msg = err instanceof BackendError && err.grantRefused ? 'Distral refused the sign-in' : 'Could not finish signing in to Distral';
      return toClient({ error: 'server_error', error_description: msg });
    }
  });

  // ---- step 4: the AI client trades the code (and later refresh tokens) for gateway tokens ----
  app.post('/oauth/token', async (c) => {
    const ct = c.req.header('content-type') ?? '';
    const raw: Record<string, unknown> = ct.includes('application/json')
      ? ((await c.req.json().catch(() => ({}))) as Record<string, unknown>)
      : await c.req.parseBody();
    const p: Record<string, string> = {};
    for (const [k, v] of Object.entries(raw)) if (typeof v === 'string') p[k] = v;

    let clientId = p.client_id;
    let clientSecret = p.client_secret;
    const basic = c.req.header('authorization');
    if (basic?.startsWith('Basic ')) {
      const decoded = Buffer.from(basic.slice(6), 'base64').toString('utf8');
      const i = decoded.indexOf(':');
      if (i > 0) {
        clientId = decodeURIComponent(decoded.slice(0, i));
        clientSecret = decodeURIComponent(decoded.slice(i + 1));
      }
    }
    const client = clientId ? await store.getClient(clientId) : null;
    if (!client) return c.json({ error: 'invalid_client' }, 401);
    if (client.client_secret_hash && (!clientSecret || !safeEqual(sha256(clientSecret), client.client_secret_hash))) {
      return c.json({ error: 'invalid_client' }, 401);
    }
    if (p.resource && trimTrailingSlashes(p.resource) !== tokens.resource) return c.json({ error: 'invalid_target' }, 400);

    const issue = async (linkId: string, familyId: string) => {
      const refresh = randomToken(32);
      await store.saveRefresh({
        token_hash: sha256(refresh),
        family_id: familyId,
        client_id: client.client_id,
        link_id: linkId,
        expires_at: Date.now() + REFRESH_TTL_MS,
      });
      return c.json({
        access_token: await tokens.mint({ linkId, clientId: client.client_id }),
        token_type: 'Bearer',
        expires_in: ACCESS_TOKEN_TTL_S,
        refresh_token: refresh,
        scope: SCOPES.join(' '),
      });
    };

    if (p.grant_type === 'authorization_code') {
      if (!p.code || !p.code_verifier) return c.json({ error: 'invalid_request', error_description: 'code and code_verifier are required' }, 400);
      const code = await store.consumeCode(sha256(p.code));
      if (
        !code ||
        code.used_at !== null ||
        code.expires_at < Date.now() ||
        code.client_id !== client.client_id ||
        (p.redirect_uri !== undefined && p.redirect_uri !== code.redirect_uri) ||
        !safeEqual(pkceChallenge(p.code_verifier), code.code_challenge)
      ) {
        return c.json({ error: 'invalid_grant' }, 400);
      }
      if (!(await store.getLink(code.link_id))) return c.json({ error: 'invalid_grant' }, 400);
      return issue(code.link_id, randomUUID());
    }

    if (p.grant_type === 'refresh_token') {
      const existing = p.refresh_token ? await store.getRefresh(sha256(p.refresh_token)) : null;
      if (!existing || existing.client_id !== client.client_id) return c.json({ error: 'invalid_grant' }, 400);
      if (existing.revoked_at !== null) {
        // A rotated token came back: someone else may hold it. End the whole family.
        await store.revokeRefreshFamily(existing.family_id);
        return c.json({ error: 'invalid_grant', error_description: 'Refresh token reuse detected' }, 400);
      }
      if (existing.expires_at < Date.now() || !(await store.getLink(existing.link_id))) return c.json({ error: 'invalid_grant' }, 400);
      if (!(await store.claimRefresh(existing.token_hash))) {
        // Another request rotated this token first: treat it like a replay.
        await store.revokeRefreshFamily(existing.family_id);
        return c.json({ error: 'invalid_grant', error_description: 'Refresh token reuse detected' }, 400);
      }
      return issue(existing.link_id, existing.family_id);
    }

    return c.json({ error: 'unsupported_grant_type' }, 400);
  });

  app.post('/oauth/revoke', async (c) => {
    const body = (await c.req.parseBody().catch(() => ({}))) as Record<string, unknown>;
    if (typeof body.token === 'string') {
      const r = await store.getRefresh(sha256(body.token));
      // Disconnecting the app ends the link, so the gateway stops using the person's Distral token.
      if (r) await store.deleteLink(r.link_id);
    }
    return c.body(null, 200);
  });

  return app;
}
