import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { serve } from '@hono/node-server';
import { afterEach, describe, expect, it } from 'vitest';
import { EXTENSION_API_VERSION, type AuthPrincipal } from '@distral/shared';
import { verifyExtensionSignature } from '@distral/core';
import { createDistralApp, type DistralAppInstance } from '../src/app.js';
import { createPat } from '../src/auth/tokens.js';
import { loadServerConfig } from '../src/config.js';

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()!();
});

const admin: AuthPrincipal = { subject: 'admin', clientId: 'web', scopes: ['admin'], workspaces: ['*'], authType: 'pat' };

describe('events to extensions, end to end', () => {
  it('delivers page events from real writes, and admins can see and retry them', async () => {
    let secret = '';
    const hits: Array<{ body: any; signed: boolean }> = [];
    const ext = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        hits.push({ body: JSON.parse(raw), signed: verifyExtensionSignature(secret, raw, req.headers['distral-signature'] as string) });
        res.setHeader('content-type', 'application/json');
        res.end('{"ok":true}');
      });
    });
    await new Promise<void>((r) => ext.listen(0, '127.0.0.1', () => r()));
    cleanups.push(() => new Promise<void>((r) => ext.close(() => r())));
    const extUrl = `http://127.0.0.1:${(ext.address() as { port: number }).port}`;

    const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'distral-ext-events-'));
    cleanups.push(() => fs.rm(dataDir, { recursive: true, force: true }));
    let instance: DistralAppInstance | null = null;
    const server = serve({ fetch: (req) => instance!.app.fetch(req), hostname: '127.0.0.1', port: 0 }) as unknown as http.Server;
    await new Promise<void>((r) => (server.listening ? r() : server.once('listening', () => r())));
    const port = (server.address() as { port: number }).port;
    const baseUrl = `http://127.0.0.1:${port}`;
    instance = await createDistralApp(
      loadServerConfig({
        HOST: '127.0.0.1',
        PORT: String(port),
        BASE_URL: baseUrl,
        DATA_DIR: dataDir,
        LOCAL_ADMIN_USERNAME: 'admin',
        LOCAL_ADMIN_PASSWORD: 'test-password-123',
        JWT_SECRET: 'test-jwt-secret-must-be-at-least-32-chars!',
      }),
    );
    const inst = instance;
    cleanups.push(() => new Promise<void>((r) => server.close(() => (inst.close(), r()))));

    inst.extensions.install(admin, {
      api_version: EXTENSION_API_VERSION,
      id: 'acme.mirror',
      name: 'Mirror',
      version: '1.0.0',
      description: 'Mirrors pages.',
      publisher: { name: 'Acme' },
      engines: { distral: '*' },
      permissions: ['events:metadata', 'events:content'],
      runtime: { type: 'http', base_url: extUrl },
      contributes: {
        event_handlers: [
          { name: 'mirror', title: 'Mirror', purpose: 'sync', events: ['page.created', 'page.updated'], include_content: true, endpoint: '/sync' },
        ],
      },
    });
    secret = inst.extensions.enable(admin, 'acme.mirror', { permissions: ['events:metadata', 'events:content'], workspaces: ['*'] })
      .signing_secret!;

    const pat = createPat(inst.authStore, { label: 'w', subject: 'writer', scopes: ['knowledge:read', 'knowledge:write'], workspaces: ['*'] });
    const created = await fetch(`${baseUrl}/api/page`, {
      method: 'POST',
      headers: { authorization: `Bearer ${pat.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        page_path: 'wiki/default/mirrored.md',
        title: 'Mirrored page',
        page_type: 'note',
        content_markdown: 'Hello from Distral.',
        authorization_basis: { mode: 'user_directed', user_intent_summary: 'Write a test page' },
      }),
    });
    expect(created.status).toBeLessThan(300);
    await inst.extensionEvents.drain();

    expect(hits).toHaveLength(1);
    expect(hits[0]!.signed).toBe(true);
    expect(hits[0]!.body).toMatchObject({
      api_version: EXTENSION_API_VERSION,
      type: 'page.created',
      workspace: 'default',
      actor: { subject: 'writer' },
      data: { page_path: 'wiki/default/mirrored.md', title: 'Mirrored page' },
      distral_url: baseUrl,
    });
    expect(hits[0]!.body.data.markdown).toContain('Hello from Distral.');

    const login = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'test-password-123' }),
    });
    const cookie = login.headers.get('set-cookie')!.split(';')[0]!;
    const list = await (await fetch(`${baseUrl}/api/admin/extensions/acme.mirror/deliveries`, { headers: { cookie } })).json();
    expect(list.counts.delivered).toBe(1);
    expect(list.deliveries[0]).toMatchObject({ handler: 'mirror', event_type: 'page.created', status: 'delivered' });

    const retried = await fetch(`${baseUrl}/api/admin/extensions/deliveries/${list.deliveries[0].id}/retry`, {
      method: 'POST',
      headers: { cookie },
    });
    expect(retried.status).toBe(200);
    await inst.extensionEvents.drain();
    expect(hits).toHaveLength(2);
    expect(hits[1]!.body.id).toBe(hits[0]!.body.id);

    const forbidden = await fetch(`${baseUrl}/api/admin/extensions/acme.mirror/deliveries`, {
      headers: { authorization: `Bearer ${pat.token}` },
    });
    expect(forbidden.status).toBe(403);
  });
});
