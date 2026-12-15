import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { serve } from '@hono/node-server';
import { SignJWT } from 'jose';
import { afterEach, describe, expect, it } from 'vitest';
import { createDistralApp, type DistralAppInstance } from '../src/app.js';
import { loadServerConfig } from '../src/config.js';
import { createPat, mintAccessToken, verifyAccessToken } from '../src/auth/tokens.js';

const JWT_SECRET = 'session-scope-test-jwt-secret-32-chars!!';
const ADMIN_PASSWORD = 'session-scope-test-password';

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()!();
});

async function start() {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'distral-session-scope-'));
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
      JWT_SECRET,
    }),
  );
  const instance = inst;
  cleanups.push(() => new Promise<void>((resolve) => server.close(() => (instance.close(), resolve()))));

  const login = async (body: Record<string, string>) => {
    const res = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    const setCookie = res.headers.get('set-cookie');
    return { status: res.status, json: (await res.json()) as any, cookie: setCookie ? setCookie.split(';')[0]! : '' };
  };

  const call = async (
    auth: { cookie?: string; bearer?: string },
    method: string,
    url: string,
    body?: unknown,
  ) => {
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (auth.cookie) headers.cookie = auth.cookie;
    if (auth.bearer) headers.authorization = `Bearer ${auth.bearer}`;
    const res = await fetch(`${baseUrl}${url}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, json: (await res.json()) as any };
  };

  return { baseUrl, instance, login, call };
}

describe('web sessions carry only the rights of what signed in', () => {
  it('a read-only, one-workspace PAT gets a read-only, one-workspace agent session', async () => {
    const { instance, login, call } = await start();
    const pat = createPat(instance.authStore, {
      label: 'narrow',
      subject: 'reader@example.com',
      scopes: ['knowledge:read'],
      workspaces: ['eng'],
    });

    const res = await login({ pat: pat.token });
    expect(res.status).toBe(200);
    expect(res.json.principal).toMatchObject({
      scopes: ['knowledge:read'],
      workspaces: ['eng'],
      actorType: 'agent',
      authType: 'pat',
    });

    const me = await call({ cookie: res.cookie }, 'GET', '/api/auth/me');
    expect(me.json.principal).toMatchObject({ scopes: ['knowledge:read'], workspaces: ['eng'], actorType: 'agent' });

    // No write, no other workspace, no token admin.
    const write = await call({ cookie: res.cookie }, 'POST', '/api/page', {
      page_path: 'wiki/eng/new.md',
      title: 'New',
      content_markdown: '# New\n',
    });
    expect(write.status).toBe(403);
    expect(write.json.code).toBe('INSUFFICIENT_SCOPE');

    const escalate = await call({ cookie: res.cookie }, 'POST', '/api/admin/tokens', {
      label: 'escalated',
      scopes: ['knowledge:read', 'knowledge:write'],
      workspaces: ['*'],
    });
    expect(escalate.status).toBe(403);
    expect((await call({ cookie: res.cookie }, 'GET', '/api/admin/tokens')).status).toBe(403);
  });

  it('an agent PAT session cannot verify pages, which is for people only', async () => {
    const { instance, login, call } = await start();
    const admin = await login({ username: 'admin', password: ADMIN_PASSWORD });
    const created = await call({ cookie: admin.cookie }, 'POST', '/api/page', {
      page_path: 'wiki/eng/spec.md',
      title: 'Spec',
      content_markdown: '# Spec\n',
    });
    expect(created.status).toBe(201);

    const pat = createPat(instance.authStore, {
      label: 'writer',
      subject: 'agent@local',
      scopes: ['knowledge:read', 'knowledge:write'],
      workspaces: ['*'],
    });
    const session = await login({ pat: pat.token });
    const verify = await call({ cookie: session.cookie }, 'POST', '/api/page/verify', {
      page_path: 'wiki/eng/spec.md',
      expected_revision: created.json.revision,
    });
    expect(verify.status).toBe(403);
    expect(verify.json.code).toBe('POLICY_VIOLATION');
    expect(verify.json.details).toMatchObject({ actor_type: 'agent' });

    // The local admin's own session still can.
    const byPerson = await call({ cookie: admin.cookie }, 'POST', '/api/page/verify', {
      page_path: 'wiki/eng/spec.md',
      expected_revision: created.json.revision,
    });
    expect(byPerson.status).toBe(200);
  });

  it('ends a PAT session when the PAT is revoked', async () => {
    const { instance, login, call } = await start();
    const pat = createPat(instance.authStore, {
      label: 'short-lived',
      subject: 'agent@local',
      scopes: ['knowledge:read'],
      workspaces: ['*'],
    });
    const session = await login({ pat: pat.token });
    expect((await call({ cookie: session.cookie }, 'GET', '/api/tree')).status).toBe(200);

    instance.authStore.revokePat(pat.id);
    expect((await call({ cookie: session.cookie }, 'GET', '/api/tree')).status).toBe(401);
  });

  it('refuses session cookies from before scoped sessions', async () => {
    const { baseUrl, call } = await start();
    const legacy = await new SignJWT({ scopes: ['knowledge:read', 'knowledge:write'], workspaces: ['*'], actor_type: 'human' })
      .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
      .setIssuer(baseUrl)
      .setSubject('admin')
      .setAudience('distral-web-ui')
      .setIssuedAt()
      .setExpirationTime('7d')
      .sign(new TextEncoder().encode(JWT_SECRET));
    expect((await call({ cookie: `distral_session=${legacy}` }, 'GET', '/api/tree')).status).toBe(401);
  });
});

describe('token management needs admin and never grants more than the caller holds', () => {
  it('refuses list, create and revoke for a write-scoped agent PAT', async () => {
    const { instance, call } = await start();
    const agent = createPat(instance.authStore, {
      label: 'agent',
      subject: 'agent@local',
      scopes: ['knowledge:read', 'knowledge:write'],
      workspaces: ['*'],
    });
    const victim = createPat(instance.authStore, {
      label: 'victim',
      subject: 'someone@local',
      scopes: ['knowledge:read'],
      workspaces: ['*'],
    });

    expect((await call({ bearer: agent.token }, 'GET', '/api/admin/tokens')).status).toBe(403);
    expect(
      (await call({ bearer: agent.token }, 'POST', '/api/admin/tokens', { label: 'x', subject: 'admin' })).status,
    ).toBe(403);
    expect((await call({ bearer: agent.token }, 'DELETE', `/api/admin/tokens/${victim.id}`)).status).toBe(403);
    expect(instance.authStore.listPats().find((t) => t.id === victim.id)?.revoked_at).toBeNull();
  });

  it('lets the local admin manage tokens, but not hand out scopes the admin does not hold', async () => {
    const { login, call } = await start();
    const admin = await login({ username: 'admin', password: ADMIN_PASSWORD });
    expect(admin.json.principal.scopes).toContain('admin');

    const ok = await call({ cookie: admin.cookie }, 'POST', '/api/admin/tokens', {
      label: 'coding-agent',
      scopes: ['knowledge:read', 'knowledge:write'],
    });
    expect(ok.status).toBe(201);
    expect((await call({ cookie: admin.cookie }, 'GET', '/api/admin/tokens')).json.tokens).toHaveLength(1);

    const tooMuch = await call({ cookie: admin.cookie }, 'POST', '/api/admin/tokens', {
      label: 'raw',
      scopes: ['raw:write'],
    });
    expect(tooMuch.status).toBe(403);
    expect(tooMuch.json.details.not_held).toEqual(['raw:write']);
  });

  it('keeps a workspace-limited admin inside its workspaces', async () => {
    const { instance, call } = await start();
    const engAdmin = createPat(instance.authStore, {
      label: 'eng-admin',
      subject: 'lead@example.com',
      scopes: ['knowledge:read', 'admin'],
      workspaces: ['eng'],
    });

    const inherited = await call({ bearer: engAdmin.token }, 'POST', '/api/admin/tokens', {
      label: 'eng-reader',
      scopes: ['knowledge:read'],
    });
    expect(inherited.status).toBe(201);
    const rec = instance.authStore.listPats().find((t) => t.id === inherited.json.id)!;
    expect(rec.workspaces).toEqual(['eng']);

    for (const workspaces of [['*'], ['ops'], ['eng', 'ops']]) {
      const res = await call({ bearer: engAdmin.token }, 'POST', '/api/admin/tokens', {
        label: 'wider',
        scopes: ['knowledge:read'],
        workspaces,
      });
      expect(res.status).toBe(403);
      expect(res.json.code).toBe('WORKSPACE_FORBIDDEN');
    }

    const writeScope = await call({ bearer: engAdmin.token }, 'POST', '/api/admin/tokens', {
      label: 'eng-writer',
      scopes: ['knowledge:write'],
    });
    expect(writeScope.status).toBe(403);
  });

  it('never lets an OAuth access token carry admin', async () => {
    const { instance } = await start();
    const config = instance.config;
    const token = await mintAccessToken(
      config,
      {
        subject: 'chatbot-user',
        clientId: 'chatbot',
        scopes: ['knowledge:read', 'admin'],
        workspaces: ['*'],
        authType: 'oauth',
      },
      `${config.baseUrl}/mcp`,
    );
    const principal = await verifyAccessToken(config, token, `${config.baseUrl}/mcp`);
    expect(principal?.scopes).toEqual(['knowledge:read']);
  });
});
