import { randomUUID } from 'node:crypto';
import type { Context } from 'hono';
import { BackendError, WorkspaceUnavailable, type BackendClient } from './backend.js';
import type { GatewayConfig } from './config.js';
import type { SecretBox } from './crypto.js';
import type { GatewayTokens } from './oauth.js';
import type { GatewayStore, LinkRecord } from './store.js';

/** Largest request body the relay forwards. MCP requests are small JSON-RPC messages. */
export const MAX_BODY_BYTES = 4 * 1024 * 1024;
/** How long the relay waits for the Distral server to start answering. Streams may then run on. */
const RESPONSE_TIMEOUT_MS = 60_000;
/** Refresh a little before expiry so a request never carries a token that lapses in flight. */
const EXPIRY_SKEW_MS = 60_000;

const FORWARD_REQUEST_HEADERS = ['content-type', 'accept', 'mcp-session-id', 'mcp-protocol-version', 'last-event-id'];
const FORWARD_RESPONSE_HEADERS = ['content-type', 'mcp-session-id', 'cache-control'];

/** Largest initialize answer the relay reads to point its icons here. Larger ones pass through unchanged. */
const MAX_INITIALIZE_BYTES = 256 * 1024;

/** True when the request body is a single JSON-RPC `initialize` call. */
export function isInitializeRequest(body: ArrayBuffer | undefined): boolean {
  if (!body || body.byteLength === 0 || body.byteLength > 64 * 1024) return false;
  try {
    const msg = JSON.parse(new TextDecoder().decode(body)) as { method?: unknown };
    return !Array.isArray(msg) && msg?.method === 'initialize';
  } catch {
    return false;
  }
}

/**
 * Points `serverInfo.icons` in an initialize answer (JSON or a short SSE stream) at the gateway.
 * MCP clients only show icons served from the server's own origin and fetch them without
 * credentials, and the person's Distral is on another host (a Cloud workspace's icons also sit
 * behind its sign-in). Anything that doesn't parse is returned as it came.
 */
export function rewriteInitializeIcons(text: string, icons: Array<{ src: string; mimeType: string; sizes: string[]; theme?: string }>): string {
  const fix = (json: string): string => {
    try {
      const msg = JSON.parse(json) as { result?: { serverInfo?: Record<string, unknown> } };
      if (!msg?.result?.serverInfo || typeof msg.result.serverInfo !== 'object') return json;
      msg.result.serverInfo.icons = icons;
      return JSON.stringify(msg);
    } catch {
      return json;
    }
  };
  if (text.trimStart().startsWith('{')) return fix(text);
  return text.replace(/^data: ?(.*)$/gm, (line, json: string) => (json.trimStart().startsWith('{') ? `data: ${fix(json)}` : line));
}

/**
 * The streaming relay behind /mcp. It swaps the client's gateway token for a Distral access
 * token, forwards the request to the person's Distral, and streams the answer back without
 * keeping it. The one answer it reads is `initialize`, to point the server's icons at this host.
 * Only metadata is logged: never bodies, tool names or arguments.
 */
export class Relay {
  /** Per-instance cache of decrypted access tokens. The sealed copy in the store is shared by all instances. */
  private readonly accessTokens = new Map<string, { token: string; until: number }>();
  /** Joins concurrent refreshes of one link inside this instance; the store lock covers other instances. */
  private readonly refreshing = new Map<string, Promise<string | null>>();
  /** Per-link token buckets. Each instance keeps its own, so the hosted limit is per instance. */
  private readonly buckets = new Map<string, { tokens: number; at: number }>();

  constructor(
    private readonly config: GatewayConfig,
    private readonly store: GatewayStore,
    private readonly box: SecretBox,
    private readonly backend: BackendClient,
    private readonly tokens: GatewayTokens,
  ) {}

  primeAccessToken(linkId: string, token: string, expiresIn: number): void {
    this.accessTokens.set(linkId, { token, until: Date.now() + expiresIn * 1000 - EXPIRY_SKEW_MS });
  }

  /** Drops cached Distral access tokens (for tests, and after a key rotation). */
  forgetAccessTokens(): void {
    this.accessTokens.clear();
  }

  /** The stored access token for a link, if it is still good and isn't the one that just failed. */
  private storedAccessToken(link: LinkRecord, failed?: string): string | null {
    if (!link.access_token_enc || !link.access_expires_at || link.access_expires_at - EXPIRY_SKEW_MS <= Date.now()) return null;
    const token = this.box.decrypt(link.access_token_enc, `link-at:${link.id}`);
    if (token === failed) return null;
    this.accessTokens.set(link.id, { token, until: link.access_expires_at - EXPIRY_SKEW_MS });
    return token;
  }

  /**
   * A Distral access token for the link. Pass `failed` after a 401 to get a different one.
   * Refreshing spends the link's Distral refresh token, so it happens under the store's link
   * lock, and an instance that waited for the lock uses what the winner stored instead.
   */
  private async accessToken(link: LinkRecord, failed?: string): Promise<string | null> {
    const hit = this.accessTokens.get(link.id);
    if (hit && hit.until > Date.now() && hit.token !== failed) return hit.token;
    const stored = this.storedAccessToken(link, failed);
    if (stored) return stored;
    const pending = this.refreshing.get(link.id);
    if (pending) return pending;
    const run = this.store.withLinkLock(link.id, async () => {
      const current = await this.store.getLink(link.id);
      if (!current) return null;
      const fresh = this.storedAccessToken(current, failed);
      if (fresh) return fresh;
      try {
        const rt = this.box.decrypt(current.refresh_token_enc, `link:${link.id}`);
        const t = await this.backend.refresh(current.backend_base, rt);
        const expiresAt = Date.now() + t.expires_in * 1000;
        await this.store.updateLinkTokens(link.id, {
          refresh_token_enc: this.box.encrypt(t.refresh_token, `link:${link.id}`),
          access_token_enc: this.box.encrypt(t.access_token, `link-at:${link.id}`),
          access_expires_at: expiresAt,
        });
        this.primeAccessToken(link.id, t.access_token, t.expires_in);
        return t.access_token;
      } catch (err) {
        if (err instanceof BackendError && err.grantRefused) {
          // The person's Distral revoked us (or the admin turned the relay off): end the link,
          // so the client is asked to connect again.
          await this.store.deleteLink(link.id);
          this.accessTokens.delete(link.id);
          log({ msg: 'link ended by Distral', link: link.id, backend: hostOf(current.backend_base) });
          return null;
        }
        throw err;
      }
    });
    this.refreshing.set(link.id, run);
    try {
      return await run;
    } finally {
      this.refreshing.delete(link.id);
    }
  }

  /** Token bucket: refills at the configured rate, holds up to two seconds' worth for bursts. */
  private take(linkId: string): boolean {
    const rate = this.config.linkRateLimitPerSecond;
    const capacity = rate * 2;
    const now = Date.now();
    const b = this.buckets.get(linkId) ?? { tokens: capacity, at: now };
    b.tokens = Math.min(capacity, b.tokens + ((now - b.at) / 1000) * rate);
    b.at = now;
    if (this.buckets.size > 50_000) this.buckets.clear(); // bound memory; a reset only grants a fresh burst
    this.buckets.set(linkId, b);
    if (b.tokens < 1) return false;
    b.tokens -= 1;
    return true;
  }

  private unauthorized(c: Context, error?: 'invalid_token') {
    const meta = `${this.config.baseUrl}/.well-known/oauth-protected-resource/mcp`;
    c.header('WWW-Authenticate', `Bearer resource_metadata="${meta}", scope="knowledge:read knowledge:write"${error ? `, error="${error}"` : ''}`);
    return c.json({ error: error ?? 'unauthorized', error_description: error ? 'Token is invalid or expired' : 'Missing Bearer token' }, 401);
  }

  async handle(c: Context): Promise<Response> {
    const started = Date.now();
    const requestId = randomUUID();
    c.header('x-request-id', requestId);

    const auth = c.req.header('authorization');
    if (!auth?.startsWith('Bearer ')) return this.unauthorized(c);
    const principal = await this.tokens.verify(auth.slice(7).trim());
    if (!principal) return this.unauthorized(c, 'invalid_token');
    const link = await this.store.getLink(principal.linkId);
    if (!link || link.client_id !== principal.clientId) return this.unauthorized(c, 'invalid_token');

    if (!this.take(link.id)) {
      c.header('retry-after', '1');
      return c.json({ error: 'rate_limited', error_description: 'Too many requests for this connection. Slow down and retry.' }, 429);
    }

    const method = c.req.method;
    let body: ArrayBuffer | undefined;
    if (method === 'POST') {
      const declared = Number(c.req.header('content-length') ?? 0);
      if (declared > MAX_BODY_BYTES) return c.json({ error: 'payload_too_large' }, 413);
      body = await c.req.arrayBuffer();
      if (body.byteLength > MAX_BODY_BYTES) return c.json({ error: 'payload_too_large' }, 413);
    }
    const headers = new Headers();
    for (const h of FORWARD_REQUEST_HEADERS) {
      const v = c.req.header(h);
      if (v) headers.set(h, v);
    }

    const send = async (token: string) => {
      headers.set('authorization', `Bearer ${token}`);
      const ac = new AbortController();
      const timer = setTimeout(() => ac.abort(), RESPONSE_TIMEOUT_MS);
      // Stop the upstream stream when the client goes away.
      c.req.raw.signal.addEventListener('abort', () => ac.abort(), { once: true });
      try {
        return await this.backend.fetchFor(link.backend_base)(this.backend.resourceFor(link.backend_base), {
          method,
          headers,
          body: body && body.byteLength > 0 ? body : undefined,
          redirect: 'manual',
          signal: ac.signal,
        });
      } finally {
        clearTimeout(timer);
      }
    };

    let upstream: Response;
    try {
      const token = await this.accessToken(link);
      if (!token) return this.unauthorized(c, 'invalid_token');
      upstream = await send(token);
      if (upstream.status === 401) {
        // The cached token was revoked or the server restarted with new keys: refresh once and retry.
        await upstream.body?.cancel();
        const fresh = await this.accessToken(link, token);
        if (!fresh) return this.unauthorized(c, 'invalid_token');
        upstream = await send(fresh);
      }
    } catch (err) {
      if (err instanceof WorkspaceUnavailable) {
        // Discovery or refresh reached the Cloud router first. Keep the link and let the client retry.
        if (err.retryAfter) c.header('retry-after', err.retryAfter);
        return c.json({ error: err.code, message: err.message }, 503);
      }
      log({ level: 'error', msg: 'relay failed', request_id: requestId, link: link.id, backend: hostOf(link.backend_base), error: String(err) });
      return c.json({ error: 'bad_gateway', error_description: 'Could not reach your Distral server' }, 502);
    }

    this.store.touchLink(link.id).catch((err: unknown) => log({ level: 'error', msg: 'touch failed', link: link.id, error: String(err) }));
    log({
      msg: 'relay',
      request_id: requestId,
      link: link.id,
      backend: hostOf(link.backend_base),
      method,
      status: upstream.status,
      ms: Date.now() - started,
      request_bytes: body?.byteLength ?? 0,
    });

    if (upstream.status >= 300 && upstream.status < 400) {
      // Never follow or pass on redirects from a backend.
      await upstream.body?.cancel();
      return c.json({ error: 'bad_gateway', error_description: 'Unexpected redirect from Distral' }, 502);
    }
    const out = new Headers({ 'x-request-id': requestId });
    for (const h of FORWARD_RESPONSE_HEADERS) {
      const v = upstream.headers.get(h);
      if (v) out.set(h, v);
    }
    if (upstream.status === 503 && this.backend.isCloudWorkspace(link.backend_base)) {
      const retryAfter = upstream.headers.get('retry-after');
      if (retryAfter) out.set('retry-after', retryAfter);
    }
    if (upstream.ok && isInitializeRequest(body)) {
      const declared = Number(upstream.headers.get('content-length') ?? 0);
      if (declared <= MAX_INITIALIZE_BYTES) {
        const text = await readCapped(upstream, MAX_INITIALIZE_BYTES);
        if (text !== null) return new Response(rewriteInitializeIcons(text, this.icons()), { status: upstream.status, headers: out });
        return c.json({ error: 'bad_gateway', error_description: 'Your Distral server sent an unexpectedly large answer' }, 502);
      }
    }
    return new Response(upstream.body, { status: upstream.status, headers: out });
  }

  /** The same icons a Distral server names (apps/server/src/mcp/server.ts), served by the gateway. */
  private icons() {
    const base = this.config.baseUrl;
    // Gemini reads the first icon and shows it only from a Google-hosted address; see config.iconUrl.
    const hosted = this.config.iconUrl ? [{ src: this.config.iconUrl, mimeType: 'image/png', sizes: ['512x512'] }] : [];
    return [
      ...hosted,
      { src: `${base}/icon-192.png`, mimeType: 'image/png', sizes: ['192x192'], theme: 'light' },
      { src: `${base}/icon-512.png`, mimeType: 'image/png', sizes: ['512x512'], theme: 'light' },
      { src: `${base}/icon-dark-192.png`, mimeType: 'image/png', sizes: ['192x192'], theme: 'dark' },
      { src: `${base}/icon-dark-512.png`, mimeType: 'image/png', sizes: ['512x512'], theme: 'dark' },
    ];
  }
}

/** Reads a whole response as text, or null if it is longer than `max` bytes. */
async function readCapped(res: Response, max: number): Promise<string | null> {
  if (!res.body) return '';
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}

function hostOf(base: string): string {
  try {
    return new URL(base).host;
  } catch {
    return 'invalid';
  }
}

function log(entry: Record<string, unknown>): void {
  const line = JSON.stringify({ level: 'info', time: new Date().toISOString(), ...entry });
  if (entry.level === 'error') console.error(line);
  else if (process.env.LOG_LEVEL !== 'warn') console.log(line);
}
