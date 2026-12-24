import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { EXTENSION_API_VERSION, EXTENSION_DIRECTORY_VERSION } from '@distral/shared';
import { createDistralApp } from '../src/app.js';
import { createPat } from '../src/auth/tokens.js';
import { OFFICIAL_EXTENSION_DIRECTORY_URL, loadServerConfig } from '../src/config.js';

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()!();
});

const base = { HOST: '127.0.0.1', PORT: '0', BASE_URL: 'http://127.0.0.1:3999', LOCAL_ADMIN_USERNAME: 'admin', LOCAL_ADMIN_PASSWORD: 'test-password-123', JWT_SECRET: 'test-jwt-secret-must-be-at-least-32-chars!' };

describe('extension directories', () => {
  it('defaults to the official directory, and none lists none', () => {
    expect(loadServerConfig({ ...base, DATA_DIR: '/tmp/x' }).extensionDirectoryUrls).toEqual([OFFICIAL_EXTENSION_DIRECTORY_URL]);
    expect(loadServerConfig({ ...base, DATA_DIR: '/tmp/x', EXTENSIONS_DIRECTORY_URLS: 'none' }).extensionDirectoryUrls).toEqual([]);
    expect(
      loadServerConfig({ ...base, DATA_DIR: '/tmp/x', EXTENSIONS_DIRECTORY_URLS: 'https://a.example/d.json, https://b.example/d.json' })
        .extensionDirectoryUrls,
    ).toEqual(['https://a.example/d.json', 'https://b.example/d.json']);
  });

  it('lists a directory for admins and adds an extension from its manifest address, switched off', async () => {
    const manifest = {
      api_version: EXTENSION_API_VERSION,
      id: 'acme.prompts',
      name: 'Acme prompts',
      version: '1.0.0',
      description: 'Prompts.',
      publisher: { name: 'Acme' },
      engines: { distral: '*' },
      permissions: [],
      contributes: { prompts: [{ name: 'standup', title: 'Standup', description: 'Writes a standup.', text: 'Summarize {{topic}}' }] },
    };
    const ext = http.createServer((req, res) => {
      res.setHeader('content-type', 'application/json');
      if (req.url === '/directory.json') {
        return res.end(
          JSON.stringify({
            api_version: EXTENSION_DIRECTORY_VERSION,
            name: 'Acme list',
            extensions: [
              {
                id: 'acme.prompts',
                name: 'Acme prompts',
                description: 'Prompts.',
                publisher: { name: 'Acme' },
                version: '1.0.0',
                manifest_url: `http://localhost:${(ext.address() as { port: number }).port}/manifest.json`,
                kinds: ['prompts'],
              },
            ],
          }),
        );
      }
      if (req.url === '/manifest.json') return res.end(JSON.stringify(manifest));
      res.statusCode = 404;
      res.end('{}');
    });
    await new Promise<void>((r) => ext.listen(0, '127.0.0.1', () => r()));
    cleanups.push(() => new Promise<void>((r) => ext.close(() => r())));
    const port = (ext.address() as { port: number }).port;

    const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'distral-ext-dir-'));
    cleanups.push(() => fs.rm(dataDir, { recursive: true, force: true }));
    const app = await createDistralApp(
      loadServerConfig({ ...base, DATA_DIR: dataDir, EXTENSIONS_DIRECTORY_URLS: `http://localhost:${port}/directory.json` }),
    );
    cleanups.push(() => app.close());

    const token = (scopes: Array<'admin' | 'knowledge:read'>) =>
      createPat(app.authStore, { label: scopes[0]!, subject: `s-${scopes[0]}`, scopes, workspaces: ['*'] }).token;
    const adminHeaders = { authorization: `Bearer ${token(['admin'])}`, 'content-type': 'application/json' };
    const readerHeaders = { authorization: `Bearer ${token(['knowledge:read'])}`, 'content-type': 'application/json' };

    expect((await app.app.request('/api/admin/extensions/directory', { headers: readerHeaders })).status).toBe(403);
    const listing = (await (await app.app.request('/api/admin/extensions/directory', { headers: adminHeaders })).json()) as any;
    expect(listing.directories[0]).toMatchObject({ name: 'Acme list', error: null });
    expect(listing.directories[0].entries[0]).toMatchObject({ id: 'acme.prompts', installed_version: null });

    const entry = listing.directories[0].entries[0];
    expect(
      (await app.app.request('/api/admin/extensions/from-url', { method: 'POST', headers: readerHeaders, body: JSON.stringify({ manifest_url: entry.manifest_url }) }))
        .status,
    ).toBe(403);
    const added = await app.app.request('/api/admin/extensions/from-url', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ manifest_url: entry.manifest_url }),
    });
    expect(added.status).toBe(201);
    expect(((await added.json()) as any).extension).toMatchObject({ id: 'acme.prompts', enabled: false });

    const again = (await (await app.app.request('/api/admin/extensions/directory', { headers: adminHeaders })).json()) as any;
    expect(again.directories[0].entries[0].installed_version).toBe('1.0.0');

    const bad = await app.app.request('/api/admin/extensions/from-url', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ manifest_url: `http://localhost:${port}/missing.json` }),
    });
    expect(bad.status).toBe(400);
    expect(((await bad.json()) as any).message).toMatch(/Could not read a manifest there/);
  });
});
