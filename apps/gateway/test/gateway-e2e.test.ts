import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { serve } from '@hono/node-server';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { afterEach, describe, expect, it } from 'vitest';
import { createDistralApp, type DistralAppInstance } from '../../server/src/app.js';
import { loadServerConfig } from '../../server/src/config.js';
import { createGatewayApp, type GatewayInstance } from '../src/app.js';
import { loadGatewayConfig } from '../src/config.js';
import { pkceChallenge } from '../src/crypto.js';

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

async function start() {
  // A real Distral server: the "acme" Cloud tenant.
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'distral-gw-backend-'));
  cleanups.push(() => fs.rm(dataDir, { recursive: true, force: true }));
  let distral: DistralAppInstance | null = null;
  const b = await listen((req) => distral!.app.fetch(req));
  distral = await createDistralApp(
    loadServerConfig({
      PORT: String(b.port),
      HOST: '127.0.0.1',
      BASE_URL: b.base,
      DATA_DIR: dataDir,
      LOCAL_ADMIN_USERNAME: 'admin',
      LOCAL_ADMIN_PASSWORD: ADMIN_PASSWORD,
      JWT_SECRET: 'gateway-e2e-backend-jwt-secret-32-chars!!',
    }),
  );
  const backendInstance = distral;
  cleanups.push(() => new Promise<void>((r) => b.server.close(() => (backendInstance.close(), r()))));

  // The gateway, with acme in its tenant map.
  let gateway: GatewayInstance | null = null;
  const g = await listen((req) => gateway!.app.fetch(req));
  gateway = createGatewayApp(
    loadGatewayConfig({
      PORT: String(g.port),
      GATEWAY_BASE_URL: g.base,
      GATEWAY_DATABASE: ':memory:',
      GATEWAY_JWT_SECRET: 'gateway-e2e-jwt-secret-at-least-32-characters',
      GATEWAY_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
      CLOUD_TENANTS: JSON.stringify({ acme: b.base }),
    }),
  );
  const gw = gateway;
  cleanups.push(() => new Promise<void>((r) => g.server.close(() => (gw.close(), r()))));

  return { backendBase: b.base, gatewayBase: g.base, distral: backendInstance, gateway: gw };
}

/** Runs the whole connect flow the way Claude or ChatGPT would, signing in at the backend as admin. */
async function connect(gatewayBase: string, opts: { workspace?: string } = {}) {
  const reg = await fetch(`${gatewayBase}/oauth/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ client_name: 'Claude', redirect_uris: [CLIENT_REDIRECT] }),
  });
  expect(reg.status).toBe(201);
  const { client_id: clientId } = (await reg.json()) as { client_id: string };

  const verifier = randomBytes(32).toString('base64url');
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
  const page = await fetch(authorize);
  expect(page.status).toBe(200);
  expect(page.headers.get('content-security-policy')).toContain("default-src 'none'");
  const html = await page.text();
  expect(html).toContain('Connect Claude to Distral');
  const requestId = html.match(/name="request_id" value="([^"]+)"/)![1]!;

  const cont = await fetch(`${gatewayBase}/oauth/authorize/continue`, {
    method: 'POST',
    redirect: 'manual',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ request_id: requestId, workspace: opts.workspace ?? 'ACME' }).toString(),
  });
  return { clientId, verifier, cont };
}

async function finishAtBackend(cont: Response) {
  expect(cont.status).toBe(302);
  const toBackend = new URL(cont.headers.get('location')!);
  // The person signs in on their Distral's own page and approves.
  const p = toBackend.searchParams;
  const approve = await fetch(`${toBackend.origin}/oauth/authorize`, {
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

async function fullyConnected(gatewayBase: string) {
  const { clientId, verifier, cont } = await connect(gatewayBase);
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

describe('Distral gateway (mcp.distral.app front door)', () => {
  it('publishes OAuth metadata and asks unauthenticated MCP clients to sign in', async () => {
    const { gatewayBase } = await start();
    const as = (await (await fetch(`${gatewayBase}/.well-known/oauth-authorization-server`)).json()) as Record<string, unknown>;
    expect(as).toMatchObject({
      issuer: gatewayBase,
      code_challenge_methods_supported: ['S256'],
      authorization_response_iss_parameter_supported: true,
    });
    const pr = (await (await fetch(`${gatewayBase}/.well-known/oauth-protected-resource/mcp`)).json()) as Record<string, unknown>;
    expect(pr).toMatchObject({ resource: `${gatewayBase}/mcp`, authorization_servers: [gatewayBase] });

    const res = await fetch(`${gatewayBase}/mcp`, { method: 'POST', body: '{}' });
    expect(res.status).toBe(401);
    expect(res.headers.get('x-robots-tag')).toBe('noindex, nofollow');
    expect(res.headers.get('www-authenticate')).toContain(`resource_metadata="${gatewayBase}/.well-known/oauth-protected-resource/mcp"`);
  });

  it('connects a client to its Cloud workspace and relays MCP calls to that Distral', async () => {
    const { gatewayBase, backendBase, gateway } = await start();
    const { toBackend, toClient, tokens } = await fullyConnected(gatewayBase);

    // The person was sent to their own Distral, as the gateway's registered client.
    expect(toBackend.origin).toBe(backendBase);
    expect(toBackend.searchParams.get('resource')).toBe(`${backendBase}/mcp`);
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

    // The Distral refresh token is stored encrypted, never in the clear.
    const row = gateway.store.db.prepare('SELECT refresh_token_enc FROM links').get() as { refresh_token_enc: string };
    expect(row.refresh_token_enc.startsWith('v1.')).toBe(true);
    const dump = JSON.stringify(gateway.store.db.prepare('SELECT * FROM links').all());
    expect(dump).not.toMatch(/"refresh_token"/);
  });

  it('refreshes Distral tokens behind the scenes, rotating them', async () => {
    const { gatewayBase, gateway } = await start();
    const { tokens } = await fullyConnected(gatewayBase);
    const before = (gateway.store.db.prepare('SELECT refresh_token_enc FROM links').get() as { refresh_token_enc: string }).refresh_token_enc;
    gateway.relay.forgetAccessTokens();
    const client = await mcpClient(gatewayBase, tokens.access_token!);
    await client.listTools();
    const after = (gateway.store.db.prepare('SELECT refresh_token_enc FROM links').get() as { refresh_token_enc: string }).refresh_token_enc;
    expect(after).not.toBe(before);
  });

  it('rotates its own refresh tokens and ends the family when one is replayed', async () => {
    const { gatewayBase } = await start();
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
    const { gatewayBase, gateway, distral } = await start();
    const { tokens } = await fullyConnected(gatewayBase);
    // The tenant's admin cuts the gateway off: its refresh tokens there are revoked.
    distral.authStore.db.prepare('UPDATE oauth_refresh_tokens SET revoked_at = ?').run(Date.now());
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
    expect(gateway.store.db.prepare('SELECT COUNT(*) AS n FROM links').get()).toEqual({ n: 0 });
  });

  it('shows an error for an unknown workspace and never redirects anywhere', async () => {
    const { gatewayBase } = await start();
    const { cont } = await connect(gatewayBase, { workspace: 'nope' });
    expect(cont.status).toBe(404);
    expect(await cont.text()).toContain('No Distral workspace is called &quot;nope&quot;');
  });

  it('refuses codes with the wrong PKCE verifier, and codes used twice', async () => {
    const { gatewayBase } = await start();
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
    const { gatewayBase, gateway } = await start();
    const { tokens } = await fullyConnected(gatewayBase);
    await fetch(`${gatewayBase}/oauth/revoke`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token: tokens.refresh_token! }).toString(),
    });
    expect(gateway.store.db.prepare('SELECT COUNT(*) AS n FROM links').get()).toEqual({ n: 0 });
    const res = await fetch(`${gatewayBase}/mcp`, { method: 'POST', headers: { authorization: `Bearer ${tokens.access_token}` }, body: '{}' });
    expect(res.status).toBe(401);
  });
});
