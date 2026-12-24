import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { EXTENSION_API_VERSION, type AuthPrincipal } from '@distral/shared';
import { buildZipArchive, verifyExtensionSignature } from '@distral/core';
import { createDistralApp, type DistralAppInstance } from '../src/app.js';
import { createPat } from '../src/auth/tokens.js';
import { loadServerConfig } from '../src/config.js';

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()!();
});

const admin: AuthPrincipal = { subject: 'admin', clientId: 'web', scopes: ['admin'], workspaces: ['*'], authType: 'pat' };

async function json(res: Response) {
  return (await res.json()) as any;
}

describe('importers from extensions, end to end', () => {
  it('lists the importer, plans an import with it and creates the pages', async () => {
    let secret = '';
    const hits: Array<{ body: any; signed: boolean }> = [];
    // Converts "Title: body" lines into one page each, the second under the first.
    const ext = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        const body = JSON.parse(raw);
        hits.push({ body, signed: verifyExtensionSignature(secret, raw, req.headers['distral-signature'] as string) });
        const lines = Buffer.from(body.file.content_base64, 'base64').toString('utf8').split('\n').filter(Boolean);
        const documents = lines.map((line, i) => {
          const [title, text] = line.split(': ');
          return {
            filename: `${i}.md`,
            title,
            key: `k${i}`,
            ...(i > 0 ? { parent_key: 'k0' } : {}),
            markdown: i > 0 ? `${text} See [[distral-import:page:k0]].` : text,
          };
        });
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ documents }));
      });
    });
    await new Promise<void>((r) => ext.listen(0, '127.0.0.1', () => r()));
    cleanups.push(() => new Promise<void>((r) => ext.close(() => r())));
    const extUrl = `http://127.0.0.1:${(ext.address() as { port: number }).port}`;

    const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'distral-ext-import-'));
    cleanups.push(() => fs.rm(dataDir, { recursive: true, force: true }));
    const app: DistralAppInstance = await createDistralApp(
      loadServerConfig({
        HOST: '127.0.0.1',
        PORT: '0',
        BASE_URL: 'http://127.0.0.1:3997',
        DATA_DIR: dataDir,
        LOCAL_ADMIN_USERNAME: 'admin',
        LOCAL_ADMIN_PASSWORD: 'test-password-123',
        JWT_SECRET: 'test-jwt-secret-must-be-at-least-32-chars!',
      }),
    );
    cleanups.push(() => app.close());

    app.extensions.install(admin, {
      api_version: EXTENSION_API_VERSION,
      id: 'acme.lines',
      name: 'Lines',
      version: '1.0.0',
      description: 'Imports .lines files.',
      publisher: { name: 'Acme' },
      engines: { distral: '*' },
      permissions: ['import:files'],
      runtime: { type: 'http', base_url: extUrl },
      contributes: {
        importers: [{ name: 'lines', title: 'Lines files', file_extensions: ['.lines'], endpoint: '/import' }],
      },
    });

    app.authStore.users.create({ subject: 'ada@example.com', email: 'ada@example.com', role: 'editor', status: 'active' });
    const { token } = createPat(app.authStore, {
      label: 'ada',
      subject: 'ada@example.com',
      scopes: ['knowledge:read', 'knowledge:write'],
      workspaces: ['*'],
      actorType: 'human',
    });
    const headers = { authorization: `Bearer ${token}` };
    const sourceIds = async () =>
      (await json(await app.app.request('/api/import/sources', { headers }))).sources.map((s: { id: string }) => s.id);

    // Installed but not switched on: not offered, and refused by id.
    expect(await sourceIds()).not.toContain('ext:acme.lines/lines');
    const zip = await buildZipArchive([
      { name: 'export/Handbook.lines', data: Buffer.from('Handbook: Welcome.\nTravel: Book early.\n') },
    ]);
    const createSession = () =>
      app.app.request('/api/import/sessions', {
        method: 'POST',
        headers: { ...headers, 'content-type': 'application/json' },
        body: JSON.stringify({ workspace: 'eng', source: 'ext:acme.lines/lines', filename: 'export.zip', size: zip.length }),
      });
    expect((await createSession()).status).toBe(400);

    secret = app.extensions.enable(admin, 'acme.lines', { permissions: ['import:files'], workspaces: ['eng'] }).signing_secret!;
    const listed = (await json(await app.app.request('/api/import/sources', { headers }))).sources;
    expect(listed.find((s: { id: string }) => s.id === 'ext:acme.lines/lines')).toMatchObject({
      label: 'Lines files',
      extension_id: 'acme.lines',
      workspaces: ['eng'],
    });

    const created = await createSession();
    expect(created.status).toBe(201);
    const session = await json(created);
    await app.app.request(`/api/import/sessions/${session.id}/upload?offset=0`, {
      method: 'PUT',
      headers: { ...headers, 'content-type': 'application/octet-stream' },
      body: zip,
    });

    const plan = await json(await app.app.request(`/api/import/sessions/${session.id}/plan`, { method: 'POST', headers }));
    expect(plan.session.report).toMatchObject({ source: 'ext:acme.lines/lines', sourceLabel: 'Lines files', pages: 2 });
    expect(plan.pages.map((p: { path: string }) => p.path)).toEqual(['wiki/eng/handbook.md', 'wiki/eng/handbook/travel.md']);
    expect(hits).toHaveLength(1);
    expect(hits[0]!.signed).toBe(true);
    expect(hits[0]!.body).toMatchObject({
      importer: 'lines',
      file: { filename: 'Handbook.lines', path: 'Handbook.lines' },
      context: { workspace: 'eng', actor: { subject: 'ada@example.com', type: 'human' } },
    });

    expect((await app.app.request(`/api/import/sessions/${session.id}/run`, { method: 'POST', headers })).status).toBe(202);
    let finished: any;
    for (let i = 0; i < 200; i += 1) {
      finished = await json(await app.app.request(`/api/import/sessions/${session.id}`, { headers }));
      if (finished.state === 'done' || finished.state === 'failed') break;
      await new Promise((r) => setTimeout(r, 25));
    }
    expect(finished.state).toBe('done');
    const travel = JSON.stringify(await json(await app.app.request('/api/page?path=wiki/eng/handbook/travel.md', { headers })));
    expect(travel).toContain('Book early.');
    expect(travel).toContain('[[wiki/eng/handbook.md');
  });
});
