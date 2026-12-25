import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { serve } from '@hono/node-server';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import pg from 'pg';
import { afterEach, describe, expect, it } from 'vitest';
import { createDistralApp, type DistralAppInstance } from '../../server/src/app.js';
import { ConnectRelayPolicy } from '../../server/src/auth/connect-relay.js';
import { loadServerConfig } from '../../server/src/config.js';
import { createGatewayApp, type GatewayInstance } from '../src/app.js';
import { loadGatewayConfig } from '../src/config.js';
import { pkceChallenge } from '../src/crypto.js';
import { PostgresGatewayStore } from '../src/store-postgres.js';
import { SqliteGatewayStore, type GatewayStore } from '../src/store.js';

/** Set to run every test against Postgres too, e.g. postgresql://postgres@127.0.0.1:5432/postgres. */
const PG_URL = process.env.GATEWAY_TEST_DATABASE_URL;
type StoreKind = 'sqlite' | 'postgres';
const STORE_KINDS: StoreKind[] = PG_URL ? ['sqlite', 'postgres'] : ['sqlite'];

/** Opens stores for the test and gives raw access to the links table, whichever database it is. */
async function testDb(kind: StoreKind) {
  if (kind === 'sqlite') {
    const store = new SqliteGatewayStore(':memory:');
    cleanups.push(() => store.close());
    return {
      // Every instance shares the one in-process store, as a single SQLite gateway would.
      open: async (): Promise<GatewayStore> => store,
      links: async () => store.db.prepare('SELECT * FROM links').all() as Array<Record<string, unknown>>,
      expireAccessTokens: async () => void store.db.prepare('UPDATE links SET access_expires_at = 0').run(),
    };
  }
  const schema = `gw_${randomBytes(6).toString('hex')}`;
  const admin = new pg.Client({ connectionString: PG_URL });
  await admin.connect();
  await admin.query(`CREATE SCHEMA ${schema}`);
  cleanups.push(async () => {
    await admin.query(`DROP SCHEMA ${schema} CASCADE`);
    await admin.end();
  });
  const url = new URL(PG_URL!);
  url.searchParams.set('options', `-c search_path=${schema}`);
  return {
    // Each instance gets its own connection pool, like separate Cloud Run instances.
    open: async (): Promise<GatewayStore> => {
      const store = await PostgresGatewayStore.connect(url.toString());
      cleanups.push(() => store.close());
      return store;
    },
    links: async () => (await admin.query(`SELECT * FROM ${schema}.gateway_links`)).rows as Array<Record<string, unknown>>,
    expireAccessTokens: async () => void (await admin.query(`UPDATE ${schema}.gateway_links SET access_expires_at = 0`)),
  };
}

const ADMIN_PASSWORD = 'gateway-e2e-password';
const CLIENT_REDIRECT = 'http://127.0.0.1:48123/callback';

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()!();
});

async function listen(fetchFn: (req: Request) => Response | Promise<Response>) {
  const server = serve({ fetch: fetchFn, hostname: '127.0.0.1', port: 0 }) as unknown as http.Server;
  await new Promise<void>((resolve) => (server.listening ? resolve() : server.once('listening', () => resolve())));
  const port = (server.address() as { port: number }).port;
  return { server, base: `http://127.0.0.1:${port}`, port };
}

interface StartOptions {
  /** Serve the Distral as the "acme" workspace of a stand-in Distral Cloud (default), or as someone's own server. */
  tenant?: boolean;
  /** The workspace the stand-in Cloud names after sign-in ("acme" by default), or 'cancel'. */
  cloudAnswer?: string;
  /** Stand in for the Cloud router while a workspace isn't ready to receive the request. */
  cloudResponse?: (path: string, method: string) => Response | undefined;
  backendEnv?: Record<string, string>;
  gatewayEnv?: Record<string, string>;
}

async function start(kind: StoreKind = 'sqlite', instances = 1, opts: StartOptions = {}) {
  // The gateway's public origin is fixed first, so the Distral can name it as its relay.
  const gateways: GatewayInstance[] = [];
  const g = await listen((req) => gateways[0]!.app.fetch(req));
  cleanups.push(() => new Promise<void>((r) => g.server.close(() => r())));

  // A stand-in for cloud.distral.app: its control plane names the person's workspace, and its
  // router forwards /w/<name>/* to that workspace's Distral, which runs under the prefix. Here "acme" is the real Distral below.
  const cloudTenant = opts.tenant !== false;
  let backendBase = '';
  const cloud = await listen(async (req) => {
    const u = new URL(req.url);
    if (u.pathname === '/connect/workspace') {
      const back = new URL(u.searchParams.get('redirect_uri')!);
      if (back.origin + back.pathname !== `${g.base}/oauth/cloud/callback`) return new Response('bad redirect_uri', { status: 400 });
      back.searchParams.set('state', u.searchParams.get('state')!);
      if (opts.cloudAnswer === 'cancel') back.searchParams.set('error', 'access_denied');
      else back.searchParams.set('workspace', opts.cloudAnswer ?? 'acme');
      return Response.redirect(back.toString(), 302);
    }
    // The router forwards the path unchanged; the workspace's Distral serves it under its prefix.
    const forwarded =
      u.pathname.startsWith('/w/acme/') ||
      u.pathname === '/.well-known/oauth-authorization-server/w/acme' ||
      u.pathname.startsWith('/.well-known/oauth-protected-resource/w/acme');
    if (!forwarded) return new Response('not found', { status: 404 });
    const path = u.pathname;
    const pending = opts.cloudResponse?.(path, req.method);
    if (pending) return pending;
    const init: RequestInit & { duplex?: string } = { method: req.method, headers: req.headers, redirect: 'manual' };
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      init.body = req.body;
      init.duplex = 'half';
    }
    return fetch(backendBase + path + u.search, init);
  });
  cleanups.push(() => new Promise<void>((r) => cloud.server.close(() => r())));

  // A real Distral server: the "acme" Cloud workspace, or someone's own server.
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'distral-gw-backend-'));
  cleanups.push(() => fs.rm(dataDir, { recursive: true, force: true }));
  let distral: DistralAppInstance | null = null;
  const b = await listen((req) => distral!.app.fetch(req));
  distral = await createDistralApp(
    loadServerConfig({
      PORT: String(b.port),
      HOST: '127.0.0.1',
      BASE_URL: cloudTenant ? `${cloud.base}/w/acme` : b.base,
      DATA_DIR: dataDir,
      LOCAL_ADMIN_USERNAME: 'admin',
      LOCAL_ADMIN_PASSWORD: ADMIN_PASSWORD,
      JWT_SECRET: 'gateway-e2e-backend-jwt-secret-32-chars!!',
      CONNECT_RELAY_ORIGINS: g.base,
      ...opts.backendEnv,
    }),
  );
  backendBase = b.base;
  const backendInstance = distral;
  cleanups.push(() => new Promise<void>((r) => b.server.close(() => (backendInstance.close(), r()))));

  // The gateway. Several instances share one store, as on Cloud Run.
  const db = await testDb(kind);
  const env = {
    GATEWAY_JWT_SECRET: 'gateway-e2e-jwt-secret-at-least-32-characters',
    GATEWAY_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
    ...(cloudTenant ? { CLOUD_URL: cloud.base } : {}),
    ...opts.gatewayEnv,
  };
  // All instances sit behind one public origin, so they must agree on it.
  const bases: string[] = [g.base];
  for (let i = 0; i < instances; i++) {
    const config = loadGatewayConfig({ ...env, PORT: String(g.port), GATEWAY_BASE_URL: g.base });
    gateways.push(await createGatewayApp(config, { store: await db.open() }));
  }
  // Extra instances listen on their own ports but present the shared origin's config.
  for (let i = 1; i < instances; i++) {
    const extra = await listen(rewriteTo(gateways[i]!, g.base));
    bases.push(extra.base);
    cleanups.push(() => new Promise<void>((r) => extra.server.close(() => r())));
  }

  return { backendBase: b.base, cloudBase: cloud.base, gatewayBase: g.base, instanceBases: bases, distral: backendInstance, gateway: gateways[0]!, gateways, db };
}

/** Serves an instance on another port as if requests came to the shared public origin. */
function rewriteTo(instance: GatewayInstance, origin: string) {
  return (req: Request) => {
    const u = new URL(req.url);
    return instance.app.fetch(new Request(origin + u.pathname + u.search, req));
  };
}

/** Runs the whole connect flow the way Claude or ChatGPT would, signing in at the backend as admin. */
async function register(gatewayBase: string) {
  const reg = await fetch(`${gatewayBase}/oauth/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ client_name: 'Claude', redirect_uris: [CLIENT_REDIRECT] }),
  });
  expect(reg.status).toBe(201);
  const { client_id: clientId } = (await reg.json()) as { client_id: string };
  return clientId;
}

function authorizeUrl(gatewayBase: string, clientId: string, verifier: string) {
  const authorize = new URL(`${gatewayBase}/oauth/authorize`);
  authorize.search = new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: CLIENT_REDIRECT,
    code_challenge: pkceChallenge(verifier),
    code_challenge_method: 'S256',
    state: 'client-state',
    resource: `${gatewayBase}/mcp`,
  }).toString();
  return authorize;
}

/** The gateway's Cloud cookie from a response, as "name=value". */
function cloudCookie(res: Response): string | null {
  const raw = res.headers.get('set-cookie');
  return raw ? raw.split(';')[0]! : null;
}

async function connect(gatewayBase: string, opts: { server?: string } = {}) {
  const clientId = await register(gatewayBase);
  const verifier = randomBytes(32).toString('base64url');
  const page = await fetch(authorizeUrl(gatewayBase, clientId, verifier));
  expect(page.status).toBe(200);
  expect(page.headers.get('content-security-policy')).toContain("default-src 'none'");
  const html = await page.text();
  expect(html).toContain('Connect Claude to Distral');
  const requestId = html.match(/name="request_id" value="([^"]+)"/)![1]!;

  const post = (fields: Record<string, string>) =>
    fetch(`${gatewayBase}/oauth/authorize/continue`, {
      method: 'POST',
      redirect: 'manual',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ request_id: requestId, ...fields }).toString(),
    });
  if (opts.server === undefined) {
    // Distral Cloud: the gateway sends the person to sign in at Cloud, which names their workspace.
    const toCloud = await post({ cloud: 'yes' });
    expect(toCloud.status).toBe(302);
    const cookie = cloudCookie(toCloud);
    expect(cookie).toBe(`dgw_cloud=${requestId}`);
    const fromCloud = await fetch(toCloud.headers.get('location')!, { redirect: 'manual' });
    expect(fromCloud.status).toBe(302);
    const cloudCallback = fromCloud.headers.get('location')!;
    const cont = await fetch(cloudCallback, { redirect: 'manual', headers: { cookie: cookie! } });
    return { clientId, verifier, cont, requestId, html, toCloud: new URL(toCloud.headers.get('location')!), cloudCallback, cookie: cookie! };
  }
  // A self-hosted server: the gateway checks it and asks the person to confirm the host first.
  const check = await post({ server: opts.server });
  if (check.status !== 200) return { clientId, verifier, cont: check, requestId, html };
  const confirmHtml = await check.text();
  expect(confirmHtml).toContain('name="confirmed" value="yes"');
  const server = confirmHtml.match(/name="server" value="([^"]+)"/)![1]!;
  return { clientId, verifier, cont: await post({ server, confirmed: 'yes' }), requestId, confirmHtml, html };
}

async function finishAtBackend(cont: Response) {
  expect(cont.status).toBe(302);
  const toBackend = new URL(cont.headers.get('location')!);
  // The person signs in on their Distral's own page and approves.
  const p = toBackend.searchParams;
  const approve = await fetch(`${toBackend.origin}${toBackend.pathname}`, {
    method: 'POST',
    redirect: 'manual',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: p.get('client_id')!,
      redirect_uri: p.get('redirect_uri')!,
      state: p.get('state')!,
      code_challenge: p.get('code_challenge')!,
      code_challenge_method: 'S256',
      scope: p.get('scope')!,
      resource: p.get('resource')!,
      username: 'admin',
      password: ADMIN_PASSWORD,
    }).toString(),
  });
  expect(approve.status).toBe(302);
  return { toBackend, backToGateway: approve.headers.get('location')! };
}

async function tokenRequest(gatewayBase: string, params: Record<string, string>) {
  const res = await fetch(`${gatewayBase}/oauth/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(params).toString(),
  });
  return { status: res.status, json: (await res.json()) as Record<string, string> };
}

async function fullyConnected(gatewayBase: string, opts: { server?: string } = {}) {
  const { clientId, verifier, cont } = await connect(gatewayBase, opts);
  const { toBackend, backToGateway } = await finishAtBackend(cont);
  const cb = await fetch(backToGateway, { redirect: 'manual' });
  expect(cb.status).toBe(302);
  const toClient = new URL(cb.headers.get('location')!);
  const tokens = await tokenRequest(gatewayBase, {
    grant_type: 'authorization_code',
    code: toClient.searchParams.get('code')!,
    redirect_uri: CLIENT_REDIRECT,
    client_id: clientId,
    code_verifier: verifier,
    resource: `${gatewayBase}/mcp`,
  });
  expect(tokens.status).toBe(200);
  return { clientId, toBackend, toClient, tokens: tokens.json };
}

async function mcpClient(gatewayBase: string, accessToken: string) {
  const client = new Client({ name: 'gateway-e2e', version: '1.0.0' });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`${gatewayBase}/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${accessToken}` } },
    }),
  );
  cleanups.push(() => client.close());
  return client;
}

describe.each(STORE_KINDS)('Distral gateway (mcp.distral.app front door) on %s', (kind) => {
  it('serves the Distral icon where clients look for one', async () => {
    const { gatewayBase } = await start(kind);
    for (const p of ['/favicon.ico', '/favicon.png', '/apple-touch-icon.png', '/icon-192.png', '/icon-512.png', '/icon-dark-192.png', '/icon-dark-512.png']) {
      const res = await fetch(`${gatewayBase}${p}`);
      expect(res.status, p).toBe(200);
      expect(res.headers.get('content-type'), p).toBe('image/png');
      const bytes = new Uint8Array(await res.arrayBuffer());
      expect([...bytes.slice(1, 4)], p).toEqual([0x50, 0x4e, 0x47]); // "PNG"
    }
  });

  it('publishes OAuth metadata and asks unauthenticated MCP clients to sign in', async () => {
    const { gatewayBase } = await start(kind);
    const as = (await (await fetch(`${gatewayBase}/.well-known/oauth-authorization-server`)).json()) as Record<string, unknown>;
    expect(as).toMatchObject({
      issuer: gatewayBase,
      code_challenge_methods_supported: ['S256'],
      authorization_response_iss_parameter_supported: true,
      logo_uri: `${gatewayBase}/icon-512.png`,
    });
    const pr = (await (await fetch(`${gatewayBase}/.well-known/oauth-protected-resource/mcp`)).json()) as Record<string, unknown>;
    expect(pr).toMatchObject({ resource: `${gatewayBase}/mcp`, authorization_servers: [gatewayBase], logo_uri: `${gatewayBase}/icon-512.png` });

    const res = await fetch(`${gatewayBase}/mcp`, { method: 'POST', body: '{}' });
    expect(res.status).toBe(401);
    expect(res.headers.get('x-robots-tag')).toBe('noindex, nofollow');
    expect(res.headers.get('www-authenticate')).toContain(`resource_metadata="${gatewayBase}/.well-known/oauth-protected-resource/mcp"`);
  });

  it('connects a client to its Cloud workspace and relays MCP calls to that Distral', async () => {
    const { gatewayBase, cloudBase, db } = await start(kind);
    const { toBackend, toClient, tokens } = await fullyConnected(gatewayBase);

    // The person was sent to their workspace on Distral Cloud, as the gateway's registered client.
    expect(toBackend.origin + toBackend.pathname).toBe(`${cloudBase}/w/acme/oauth/authorize`);
    expect(toBackend.searchParams.get('resource')).toBe(`${cloudBase}/w/acme/mcp`);
    expect(toBackend.searchParams.get('code_challenge_method')).toBe('S256');
    // And back to the AI client with the gateway as issuer.
    expect(toClient.origin + toClient.pathname).toBe(CLIENT_REDIRECT);
    expect(toClient.searchParams.get('state')).toBe('client-state');
    expect(toClient.searchParams.get('iss')).toBe(gatewayBase);
    expect(tokens.token_type).toBe('Bearer');

    // MCP through the gateway reaches the tenant's tools.
    const client = await mcpClient(gatewayBase, tokens.access_token!);
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name)).toEqual(expect.arrayContaining(['search_knowledge', 'read_page', 'create_page']));
    const schema = await client.callTool({ name: 'get_schema', arguments: {} });
    expect(schema.isError).toBeFalsy();
    // Its icons are served by the gateway: clients only show same-origin icons fetched without credentials.
    expect(client.getServerVersion()?.icons?.map((i) => i.src)).toEqual(
      ['icon-192.png', 'icon-512.png', 'icon-dark-192.png', 'icon-dark-512.png'].map((f) => `${gatewayBase}/${f}`),
    );
    expect(client.getServerVersion()?.title).toBe('Distral Docs');

    // The Distral refresh token is stored encrypted, never in the clear.
    const [row] = await db.links();
    expect(row!.workspace).toBe('acme');
    expect(row!.backend_base).toBe(`${cloudBase}/w/acme`);
    expect(String(row!.refresh_token_enc).startsWith('v1.')).toBe(true);
    expect(String(row!.access_token_enc).startsWith('v1.')).toBe(true);
    expect(JSON.stringify(await db.links())).not.toContain(tokens.access_token!);
  });

  it('passes through Cloud wake responses and Retry-After without replaying MCP POSTs', async () => {
    const calls: string[] = [];
    const body = { error: 'workspace_waking', message: 'Your workspace is waking up.' };
    const { gatewayBase } = await start(kind, 1, {
      cloudResponse(path, method) {
        if (path !== '/w/acme/mcp') return;
        calls.push(method);
        return Response.json(body, { status: 503, headers: { 'retry-after': '3', 'set-cookie': 'upstream=only' } });
      },
    });
    const { tokens } = await fullyConnected(gatewayBase);
    const res = await mcpPing(gatewayBase, tokens.access_token!);
    expect(res.status).toBe(503);
    expect(res.headers.get('retry-after')).toBe('3');
    expect(res.headers.has('set-cookie')).toBe(false);
    expect(await res.json()).toEqual(body);
    expect(calls).toEqual(['POST']);
  });

  it.each([
    ['/.well-known/oauth-authorization-server/w/acme', 'workspace_starting'],
    ['/w/acme/oauth/token', 'workspace_waking'],
    ['/w/acme/oauth/token', 'workspace_error'],
  ])('preserves the link and returns the Cloud 503 if refresh hits %s (%s)', async (route, error) => {
    const calls: string[] = [];
    const body = { error, message: 'Workspace not ready.' };
    let unavailable = false;
    // A second instance needs fresh discovery as well as a fresh access token.
    const { gatewayBase, instanceBases, db } = await start(kind, 2, {
      cloudResponse(path) {
        if (!unavailable) return;
        calls.push(path);
        if (path === route) return Response.json({ ...body, internal: 'not for clients' }, { status: 503, headers: { 'retry-after': '7' } });
      },
    });
    const { tokens } = await fullyConnected(gatewayBase);
    await db.expireAccessTokens();
    const [before] = await db.links();
    unavailable = true;
    const res = await mcpPing(instanceBases[1]!, tokens.access_token!);
    expect(res.status).toBe(503);
    expect(res.headers.get('retry-after')).toBe('7');
    expect(await res.json()).toEqual(body);
    expect(calls.filter((path) => path === route)).toHaveLength(1);
    expect(calls).not.toContain('/w/acme/mcp');
    expect((await db.links())[0]?.refresh_token_enc).toBe(before!.refresh_token_enc);
    unavailable = false;
    const retry = await mcpPing(instanceBases[1]!, tokens.access_token!);
    expect(retry.status).toBe(200);
    await retry.body?.cancel();
  });

  it('shows a temporary Cloud response during sign-in discovery', async () => {
    const { gatewayBase } = await start(kind, 1, {
      cloudResponse(path) {
        if (path === '/.well-known/oauth-authorization-server/w/acme') {
          return Response.json({ error: 'workspace_starting', message: 'Workspace starting.' }, { status: 503, headers: { 'retry-after': '3' } });
        }
      },
    });
    const { cont } = await connect(gatewayBase);
    expect(cont.status).toBe(503);
    expect(cont.headers.get('retry-after')).toBe('3');
    expect(await cont.text()).toContain('Workspace starting.');
  });

  it('reports a temporary OAuth error without replaying the single-use code exchange', async () => {
    let exchanges = 0;
    const { gatewayBase } = await start(kind, 1, {
      cloudResponse(path) {
        if (path !== '/w/acme/oauth/token') return;
        exchanges++;
        return Response.json({ error: 'workspace_waking', message: 'Workspace waking.' }, { status: 503, headers: { 'retry-after': '3' } });
      },
    });
    const { cont } = await connect(gatewayBase);
    const { backToGateway } = await finishAtBackend(cont);
    const cb = await fetch(backToGateway, { redirect: 'manual' });
    expect(cb.status).toBe(302);
    const query = new URL(cb.headers.get('location')!).searchParams;
    expect(query.get('error')).toBe('temporarily_unavailable');
    expect(query.get('state')).toBe('client-state');
    expect(exchanges).toBe(1);
  });

  it('refreshes Distral tokens behind the scenes, rotating them', async () => {
    const { gatewayBase, gateway, db } = await start(kind);
    const { tokens } = await fullyConnected(gatewayBase);
    const [before] = await db.links();
    await db.expireAccessTokens();
    gateway.relay.forgetAccessTokens();
    const client = await mcpClient(gatewayBase, tokens.access_token!);
    await client.listTools();
    const [after] = await db.links();
    expect(after!.refresh_token_enc).not.toBe(before!.refresh_token_enc);
    expect(after!.access_token_enc).not.toBe(before!.access_token_enc);
  });

  it('rotates its own refresh tokens and ends the family when one is replayed', async () => {
    const { gatewayBase } = await start(kind);
    const { clientId, tokens } = await fullyConnected(gatewayBase);
    const first = await tokenRequest(gatewayBase, { grant_type: 'refresh_token', refresh_token: tokens.refresh_token!, client_id: clientId });
    expect(first.status).toBe(200);
    expect(first.json.refresh_token).not.toBe(tokens.refresh_token);

    const replay = await tokenRequest(gatewayBase, { grant_type: 'refresh_token', refresh_token: tokens.refresh_token!, client_id: clientId });
    expect(replay.status).toBe(400);
    const afterReplay = await tokenRequest(gatewayBase, { grant_type: 'refresh_token', refresh_token: first.json.refresh_token!, client_id: clientId });
    expect(afterReplay.status).toBe(400);
  });

  it('ends the link when the Distral server revokes the gateway', async () => {
    const { gatewayBase, gateway, distral, db } = await start(kind);
    const { tokens } = await fullyConnected(gatewayBase);
    // The tenant's admin cuts the gateway off: its refresh tokens there are revoked.
    distral.authStore.db.prepare('UPDATE oauth_refresh_tokens SET revoked_at = ?').run(Date.now());
    await db.expireAccessTokens();
    gateway.relay.forgetAccessTokens();

    const res = await fetch(`${gatewayBase}/mcp`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${tokens.access_token}`,
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    expect(res.status).toBe(401);
    expect(await db.links()).toHaveLength(0);
  });

  it('sends the person to Distral Cloud once, to learn their workspace', async () => {
    const { gatewayBase, cloudBase } = await start(kind);
    const { html, toCloud } = await connect(gatewayBase);
    expect(html).toContain('Continue with Distral Cloud');
    expect(html).not.toContain('name="workspace"');
    expect(toCloud!.origin + toCloud!.pathname).toBe(`${cloudBase}/connect/workspace`);
    expect(toCloud!.searchParams.get('redirect_uri')).toBe(`${gatewayBase}/oauth/cloud/callback`);
  });

  it('finishes the Cloud step only in the browser that started it', async () => {
    const { gatewayBase } = await start(kind);
    const { cloudCallback, cookie, requestId } = await connect(gatewayBase);
    // Someone else's browser (no cookie, or a cookie for another sign-in) gets nowhere.
    const noCookie = await fetch(cloudCallback!, { redirect: 'manual' });
    expect(noCookie.status).toBe(400);
    expect(noCookie.headers.get('location')).toBeNull();
    const otherCookie = await fetch(cloudCallback!, { redirect: 'manual', headers: { cookie: 'dgw_cloud=someone-else' } });
    expect(otherCookie.status).toBe(400);
    // A forged workspace name can't leave the Cloud host.
    const forged = new URL(cloudCallback!);
    forged.searchParams.set('workspace', '../../evil.example');
    const bad = await fetch(forged, { redirect: 'manual', headers: { cookie: cookie! } });
    expect(bad.status).toBe(400);
    expect(bad.headers.get('location')).toBeNull();
    expect(requestId).toBeTruthy();
  });

  it('lets the person try again when they cancel at Distral Cloud', async () => {
    const { gatewayBase } = await start(kind, 1, { cloudAnswer: 'cancel' });
    const { cont } = await connect(gatewayBase);
    expect(cont.status).toBe(400);
    expect(await cont.text()).toContain('cancelled');
  });

  it('says so when Cloud names a workspace it cannot reach', async () => {
    const { gatewayBase } = await start(kind, 1, { cloudAnswer: 'nope' });
    const { cont } = await connect(gatewayBase);
    expect(cont.status).toBe(502);
    expect(await cont.text()).toContain('couldn&#39;t reach the &quot;nope&quot; workspace');
  });

  it('refuses codes with the wrong PKCE verifier, and codes used twice', async () => {
    const { gatewayBase } = await start(kind);
    const { clientId, verifier, cont } = await connect(gatewayBase);
    const { backToGateway } = await finishAtBackend(cont);
    const toClient = new URL((await fetch(backToGateway, { redirect: 'manual' })).headers.get('location')!);
    const code = toClient.searchParams.get('code')!;
    const bad = await tokenRequest(gatewayBase, { grant_type: 'authorization_code', code, client_id: clientId, code_verifier: 'x'.repeat(43) });
    expect(bad.status).toBe(400);
    const reused = await tokenRequest(gatewayBase, { grant_type: 'authorization_code', code, client_id: clientId, code_verifier: verifier });
    expect(reused.status).toBe(400);
    // The backend state can't be replayed either.
    expect((await fetch(backToGateway, { redirect: 'manual' })).status).toBe(400);
  });

  it('disconnecting the app deletes the link', async () => {
    const { gatewayBase, db } = await start(kind);
    const { tokens } = await fullyConnected(gatewayBase);
    await fetch(`${gatewayBase}/oauth/revoke`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token: tokens.refresh_token! }).toString(),
    });
    expect(await db.links()).toHaveLength(0);
    const res = await fetch(`${gatewayBase}/mcp`, { method: 'POST', headers: { authorization: `Bearer ${tokens.access_token}` }, body: '{}' });
    expect(res.status).toBe(401);
  });

  it('lets several instances share a link and spends each Distral refresh token once', async () => {
    const { gatewayBase, instanceBases, gateways, db } = await start(kind, 3);
    const { tokens } = await fullyConnected(gatewayBase);
    // Every instance must refresh at the same moment: with no shared lock, Distral would see
    // its refresh token reused, revoke it and end the link.
    await db.expireAccessTokens();
    for (const g of gateways) g.relay.forgetAccessTokens();
    const call = (base: string) =>
      fetch(`${base}/mcp`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${tokens.access_token}`,
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          'mcp-protocol-version': '2025-06-18',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
      });
    const results = await Promise.all(instanceBases.flatMap((base) => [call(base), call(base)]));
    expect(results.map((r) => r.status)).not.toContain(401);
    expect(results.map((r) => r.status)).not.toContain(502);
    await Promise.all(results.map((r) => r.body?.cancel()));
    expect(await db.links()).toHaveLength(1);
  });

  it('lets only one of two simultaneous refreshes with the same token win', async () => {
    const { gatewayBase, instanceBases, db } = await start(kind, 2);
    const { clientId, tokens } = await fullyConnected(gatewayBase);
    const params = { grant_type: 'refresh_token', refresh_token: tokens.refresh_token!, client_id: clientId };
    const [a, b] = await Promise.all(instanceBases.map((base) => tokenRequest(base, params)));
    expect([a!.status, b!.status].sort()).toEqual([200, 400]);
    // The loser looks like a replay, so the whole family ends, the winner's new token included.
    const winner = a!.status === 200 ? a! : b!;
    const after = await tokenRequest(gatewayBase, { ...params, refresh_token: winner.json.refresh_token! });
    expect(after.status).toBe(400);
    expect(await db.links()).toHaveLength(1);
  });
});

/** Self-hosted servers are reached by address. Tests run on 127.0.0.1, so the private-network fence is relaxed for them. */
const SELF_HOSTED: StartOptions = { tenant: false, gatewayEnv: { RELAY_ALLOW_INSECURE_TARGETS: 'true' } };

const mcpPing = (gatewayBase: string, accessToken: string) =>
  fetch(`${gatewayBase}/mcp`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${accessToken}`,
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      'mcp-protocol-version': '2025-06-18',
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
  });

describe.each(STORE_KINDS)('Distral gateway with self-hosted servers on %s', (kind) => {
  it('connects to a server by address after the person confirms its host, and relays MCP calls', async () => {
    const { gatewayBase, backendBase, db } = await start(kind, 1, SELF_HOSTED);
    // Without CLOUD_URL the sign-in page offers only the person's own server.
    const { confirmHtml, html } = await connect(gatewayBase, { server: backendBase });
    expect(html).toContain('name="server"');
    expect(html).not.toContain('Continue with Distral Cloud');
    expect(confirmHtml).toContain(`Connect to ${new URL(backendBase).host}?`);

    const { toBackend, tokens } = await fullyConnected(gatewayBase, { server: `${backendBase}/mcp` });
    expect(toBackend.origin).toBe(backendBase);
    const client = await mcpClient(gatewayBase, tokens.access_token!);
    const { tools } = await client.listTools();
    expect(tools.length).toBeGreaterThan(0);
    const [link] = await db.links();
    expect(link!.backend_base).toBe(backendBase);
    expect(link!.workspace).toBe(new URL(backendBase).host);
  });

  it('refuses a server whose admin turned Distral Connect off, with a clear message', async () => {
    const { gatewayBase, backendBase } = await start(kind, 1, { ...SELF_HOSTED, backendEnv: { CONNECT_RELAY: 'deny' } });
    const { cont } = await connect(gatewayBase, { server: backendBase });
    expect(cont.status).toBe(400);
    expect(cont.headers.get('location')).toBeNull();
    expect(await cont.text()).toContain('has turned off Distral Connect');
  });

  it('ends the link at once when the admin turns Distral Connect off', async () => {
    const { gatewayBase, backendBase, distral, db } = await start(kind, 1, SELF_HOSTED);
    const own = await fullyConnected(gatewayBase, { server: backendBase });
    const ok = await mcpPing(gatewayBase, own.tokens.access_token!);
    expect(ok.status).toBe(200);
    await ok.body?.cancel();

    expect(new ConnectRelayPolicy(distral.config, distral.authStore).set('deny', 'test').revoked_refresh_tokens).toBe(1);
    // The gateway still holds a valid-looking access token: the server refuses it, the refresh
    // that follows is refused too, and the gateway ends the link.
    const res = await mcpPing(gatewayBase, own.tokens.access_token!);
    expect(res.status).toBe(401);
    expect(await db.links()).toHaveLength(0);
  });

  it('refuses addresses that are not a Distral server, its own address, and blocked hosts', async () => {
    const { gatewayBase } = await start(kind, 1, { ...SELF_HOSTED, gatewayEnv: { ...SELF_HOSTED.gatewayEnv, RELAY_BLOCKED_HOSTS: 'evil.example' } });
    const other = await listen(() => new Response('hello', { status: 200 }));
    cleanups.push(() => new Promise<void>((r) => other.server.close(() => r())));

    const notDistral = await connect(gatewayBase, { server: other.base });
    expect(notDistral.cont.status).toBe(400);
    expect(await notDistral.cont.text()).toContain("doesn&#39;t look like a Distral server");

    const itself = await connect(gatewayBase, { server: gatewayBase });
    expect(itself.cont.status).toBe(400);
    expect(await itself.cont.text()).toContain('not this one');

    const blockedHost = await connect(gatewayBase, { server: 'https://docs.evil.example' });
    expect(blockedHost.cont.status).toBe(403);

    const cloud = await connect(gatewayBase, { server: 'acme.cloud.distral.app' });
    expect(cloud.cont.status).toBe(400);
    expect(await cloud.cont.text()).toContain('Distral Cloud address');
  });

  it('keeps private networks out of reach when the fence is up', async () => {
    const { gatewayBase, backendBase } = await start(kind, 1, { tenant: false });
    for (const server of [backendBase, 'localhost', 'https://127.0.0.1', 'https://10.0.0.5', 'https://[::1]', 'https://intranet', 'https://docs.example.com:8443']) {
      const { cont } = await connect(gatewayBase, { server });
      expect(cont.status, server).toBe(400);
      expect(cont.headers.get('location'), server).toBeNull();
    }
  });

  it('offers only Distral Cloud when self-hosted servers are turned off', async () => {
    const { gatewayBase, backendBase } = await start(kind, 1, { gatewayEnv: { RELAY_SELF_HOSTED: 'off', RELAY_ALLOW_INSECURE_TARGETS: 'true' } });
    const { cont, html } = await connect(gatewayBase, { server: backendBase });
    expect(html).not.toContain('name="server"');
    expect(cont.status).toBe(400);
    expect(cont.headers.get('location')).toBeNull();
  });

  it('sends the app an error when neither Cloud nor self-hosted servers are offered', async () => {
    const { gatewayBase } = await start(kind, 1, { tenant: false, gatewayEnv: { RELAY_SELF_HOSTED: 'off' } });
    const clientId = await register(gatewayBase);
    const res = await fetch(authorizeUrl(gatewayBase, clientId, 'v'.repeat(43)), { redirect: 'manual' });
    expect(res.status).toBe(302);
    expect(new URL(res.headers.get('location')!).searchParams.get('error')).toBe('temporarily_unavailable');
  });

  it('rate-limits each connection', async () => {
    const { gatewayBase } = await start(kind, 1, { gatewayEnv: { RELAY_RATE_LIMIT_PER_SECOND: '1' } });
    const { tokens } = await fullyConnected(gatewayBase);
    const statuses: number[] = [];
    for (let i = 0; i < 4; i++) {
      const r = await mcpPing(gatewayBase, tokens.access_token!);
      statuses.push(r.status);
      await r.body?.cancel();
    }
    expect(statuses.slice(0, 2)).toEqual([200, 200]);
    expect(statuses).toContain(429);
  });
});
