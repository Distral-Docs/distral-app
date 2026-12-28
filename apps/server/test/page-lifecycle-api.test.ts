import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createDistralApp, type DistralAppInstance } from '../src/app.js';
import { loadServerConfig } from '../src/config.js';
import { createPat } from '../src/auth/tokens.js';

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

async function boot(): Promise<DistralAppInstance> {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'distral-lifecycle-api-'));
  cleanups.push(() => fs.rm(dataDir, { recursive: true, force: true }));
  const app = await createDistralApp(
    loadServerConfig({
      PORT: '0',
      HOST: '127.0.0.1',
      BASE_URL: 'http://127.0.0.1:3996',
      DATA_DIR: dataDir,
      LOCAL_ADMIN_USERNAME: 'admin',
      LOCAL_ADMIN_PASSWORD: 'owner-password',
      JWT_SECRET: 'lifecycle-api-test-jwt-secret-0123',
    }),
  );
  cleanups.push(() => app.close());
  return app;
}

async function owner(app: DistralAppInstance) {
  const res = await app.app.request('/api/auth/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: 'owner-password' }),
  });
  return { cookie: res.headers.get('set-cookie')!.split(';')[0]!, 'content-type': 'application/json' };
}

const json = (headers: Record<string, string>, body: unknown) => ({
  method: 'POST',
  headers,
  body: JSON.stringify(body),
});

describe('page move, delete and restore over the web API', () => {
  it('moves, deletes to trash and restores; viewers may not', async () => {
    const app = await boot();
    const h = await owner(app);
    const created = (await (
      await app.app.request('/api/page', json(h, { page_path: 'wiki/eng/auth.md', title: 'Auth', content_markdown: 'Body' }))
    ).json()) as { revision: string };
    await app.app.request('/api/page', json(h, { page_path: 'wiki/eng/api.md', title: 'API', content_markdown: 'See [[eng/auth]]' }));

    const moved = await app.app.request(
      '/api/page/move',
      json(h, { page_path: 'wiki/eng/auth.md', new_path: 'wiki/eng/login.md', expected_revision: created.revision }),
    );
    expect(moved.status).toBe(200);
    const movedBody = (await moved.json()) as { revision: string; updated_references: Array<{ page_path: string }> };
    expect(movedBody.updated_references.map((r) => r.page_path)).toEqual(['wiki/eng/api.md']);

    // A stale revision is a conflict.
    const stale = await app.app.request(
      '/api/page/move',
      json(h, { page_path: 'wiki/eng/login.md', title: 'X', expected_revision: created.revision }),
    );
    expect(stale.status).toBe(409);

    // Viewers can't delete.
    app.authStore.users.create({ subject: 'vi@example.com', email: 'vi@example.com', role: 'viewer', status: 'active' });
    const { token } = createPat(app.authStore, {
      label: 'viewer',
      subject: 'vi@example.com',
      scopes: ['knowledge:read', 'knowledge:write'],
      workspaces: ['*'],
      actorType: 'human',
    });
    const viewer = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
    const refused = await app.app.request(
      '/api/page/delete',
      json(viewer, { page_path: 'wiki/eng/login.md', expected_revision: movedBody.revision }),
    );
    expect(refused.status).toBe(403);

    const del = await app.app.request(
      '/api/page/delete',
      json(h, { page_path: 'wiki/eng/login.md', expected_revision: movedBody.revision }),
    );
    expect(del.status).toBe(200);
    const delBody = (await del.json()) as { trash_path: string; linked_from: string[] };
    expect(delBody.linked_from).toEqual(['wiki/eng/api.md']);
    expect((await app.app.request('/api/page?path=wiki/eng/login.md', { headers: h })).status).toBe(404);

    const trash = (await (await app.app.request('/api/trash', { headers: h })).json()) as { items: Array<{ trash_path: string }> };
    expect(trash.items.map((i) => i.trash_path)).toEqual([delBody.trash_path]);

    const restored = await app.app.request('/api/trash/restore', json(h, { trash_path: delBody.trash_path }));
    expect(restored.status).toBe(200);
    expect((await app.app.request('/api/page?path=wiki/eng/login.md', { headers: h })).status).toBe(200);

    // The activity feed shows the new operations.
    const activity = (await (await app.app.request('/api/activity', { headers: h })).json()) as {
      entries?: Array<{ operation: string }>;
      items?: Array<{ operation: string }>;
    };
    const ops = (activity.entries ?? activity.items ?? []).map((e) => e.operation);
    expect(ops).toEqual(expect.arrayContaining(['move', 'delete', 'restore']));
  });
});

describe('page history sent with a page', () => {
  it('lists every version of a page with more than ten, and says when it stops short', async () => {
    const app = await boot();
    const h = await owner(app);
    let revision = (
      (await (
        await app.app.request('/api/page', json(h, { page_path: 'wiki/eng/log.md', title: 'Log', content_markdown: 'Edit 0' }))
      ).json()) as { revision: string }
    ).revision;
    for (let i = 1; i < 13; i += 1) {
      const res = await app.app.request('/api/page', {
        ...json(h, { page_path: 'wiki/eng/log.md', content_markdown: `Edit ${i}`, expected_revision: revision }),
        method: 'PUT',
      });
      expect(res.status).toBe(200);
      revision = ((await res.json()) as { revision: string }).revision;
    }
    const page = (await (await app.app.request('/api/page?path=wiki/eng/log.md', { headers: h })).json()) as {
      recent_revisions: unknown[];
      recent_revisions_truncated: boolean;
    };
    expect(page.recent_revisions).toHaveLength(13);
    expect(page.recent_revisions_truncated).toBe(false);
  });
});

describe('restoring an old version of a page', () => {
  it('makes it the newest version, follows moved links and keeps what it replaced', async () => {
    const app = await boot();
    const h = await owner(app);
    const post = async (url: string, body: unknown, method = 'POST') => {
      const res = await app.app.request(url, { ...json(h, body), method });
      return { status: res.status, json: (await res.json()) as any };
    };
    const api = await post('/api/page', { page_path: 'wiki/eng/api.md', title: 'API', content_markdown: 'The API.' });
    const first = await post('/api/page', {
      page_path: 'wiki/eng/auth.md', title: 'Auth', tags: ['login'], content_markdown: 'Use codes. See [[eng/api]].',
    });
    const edited = await post(
      '/api/page',
      { page_path: 'wiki/eng/auth.md', title: 'Sign-in', tags: ['old'], expected_revision: first.json.revision, content_markdown: 'Gone.' },
      'PUT',
    );
    await post('/api/page/move', { page_path: 'wiki/eng/api.md', new_path: 'wiki/eng/http.md', expected_revision: api.json.revision });
    const moved = await post('/api/page/move', {
      page_path: 'wiki/eng/auth.md', new_path: 'wiki/security/auth.md', expected_revision: edited.json.revision,
    });
    expect(moved.status).toBe(200);

    const old = first.json.revision as string;
    const then = await app.app.request(`/api/page/version?path=wiki/security/auth.md&revision=${old}`, { headers: h });
    const version = (await then.json()) as any;
    expect(version.frontmatter.title).toBe('Auth');
    expect(version.content_markdown.trim()).toBe('Use codes. See [[eng/http]].');

    // A newer edit than the one on screen isn't undone unseen.
    const stale = await post('/api/page/restore-version', { page_path: 'wiki/security/auth.md', revision: old, expected_revision: old });
    expect(stale.status).toBe(409);

    const restored = await post('/api/page/restore-version', { page_path: 'wiki/security/auth.md', revision: old });
    expect(restored.status).toBe(200);
    const page = (await (await app.app.request('/api/page?path=wiki/security/auth.md', { headers: h })).json()) as any;
    expect(page.content_markdown.trim()).toBe('Use codes. See [[eng/http]].');
    expect(page.frontmatter).toMatchObject({ title: 'Auth', tags: ['login'] });
    const history = (await (await app.app.request('/api/revisions?path=wiki/security/auth.md', { headers: h })).json()) as any;
    expect(history.revisions[0].subject).toMatch(/Restore the version from \d{4}-\d\d-\d\d \d\d:\d\d UTC/);

    const viewer = createPat(app.authStore, { label: 'viewer', subject: 'vi@example.com', scopes: ['knowledge:read'], workspaces: ['*'] });
    const refused = await app.app.request(
      '/api/page/restore-version',
      json({ authorization: `Bearer ${viewer.token}`, 'content-type': 'application/json' }, { page_path: 'wiki/security/auth.md', revision: old }),
    );
    expect(refused.status).toBe(403);
  });
});
