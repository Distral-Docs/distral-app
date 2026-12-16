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

const ADMIN_PASSWORD = 'admin-oauth-clients-password';
const GEMINI_REDIRECT = 'https://vertexaisearch.cloud.google.com/oauth-redirect';

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()!();
});

async function start() {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'distral-admin-clients-'));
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
      JWT_SECRET: 'admin-oauth-clients-jwt-secret-32-chars!',
    }),
  );
  const instance = inst;
  cleanups.push(() => new Promise<void>((resolve) => server.close(() => (instance.close(), resolve()))));

  const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: ADMIN_PASSWORD }),
  });
  expect(loginRes.status).toBe(200);
  const adminCookie = loginRes.headers.get('set-cookie')!.split(';')[0]!;

  const call = async (auth: { cookie?: string; bearer?: string }, method: string, url: string, body?: unknown) => {
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (auth.cookie) headers.cookie = auth.cookie;
    if (auth.bearer) headers.authorization = `Bearer ${auth.bearer}`;
    const res = await fetch(`${baseUrl}${url}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, json: (await res.json()) as any };
  };

  return { baseUrl, instance, adminCookie, call };
}

/** Runs the authorization-code flow for `clientId` and returns the authorization code. */
async function authorize(baseUrl: string, clientId: string, challenge: string): Promise<string> {
  const res = await fetch(`${baseUrl}/oauth/authorize`, {
    method: 'POST',
    redirect: 'manual',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: clientId,
      redirect_uri: GEMINI_REDIRECT,
      state: 'st',
      code_challenge: challenge,
      code_challenge_method: 'S256',
      scope: 'knowledge:read knowledge:write',
      resource: `${baseUrl}/mcp`,
      username: 'admin',
      password: ADMIN_PASSWORD,
    }).toString(),
  });
  expect(res.status).toBe(302);
  return new URL(res.headers.get('location')!).searchParams.get('code')!;
}

describe('admin-created OAuth clients', () => {
  it('only admins can list or create them', async () => {
    const { instance, call } = await start();
    const pat = createPat(instance.authStore, {
      label: 'writer',
      subject: 'writer@example.com',
      scopes: ['knowledge:read', 'knowledge:write'],
      workspaces: ['*'],
    });
    expect((await call({ bearer: pat.token }, 'GET', '/api/admin/oauth-clients')).status).toBe(403);
    const created = await call({ bearer: pat.token }, 'POST', '/api/admin/oauth-clients', {
      client_name: 'Gemini Enterprise',
      redirect_uris: [GEMINI_REDIRECT],
    });
    expect(created.status).toBe(403);
  });

  it('refuses redirect URIs that are not https', async () => {
    const { adminCookie, call } = await start();
    for (const uri of ['http://example.com/cb', 'javascript:alert(1)', 'https://example.com/cb#frag']) {
      const res = await call({ cookie: adminCookie }, 'POST', '/api/admin/oauth-clients', {
        client_name: 'Bad',
        redirect_uris: [uri],
      });
      expect(res.status, uri).toBe(400);
    }
  });

  it('creates a confidential client that completes the flow, and deleting it cuts off its tokens', async () => {
    const { baseUrl, adminCookie, call } = await start();

    const created = await call({ cookie: adminCookie }, 'POST', '/api/admin/oauth-clients', {
      client_name: 'Gemini Enterprise',
      redirect_uris: [GEMINI_REDIRECT],
    });
    expect(created.status).toBe(201);
    const clientId: string = created.json.client.client_id;
    const secret: string = created.json.client_secret;
    expect(clientId).toMatch(/^dst_app_[0-9a-f]{32}$/);
    expect(secret).toMatch(/^[0-9a-f]{64}$/);
    expect(created.json.endpoints).toEqual({
      mcp_url: `${baseUrl}/mcp`,
      authorization_url: `${baseUrl}/oauth/authorize`,
      token_url: `${baseUrl}/oauth/token`,
      scopes: 'knowledge:read knowledge:write offline_access',
    });

    // The list shows the client but never the secret.
    const list = await call({ cookie: adminCookie }, 'GET', '/api/admin/oauth-clients');
    expect(list.status).toBe(200);
    expect(list.json.clients).toHaveLength(1);
    expect(list.json.clients[0]).toMatchObject({ client_id: clientId, redirect_uris: [GEMINI_REDIRECT] });
    expect(JSON.stringify(list.json)).not.toContain(secret);

    const verifier = randomBytes(32).toString('base64url');
    const challenge = computePkceS256(verifier);
    const tokenRequest = (code: string, auth: string | null) =>
      fetch(`${baseUrl}/oauth/token`, {
        method: 'POST',
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
          ...(auth ? { authorization: `Basic ${auth}` } : {}),
        },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          code,
          redirect_uri: GEMINI_REDIRECT,
          client_id: clientId,
          code_verifier: verifier,
          resource: `${baseUrl}/mcp`,
        }).toString(),
      });

    // Without the secret the token endpoint refuses the client.
    const noSecret = await tokenRequest(await authorize(baseUrl, clientId, challenge), null);
    expect(noSecret.status).toBe(401);

    // With HTTP Basic client authentication (what Gemini Enterprise sends) it succeeds.
    const basic = Buffer.from(`${clientId}:${secret}`).toString('base64');
    const ok = await tokenRequest(await authorize(baseUrl, clientId, challenge), basic);
    expect(ok.status).toBe(200);
    const tokens = (await ok.json()) as { access_token: string; refresh_token: string };
    expect(tokens.refresh_token).toBeTruthy();
    expect((await call({ bearer: tokens.access_token }, 'GET', '/api/tree')).status).toBe(200);

    // Only admin-created clients can be deleted from this screen.
    const other = await call({ cookie: adminCookie }, 'DELETE', '/api/admin/oauth-clients/dst_cli_abc');
    expect(other.json).toEqual({ deleted: false });

    const del = await call({ cookie: adminCookie }, 'DELETE', `/api/admin/oauth-clients/${clientId}`);
    expect(del.json).toEqual({ deleted: true });

    // Its access token stops working at once and its refresh token is gone.
    expect((await call({ bearer: tokens.access_token }, 'GET', '/api/tree')).status).toBe(401);
    const mcp = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: { authorization: `Bearer ${tokens.access_token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    expect(mcp.status).toBe(401);
    const refresh = await fetch(`${baseUrl}/oauth/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', authorization: `Basic ${basic}` },
      body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token }).toString(),
    });
    expect(refresh.status).toBe(401);
    expect((await call({ cookie: adminCookie }, 'GET', '/api/admin/oauth-clients')).json.clients).toEqual([]);
  });
});
