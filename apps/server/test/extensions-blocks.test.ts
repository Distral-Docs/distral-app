import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { EXTENSION_API_VERSION, type AuthPrincipal } from '@distral/shared';
import { createDistralApp } from '../src/app.js';
import { createPat } from '../src/auth/tokens.js';
import { loadServerConfig } from '../src/config.js';

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()!();
});

const admin: AuthPrincipal = { subject: 'admin', clientId: 'web', scopes: ['admin'], workspaces: ['*'], authType: 'pat' };

describe('GET /api/extensions/blocks', () => {
  it('lists the blocks a signed-in reader can see, and needs a sign-in', async () => {
    const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'distral-ext-blocks-'));
    cleanups.push(() => fs.rm(dataDir, { recursive: true, force: true }));
    const app = await createDistralApp(
      loadServerConfig({
        HOST: '127.0.0.1',
        PORT: '0',
        BASE_URL: 'http://127.0.0.1:3998',
        DATA_DIR: dataDir,
        LOCAL_ADMIN_USERNAME: 'admin',
        LOCAL_ADMIN_PASSWORD: 'test-password-123',
        JWT_SECRET: 'test-jwt-secret-must-be-at-least-32-chars!',
      }),
    );
    cleanups.push(() => app.close());
    app.extensions.install(admin, {
      api_version: EXTENSION_API_VERSION,
      id: 'acme.chart',
      name: 'Charts',
      version: '1.0.0',
      description: 'Draws charts.',
      publisher: { name: 'Acme' },
      engines: { distral: '*' },
      permissions: [],
      runtime: { type: 'http', base_url: 'https://chart.example.com' },
      contributes: { blocks: [{ name: 'bar', title: 'Bar chart', render_path: '/blocks/bar', editable: true }] },
    });
    app.extensions.enable(admin, 'acme.chart', { permissions: [], workspaces: ['eng'] });

    expect((await app.app.request('/api/extensions/blocks')).status).toBe(401);

    const tokenFor = (subject: string, workspaces: string[]) =>
      createPat(app.authStore, { label: subject, subject, scopes: ['knowledge:read'], workspaces }).token;
    const list = async (token: string) =>
      (await (await app.app.request('/api/extensions/blocks', { headers: { authorization: `Bearer ${token}` } })).json()) as {
        blocks: Array<{ info: string; url: string; editable: boolean }>;
      };
    expect((await list(tokenFor('eng-reader', ['eng']))).blocks).toEqual([
      expect.objectContaining({ info: 'ext:acme.chart/bar', url: 'https://chart.example.com/blocks/bar', editable: true }),
    ]);
    expect((await list(tokenFor('handbook-reader', ['handbook']))).blocks).toEqual([]);
  });
});
