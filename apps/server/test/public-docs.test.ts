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

const PNG = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
  'hex',
);
const ORIGIN = 'http://127.0.0.1:3996';
const SPEC = `openapi: 3.0.3
info: { title: Orders, version: 2.1.0 }
servers: [{ url: https://api.example.com/v2/ }]
paths:
  /orders:
    post:
      operationId: createOrder
      summary: Create an order
      requestBody:
        content:
          application/json:
            schema:
              type: object
              required: [note]
              properties:
                note: { type: string, example: "it's urgent" }
                rush: { type: boolean }
      responses: { '201': { description: Created } }
  /internal/refund-everyone:
    post:
      operationId: refundEveryone
      summary: Secret operation
      responses: { '200': { description: Done } }
`;

type Headers = Record<string, string>;

async function boot(env: Headers = { DISTRAL_PUBLIC_DOCS: 'true' }): Promise<DistralAppInstance> {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'distral-public-'));
  cleanups.push(() => fs.rm(dataDir, { recursive: true, force: true }));
  const app = await createDistralApp(
    loadServerConfig({
      PORT: '0',
      HOST: '127.0.0.1',
      BASE_URL: ORIGIN,
      DATA_DIR: dataDir,
      LOCAL_ADMIN_USERNAME: 'admin',
      LOCAL_ADMIN_PASSWORD: 'owner-password',
      JWT_SECRET: 'public-docs-test-jwt-secret-012345',
      ...env,
    }),
  );
  cleanups.push(() => app.close());
  return app;
}

async function owner(app: DistralAppInstance): Promise<{ cookie: string; 'content-type': string }> {
  const res = await app.app.request(`${app.config.basePath}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: 'owner-password' }),
  });
  return { cookie: res.headers.get('set-cookie')!.split(';')[0]!, 'content-type': 'application/json' };
}

function writer(app: DistralAppInstance, actorType: 'human' | 'agent'): Headers {
  const subject = `${actorType}@example.com`;
  app.authStore.users.create({ subject, email: subject, role: 'editor', status: 'active' });
  const { token } = createPat(app.authStore, {
    label: subject,
    subject,
    scopes: ['knowledge:read', 'knowledge:write'],
    workspaces: ['*'],
    actorType,
  });
  return { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
}

const send = (app: DistralAppInstance, method: string, url: string, headers: Headers, body: unknown) =>
  app.app.request(`${app.config.basePath}${url}`, { method, headers, body: JSON.stringify(body) });
const open = (app: DistralAppInstance, url: string, headers: Headers = {}) =>
  app.app.request(`${app.config.basePath}${url}`, { headers });

async function create(app: DistralAppInstance, h: Headers, page_path: string, fields: Record<string, unknown> = {}) {
  const title = page_path.split('/').pop()!.replace('.md', '');
  const res = await send(app, 'POST', '/api/page', h, { page_path, title, content_markdown: `# ${title}\n\nText.`, ...fields });
  return { status: res.status, body: (await res.json()) as { page_path: string; revision: string; code?: string } };
}

async function upload(app: DistralAppInstance, cookie: string, name: string): Promise<string> {
  const fd = new FormData();
  fd.append('workspace', 'eng');
  fd.append('file', new File([Buffer.concat([PNG, Buffer.from(name)])], name, { type: 'image/png' }));
  const res = await app.app.request(`${app.config.basePath}/api/assets`, { method: 'POST', headers: { cookie }, body: fd });
  return ((await res.json()) as { url: string }).url;
}

async function addSpec(app: DistralAppInstance, relPath = 'docs/specs/orders.yaml') {
  const file = path.join(app.config.repoDir, relPath);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, SPEC);
}

describe('public docs', () => {
  it('are off until the server turns them on', async () => {
    const app = await boot({});
    const h = await owner(app);
    expect((await create(app, h, 'docs/eng/start.md', { visibility: 'public' })).status).toBe(201);
    for (const url of ['/llms.txt', '/llms-full.txt', '/public/raw/docs/eng/start.md', '/public/api/navigation', '/public/api/page?path=docs/eng/start.md']) {
      const res = await open(app, url);
      expect(await res.text(), url).not.toContain('Text.');
      expect(res.headers.get('x-robots-tag'), url).toBe('noindex, nofollow');
      expect(res.headers.get('content-type') ?? '', url).not.toContain('markdown');
    }
    expect((await send(app, 'POST', '/public/mcp', { 'content-type': 'application/json' }, {})).status).toBe(404);
    expect(((await (await open(app, '/api/auth/me', h)).json()) as { public_docs: boolean }).public_docs).toBe(false);
  });

  it('lets only an admin publish a page or change what a public page says', async () => {
    const app = await boot();
    const h = await owner(app);
    for (const who of ['human', 'agent'] as const) {
      const w = writer(app, who);
      const mine = `wiki/eng/${who}.md`;
      const denied = await create(app, w, mine, { visibility: 'public' });
      expect(denied.status).toBe(403);
      expect(denied.body.code).toBe('PUBLISH_NEEDS_ADMIN');

      const made = await create(app, w, mine);
      expect(made.status).toBe(201);
      const edit = { page_path: mine, content_markdown: '# Mine\n\nChanged.', expected_revision: made.body.revision };
      expect((await send(app, 'PUT', '/api/page', w, { ...edit, visibility: 'public' })).status).toBe(403);

      const pub = await create(app, h, `docs/eng/for-${who}.md`, { visibility: 'public' });
      const change = { page_path: pub.body.page_path, expected_revision: pub.body.revision };
      expect((await send(app, 'PUT', '/api/page', w, { ...change, content_markdown: 'Defaced.' })).status).toBe(403);
      expect(await (await open(app, `/public/raw/${pub.body.page_path}`)).text()).toContain('Text.');
      // Anyone who may edit the page may take it offline.
      expect((await send(app, 'PUT', '/api/page', w, { ...change, content_markdown: 'Draft.', visibility: 'private' })).status).toBe(200);
      expect((await open(app, `/public/raw/${pub.body.page_path}`)).status).toBe(404);
    }
  });

  it('publishes a proposed page when an admin approves it, and not before', async () => {
    const app = await boot();
    const h = await owner(app);
    const agent = writer(app, 'agent');
    const person = writer(app, 'human');
    const proposed = await send(app, 'POST', '/api/proposals', agent, {
      operation: 'create',
      page_path: 'docs/eng/proposed.md',
      title: 'Proposed',
      content_markdown: '# Proposed\n\nNew text.',
      visibility: 'public',
    });
    expect(proposed.status).toBe(201);
    const { id } = (await proposed.json()) as { id: string };
    expect((await send(app, 'POST', `/api/proposals/${id}/resolve`, person, { action: 'approve' })).status).toBe(403);
    expect((await open(app, '/public/raw/docs/eng/proposed.md')).status).toBe(404);
    expect((await send(app, 'POST', `/api/proposals/${id}/resolve`, h, { action: 'approve' })).status).toBe(200);
    expect(await (await open(app, '/public/raw/docs/eng/proposed.md')).text()).toContain('New text.');
  });

  it('needs an admin to bring a public page back from the trash', async () => {
    const app = await boot();
    const h = await owner(app);
    const w = writer(app, 'human');
    const page = await create(app, h, 'docs/eng/gone.md', { visibility: 'public' });
    const gone = await send(app, 'POST', '/api/page/delete', h, { page_path: page.body.page_path, expected_revision: page.body.revision });
    const { trash_path } = (await gone.json()) as { trash_path: string };
    expect((await open(app, '/public/raw/docs/eng/gone.md')).status).toBe(404);
    expect((await send(app, 'POST', '/api/trash/restore', w, { trash_path })).status).toBe(403);
    expect((await send(app, 'POST', '/api/trash/restore', h, { trash_path })).status).toBe(200);
    expect((await open(app, '/public/raw/docs/eng/gone.md')).status).toBe(200);
  });

  it('never shows a private, draft or unreferenced thing anywhere', async () => {
    const app = await boot();
    const h = await owner(app);
    const shown = await upload(app, h.cookie, 'shown.png');
    const hidden = await upload(app, h.cookie, 'hidden.png');
    await addSpec(app);
    await create(app, h, 'docs/eng/guide.md', {
      title: 'Guide',
      visibility: 'public',
      content_markdown: `# Guide\n\nPublicword.\n\n![Diagram](${shown})\n\n![Theirs](https://other.example/api/assets/eng/x.png)\n\n\`\`\`openapi\nspec_source: docs/specs/orders.yaml\noperation_id: createOrder\n\`\`\`\n`,
    });
    await create(app, h, 'wiki/eng/plan.md', { title: 'Secret plan', content_markdown: `# Secret plan\n\nPublicword hush.\n\n![No](${hidden})` });
    await create(app, h, 'docs/eng/draft.md', { title: 'Secret draft', status: 'draft', visibility: 'public', content_markdown: 'Publicword hush.' });

    for (const url of ['/llms.txt', '/llms-full.txt', '/public/eng/llms.txt', '/public/eng/llms-full.txt', '/public/api/navigation', '/public/api/search?q=Publicword']) {
      const res = await open(app, url);
      const text = await res.text();
      expect(res.status, url).toBe(200);
      expect(text, url).toContain('Guide');
      expect(text, url).not.toMatch(/secret|hush/i);
    }
    for (const page of ['wiki/eng/plan.md', 'docs/eng/draft.md', 'docs/eng/none.md', '..%2Fauth.db', '%E0%A4%A']) {
      for (const url of [`/public/raw/${page}`, `/public/api/page?path=${page}`]) {
        expect((await open(app, url)).status, url).toBe(404);
      }
    }
    expect((await open(app, '/public/wiki/eng/plan')).status).toBe(404);

    const read = (await (await open(app, '/public/api/page?path=docs/eng/guide.md')).json()) as { content_markdown: string };
    expect(read.content_markdown).toContain(`![Diagram](/public${shown})`);
    expect(read.content_markdown).toContain('https://other.example/api/assets/eng/x.png');
    expect(await (await open(app, '/public/raw/docs/eng/guide.md')).text()).toContain(`](${ORIGIN}/public${shown})`);
    expect((await open(app, `/public${shown}`)).headers.get('content-type')).toBe('image/png');
    expect((await open(app, `/public${hidden}`)).status).toBe(404);

    const op = '/public/api/openapi/operation?spec_source=docs/specs/orders.yaml&operation_id=';
    const order = (await (await open(app, `${op}createOrder`)).json()) as { summary: string; snippets: Record<string, string> };
    expect(order.summary).toBe('Create an order');
    expect(order.snippets.curl).toContain(`-d '{"note":"it'\\''s urgent","rush":true}'`);
    expect(order.snippets.curl).toContain("'https://api.example.com/v2/orders'");
    expect(order.snippets.python).toContain('"rush": True');
    expect((await open(app, `${op}refundEveryone`)).status).toBe(404);
    expect((await open(app, `${op}createOrder&method=POST&path=/internal/refund-everyone`)).json()).resolves.toMatchObject({ operation_id: 'createOrder' });
    expect((await open(app, '/public/api/openapi/operation?spec_source=docs/specs/orders.yaml&method=POST&path=/internal/refund-everyone')).status).toBe(404);
  });

  it('follows a page taken offline straight away, images included', async () => {
    const app = await boot();
    const h = await owner(app);
    const image = await upload(app, h.cookie, 'once.png');
    const page = await create(app, h, 'docs/eng/once.md', { visibility: 'public', content_markdown: `![Once](${image})` });
    expect((await open(app, `/public${image}`)).status).toBe(200);
    const res = await send(app, 'PUT', '/api/page', h, {
      page_path: 'docs/eng/once.md',
      content_markdown: `![Once](${image})`,
      expected_revision: page.body.revision,
      visibility: 'private',
    });
    expect(res.status).toBe(200);
    expect((await open(app, `/public${image}`)).status).toBe(404);
    expect(await (await open(app, '/llms.txt')).text()).not.toContain('once');
  });

  it('sends a document on a public page as a download, and only while a public page links to it', async () => {
    const app = await boot();
    const h = await owner(app);
    const fd = new FormData();
    fd.append('workspace', 'eng');
    fd.append('file', new File(['%PDF-1.7\n'], 'Price list.pdf'));
    const made = await app.app.request('/api/assets', { method: 'POST', headers: { cookie: h.cookie }, body: fd });
    const { url } = (await made.json()) as { url: string };
    await create(app, h, 'docs/eng/hidden.md', { content_markdown: `[List](${url})` });
    expect((await open(app, `/public${url}`)).status).toBe(404);

    await create(app, h, 'docs/eng/list.md', { visibility: 'public', content_markdown: `[List](${url})` });
    const page = (await (await open(app, '/public/api/page?path=docs/eng/list.md')).json()) as { content_markdown: string };
    expect(page.content_markdown).toContain(`(/public${url})`);
    const got = await open(app, `/public${url}`);
    expect(got.status).toBe(200);
    expect(got.headers.get('content-type')).toBe('application/pdf');
    expect(got.headers.get('content-disposition')).toMatch(/^attachment; /);
    expect(got.headers.get('content-security-policy')).toContain('sandbox');
  });

  it('gives working addresses on a server under a path', async () => {
    const app = await boot({ DISTRAL_PUBLIC_DOCS: 'true', BASE_URL: 'https://cloud.example.com/w/acme' });
    const h = await owner(app);
    const image = await upload(app, h.cookie, 'a.png');
    await create(app, h, 'docs/eng/start.md', { title: 'Start', visibility: 'public', content_markdown: `![A](${image.replace('/w/acme', '')})` });
    expect(await (await open(app, '/llms.txt')).text()).toContain('- [Start](https://cloud.example.com/w/acme/public/raw/docs/eng/start.md)');
    expect(await (await open(app, '/public/raw/docs/eng/start.md')).text()).toContain('](https://cloud.example.com/w/acme/public/api/assets/eng/');
  });

  it('keeps an OpenAPI file to the people who can read its space', async () => {
    const app = await boot();
    await addSpec(app, 'docs/finance/specs/orders.yaml');
    const subject = 'eng@example.com';
    app.authStore.users.create({ subject, email: subject, role: 'editor', status: 'active' });
    const { token } = createPat(app.authStore, { label: 'eng', subject, scopes: ['knowledge:read'], workspaces: ['eng'], actorType: 'human' });
    const url = '/api/openapi/operation?spec_source=docs/finance/specs/orders.yaml&operation_id=createOrder&workspace=eng';
    expect((await open(app, url, { authorization: `Bearer ${token}` })).status).toBe(403);
    expect((await open(app, url, await owner(app))).status).toBe(200);
  });

  it('treats pages under docs/ like any other page', async () => {
    const app = await boot();
    const h = await owner(app);
    await create(app, h, 'docs/eng/api.md', { title: 'API' });
    await create(app, h, 'wiki/docs/old.md', { title: 'Old' });
    const linked = await create(app, h, 'wiki/eng/notes.md', { content_markdown: 'See [[docs/eng/api]].' });
    const read = async (p: string) => (await (await open(app, `/api/page?path=${p}`, h)).json()) as { page_path: string; revision: string; backlinks: unknown[] };
    const api = await read('docs/eng/api.md');
    expect(api.backlinks).toHaveLength(1);
    // `docs/old` was short for the Docs space of the wiki before docs/ existed.
    expect((await read('docs/old')).page_path).toBe('wiki/docs/old.md');

    const moved = await send(app, 'POST', '/api/page/move', h, { page_path: 'docs/eng/api.md', expected_revision: api.revision, new_path: 'docs/eng/reference.md' });
    expect(moved.status).toBe(200);
    const notes = (await (await open(app, `/api/page?path=${linked.body.page_path}`, h)).json()) as { content_markdown: string };
    expect(notes.content_markdown).toContain('docs/eng/reference');
    const tree = (await (await open(app, '/api/tree', h)).json()) as { pages: unknown; docs: unknown };
    expect(JSON.stringify(tree.docs)).toContain('docs/eng/reference.md');
    expect(JSON.stringify(tree.pages)).not.toContain('docs/eng/reference.md');
    expect(await (await open(app, '/api/tree?zone=docs', h)).json()).toMatchObject({ pages: tree.docs });
  });
});
