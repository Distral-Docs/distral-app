import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createDistralApp } from '../src/app.js';
import { createPat } from '../src/auth/tokens.js';
import { loadServerConfig } from '../src/config.js';

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

async function boot() {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'distral-files-'));
  const app = await createDistralApp(
    loadServerConfig({
      PORT: '0',
      HOST: '127.0.0.1',
      BASE_URL: 'http://127.0.0.1:3996',
      DATA_DIR: dataDir,
      LOCAL_ADMIN_USERNAME: 'admin',
      LOCAL_ADMIN_PASSWORD: 'page-files-password',
      JWT_SECRET: 'page-files-jwt-secret-at-least-32-chars',
    }),
  );
  cleanups.push(async () => {
    app.close();
    await fs.rm(dataDir, { recursive: true, force: true });
  });
  const headersFor = (workspaces: string[]) => ({
    authorization: `Bearer ${createPat(app.authStore, { label: 't', subject: 't@test', scopes: ['knowledge:read', 'knowledge:write'], workspaces }).token}`,
  });
  const headers = headersFor(['*']);
  const upload = (name: string, data: Buffer) => {
    const form = new FormData();
    form.append('file', new File([new Uint8Array(data)], name));
    form.append('workspace', 'eng');
    return app.app.request('/api/assets', { method: 'POST', headers, body: form });
  };
  return { app, headers, headersFor, upload };
}

describe('files on a page', () => {
  it('takes a document larger than other requests may be, and only ever sends it as a download', async () => {
    const { app, headers, headersFor, upload } = await boot();
    const pdf = Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.alloc(6 * 1024 * 1024, 0x20)]);
    const res = await upload('Site plan.pdf', pdf);
    expect(res.status).toBe(201);
    const { url, mime_type } = (await res.json()) as { url: string; mime_type: string };
    expect(url).toMatch(/^\/api\/assets\/eng\/site-plan-[0-9a-f]{8}\.pdf$/);
    expect(mime_type).toBe('application/pdf');

    const got = await app.app.request(url, { headers });
    expect(got.status).toBe(200);
    expect(got.headers.get('content-disposition')).toMatch(/^attachment; filename\*=UTF-8''site-plan-/);
    expect(got.headers.get('x-content-type-options')).toBe('nosniff');
    expect(got.headers.get('content-security-policy')).toContain('sandbox');
    expect((await got.arrayBuffer()).byteLength).toBe(pdf.length);
    expect((await app.app.request(url, { headers: headersFor(['hr']) })).status).toBe(403);
  });

  it('refuses pages, scripts and files that are not what their name says', async () => {
    const { upload } = await boot();
    for (const [name, data] of [
      ['page.html', Buffer.from('<script>alert(1)</script>')],
      ['drawing.svg', Buffer.from('<svg onload="alert(1)"/>')],
      ['run.exe', Buffer.from('MZ')],
      ['plan.pdf', Buffer.from('<html>')],
      ['notes.txt', Buffer.from([0x41, 0x00, 0x42])],
      ['sheet.xlsx', Buffer.from('plain text')],
    ] as const) {
      expect((await upload(name, data)).status, name).toBe(400);
    }
  });

  it('keeps other requests to the smaller limit', async () => {
    const { app, headers } = await boot();
    const body = JSON.stringify({ q: 'a'.repeat(5 * 1024 * 1024) });
    const res = await app.app.request('/api/page/validate', { method: 'POST', headers: { ...headers, 'content-type': 'application/json', 'content-length': String(body.length) }, body });
    expect(res.status).toBe(413);
  });
});

describe('POST /api/ontology/query', () => {
  it('answers with what the caller can read, and says what is wrong with a bad query', async () => {
    const { app, headers, headersFor } = await boot();
    for (const space of ['eng', 'hr']) {
      const made = await app.app.request('/api/page', {
        method: 'POST',
        headers: { ...headers, 'content-type': 'application/json' },
        body: JSON.stringify({ page_path: `wiki/${space}/a.md`, title: `About ${space}`, page_type: 'note', content_markdown: 'Text.' }),
      });
      expect(made.status).toBe(201);
    }
    const ask = (who: Record<string, string>, body: unknown) =>
      app.app.request('/api/ontology/query', { method: 'POST', headers: { ...who, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const mine = (await (await ask(headersFor(['eng']), { page_type: 'note', group_by: 'workspace' })).json()) as any;
    expect(mine).toMatchObject({ total: 1, groups: [{ value: 'eng', count: 1 }] });
    expect(JSON.stringify(mine)).not.toContain('hr');
    expect((await ask(headersFor(['eng']), { workspace: 'hr' })).status).toBe(403);
    expect((await ask(headers, { where: [{ property: 'x', op: 'like' }] })).status).toBe(400);
    expect((await app.app.request('/api/ontology/query', { method: 'POST', body: '{}' })).status).toBe(401);

    const fresh = (await (await app.app.request('/api/freshness?include_problems=true', { headers })).json()) as any;
    expect(fresh.problems).toMatchObject({ dead_links: [] });
  });
});
