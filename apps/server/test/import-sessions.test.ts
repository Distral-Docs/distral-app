import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { buildZipArchive, importers } from '@distral/core';
import { createDistralApp, type DistralAppInstance } from '../src/app.js';
import { loadServerConfig } from '../src/config.js';
import { createPat } from '../src/auth/tokens.js';

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

/** A real 1x1 PNG. */
const PNG = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
  'hex',
);

async function boot(env: Record<string, string> = {}, options: Parameters<typeof createDistralApp>[1] = {}): Promise<DistralAppInstance> {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'distral-import-'));
  cleanups.push(() => fs.rm(dataDir, { recursive: true, force: true }));
  const app = await createDistralApp(
    loadServerConfig({
      PORT: '0',
      HOST: '127.0.0.1',
      BASE_URL: 'http://127.0.0.1:3996',
      DATA_DIR: dataDir,
      LOCAL_ADMIN_USERNAME: 'admin',
      LOCAL_ADMIN_PASSWORD: 'owner-password',
      JWT_SECRET: 'import-sessions-test-jwt-secret-0123',
      ...env,
    }),
    options,
  );
  cleanups.push(() => app.close());
  return app;
}

function pat(app: DistralAppInstance, subject: string, scopes: Array<'knowledge:read' | 'knowledge:write'> = ['knowledge:read', 'knowledge:write']) {
  app.authStore.users.create({ subject, email: subject, role: 'editor', status: 'active' });
  const { token } = createPat(app.authStore, { label: subject, subject, scopes, workspaces: ['*'], actorType: 'human' });
  return { authorization: `Bearer ${token}` };
}

async function vaultZip(): Promise<Buffer> {
  const f = (name: string, text: string) => ({ name: `Team Vault/${name}`, data: Buffer.from(text) });
  return buildZipArchive([
    f('.obsidian/app.json', '{}'),
    f(
      'Home.md',
      '---\ntags: [hub]\ncreated: 2024-05-06\nauthor: Ada\nstatus_note: draft\n---\n# Home\n\nStart at [[Projects/Apollo|Apollo]].',
    ),
    f('Projects/Apollo.md', 'Goals. ![[diagram.png]] Design is in [[Design]].'),
    f('Projects/Apollo/Design.md', 'Back to [[Home]]. See [[Gone]].'),
    { name: 'Team Vault/Attachments/diagram.png', data: PNG },
  ]);
}

async function json(res: Response) {
  return (await res.json()) as any;
}

async function waitForState(app: DistralAppInstance, headers: Record<string, string>, id: string, states: string[]) {
  for (let i = 0; i < 200; i += 1) {
    const s = await json(await app.app.request(`/api/import/sessions/${id}`, { headers }));
    if (states.includes(s.state)) return s;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`import ${id} never reached ${states.join('/')}`);
}

describe('import sessions', () => {
  it('uploads in parts, shows a dry run that changes nothing, then creates pages with images and links', async () => {
    const app = await boot();
    const headers = pat(app, 'ada@example.com');
    const zip = await vaultZip();

    const sources = await json(await app.app.request('/api/import/sources', { headers }));
    expect(sources.sources.map((s: { id: string }) => s.id)).toContain('markdown');
    expect(sources.chunk_bytes).toBe(3 * 1024 * 1024);

    const created = await app.app.request('/api/import/sessions', {
      method: 'POST',
      headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify({ workspace: 'eng', filename: 'vault.zip', size: zip.length, folder: 'From Obsidian' }),
    });
    expect(created.status).toBe(201);
    const session = await json(created);
    expect(session).toMatchObject({ state: 'uploading', received: 0, size: zip.length });

    const half = Math.floor(zip.length / 2);
    const put = (offset: number, part: Buffer) =>
      app.app.request(`/api/import/sessions/${session.id}/upload?offset=${offset}`, {
        method: 'PUT',
        headers: { ...headers, 'content-type': 'application/octet-stream' },
        body: part,
      });
    expect((await put(0, zip.subarray(0, half))).status).toBe(200);
    // A retried part at the wrong offset is refused, not appended twice.
    const retry = await put(0, zip.subarray(0, half));
    expect(retry.status).toBe(409);
    expect((await json(retry)).details.received).toBe(half);
    const done = await json(await put(half, zip.subarray(half)));
    expect(done.state).toBe('uploaded');

    const planRes = await app.app.request(`/api/import/sessions/${session.id}/plan`, { method: 'POST', headers });
    expect(planRes.status).toBe(200);
    const plan = await json(planRes);
    expect(plan.session.state).toBe('planned');
    expect(plan.session.report).toMatchObject({ pages: 3, images: 1, linksRewritten: 3, linksUnresolved: 1 });
    expect(plan.pages.map((p: { path: string }) => p.path)).toEqual([
      'wiki/eng/from-obsidian/home.md',
      'wiki/eng/from-obsidian/projects/apollo.md',
      'wiki/eng/from-obsidian/projects/apollo/design.md',
    ]);
    // The dry run created nothing.
    expect((await app.app.request('/api/page?path=wiki/eng/from-obsidian/home.md', { headers })).status).toBe(404);

    const run = await app.app.request(`/api/import/sessions/${session.id}/run`, { method: 'POST', headers });
    expect(run.status).toBe(202);
    const finished = await waitForState(app, headers, session.id, ['done', 'failed']);
    expect(finished.state).toBe('done');
    expect(finished.progress).toMatchObject({ done: 3, total: 3, current: null });
    expect(finished.created).toHaveLength(3);
    expect(finished.run_issues).toEqual([]);

    const home = await json(await app.app.request('/api/page?path=wiki/eng/from-obsidian/home.md', { headers }));
    const homeText = JSON.stringify(home);
    expect(homeText).toContain('[[wiki/eng/from-obsidian/projects/apollo.md|Apollo]]');
    expect(homeText).toContain('source_created');
    expect(homeText).toContain('source_author');
    expect(homeText).toContain('Imported from Markdown');

    const apollo = JSON.stringify(await json(await app.app.request('/api/page?path=wiki/eng/from-obsidian/projects/apollo.md', { headers })));
    const imageUrl = apollo.match(/\/api\/assets\/eng\/[^)"\\]+\.png/)?.[0];
    expect(imageUrl).toBeTruthy();
    const image = await app.app.request(imageUrl!, { headers });
    expect(image.status).toBe(200);
    expect(Buffer.from(await image.arrayBuffer()).equals(PNG)).toBe(true);

    // Running again does nothing more.
    expect((await app.app.request(`/api/import/sessions/${session.id}/run`, { method: 'POST', headers })).status).toBe(400);
  });

  it('imports a page whose diagram cannot be drawn, with the diagram as text', async () => {
    const app = await boot();
    const headers = pat(app, 'ada@example.com');
    const zip = await buildZipArchive([
      { name: 'Vault/.obsidian/app.json', data: Buffer.from('{}') },
      { name: 'Vault/Flow.md', data: Buffer.from('Intro.\n\n```mermaid\nnotADiagram\n  A --> B\n```\n') },
    ]);
    const session = await json(
      await app.app.request('/api/import/sessions', {
        method: 'POST',
        headers: { ...headers, 'content-type': 'application/json' },
        body: JSON.stringify({ workspace: 'eng', filename: 'vault.zip', size: zip.length }),
      }),
    );
    const url = `/api/import/sessions/${session.id}`;
    await app.app.request(`${url}/upload?offset=0`, { method: 'PUT', headers: { ...headers, 'content-type': 'application/octet-stream' }, body: zip });
    await app.app.request(`${url}/plan`, { method: 'POST', headers });
    await app.app.request(`${url}/run`, { method: 'POST', headers });
    const finished = await waitForState(app, headers, session.id, ['done', 'failed']);
    expect(finished.created).toEqual(['wiki/eng/flow.md']);
    expect(finished.run_issues).toMatchObject([{ kind: 'warning', message: expect.stringContaining("can't be drawn") }]);
    const page = JSON.stringify(await json(await app.app.request('/api/page?path=wiki/eng/flow.md', { headers })));
    expect(page).toContain('notADiagram');
  });

  it('takes a part once and runs once when the same request arrives twice', async () => {
    const app = await boot();
    const headers = pat(app, 'ada@example.com');
    const zip = await vaultZip();
    const session = await json(
      await app.app.request('/api/import/sessions', {
        method: 'POST',
        headers: { ...headers, 'content-type': 'application/json' },
        body: JSON.stringify({ workspace: 'eng', filename: 'vault.zip', size: zip.length }),
      }),
    );
    const url = `/api/import/sessions/${session.id}`;
    const half = Math.floor(zip.length / 2);
    const put = (offset: number, part: Buffer) =>
      app.app.request(`${url}/upload?offset=${offset}`, {
        method: 'PUT',
        headers: { ...headers, 'content-type': 'application/octet-stream' },
        body: part,
      });
    const parts = await Promise.all([put(0, zip.subarray(0, half)), put(0, zip.subarray(0, half))]);
    expect(parts.map((r) => r.status).sort()).toEqual([200, 409]);
    expect((await put(half, zip.subarray(half))).status).toBe(200);

    expect((await app.app.request(`${url}/plan`, { method: 'POST', headers })).status).toBe(200);
    const runs = await Promise.all([1, 2].map(() => app.app.request(`${url}/run`, { method: 'POST', headers })));
    expect(runs.map((r) => r.status).sort()).toEqual([202, 400]);
    const finished = await waitForState(app, headers, session.id, ['done', 'failed']);
    expect(finished.created).toHaveLength(3);
    const tree = JSON.stringify(await json(await app.app.request('/api/tree', { headers })));
    expect(tree).not.toMatch(/home-2|apollo-2|design-2/);
  });

  it('does not make a second copy of pages created just before the server was killed', async () => {
    const app = await boot();
    const headers = pat(app, 'ada@example.com');
    const zip = await vaultZip();
    const session = await json(
      await app.app.request('/api/import/sessions', {
        method: 'POST',
        headers: { ...headers, 'content-type': 'application/json' },
        body: JSON.stringify({ workspace: 'eng', filename: 'vault.zip', size: zip.length }),
      }),
    );
    const url = `/api/import/sessions/${session.id}`;
    await app.app.request(`${url}/upload?offset=0`, { method: 'PUT', headers: { ...headers, 'content-type': 'application/octet-stream' }, body: zip });
    await app.app.request(`${url}/plan`, { method: 'POST', headers });
    await app.app.request(`${url}/run`, { method: 'POST', headers });
    const finished = await waitForState(app, headers, session.id, ['done', 'failed']);

    // What a kill leaves: the last saved state is from before the pages were made.
    const file = path.join(app.config.dataDir, 'import-staging', session.id, 'session.json');
    const saved = JSON.parse(await fs.readFile(file, 'utf8'));
    await fs.writeFile(file, JSON.stringify({ ...saved, state: 'running', createdPages: {} }));
    expect((await json(await app.app.request(url, { headers }))).state).toBe('interrupted');
    await app.app.request(`${url}/run`, { method: 'POST', headers });
    const again = await waitForState(app, headers, session.id, ['done', 'failed']);
    expect([...again.created].sort()).toEqual([...finished.created].sort());
  });

  it('never overwrites an existing page and keeps sessions private to their owner', async () => {
    const app = await boot();
    const ada = pat(app, 'ada@example.com');
    const lin = pat(app, 'lin@example.com');
    const zip = await vaultZip();

    const existing = await app.app.request('/api/page', {
      method: 'POST',
      headers: { ...ada, 'content-type': 'application/json' },
      body: JSON.stringify({ page_path: 'wiki/eng/home.md', title: 'Our home', workspace: 'eng', content_markdown: 'Keep me.' }),
    });
    expect([200, 201]).toContain(existing.status);

    const session = await json(
      await app.app.request('/api/import/sessions', {
        method: 'POST',
        headers: { ...ada, 'content-type': 'application/json' },
        body: JSON.stringify({ workspace: 'eng', filename: 'vault.zip', size: zip.length }),
      }),
    );
    expect((await app.app.request(`/api/import/sessions/${session.id}`, { headers: lin })).status).toBe(404);
    expect(
      (await app.app.request(`/api/import/sessions/${session.id}/upload?offset=0`, { method: 'PUT', headers: lin, body: zip })).status,
    ).toBe(404);

    await app.app.request(`/api/import/sessions/${session.id}/upload?offset=0`, { method: 'PUT', headers: ada, body: zip });
    const plan = await json(await app.app.request(`/api/import/sessions/${session.id}/plan`, { method: 'POST', headers: ada }));
    expect(plan.pages[0].path).toBe('wiki/eng/home-2.md');
    await app.app.request(`/api/import/sessions/${session.id}/run`, { method: 'POST', headers: ada });
    await waitForState(app, ada, session.id, ['done']);
    const kept = JSON.stringify(await json(await app.app.request('/api/page?path=wiki/eng/home.md', { headers: ada })));
    expect(kept).toContain('Keep me.');

    expect((await app.app.request(`/api/import/sessions/${session.id}`, { method: 'DELETE', headers: ada })).status).toBe(200);
    expect((await app.app.request(`/api/import/sessions/${session.id}`, { headers: ada })).status).toBe(404);
  });

  it('refuses exports over the size limit, read-only tokens and files that are not ZIPs', async () => {
    const app = await boot({ IMPORT_MAX_MB: '1' });
    const writer = pat(app, 'ada@example.com');
    const reader = pat(app, 'viewer@example.com', ['knowledge:read']);
    const create = (headers: Record<string, string>, size: number) =>
      app.app.request('/api/import/sessions', {
        method: 'POST',
        headers: { ...headers, 'content-type': 'application/json' },
        body: JSON.stringify({ workspace: 'eng', filename: 'x.zip', size }),
      });

    const tooBig = await create(writer, 2 * 1024 * 1024);
    expect(tooBig.status).toBe(400);
    expect((await json(tooBig)).message).toMatch(/up to 1 MB/);
    expect((await create(reader, 100)).status).toBe(403);

    const text = Buffer.from('this is not a zip file at all');
    const session = await json(await create(writer, text.length));
    await app.app.request(`/api/import/sessions/${session.id}/upload?offset=0`, { method: 'PUT', headers: writer, body: text });
    const plan = await app.app.request(`/api/import/sessions/${session.id}/plan`, { method: 'POST', headers: writer });
    expect(plan.status).toBe(400);
    expect((await json(plan)).message).toMatch(/not a ZIP/);
  });

  it('imports a snapshot fetched with a token on another computer, keeping the original link and properties', async () => {
    const app = await boot();
    const headers = pat(app, 'lin@example.com');
    const snapshot = new importers.SnapshotBuilder('notion', 'Notion');
    snapshot.addPage({
      id: 'p1',
      title: 'Roadmap',
      markdown: 'See [the plan](' + importers.snapshotPageLink('p2') + ').',
      author: 'Lin Wu',
      createdAt: '2023-01-02T03:04:05.000Z',
      properties: { Status: 'Active', notion_page_id: 'p1' },
      sourceUrl: 'https://www.notion.so/Roadmap-1111',
    });
    snapshot.addPage({ id: 'p2', parentId: 'p1', title: 'Plan', markdown: 'Q1 goals.' });
    const zip = await snapshot.toZip();

    const session = await json(
      await app.app.request('/api/import/sessions', {
        method: 'POST',
        headers: { ...headers, 'content-type': 'application/json' },
        body: JSON.stringify({ workspace: 'eng', filename: 'notion.zip', size: zip.length, source: 'api-snapshot' }),
      }),
    );
    await app.app.request(`/api/import/sessions/${session.id}/upload?offset=0`, {
      method: 'PUT',
      headers: { ...headers, 'content-type': 'application/octet-stream' },
      body: zip,
    });
    const plan = await json(await app.app.request(`/api/import/sessions/${session.id}/plan`, { method: 'POST', headers }));
    expect(plan.session.report).toMatchObject({ source: 'notion', sourceLabel: 'Notion', pages: 2, linksRewritten: 1 });
    expect(plan.pages.map((p: { path: string }) => p.path)).toEqual(['wiki/eng/roadmap.md', 'wiki/eng/roadmap/plan.md']);

    await app.app.request(`/api/import/sessions/${session.id}/run`, { method: 'POST', headers });
    expect((await waitForState(app, headers, session.id, ['done', 'failed'])).state).toBe('done');
    const roadmap = JSON.stringify(await json(await app.app.request('/api/page?path=wiki/eng/roadmap.md', { headers })));
    expect(roadmap).toContain('[[wiki/eng/roadmap/plan.md|the plan]]');
    expect(roadmap).toContain('https://www.notion.so/Roadmap-1111');
    expect(roadmap).toContain('Lin Wu');
    expect(roadmap).toContain('Active');
  });

  it('fetches from Notion with a token the server never stores, then plans and imports', async () => {
    const pageId = '11111111-1111-4111-8111-111111111111';
    const childId = '22222222-2222-4222-8222-222222222222';
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => (release = r));
    const seenTokens = new Set<string>();
    const notion: importers.FetchLike = async (url, init) => {
      const u = new URL(url);
      seenTokens.add(new Headers(init?.headers).get('authorization') ?? '');
      const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
      const title = (text: string) => ({ title: { type: 'title', title: [{ type: 'text', plain_text: text, text: { content: text } }] } });
      if (u.pathname === '/v1/search') {
        await gate;
        return json({
          results: [
            { object: 'page', id: pageId, url: 'https://www.notion.so/Wiki-1111', parent: { type: 'workspace', workspace: true }, properties: title('Wiki') },
            { object: 'page', id: childId, parent: { type: 'page_id', page_id: pageId }, properties: title('FAQ') },
          ],
          has_more: false,
          next_cursor: null,
        });
      }
      if (u.pathname === `/v1/blocks/${pageId}/children`) {
        return json({
          results: [{ id: 'b1', type: 'paragraph', has_children: false, paragraph: { rich_text: [{ type: 'text', plain_text: 'Hello', text: { content: 'Hello' } }] } }],
          has_more: false,
          next_cursor: null,
        });
      }
      if (u.pathname.startsWith('/v1/blocks/')) return json({ results: [], has_more: false, next_cursor: null });
      return new Response('{}', { status: 403 });
    };
    const app = await boot({}, { importFetch: notion });
    const headers = pat(app, 'kim@example.com');
    const post = (body: unknown) =>
      app.app.request('/api/import/fetch', { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(body) });

    const started = await post({ provider: 'notion', workspace: 'eng', token: 'ntn_secret_value' });
    expect(started.status).toBe(202);
    const session = await json(started);
    expect(session).toMatchObject({ state: 'fetching', source: 'api-snapshot', filename: 'Notion workspace' });
    // Planning waits for the fetch.
    expect((await app.app.request(`/api/import/sessions/${session.id}/plan`, { method: 'POST', headers })).status).toBe(400);
    release();
    const uploaded = await waitForState(app, headers, session.id, ['uploaded', 'failed']);
    expect(uploaded.state).toBe('uploaded');
    expect([...seenTokens]).toEqual(['Bearer ntn_secret_value']);
    const stored = await fs.readFile(path.join(app.config.dataDir, 'import-staging', session.id, 'session.json'), 'utf8');
    expect(stored).not.toContain('ntn_secret_value');

    const plan = await json(await app.app.request(`/api/import/sessions/${session.id}/plan`, { method: 'POST', headers }));
    expect(plan.pages.map((p: { path: string }) => p.path)).toEqual(['wiki/eng/wiki.md', 'wiki/eng/wiki/faq.md']);
    await app.app.request(`/api/import/sessions/${session.id}/run`, { method: 'POST', headers });
    expect((await waitForState(app, headers, session.id, ['done', 'failed'])).state).toBe('done');
    expect(JSON.stringify(await json(await app.app.request('/api/page?path=wiki/eng/wiki.md', { headers })))).toContain('Hello');

    // Bad input is refused before anything is fetched.
    // A site other than Confluence Cloud is never called; the fetch ends with the reason.
    const other = await json(
      await post({ provider: 'confluence', workspace: 'eng', token: 't', email: 'a@b.c', site_url: 'https://intranet.example.com', space_key: 'ENG' }),
    );
    const failed = await waitForState(app, headers, other.id, ['failed', 'uploaded']);
    expect(failed).toMatchObject({ state: 'failed', error: expect.stringContaining('Confluence Cloud address') });
    expect([...seenTokens]).toEqual(['Bearer ntn_secret_value']);
    expect((await post({ provider: 'gitlab', workspace: 'eng', token: 't' })).status).toBe(400);
  });
});
