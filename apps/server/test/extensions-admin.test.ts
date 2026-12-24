import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { serve } from '@hono/node-server';
import { afterEach, describe, expect, it } from 'vitest';
import { EXTENSION_API_VERSION } from '@distral/shared';
import { createDistralApp, type DistralAppInstance } from '../src/app.js';
import { loadServerConfig } from '../src/config.js';
import { createPat } from '../src/auth/tokens.js';

const ADMIN_PASSWORD = 'extensions-admin-password';

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()!();
});

function manifest(id: string, extra: Record<string, unknown> = {}) {
  return {
    api_version: EXTENSION_API_VERSION,
    id,
    name: `Extension ${id}`,
    version: '1.0.0',
    description: 'Test extension.',
    publisher: { name: 'Acme' },
    engines: { distral: '>=0.1.0' },
    permissions: ['events:metadata'],
    runtime: { type: 'http', base_url: 'https://ext.acme.example' },
    contributes: {
      event_handlers: [{ name: 'notify', title: 'Notify', purpose: 'notify', events: ['page.created'], endpoint: '/events' }],
    },
    ...extra,
  };
}

async function start() {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'distral-extensions-'));
  cleanups.push(() => fs.rm(dataDir, { recursive: true, force: true }));
  const extDir = path.join(dataDir, 'extensions');
  await fs.mkdir(path.join(extDir, 'from-folder'), { recursive: true });
  await fs.writeFile(path.join(extDir, 'from-folder', 'distral-extension.json'), JSON.stringify(manifest('acme.folder')));
  await fs.writeFile(path.join(extDir, 'broken.distral-extension.json'), '{');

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
      JWT_SECRET: 'extensions-admin-jwt-secret-32-chars!!',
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
  const reader = createPat(instance.authStore, {
    label: 'reader',
    subject: 'reader',
    scopes: ['knowledge:read', 'knowledge:write'],
    workspaces: ['*'],
  }).token;

  const call = async (auth: { cookie?: string; bearer?: string }, method: string, url: string, body?: unknown) => {
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (auth.cookie) headers.cookie = auth.cookie;
    if (auth.bearer) headers.authorization = `Bearer ${auth.bearer}`;
    const res = await fetch(`${baseUrl}${url}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, json: (await res.json()) as any };
  };
  return { instance, extDir, admin: { cookie: adminCookie }, reader: { bearer: reader }, call };
}

describe('extension admin API', () => {
  it('lists folder extensions and folder problems for admins only', async () => {
    const { call, admin, reader } = await start();
    const res = await call(admin, 'GET', '/api/admin/extensions');
    expect(res.status).toBe(200);
    expect(res.json.api_version).toBe(EXTENSION_API_VERSION);
    expect(res.json.extensions.map((e: any) => [e.id, e.source, e.enabled])).toEqual([['acme.folder', 'directory', false]]);
    expect(res.json.problems.map((p: any) => p.file)).toEqual(['broken.distral-extension.json']);
    expect(res.json.permissions.map((p: any) => p.key)).toContain('pages:propose');

    expect((await call(reader, 'GET', '/api/admin/extensions')).status).toBe(403);
    expect((await call(reader, 'POST', '/api/admin/extensions', { manifest: manifest('acme.x') })).status).toBe(403);
    expect((await call(reader, 'POST', '/api/admin/extensions/acme.folder/enable', { permissions: [] })).status).toBe(403);
    expect((await call({}, 'GET', '/api/admin/extensions')).status).toBe(401);
  });

  it('lets any signed-in reader validate a manifest without installing it', async () => {
    const { call, reader, admin } = await start();
    const ok = await call(reader, 'POST', '/api/extensions/validate', { manifest: manifest('acme.ok') });
    expect(ok.json).toEqual({ ok: true, warnings: [] });
    const bad = await call(reader, 'POST', '/api/extensions/validate', { manifest: manifest('acme.bad', { permissions: [] }) });
    expect(bad.json.ok).toBe(false);
    expect(bad.json.issues[0].path).toBe('permissions');
    const list = await call(admin, 'GET', '/api/admin/extensions');
    expect(list.json.extensions.map((e: any) => e.id)).toEqual(['acme.folder']);
  });

  it('installs, enables, rotates, disables and removes an extension', async () => {
    const { call, admin } = await start();
    const bad = await call(admin, 'POST', '/api/admin/extensions', { manifest: manifest('acme.bad', { permissions: [] }) });
    expect(bad.status).toBe(400);
    expect(bad.json.details.issues[0].path).toBe('permissions');

    const installed = await call(admin, 'POST', '/api/admin/extensions', { manifest: manifest('acme.manual') });
    expect(installed.status).toBe(201);
    expect(installed.json.extension).toMatchObject({ id: 'acme.manual', source: 'admin', enabled: false, runtime_host: 'ext.acme.example' });

    const refused = await call(admin, 'POST', '/api/admin/extensions/acme.manual/enable', { permissions: ['pages:write'] });
    expect(refused.status).toBe(400);

    const enabled = await call(admin, 'POST', '/api/admin/extensions/acme.manual/enable', {
      permissions: ['events:metadata'],
      workspaces: ['eng'],
    });
    expect(enabled.status).toBe(200);
    expect(enabled.json.signing_secret).toMatch(/^dst_ext_/);
    expect(enabled.json.extension).toMatchObject({ enabled: true, workspaces: ['eng'], granted_permissions: ['events:metadata'] });
    expect(enabled.json.extension.contributions[0]).toMatchObject({ kind: 'event_handlers', active: true });

    const list = await call(admin, 'GET', '/api/admin/extensions');
    expect(JSON.stringify(list.json)).not.toContain(enabled.json.signing_secret);

    const rotated = await call(admin, 'POST', '/api/admin/extensions/acme.manual/rotate-secret');
    expect(rotated.json.signing_secret).not.toBe(enabled.json.signing_secret);

    const disabled = await call(admin, 'POST', '/api/admin/extensions/acme.manual/disable');
    expect(disabled.json.extension.enabled).toBe(false);

    expect((await call(admin, 'DELETE', '/api/admin/extensions/acme.folder')).status).toBe(400);
    expect((await call(admin, 'DELETE', '/api/admin/extensions/acme.manual')).json).toEqual({ deleted: true });
    expect((await call(admin, 'DELETE', '/api/admin/extensions/acme.manual')).status).toBe(404);
  });

  it('reads the extensions folder again on reload', async () => {
    const { call, admin, extDir } = await start();
    await fs.writeFile(path.join(extDir, 'second.distral-extension.json'), JSON.stringify(manifest('acme.second')));
    await fs.rm(path.join(extDir, 'broken.distral-extension.json'));
    const res = await call(admin, 'POST', '/api/admin/extensions/reload');
    expect(res.status).toBe(200);
    expect(res.json.loaded.sort()).toEqual(['acme.folder', 'acme.second']);
    expect(res.json.problems).toEqual([]);
  });

  it('refuses oversized and malformed manifest bodies', async () => {
    const { call, admin } = await start();
    const huge = { manifest: manifest('acme.huge', { description: 'x'.repeat(600 * 1024) }) };
    expect((await call(admin, 'POST', '/api/admin/extensions', huge)).status).toBe(400);
    expect((await call(admin, 'POST', '/api/admin/extensions', { nope: true })).status).toBe(400);
  });

  it('writes admin changes to the audit log', async () => {
    const { call, admin, instance } = await start();
    await call(admin, 'POST', '/api/admin/extensions/acme.folder/enable', { permissions: ['events:metadata'] });
    const ops = instance.knowledge.audit.query({}).map((r) => r.operation);
    expect(ops).toContain('extension:install');
    expect(ops).toContain('extension:enable');
  });
});
