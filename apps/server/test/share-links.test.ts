import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDistralApp, type DistralAppInstance } from '../src/app.js';
import { loadServerConfig } from '../src/config.js';
import { createPat } from '../src/auth/tokens.js';

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  vi.useRealTimers();
  while (cleanups.length) await cleanups.pop()!();
});

const PNG = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
  'hex',
);

async function boot(baseUrl = 'http://127.0.0.1:3997'): Promise<DistralAppInstance> {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'distral-share-'));
  cleanups.push(() => fs.rm(dataDir, { recursive: true, force: true }));
  const app = await createDistralApp(
    loadServerConfig({
      PORT: '0',
      HOST: '127.0.0.1',
      BASE_URL: baseUrl,
      DATA_DIR: dataDir,
      LOCAL_ADMIN_USERNAME: 'admin',
      LOCAL_ADMIN_PASSWORD: 'owner-password',
      JWT_SECRET: 'share-links-test-jwt-secret-0123456',
    }),
  );
  cleanups.push(() => app.close());
  return app;
}

async function ownerHeaders(app: DistralAppInstance) {
  const res = await app.app.request(`${app.config.basePath}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: 'owner-password' }),
  });
  return { cookie: res.headers.get('set-cookie')!.split(';')[0]!, 'content-type': 'application/json' };
}

function patHeaders(app: DistralAppInstance, subject: string, role: 'viewer' | 'editor', workspaces = ['*']) {
  app.authStore.users.create({ subject, email: subject, role, status: 'active' });
  const { token } = createPat(app.authStore, {
    label: subject,
    subject,
    scopes: ['knowledge:read', 'knowledge:write'],
    workspaces,
    actorType: 'human',
  });
  return { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
}

const post = (headers: Record<string, string>, body: unknown) => ({
  method: 'POST',
  headers,
  body: JSON.stringify(body),
});

async function uploadPng(app: DistralAppInstance, cookie: string, workspace: string, name: string): Promise<string> {
  const fd = new FormData();
  fd.append('workspace', workspace);
  fd.append('file', new File([PNG], name, { type: 'image/png' }));
  const res = await app.app.request(`${app.config.basePath}/api/assets`, { method: 'POST', headers: { cookie }, body: fd });
  expect(res.status).toBe(201);
  return ((await res.json()) as { url: string }).url;
}

async function makeShare(app: DistralAppInstance, headers: Record<string, string>, pagePath: string, days?: number) {
  const res = await app.app.request(`${app.config.basePath}/api/shares`, post(headers, { page_path: pagePath, ...(days ? { expires_in_days: days } : {}) }));
  expect(res.status).toBe(201);
  return (await res.json()) as { share: { id: string; status: string }; token: string; url: string };
}

/** Sets up a shared page with an image, and a private page with its own image, in workspace eng. */
async function seed(app: DistralAppInstance) {
  const h = await ownerHeaders(app);
  const sharedImg = await uploadPng(app, h.cookie, 'eng', 'diagram.png');
  const privateImg = await uploadPng(app, h.cookie, 'eng', 'secret.png');
  const base = app.config.basePath;
  await app.app.request(
    `${base}/api/page`,
    post(h, {
      page_path: 'wiki/eng/handbook.md',
      title: 'Handbook',
      content_markdown: `# Handbook\n\nWelcome. See [[eng/private|the plan]].\n\n![Diagram](${sharedImg})\n`,
    }),
  );
  await app.app.request(
    `${base}/api/page`,
    post(h, {
      page_path: 'wiki/eng/private.md',
      title: 'Private plan',
      content_markdown: `# Private plan\n\nTop secret.\n\n![Secret](${privateImg})\n`,
    }),
  );
  return { h, sharedImg, privateImg };
}

describe('read-only share links', () => {
  it('shows one page and its own images to anyone with the link, and nothing else', async () => {
    const app = await boot();
    const { h, sharedImg, privateImg } = await seed(app);
    const { token, url, share } = await makeShare(app, h, 'wiki/eng/handbook.md');
    expect(url).toBe(`http://127.0.0.1:3997/s/${token}`);
    expect(share.status).toBe('active');
    expect(token).toMatch(/^dst_share_[A-Za-z0-9_-]{43}$/);

    // The page itself: no cookie, no bearer.
    const html = await app.app.request(`/s/${token}`);
    expect(html.status).toBe(200);
    expect(html.headers.get('x-robots-tag')).toContain('noindex');
    expect(html.headers.get('referrer-policy')).toBe('no-referrer');

    const content = await app.app.request(`/s/${token}/content`);
    expect(content.status).toBe(200);
    expect(content.headers.get('x-robots-tag')).toBe('noindex, nofollow, noarchive');
    expect(content.headers.get('cache-control')).toBe('no-store');
    const body = (await content.json()) as Record<string, string>;
    expect(body.title).toBe('Handbook');
    expect(body.content_markdown).toContain('Welcome.');
    expect(body.content_markdown).not.toContain('Top secret');
    // Images point at the link's own image route; nothing in the answer names the token's hash or other pages.
    const sharedAsset = sharedImg.replace(/^\/api\//, '');
    expect(body.content_markdown).toContain(`/s/${token}/images/${sharedAsset}`);
    // The image base is trimmed in one pass: a long run of slashes stays fast (it used a regex).
    const started = performance.now();
    const viaService = await app.shares.readSharedPage(token, `/s/${token}/images${'/'.repeat(200_000)}`);
    expect(viaService.content_markdown).toContain(`/s/${token}/images/${sharedAsset}`);
    expect(performance.now() - started).toBeLessThan(2000);
    expect(body.content_markdown).not.toContain('/api/assets/');
    expect(Object.keys(body).sort()).toEqual(['content_markdown', 'expires_at', 'page_type', 'share_id', 'title', 'updated_at']);

    const image = await app.app.request(`/s/${token}/images/${sharedAsset}`);
    expect(image.status).toBe(200);
    expect(image.headers.get('content-type')).toBe('image/png');
    expect(image.headers.get('content-security-policy')).toContain('sandbox');
    expect(Buffer.from(await image.arrayBuffer()).equals(PNG)).toBe(true);

    // An image the shared page doesn't show stays private, even in the same workspace.
    const other = await app.app.request(`/s/${token}/images/${privateImg.replace(/^\/api\//, '')}`);
    expect(other.status).toBe(404);
    // Dot segments and encoded tricks don't reach other files.
    for (const probe of [
      `/s/${token}/images/assets/eng/../eng/${path.basename(privateImg)}`,
      `/s/${token}/images/${encodeURIComponent(`assets/eng/../../repo/wiki/eng/private.md`)}`,
      `/s/${token}/images/wiki/eng/private.md`,
    ]) {
      expect((await app.app.request(probe)).status).toBe(404);
    }

    // The link opens nothing else: the private page and the rest of the API still need a sign-in.
    expect((await app.app.request('/api/page?path=wiki/eng/private.md')).status).toBe(401);
    expect((await app.app.request('/api/tree')).status).toBe(401);
    expect((await app.app.request(`/api/page?path=wiki/eng/private.md`, { headers: { authorization: `Bearer ${token}` } })).status).toBe(401);
    expect((await app.app.request('/mcp', { method: 'POST', headers: { authorization: `Bearer ${token}` } })).status).toBe(401);
  });

  it('fails closed for unknown, malformed and revoked tokens', async () => {
    const app = await boot();
    const { h } = await seed(app);
    const { token, share } = await makeShare(app, h, 'wiki/eng/handbook.md');

    const guesses = [
      'dst_share_' + 'A'.repeat(43),
      token.slice(0, -1),
      `${token}x`,
      token.toUpperCase(),
      'not-a-token',
      'dst_pat_abc',
    ];
    for (const guess of guesses) {
      expect((await app.app.request(`/s/${guess}/content`)).status).toBe(404);
      expect((await app.app.request(`/s/${guess}`)).status).toBe(404);
    }

    const revoked = await app.app.request(`/api/shares/${share.id}/revoke`, { method: 'POST', headers: h });
    expect(revoked.status).toBe(200);
    expect(((await revoked.json()) as { share: { status: string } }).share.status).toBe('revoked');
    expect((await app.app.request(`/s/${token}/content`)).status).toBe(404);
    expect((await app.app.request(`/s/${token}`)).status).toBe(404);

    const listed = (await (await app.app.request('/api/shares?path=wiki/eng/handbook.md', { headers: h })).json()) as {
      shares: Array<{ id: string; status: string; revoked_by: string }>;
    };
    expect(listed.shares).toEqual([expect.objectContaining({ id: share.id, status: 'revoked', revoked_by: 'admin' })]);
    // The token itself is never listed.
    expect(JSON.stringify(listed)).not.toContain(token);
  });

  it('stops working when it expires', async () => {
    const app = await boot();
    const { h } = await seed(app);
    const { token } = await makeShare(app, h, 'wiki/eng/handbook.md', 1);
    expect((await app.app.request(`/s/${token}/content`)).status).toBe(200);
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.now() + 2 * 86_400_000);
    expect((await app.app.request(`/s/${token}/content`)).status).toBe(404);
    const listed = (await (await app.app.request('/api/shares?path=wiki/eng/handbook.md', { headers: h })).json()) as {
      shares: Array<{ status: string }>;
    };
    expect(listed.shares[0]!.status).toBe('expired');
  });

  it('follows the page within its workspace and stops when it leaves it or is deleted', async () => {
    const app = await boot();
    const { h } = await seed(app);
    const { token } = await makeShare(app, h, 'wiki/eng/handbook.md');
    const read = async () => (await (await app.app.request('/api/page?path=wiki/eng/guide.md', { headers: h })).json()) as { revision: string };

    let page = (await (await app.app.request('/api/page?path=wiki/eng/handbook.md', { headers: h })).json()) as { revision: string };
    expect(
      (await app.app.request('/api/page/move', post(h, { page_path: 'wiki/eng/handbook.md', new_path: 'wiki/eng/guide.md', expected_revision: page.revision }))).status,
    ).toBe(200);
    expect((await app.app.request(`/s/${token}/content`)).status).toBe(200);

    // Moving it to another workspace ends the link: it was made for eng.
    page = await read();
    expect(
      (await app.app.request('/api/page/move', post(h, { page_path: 'wiki/eng/guide.md', new_path: 'wiki/ops/guide.md', expected_revision: page.revision }))).status,
    ).toBe(200);
    expect((await app.app.request(`/s/${token}/content`)).status).toBe(404);

    // A fresh link, then the page goes to the trash.
    const second = await makeShare(app, h, 'wiki/ops/guide.md');
    expect((await app.app.request(`/s/${second.token}/content`)).status).toBe(200);
    const opsPage = (await (await app.app.request('/api/page?path=wiki/ops/guide.md', { headers: h })).json()) as { revision: string };
    expect((await app.app.request('/api/page/delete', post(h, { page_path: 'wiki/ops/guide.md', expected_revision: opsPage.revision }))).status).toBe(200);
    expect((await app.app.request(`/s/${second.token}/content`)).status).toBe(404);
  });

  it("rejects a token from another server or workspace", async () => {
    const acme = await boot('http://127.0.0.1:3997/w/acme');
    const globex = await boot('http://127.0.0.1:3998/w/globex');
    const { h } = await seed(acme);
    await seed(globex);
    const { token, url } = await makeShare(acme, h, 'wiki/eng/handbook.md');
    expect(url).toBe(`http://127.0.0.1:3997/w/acme/s/${token}`);
    expect((await acme.app.request(`/w/acme/s/${token}/content`)).status).toBe(200);
    expect((await globex.app.request(`/w/globex/s/${token}/content`)).status).toBe(404);
    expect((await globex.app.request(`/w/globex/s/${token}`)).status).toBe(404);
  });

  it('lets viewers see links but only writers with access to the workspace make or end them', async () => {
    const app = await boot();
    const { h } = await seed(app);
    const viewer = patHeaders(app, 'vi@example.com', 'viewer');
    const outsider = patHeaders(app, 'ed@example.com', 'editor', ['ops']);
    const editor = patHeaders(app, 'eng@example.com', 'editor', ['eng']);

    expect((await app.app.request('/api/shares', post(viewer, { page_path: 'wiki/eng/handbook.md' }))).status).toBe(403);
    expect((await app.app.request('/api/shares', post(outsider, { page_path: 'wiki/eng/handbook.md' }))).status).toBe(403);
    expect((await app.app.request('/api/shares?path=wiki/eng/handbook.md', { headers: outsider })).status).toBe(403);

    const { share } = await makeShare(app, editor, 'wiki/eng/handbook.md');
    expect((await app.app.request('/api/shares?path=wiki/eng/handbook.md', { headers: viewer })).status).toBe(200);
    expect((await app.app.request(`/api/shares/${share.id}/revoke`, { method: 'POST', headers: viewer })).status).toBe(403);
    expect((await app.app.request(`/api/shares/${share.id}/revoke`, { method: 'POST', headers: outsider })).status).toBe(403);
    expect((await app.app.request(`/api/shares/${share.id}/revoke`, { method: 'POST', headers: h })).status).toBe(200);

    // Making and listing links needs a sign-in.
    expect((await app.app.request('/api/shares', post({ 'content-type': 'application/json' }, { page_path: 'wiki/eng/handbook.md' }))).status).toBe(401);
    expect((await app.app.request('/api/shares?path=wiki/eng/handbook.md')).status).toBe(401);
    expect((await app.app.request('/api/shares', post(h, { page_path: 'wiki/eng/handbook.md', expires_in_days: 0 }))).status).toBe(400);
  });
});
