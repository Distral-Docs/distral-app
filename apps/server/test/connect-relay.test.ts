import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { serve } from '@hono/node-server';
import { afterEach, describe, expect, it } from 'vitest';
import { createDistralApp, type DistralAppInstance } from '../src/app.js';
import { loadServerConfig } from '../src/config.js';
import { computePkceS256, createPat } from '../src/auth/tokens.js';

const ADMIN_PASSWORD = 'connect-relay-test-password';
const RELAY_REDIRECT = 'https://mcp.distral.app/oauth/callback';
const OTHER_REDIRECT = 'https://claude.ai/api/mcp/auth_callback';

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()!();
});

async function start(env: Record<string, string> = {}) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'distral-connect-relay-'));
  cleanups.push(() => fs.rm(dataDir, { recursive: true, force: true }));
  let inst: DistralAppInstance | null = null;
  const server = serve({ fetch: (req) => inst!.app.fetch(req), hostname: '127.0.0.1', port: 0 }) as unknown as http.Server;
  await new Promise<void>((resolve) => (server.listening ? resolve() : server.once('listening', () => resolve())));
  const port = (server.address() as { port: number }).port;
  const baseUrl = `http://127.0.0.1:${port}`;
  inst = await createDistralApp(
    loadServerConfig({
      PORT: String(port),
      HOST: '127.0.0.1',
      BASE_URL: baseUrl,
      DATA_DIR: dataDir,
      LOCAL_ADMIN_USERNAME: 'admin',
      LOCAL_ADMIN_PASSWORD: ADMIN_PASSWORD,
      JWT_SECRET: 'connect-relay-test-jwt-secret-32-chars!!',
      ...env,
    }),
  );
  const instance = inst;
  cleanups.push(() => new Promise<void>((resolve) => server.close(() => (instance.close(), resolve()))));

  const login = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: ADMIN_PASSWORD }),
  });
  const adminCookie = login.headers.get('set-cookie')!.split(';')[0]!;
  const call = async (method: string, url: string, body?: unknown, auth: { cookie?: string; bearer?: string } = { cookie: adminCookie }) => {
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (auth.cookie) headers.cookie = auth.cookie;
    if (auth.bearer) headers.authorization = `Bearer ${auth.bearer}`;
    const res = await fetch(`${baseUrl}${url}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, json: (await res.json().catch(() => ({}))) as any };
  };
  return { baseUrl, instance, call };
}

async function register(baseUrl: string, redirect: string) {
  const res = await fetch(`${baseUrl}/oauth/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ client_name: 'Distral Connect', redirect_uris: [redirect], token_endpoint_auth_method: 'none' }),
  });
  return { status: res.status, json: (await res.json()) as any };
}

/** Signs in as admin at /oauth/authorize; returns the redirect Location. */
async function authorize(baseUrl: string, clientId: string, redirect: string, verifier: string) {
  const res = await fetch(`${baseUrl}/oauth/authorize`, {
    method: 'POST',
    redirect: 'manual',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirect,
      state: 'st',
      code_challenge: computePkceS256(verifier),
      code_challenge_method: 'S256',
      scope: 'knowledge:read knowledge:write',
      resource: `${baseUrl}/mcp`,
      username: 'admin',
      password: ADMIN_PASSWORD,
    }).toString(),
  });
  expect(res.status).toBe(302);
  return new URL(res.headers.get('location')!);
}

async function token(baseUrl: string, params: Record<string, string>) {
  const res = await fetch(`${baseUrl}/oauth/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(params).toString(),
  });
  return { status: res.status, json: (await res.json()) as any };
}

async function connectRelay(baseUrl: string) {
  const reg = await register(baseUrl, RELAY_REDIRECT);
  expect(reg.status).toBe(201);
  const verifier = randomBytes(32).toString('base64url');
  const back = await authorize(baseUrl, reg.json.client_id, RELAY_REDIRECT, verifier);
  const t = await token(baseUrl, {
    grant_type: 'authorization_code',
    code: back.searchParams.get('code')!,
    redirect_uri: RELAY_REDIRECT,
    client_id: reg.json.client_id,
    code_verifier: verifier,
    resource: `${baseUrl}/mcp`,
  });
  expect(t.status).toBe(200);
  return { clientId: reg.json.client_id as string, tokens: t.json };
}

const mcpPing = (baseUrl: string, accessToken: string) =>
  fetch(`${baseUrl}/mcp`, {
    method: 'POST',
    headers: { authorization: `Bearer ${accessToken}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
  });

describe('Distral Connect relay switch', () => {
  it('is on by default and says so on /health', async () => {
    const { baseUrl, call } = await start();
    const health = (await (await fetch(`${baseUrl}/health`)).json()) as any;
    expect(health.connect_relay).toBe('allow');
    expect((await call('GET', '/api/admin/connect-relay')).json).toMatchObject({ mode: 'allow', source: 'default', origins: ['https://mcp.distral.app'] });
    const { tokens } = await connectRelay(baseUrl);
    expect((await mcpPing(baseUrl, tokens.access_token)).status).toBe(200);
  });

  it('turning it off ends existing relay links at once and refuses new ones, but not other clients', async () => {
    const { baseUrl, call } = await start();
    const relay = await connectRelay(baseUrl);
    const other = await register(baseUrl, OTHER_REDIRECT);
    expect(other.status).toBe(201);

    const off = await call('PUT', '/api/admin/connect-relay', { mode: 'deny' });
    expect(off.status).toBe(200);
    expect(off.json).toMatchObject({ mode: 'deny', source: 'admin', revoked_refresh_tokens: 1 });
    expect(((await (await fetch(`${baseUrl}/health`)).json()) as any).connect_relay).toBe('deny');

    // Its access token stops working now, and its refresh token can't be used.
    expect((await mcpPing(baseUrl, relay.tokens.access_token)).status).toBe(401);
    const refresh = await token(baseUrl, { grant_type: 'refresh_token', refresh_token: relay.tokens.refresh_token, client_id: relay.clientId });
    expect(refresh.status).toBe(400);
    expect(refresh.json.error).toBe('invalid_grant');

    // New registrations and sign-ins for the relay are refused; the refusal goes back to the relay.
    expect((await register(baseUrl, RELAY_REDIRECT)).status).toBe(403);
    const back = await authorize(baseUrl, relay.clientId, RELAY_REDIRECT, randomBytes(32).toString('base64url'));
    expect(back.origin + back.pathname).toBe(RELAY_REDIRECT);
    expect(back.searchParams.get('error')).toBe('access_denied');
    expect(back.searchParams.get('code')).toBeNull();

    // Other clients are untouched.
    const verifier = randomBytes(32).toString('base64url');
    const otherBack = await authorize(baseUrl, other.json.client_id, OTHER_REDIRECT, verifier);
    expect(otherBack.searchParams.get('code')).toBeTruthy();

    // Turning it back on lets the relay link again.
    expect((await call('PUT', '/api/admin/connect-relay', { mode: 'allow' })).json.mode).toBe('allow');
    await connectRelay(baseUrl);
  });

  it('CONNECT_RELAY=deny sets the default, and only admins can change it', async () => {
    const { baseUrl, instance, call } = await start({ CONNECT_RELAY: 'deny' });
    expect((await register(baseUrl, RELAY_REDIRECT)).status).toBe(403);
    expect((await call('GET', '/api/admin/connect-relay')).json).toMatchObject({ mode: 'deny', source: 'default', default: 'deny' });

    const pat = createPat(instance.authStore, { label: 'writer', subject: 'writer@example.com', scopes: ['knowledge:read', 'knowledge:write'], workspaces: ['*'] });
    expect((await call('PUT', '/api/admin/connect-relay', { mode: 'allow' }, { bearer: pat.token })).status).toBe(403);
    expect((await call('GET', '/api/admin/connect-relay', undefined, { bearer: pat.token })).status).toBe(403);
  });

  it('CONNECT_RELAY_ORIGINS names which redirect origins count as the relay', async () => {
    const { baseUrl } = await start({ CONNECT_RELAY: 'deny', CONNECT_RELAY_ORIGINS: 'https://relay.example.com' });
    expect((await register(baseUrl, 'https://relay.example.com/oauth/callback')).status).toBe(403);
    expect((await register(baseUrl, RELAY_REDIRECT)).status).toBe(201);
  });
});
