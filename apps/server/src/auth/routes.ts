import { randomBytes, randomUUID } from 'node:crypto';
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { ScopeSchema, type Scope } from '@distral/shared';
import type { ServerConfig } from '../config.js';
import { ClientMetadataResolver, isMetadataClientId } from './client-metadata.js';
import type { OidcBridge } from './oidc.js';

export type OidcIdentity = { subject: string; email?: string; emailVerified?: boolean; name?: string };

/** Marks a pending upstream sign-in as a person signing in to the web app, not a chatbot connecting. */
export const WEB_SIGN_IN_CLIENT_ID = 'distral-web-ui';
/** People may take a while at their provider (MFA, picking an account). */
const WEB_SIGN_IN_TTL_MS = 10 * 60 * 1000;

/** Only same-site paths, so the sign-in can't be used to bounce people to another site. */
/** Sends a person back to the sign-in screen with a message, instead of a JSON error page. */
export function redirectWithSignInError(c: Context, message: string, basePath = ''): Response {
  return c.redirect(`${basePath}/?sign_in_error=${encodeURIComponent(message)}`, 302);
}

/**
 * Only paths on this server, under its base path, so the sign-in can't be used to bounce people
 * to another site or, on Distral Cloud, to another workspace on the same host.
 */
export function safeReturnPath(raw: string | undefined, basePath = ''): string {
  const home = `${basePath}/`;
  if (!raw || !raw.startsWith('/') || raw.startsWith('//') || raw.startsWith('/\\') || /[\r\n\\]/.test(raw)) return home;
  if (basePath) {
    if (raw !== basePath && !raw.startsWith(home) && !raw.startsWith(`${basePath}?`)) return home;
    // A dot segment or an encoded slash in the path could climb out of the workspace.
    const pathOnly = raw.split(/[?#]/)[0] ?? '';
    if (/(^|\/)(\.|%2e){1,2}(\/|$)/i.test(pathOnly) || /%2f|%5c/i.test(pathOnly)) return home;
  }
  return raw;
}
import type { AuthStore } from './store.js';
import { RELAY_REFUSED_MESSAGE, type ConnectRelayPolicy } from './connect-relay.js';
import { clientIp, createFailedSignInCounter, WindowCounter } from './rate-limit.js';
import { ROLE_SCOPES, SignInRefusedError, userForSignIn } from './users.js';
import {
  ACCESS_TOKEN_TTL_SECONDS,
  AUTH_CODE_TTL_MS,
  REFRESH_TOKEN_TTL_MS,
  hashToken,
  mintAccessToken,
  safeEqualStrings,
  verifyPkceS256,
} from './tokens.js';

const DcrRequestSchema = z.object({
  client_name: z.string().min(1).max(120).default('MCP Client'),
  redirect_uris: z.array(z.string().min(1)).min(1).max(20),
  grant_types: z.array(z.string()).default(['authorization_code', 'refresh_token']),
  response_types: z.array(z.string()).optional(),
  token_endpoint_auth_method: z
    .enum(['none', 'client_secret_post', 'client_secret_basic'])
    .default('none'),
});

export function isAllowedRedirectUri(uri: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(uri);
  } catch {
    return false;
  }
  if (parsed.hash) return false;
  if (parsed.protocol === 'https:') return true;
  if (
    parsed.protocol === 'http:' &&
    (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1' || parsed.hostname === '[::1]')
  ) {
    return true;
  }
  // Allow native app custom URI schemes (e.g., claude://, cursor://), disallow unsafe ones
  if (
    parsed.protocol !== 'http:' &&
    parsed.protocol !== 'javascript:' &&
    parsed.protocol !== 'data:' &&
    parsed.protocol !== 'vbscript:'
  ) {
    return true;
  }
  return false;
}

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

function isLoopbackHttp(u: URL): boolean {
  return u.protocol === 'http:' && LOOPBACK_HOSTS.has(u.hostname);
}

/**
 * Exact redirect URI match, except that a loopback redirect matches on any port
 * (RFC 8252 section 7.3). Native clients such as Claude Code bind a fresh port
 * every session and declare the port-less form in their client metadata.
 */
export function redirectUriMatches(registered: string[], requested: string): boolean {
  if (registered.includes(requested)) return true;
  let req: URL;
  try {
    req = new URL(requested);
  } catch {
    return false;
  }
  if (!isLoopbackHttp(req)) return false;
  return registered.some((r) => {
    try {
      const reg = new URL(r);
      return isLoopbackHttp(reg) && reg.hostname === req.hostname && reg.pathname === req.pathname && reg.search === req.search;
    } catch {
      return false;
    }
  });
}

/** Canonical form of a resource URI: lowercase scheme and host, no trailing slash (RFC 8707). */
export function canonicalResource(uri: string): string {
  try {
    const u = new URL(uri);
    if (u.hash) return uri;
    return `${u.protocol}//${u.host}${u.pathname.replace(/\/+$/, '')}${u.search}`;
  } catch {
    return uri.replace(/\/+$/, '');
  }
}

/** The host a browser will be sent to after approval, as shown on the consent page. */
function redirectHostLabel(redirectUri: string): { host: string; loopback: boolean } {
  try {
    const u = new URL(redirectUri);
    if (u.protocol === 'http:' || u.protocol === 'https:') return { host: u.host, loopback: isLoopbackHttp(u) };
    return { host: `${u.protocol}//`, loopback: false };
  } catch {
    return { host: redirectUri, loopback: false };
  }
}

/**
 * Scopes Distral does not know (openid, offline_access, profile, ...) are dropped
 * rather than rejected: some clients add them by habit, and RFC 6749 lets the
 * server grant fewer scopes than requested. The token response lists what was granted.
 */
function parseRequestedScopes(rawScope: string | undefined, defaults: Scope[]): Scope[] {
  const scopes: Scope[] = [];
  for (const tok of (rawScope ?? '').trim().split(/\s+/).filter(Boolean)) {
    const parsed = ScopeSchema.safeParse(tok);
    // `admin` is never granted to OAuth clients; it is dropped like an unknown scope.
    if (parsed.success && parsed.data !== 'admin' && !scopes.includes(parsed.data)) scopes.push(parsed.data);
  }
  return scopes.length > 0 ? scopes : defaults;
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function redirectNotice(target: { host: string; loopback: boolean }): string {
  const warn = target.loopback
    ? '<p class="warn">This app runs on this computer. Approve only if you just started the sign-in yourself, because any program on the computer can use this address.</p>'
    : '';
  return `<p>After you approve, you will be sent to <strong>${escapeHtml(target.host)}</strong>. Only continue if you started this sign-in from that app.</p>${warn}`;
}

const PAGE_STYLE = `
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; background: #f6f6f4; color: #161615; margin: 0; padding: 32px 16px; }
    .card { max-width: 440px; margin: 0 auto; background: #fff; border: 1px solid #deded9; border-radius: 10px; padding: 24px; }
    h1 { font-size: 18px; margin: 0 0 8px; }
    p { font-size: 14px; color: #4a4a47; line-height: 1.5; }
    ul { font-size: 13px; padding-left: 20px; }
    button { width: 100%; margin-top: 12px; padding: 10px; background: #161615; color: #fff; border: 0; border-radius: 6px; font-size: 14px; font-weight: 600; cursor: pointer; }
    button.secondary { background: #fff; color: #161615; border: 1px solid #cfcfc9; }
    .warn { background: #fff4e5; color: #7a4b00; padding: 8px 10px; border-radius: 6px; font-size: 13px; }`;

/** Consent step after an upstream (OIDC) sign-in: the user approves this client explicitly. */
function renderConsentPage(params: {
  basePath: string;
  clientName: string;
  redirectUri: string;
  scopes: Scope[];
  resource: string;
  subject: string;
  consentId: string;
}): string {
  const scopeList = params.scopes.map((s) => `<li><code>${escapeHtml(s)}</code></li>`).join('');
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Authorize ${escapeHtml(params.clientName)} — Distral Docs</title>
  <style>${PAGE_STYLE}</style>
</head>
<body>
  <div class="card">
    <h1>Allow ${escapeHtml(params.clientName)} to use your wiki?</h1>
    <p>Signed in as <strong>${escapeHtml(params.subject)}</strong>. This grants access to <code>${escapeHtml(params.resource)}</code> with scopes:</p>
    <ul>${scopeList}</ul>
    ${redirectNotice(redirectHostLabel(params.redirectUri))}
    <form method="POST" action="${escapeHtml(params.basePath)}/oauth/consent">
      <input type="hidden" name="consent_id" value="${escapeHtml(params.consentId)}" />
      <button type="submit" name="decision" value="approve">Allow</button>
      <button type="submit" name="decision" value="deny" class="secondary">Deny</button>
    </form>
  </div>
</body>
</html>`;
}

function renderLocalAuthorizePage(params: {
  basePath: string;
  clientName: string;
  clientId: string;
  redirectUri: string;
  state: string;
  codeChallenge: string;
  codeChallengeMethod: string;
  scopes: Scope[];
  resource: string;
  errorMessage?: string;
}): string {
  const target = redirectHostLabel(params.redirectUri);
  const scopeList = params.scopes
    .map((s) => `<li><code>${escapeHtml(s)}</code></li>`)
    .join('');

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Authorize ${escapeHtml(params.clientName)} — Distral Docs</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; background: #f6f6f4; color: #161615; margin: 0; padding: 32px 16px; }
    .card { max-width: 440px; margin: 0 auto; background: #fff; border: 1px solid #deded9; border-radius: 10px; padding: 24px; }
    h1 { font-size: 18px; margin: 0 0 8px; }
    p { font-size: 14px; color: #4a4a47; line-height: 1.5; }
    ul { font-size: 13px; padding-left: 20px; }
    label { display: block; font-size: 13px; font-weight: 600; margin-top: 14px; }
    input[type=text], input[type=password] { width: 100%; box-sizing: border-box; padding: 8px 10px; margin-top: 6px; border: 1px solid #cfcfc9; border-radius: 6px; font-size: 14px; }
    button { width: 100%; margin-top: 18px; padding: 10px; background: #161615; color: #fff; border: 0; border-radius: 6px; font-size: 14px; font-weight: 600; cursor: pointer; }
    .warn { background: #fff4e5; color: #7a4b00; padding: 8px 10px; border-radius: 6px; font-size: 13px; }
    .err { background: #fde8e8; color: #9b1c1c; padding: 8px 10px; border-radius: 6px; font-size: 13px; margin-bottom: 12px; }
  </style>
</head>
<body>
  <div class="card">
    <h1>Authorize ${escapeHtml(params.clientName)}</h1>
    <p>Grant access to Distral Docs MCP (<code>${escapeHtml(params.resource)}</code>) with scopes:</p>
    <ul>${scopeList}</ul>
    ${redirectNotice(target)}
    ${params.errorMessage ? `<div class="err">${escapeHtml(params.errorMessage)}</div>` : ''}
    <form method="POST" action="${escapeHtml(params.basePath)}/oauth/authorize">
      <input type="hidden" name="client_id" value="${escapeHtml(params.clientId)}" />
      <input type="hidden" name="redirect_uri" value="${escapeHtml(params.redirectUri)}" />
      <input type="hidden" name="state" value="${escapeHtml(params.state)}" />
      <input type="hidden" name="code_challenge" value="${escapeHtml(params.codeChallenge)}" />
      <input type="hidden" name="code_challenge_method" value="${escapeHtml(params.codeChallengeMethod)}" />
      <input type="hidden" name="scope" value="${escapeHtml(params.scopes.join(' '))}" />
      <input type="hidden" name="resource" value="${escapeHtml(params.resource)}" />
      <label>Username <input type="text" name="username" required autocomplete="username" /></label>
      <label>Password <input type="password" name="password" required autocomplete="current-password" /></label>
      <button type="submit">Approve &amp; Continue</button>
    </form>
  </div>
</body>
</html>`;
}

export function createOAuthRoutes(deps: {
  config: ServerConfig;
  store: AuthStore;
  oidcBridge?: OidcBridge;
  /** Shared with the web login so both count toward the same limit. */
  failedPasswords?: WindowCounter;
  /** Resolves HTTPS client_ids (Client ID Metadata Documents). Injectable for tests. */
  clientMetadata?: ClientMetadataResolver;
  /** Finishes a person's sign-in to the web app after the provider sends them back (sets the session cookie). */
  completeWebSignIn?: (c: Context, identity: OidcIdentity, returnTo: string) => Promise<Response>;
  /** Whether Distral Connect (mcp.distral.app) may link to this server. */
  relayPolicy?: ConnectRelayPolicy;
}): Hono {
  const { config, store, oidcBridge } = deps;
  const relayRefuses = (client: { redirect_uris: string[] } | null | undefined) => deps.relayPolicy?.refuses(client) ?? false;
  const clientMetadata = deps.clientMetadata ?? new ClientMetadataResolver();
  const app = new Hono();
  const mcpResourceUrl = canonicalResource(`${config.baseUrl}/mcp`);

  // Slow down password guessing and registration floods. Behind a reverse proxy every
  // request shares the proxy's address, so these limits then apply to all callers together.
  const failedPasswords = deps.failedPasswords ?? createFailedSignInCounter();
  const registrations = new WindowCounter(20, 60 * 60 * 1000);
  const MAX_REGISTRATIONS_PER_HOUR = 300;

  // One-time consent records for the OIDC flow: created after upstream sign-in,
  // consumed when the user presses Allow or Deny. Kept in memory on purpose; a
  // restart only means the user signs in again.
  const pendingConsents = new Map<
    string,
    {
      clientId: string;
      clientName: string;
      redirectUri: string;
      subject: string;
      scopes: Scope[];
      codeChallenge: string;
      resource: string;
      state: string | null;
      expiresAt: number;
    }
  >();
  const takeConsent = (id: string) => {
    const rec = pendingConsents.get(id);
    pendingConsents.delete(id);
    for (const [k, v] of pendingConsents) if (v.expiresAt < Date.now()) pendingConsents.delete(k);
    return rec && rec.expiresAt >= Date.now() ? rec : undefined;
  };

  const userAllowed = (identity: { subject: string; email?: string; emailVerified?: boolean }) => {
    const oidc = config.oidc;
    if (!oidc) return false;
    if (oidc.allowAnyUser) return true;
    const email = (identity.email ?? (identity.subject.includes('@') ? identity.subject : '')).toLowerCase();
    if (!email) return false;
    // Providers that report email_verified=false let anyone claim any address.
    if (identity.emailVerified === false) return false;
    if (oidc.allowedEmails.includes(email)) return true;
    const domain = email.slice(email.lastIndexOf('@') + 1);
    return oidc.allowedDomains.includes(domain);
  };

  // Sign-in and consent pages must not be framed by another site (clickjacking).
  app.use('/oauth/*', async (c, next) => {
    await next();
    c.res.headers.set('X-Frame-Options', 'DENY');
    c.res.headers.set('Content-Security-Policy', "frame-ancestors 'none'");
    c.res.headers.set('Cache-Control', 'no-store');
  });

  // RFC 9728 Protected Resource Metadata
  const protectedResourceDoc = () => ({
    resource: mcpResourceUrl,
    authorization_servers: [config.baseUrl],
    scopes_supported: ['knowledge:read', 'knowledge:write', 'raw:write'],
    bearer_methods_supported: ['header'],
  });
  app.get('/.well-known/oauth-protected-resource', (c) => c.json(protectedResourceDoc()));
  app.get('/.well-known/oauth-protected-resource/mcp', (c) => c.json(protectedResourceDoc()));

  // RFC 8414 Authorization Server Metadata
  app.get('/.well-known/oauth-authorization-server', (c) =>
    c.json({
      issuer: config.baseUrl,
      authorization_endpoint: `${config.baseUrl}/oauth/authorize`,
      token_endpoint: `${config.baseUrl}/oauth/token`,
      registration_endpoint: `${config.baseUrl}/oauth/register`,
      revocation_endpoint: `${config.baseUrl}/oauth/revoke`,
      response_types_supported: ['code'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none', 'client_secret_post', 'client_secret_basic'],
      scopes_supported: ['knowledge:read', 'knowledge:write', 'raw:write'],
      client_id_metadata_document_supported: true,
      authorization_response_iss_parameter_supported: true,
    }),
  );

  // RFC 7591 Dynamic Client Registration
  app.post('/oauth/register', async (c) => {
    const ip = clientIp(c);
    const hourAgo = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    if (registrations.blocked(ip) || store.countClientsCreatedSince(hourAgo) >= MAX_REGISTRATIONS_PER_HOUR) {
      c.header('Retry-After', '3600');
      return c.json({ error: 'temporarily_unavailable', error_description: 'Too many client registrations' }, 429);
    }
    registrations.add(ip);
    let rawBody: unknown;
    try {
      rawBody = await c.req.json();
    } catch {
      return c.json({ error: 'invalid_client_metadata', error_description: 'Invalid JSON body' }, 400);
    }

    const parsed = DcrRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        {
          error: 'invalid_client_metadata',
          error_description: 'Invalid registration payload',
          issues: parsed.error.issues,
        },
        400,
      );
    }

    for (const uri of parsed.data.redirect_uris) {
      if (!isAllowedRedirectUri(uri)) {
        return c.json(
          {
            error: 'invalid_redirect_uri',
            error_description: `Disallowed redirect_uri: ${uri}`,
          },
          400,
        );
      }
    }

    if (relayRefuses({ redirect_uris: parsed.data.redirect_uris })) {
      return c.json({ error: 'access_denied', error_description: RELAY_REFUSED_MESSAGE }, 403);
    }

    const clientId = `dst_cli_${randomUUID().replace(/-/g, '')}`;
    const isConfidential = parsed.data.token_endpoint_auth_method !== 'none';
    const clientSecret = isConfidential ? randomBytes(24).toString('hex') : undefined;
    const createdAt = new Date().toISOString();

    store.saveClient({
      client_id: clientId,
      client_secret_hash: clientSecret ? hashToken(clientSecret) : null,
      client_name: parsed.data.client_name,
      redirect_uris: parsed.data.redirect_uris,
      grant_types: parsed.data.grant_types,
      token_endpoint_auth_method: parsed.data.token_endpoint_auth_method,
      created_at: createdAt,
    });

    return c.json(
      {
        client_id: clientId,
        ...(clientSecret ? { client_secret: clientSecret, client_secret_expires_at: 0 } : {}),
        client_id_issued_at: Math.floor(Date.now() / 1000),
        client_name: parsed.data.client_name,
        redirect_uris: parsed.data.redirect_uris,
        grant_types: parsed.data.grant_types,
        response_types: ['code'],
        token_endpoint_auth_method: parsed.data.token_endpoint_auth_method,
      },
      201,
    );
  });

  /** Looks up a registered client, or fetches and records a metadata-document client. */
  const findClient = async (clientId: string) => {
    if (!isMetadataClientId(clientId)) return { client: store.getClient(clientId) };
    try {
      const doc = await clientMetadata.resolve(clientId);
      for (const uri of doc.redirect_uris) {
        if (!isAllowedRedirectUri(uri)) {
          return { error: `Client metadata lists a disallowed redirect_uri: ${uri}` };
        }
      }
      const client = {
        client_id: clientId,
        client_secret_hash: null,
        client_name: doc.client_name,
        redirect_uris: doc.redirect_uris,
        grant_types: doc.grant_types ?? ['authorization_code', 'refresh_token'],
        token_endpoint_auth_method: 'none' as const,
        created_at: new Date().toISOString(),
      };
      // Recorded so the token endpoint knows the client; refreshed on every authorize.
      store.upsertClient(client);
      return { client: store.getClient(clientId) };
    } catch (err) {
      return { error: err instanceof Error ? err.message : 'Client metadata document could not be fetched' };
    }
  };

  const validateAuthorizeParams = async (input: Record<string, string | undefined>) => {
    const clientId = input.client_id;
    const redirectUri = input.redirect_uri;
    const responseType = input.response_type ?? 'code';
    const codeChallenge = input.code_challenge;
    const codeChallengeMethod = input.code_challenge_method;
    const state = input.state ?? '';
    const resource = canonicalResource(input.resource ?? mcpResourceUrl);

    if (!clientId || !redirectUri) {
      return { ok: false as const, error: 'invalid_request', desc: 'client_id and redirect_uri are required' };
    }
    const found = await findClient(clientId);
    const client = found.client;
    if (!client) {
      return { ok: false as const, error: 'invalid_client', desc: found.error ?? 'Unknown client_id' };
    }
    if (!redirectUriMatches(client.redirect_uris, redirectUri)) {
      return { ok: false as const, error: 'invalid_request', desc: 'redirect_uri mismatch' };
    }
    if (relayRefuses(client)) {
      // The redirect URI is verified, so the refusal goes back to the relay, which shows it.
      const back = new URL(redirectUri);
      back.searchParams.set('error', 'access_denied');
      back.searchParams.set('error_description', RELAY_REFUSED_MESSAGE);
      if (state) back.searchParams.set('state', state);
      back.searchParams.set('iss', config.baseUrl);
      return { ok: false as const, error: 'access_denied', desc: RELAY_REFUSED_MESSAGE, redirect: back.toString() };
    }
    if (responseType !== 'code') {
      return { ok: false as const, error: 'unsupported_response_type', desc: 'Only response_type=code is supported' };
    }
    if (!codeChallenge || codeChallengeMethod !== 'S256') {
      return {
        ok: false as const,
        error: 'invalid_request',
        desc: 'PKCE with code_challenge and code_challenge_method=S256 is required (OAuth 2.1)',
      };
    }
    if (resource !== mcpResourceUrl) {
      return {
        ok: false as const,
        error: 'invalid_target',
        desc: `Resource must match ${mcpResourceUrl}`,
      };
    }

    let scopes: Scope[];
    try {
      scopes = parseRequestedScopes(input.scope, config.defaultOidcScopes);
    } catch (err) {
      return {
        ok: false as const,
        error: 'invalid_scope',
        desc: err instanceof Error ? err.message : 'Invalid scope',
      };
    }

    return {
      ok: true as const,
      client,
      redirectUri,
      state,
      codeChallenge,
      scopes,
      resource,
    };
  };

  const issueCodeRedirect = (params: {
    clientId: string;
    redirectUri: string;
    subject: string;
    scopes: Scope[];
    codeChallenge: string;
    resource: string;
    state: string | null;
  }) => {
    const code = randomBytes(24).toString('base64url');
    store.saveAuthCode({
      code_hash: hashToken(code),
      client_id: params.clientId,
      redirect_uri: params.redirectUri,
      subject: params.subject,
      scopes: params.scopes,
      workspaces: ['*'],
      code_challenge: params.codeChallenge,
      code_challenge_method: 'S256',
      resource: params.resource,
      expires_at: Date.now() + AUTH_CODE_TTL_MS,
    });

    const redirect = new URL(params.redirectUri);
    redirect.searchParams.set('code', code);
    if (params.state) {
      redirect.searchParams.set('state', params.state);
    }
    // RFC 9207: tells the client which server issued the code (mix-up protection).
    redirect.searchParams.set('iss', config.baseUrl);
    return redirect.toString();
  };

  // GET /oauth/authorize
  app.get('/oauth/authorize', async (c) => {
    const query = c.req.query();
    const validated = await validateAuthorizeParams(query);
    if (!validated.ok) {
      if ('redirect' in validated && validated.redirect) return c.redirect(validated.redirect, 302);
      return c.json({ error: validated.error, error_description: validated.desc }, 400);
    }

    if (config.authMode === 'oidc') {
      if (!oidcBridge) {
        return c.json({ error: 'server_error', error_description: 'OIDC bridge not configured' }, 500);
      }
      const upstreamState = randomBytes(24).toString('base64url');
      const nonce = randomBytes(24).toString('base64url');
      const oidcVerifier = randomBytes(32).toString('base64url');

      store.savePendingOidc({
        state: upstreamState,
        nonce,
        oidc_code_verifier: oidcVerifier,
        client_id: validated.client.client_id,
        redirect_uri: validated.redirectUri,
        client_state: validated.state || null,
        client_code_challenge: validated.codeChallenge,
        scopes: validated.scopes,
        resource: validated.resource,
        expires_at: Date.now() + AUTH_CODE_TTL_MS,
      });

      const upstreamUrl = await oidcBridge.buildAuthorizationUrl({
        state: upstreamState,
        nonce,
        codeVerifier: oidcVerifier,
      });
      return c.redirect(upstreamUrl, 302);
    }

    return c.html(
      renderLocalAuthorizePage({
        basePath: config.basePath,
        clientName: validated.client.client_name,
        clientId: validated.client.client_id,
        redirectUri: validated.redirectUri,
        state: validated.state,
        codeChallenge: validated.codeChallenge,
        codeChallengeMethod: 'S256',
        scopes: validated.scopes,
        resource: validated.resource,
      }),
    );
  });

  // POST /oauth/authorize (local credentials approval)
  app.post('/oauth/authorize', async (c) => {
    if (config.authMode !== 'local') {
      return c.json({ error: 'invalid_request', error_description: 'Local authorize disabled in OIDC mode' }, 400);
    }

    const form = await c.req.parseBody();
    const asStrings: Record<string, string | undefined> = {};
    for (const [k, v] of Object.entries(form)) {
      if (typeof v === 'string') asStrings[k] = v;
    }

    const validated = await validateAuthorizeParams({
      ...asStrings,
      response_type: 'code',
    });
    if (!validated.ok) {
      if ('redirect' in validated && validated.redirect) return c.redirect(validated.redirect, 302);
      return c.json({ error: validated.error, error_description: validated.desc }, 400);
    }

    const ip = clientIp(c);
    if (failedPasswords.blocked(ip)) {
      c.header('Retry-After', '900');
      return c.json({ error: 'temporarily_unavailable', error_description: 'Too many failed sign-in attempts' }, 429);
    }
    const username = asStrings.username ?? '';
    const password = asStrings.password ?? '';
    const validUser =
      safeEqualStrings(username, config.localAdminUsername) &&
      safeEqualStrings(password, config.localAdminPassword);

    if (!validUser) {
      failedPasswords.add(ip);
      return c.html(
        renderLocalAuthorizePage({
        basePath: config.basePath,
          clientName: validated.client.client_name,
          clientId: validated.client.client_id,
          redirectUri: validated.redirectUri,
          state: validated.state,
          codeChallenge: validated.codeChallenge,
          codeChallengeMethod: 'S256',
          scopes: validated.scopes,
          resource: validated.resource,
          errorMessage: 'Invalid username or password',
        }),
        401,
      );
    }

    const redirectUrl = issueCodeRedirect({
      clientId: validated.client.client_id,
      redirectUri: validated.redirectUri,
      subject: username,
      scopes: validated.scopes,
      codeChallenge: validated.codeChallenge,
      resource: validated.resource,
      state: validated.state || null,
    });
    return c.redirect(redirectUrl, 302);
  });

  // GET /oauth/callback (upstream OIDC callback)
  /** Start a person's sign-in to the web app with the OIDC provider. */
  app.get('/oauth/web/start', async (c) => {
    if (config.authMode !== 'oidc' || !oidcBridge) {
      return c.json({ error: 'invalid_request', error_description: 'OIDC sign-in is not enabled on this server' }, 404);
    }
    const state = randomBytes(24).toString('base64url');
    const nonce = randomBytes(24).toString('base64url');
    const verifier = randomBytes(32).toString('base64url');
    store.savePendingOidc({
      state,
      nonce,
      oidc_code_verifier: verifier,
      client_id: WEB_SIGN_IN_CLIENT_ID,
      redirect_uri: safeReturnPath(c.req.query('return_to'), config.basePath),
      client_state: null,
      client_code_challenge: '',
      scopes: [],
      resource: '',
      expires_at: Date.now() + WEB_SIGN_IN_TTL_MS,
    });
    return c.redirect(await oidcBridge.buildAuthorizationUrl({ state, nonce, codeVerifier: verifier }), 302);
  });

  app.get('/oauth/callback', async (c) => {
    if (!oidcBridge) {
      return c.json({ error: 'invalid_request', error_description: 'OIDC not enabled' }, 400);
    }
    const errParam = c.req.query('error');
    if (errParam) {
      return c.json(
        { error: errParam, error_description: c.req.query('error_description') ?? 'Upstream OIDC error' },
        400,
      );
    }

    const state = c.req.query('state');
    const code = c.req.query('code');
    if (!state || !code) {
      return c.json({ error: 'invalid_request', error_description: 'Missing state or code' }, 400);
    }

    const pending = store.consumePendingOidc(state);
    if (!pending || pending.expires_at < Date.now()) {
      return c.json({ error: 'invalid_grant', error_description: 'Expired or unknown OAuth state' }, 400);
    }

    try {
      const identity = await oidcBridge.exchangeCode({
        code,
        codeVerifier: pending.oidc_code_verifier,
        expectedNonce: pending.nonce,
      });

      const isWebSignIn = pending.client_id === WEB_SIGN_IN_CLIENT_ID;
      if (!userAllowed(identity)) {
        if (isWebSignIn) return redirectWithSignInError(c, 'This account is not allowed to use this Distral server.', config.basePath);
        return c.json(
          { error: 'access_denied', error_description: 'This account is not allowed to use this Distral server' },
          403,
        );
      }
      if (isWebSignIn) {
        if (!deps.completeWebSignIn) {
          return redirectWithSignInError(c, 'Web sign-in is not available on this server.', config.basePath);
        }
        return deps.completeWebSignIn(c, identity, safeReturnPath(pending.redirect_uri, config.basePath));
      }
      const client = store.getClient(pending.client_id);
      if (!client) {
        return c.json({ error: 'invalid_client', error_description: 'Unknown client_id' }, 400);
      }

      // Create the user on first sign-in (or accept their invite), and never grant a chatbot
      // more than the user's role allows.
      let user;
      try {
        user = userForSignIn(
          store,
          { ...identity, displayName: identity.name },
          { defaultRole: config.defaultRole, ownerEmails: config.ownerEmails },
        );
      } catch (err) {
        if (err instanceof SignInRefusedError) {
          return c.json({ error: 'access_denied', error_description: err.message }, 403);
        }
        throw err;
      }
      const grantedScopes = pending.scopes.filter((s) => ROLE_SCOPES[user.role].includes(s));

      // Signing in upstream proves who the user is, not that they meant to connect
      // this client. Ask them, showing where the code will be sent.
      const consentId = randomBytes(24).toString('base64url');
      pendingConsents.set(consentId, {
        clientId: pending.client_id,
        clientName: client.client_name,
        redirectUri: pending.redirect_uri,
        subject: identity.subject,
        scopes: grantedScopes,
        codeChallenge: pending.client_code_challenge,
        resource: pending.resource,
        state: pending.client_state,
        expiresAt: Date.now() + AUTH_CODE_TTL_MS,
      });
      return c.html(
        renderConsentPage({
          basePath: config.basePath,
          clientName: client.client_name,
          redirectUri: pending.redirect_uri,
          scopes: grantedScopes,
          resource: pending.resource,
          subject: identity.subject,
          consentId,
        }),
      );
    } catch (err) {
      if (pending.client_id === WEB_SIGN_IN_CLIENT_ID) {
        console.error('[distral] web sign-in with the OIDC provider failed:', err);
        return redirectWithSignInError(c, 'Signing in with your provider failed. Try again.', config.basePath);
      }
      return c.json(
        {
          error: 'server_error',
          error_description: err instanceof Error ? err.message : 'OIDC callback failed',
        },
        502,
      );
    }
  });

  // POST /oauth/consent (OIDC mode: the user's Allow / Deny after upstream sign-in)
  app.post('/oauth/consent', async (c) => {
    const form = await c.req.parseBody();
    const consentId = typeof form.consent_id === 'string' ? form.consent_id : '';
    const rec = takeConsent(consentId);
    if (!rec) {
      return c.json({ error: 'invalid_request', error_description: 'Expired or unknown consent request' }, 400);
    }
    if (form.decision !== 'approve') {
      const redirect = new URL(rec.redirectUri);
      redirect.searchParams.set('error', 'access_denied');
      if (rec.state) redirect.searchParams.set('state', rec.state);
      redirect.searchParams.set('iss', config.baseUrl);
      return c.redirect(redirect.toString(), 302);
    }
    const redirectUrl = issueCodeRedirect({
      clientId: rec.clientId,
      redirectUri: rec.redirectUri,
      subject: rec.subject,
      scopes: rec.scopes,
      codeChallenge: rec.codeChallenge,
      resource: rec.resource,
      state: rec.state,
    });
    return c.redirect(redirectUrl, 302);
  });

  // POST /oauth/token
  app.post('/oauth/token', async (c) => {
    const contentType = c.req.header('content-type') ?? '';
    let params: Record<string, string | undefined> = {};
    if (contentType.includes('application/json')) {
      const json = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
      for (const [k, v] of Object.entries(json)) {
        if (typeof v === 'string') params[k] = v;
      }
    } else {
      const body = await c.req.parseBody();
      for (const [k, v] of Object.entries(body)) {
        if (typeof v === 'string') params[k] = v;
      }
    }

    // Extract client_id / client_secret from Basic auth if present
    let clientId = params.client_id;
    let clientSecret = params.client_secret;
    const authHeader = c.req.header('authorization');
    if (authHeader?.startsWith('Basic ')) {
      const decoded = Buffer.from(authHeader.slice(6), 'base64').toString('utf8');
      const sep = decoded.indexOf(':');
      if (sep !== -1) {
        clientId = decodeURIComponent(decoded.slice(0, sep));
        clientSecret = decodeURIComponent(decoded.slice(sep + 1));
      }
    }

    const grantType = params.grant_type;
    if (!clientId) {
      return c.json({ error: 'invalid_client', error_description: 'client_id is required' }, 401);
    }
    const client = store.getClient(clientId);
    if (!client) {
      return c.json({ error: 'invalid_client', error_description: 'Unknown client_id' }, 401);
    }
    if (client.client_secret_hash) {
      if (!clientSecret || !safeEqualStrings(hashToken(clientSecret), client.client_secret_hash)) {
        return c.json({ error: 'invalid_client', error_description: 'Invalid client_secret' }, 401);
      }
    }
    if (relayRefuses(client)) {
      // invalid_grant makes the relay drop its link, so the person is asked to connect again.
      return c.json({ error: 'invalid_grant', error_description: RELAY_REFUSED_MESSAGE }, 400);
    }

    if (grantType === 'authorization_code') {
      const code = params.code;
      const redirectUri = params.redirect_uri;
      const codeVerifier = params.code_verifier;
      if (!code || !redirectUri || !codeVerifier) {
        return c.json(
          { error: 'invalid_request', error_description: 'code, redirect_uri, and code_verifier are required' },
          400,
        );
      }

      const codeRec = store.consumeAuthCode(hashToken(code));
      if (
        !codeRec ||
        codeRec.used_at !== null ||
        codeRec.expires_at < Date.now() ||
        codeRec.client_id !== client.client_id ||
        codeRec.redirect_uri !== redirectUri
      ) {
        return c.json({ error: 'invalid_grant', error_description: 'Invalid or expired authorization code' }, 400);
      }

      if (params.resource && canonicalResource(params.resource) !== codeRec.resource) {
        return c.json({ error: 'invalid_target', error_description: 'Resource mismatch' }, 400);
      }

      if (!verifyPkceS256(codeVerifier, codeRec.code_challenge)) {
        return c.json({ error: 'invalid_grant', error_description: 'PKCE verification failed' }, 400);
      }

      const accessToken = await mintAccessToken(
        config,
        {
          subject: codeRec.subject,
          clientId: client.client_id,
          scopes: codeRec.scopes,
          workspaces: codeRec.workspaces,
          authType: 'oauth',
          actorType: 'agent',
        },
        codeRec.resource,
      );

      const refreshPlain = randomBytes(32).toString('base64url');
      const familyId = randomUUID();
      store.saveRefreshToken({
        token_hash: hashToken(refreshPlain),
        family_id: familyId,
        client_id: client.client_id,
        subject: codeRec.subject,
        scopes: codeRec.scopes,
        workspaces: codeRec.workspaces,
        resource: codeRec.resource,
        expires_at: Date.now() + REFRESH_TOKEN_TTL_MS,
      });

      return c.json({
        access_token: accessToken,
        token_type: 'Bearer',
        expires_in: ACCESS_TOKEN_TTL_SECONDS,
        refresh_token: refreshPlain,
        scope: codeRec.scopes.join(' '),
      });
    }

    if (grantType === 'refresh_token') {
      const refreshPlain = params.refresh_token;
      if (!refreshPlain) {
        return c.json({ error: 'invalid_request', error_description: 'refresh_token is required' }, 400);
      }

      const oldHash = hashToken(refreshPlain);
      const existing = store.getRefreshToken(oldHash);
      if (!existing || existing.client_id !== client.client_id) {
        return c.json({ error: 'invalid_grant', error_description: 'Invalid refresh_token' }, 400);
      }

      // Refresh token reuse detection (OAuth 2.1): revoke entire family
      if (existing.revoked_at !== null) {
        store.revokeRefreshTokenFamily(existing.family_id);
        return c.json(
          { error: 'invalid_grant', error_description: 'Refresh token reuse detected; family revoked' },
          400,
        );
      }

      if (existing.expires_at < Date.now()) {
        return c.json({ error: 'invalid_grant', error_description: 'Refresh token expired' }, 400);
      }

      const newRefreshPlain = randomBytes(32).toString('base64url');
      const newHash = hashToken(newRefreshPlain);
      store.rotateRefreshToken(oldHash, newHash);
      store.saveRefreshToken({
        token_hash: newHash,
        family_id: existing.family_id,
        client_id: existing.client_id,
        subject: existing.subject,
        scopes: existing.scopes,
        workspaces: existing.workspaces,
        resource: existing.resource,
        expires_at: Date.now() + REFRESH_TOKEN_TTL_MS,
      });

      const accessToken = await mintAccessToken(
        config,
        {
          subject: existing.subject,
          clientId: existing.client_id,
          scopes: existing.scopes,
          workspaces: existing.workspaces,
          authType: 'oauth',
          actorType: 'agent',
        },
        existing.resource,
      );

      return c.json({
        access_token: accessToken,
        token_type: 'Bearer',
        expires_in: ACCESS_TOKEN_TTL_SECONDS,
        refresh_token: newRefreshPlain,
        scope: existing.scopes.join(' '),
      });
    }

    return c.json({ error: 'unsupported_grant_type', error_description: `Unsupported grant_type: ${grantType}` }, 400);
  });

  // POST /oauth/revoke
  app.post('/oauth/revoke', async (c) => {
    const body = (await c.req.parseBody().catch(() => ({}))) as Record<string, unknown>;
    const token = typeof body.token === 'string' ? body.token : undefined;
    if (token) {
      store.revokeRefreshToken(hashToken(token));
    }
    return c.body(null, 200);
  });

  return app;
}
