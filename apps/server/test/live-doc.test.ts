import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import * as syncProtocol from 'y-protocols/sync';
import * as awarenessProtocol from 'y-protocols/awareness';
import * as encoding from 'lib0/encoding';
import * as decoding from 'lib0/decoding';
import { createDistralApp, type DistralAppInstance } from '../src/app.js';
import { loadServerConfig } from '../src/config.js';
import { createPat } from '../src/auth/tokens.js';
import { markdownOf, snapshotFromPage, textSplice } from '../src/live/doc-model.js';
import { sseReader } from './helpers/sse.js';

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

async function boot(dataDir?: string): Promise<{ app: DistralAppInstance; dataDir: string }> {
  const dir = dataDir ?? (await fs.mkdtemp(path.join(os.tmpdir(), 'distral-live-doc-')));
  if (!dataDir) cleanups.push(() => fs.rm(dir, { recursive: true, force: true }));
  const app = await createDistralApp(
    loadServerConfig({
      PORT: '0',
      HOST: '127.0.0.1',
      BASE_URL: 'http://127.0.0.1:3998',
      DATA_DIR: dir,
      LOCAL_ADMIN_USERNAME: 'admin',
      LOCAL_ADMIN_PASSWORD: 'owner-password',
      JWT_SECRET: 'live-doc-test-jwt-secret-0123456789',
    }),
    { liveKeepaliveMs: 5_000 },
  );
  let closed = false;
  const realClose = app.close.bind(app);
  app.close = () => {
    if (closed) return;
    closed = true;
    realClose();
  };
  cleanups.push(() => app.close());
  return { app, dataDir: dir };
}

async function ownerHeaders(app: DistralAppInstance) {
  const res = await app.app.request('/api/auth/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: 'owner-password' }),
  });
  return { cookie: res.headers.get('set-cookie')!.split(';')[0]!, 'content-type': 'application/json' };
}

function personHeaders(app: DistralAppInstance, subject: string, role: 'editor' | 'viewer' = 'editor') {
  if (!app.authStore.users.findBySubject(subject)) {
    app.authStore.users.create({ subject, email: subject, role, status: 'active' });
  }
  const { token } = createPat(app.authStore, {
    label: subject,
    subject,
    scopes: ['knowledge:read', 'knowledge:write'],
    workspaces: ['*'],
    actorType: 'human',
  });
  return { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
}

const BODY = 'Issues sessions for the web app.\n\n## Sessions\n\nCookies last seven days.\n';

async function createPage(app: DistralAppInstance, h: Record<string, string>) {
  const res = await app.app.request('/api/page', {
    method: 'POST',
    headers: h,
    body: JSON.stringify({ page_path: 'wiki/eng/auth.md', title: 'Auth', content_markdown: `# Auth\n\n${BODY}` }),
  });
  expect(res.status).toBe(201);
  return (await res.json()) as { page_id: string; revision: string; page_path: string };
}

const b64 = (u: Uint8Array) => Buffer.from(u).toString('base64');

/** A minimal Yjs client speaking the /api/live protocol, as the web app will. */
class LiveClient {
  readonly doc = new Y.Doc();
  readonly awareness = new awarenessProtocol.Awareness(this.doc);
  connId = '';
  epoch = '';
  canEdit = false;
  private outbox: string[] = [];
  private sse!: ReturnType<typeof sseReader>;

  constructor(
    private readonly app: DistralAppInstance,
    private readonly headers: Record<string, string>,
    private readonly pageId: string,
  ) {
    this.doc.on('update', (update: Uint8Array, origin: unknown) => {
      if (origin === 'remote') return;
      const enc = encoding.createEncoder();
      encoding.writeVarUint(enc, 0);
      syncProtocol.writeUpdate(enc, update);
      this.outbox.push(b64(encoding.toUint8Array(enc)));
    });
  }

  get text() {
    return this.doc.getText('body').toString();
  }

  async connect() {
    const res = await this.app.app.request(`/api/live/pages/${this.pageId}/stream?state=editing&doc=1`, { headers: this.headers });
    expect(res.status).toBe(200);
    this.sse = sseReader(res);
    cleanups.push(() => this.sse.close().catch(() => undefined));
    this.connId = (await this.sse.next((f) => f.event === 'hello')).data.conn_id;
    const init = await this.sse.next((f) => f.event === 'doc_init');
    this.epoch = init.data.epoch;
    this.canEdit = init.data.can_edit;
    for (const m of init.data.messages) this.handle(m);
    return this;
  }

  handle(message: string) {
    const decoder = decoding.createDecoder(new Uint8Array(Buffer.from(message, 'base64')));
    const type = decoding.readVarUint(decoder);
    if (type === 0) {
      const enc = encoding.createEncoder();
      encoding.writeVarUint(enc, 0);
      syncProtocol.readSyncMessage(decoder, enc, this.doc, 'remote');
      if (encoding.length(enc) > 1) this.outbox.push(b64(encoding.toUint8Array(enc)));
    } else if (type === 1) {
      awarenessProtocol.applyAwarenessUpdate(this.awareness, decoding.readVarUint8Array(decoder), 'remote');
    }
  }

  setCursor(state: Record<string, unknown>) {
    this.awareness.setLocalState(state);
    const enc = encoding.createEncoder();
    encoding.writeVarUint(enc, 1);
    encoding.writeVarUint8Array(enc, awarenessProtocol.encodeAwarenessUpdate(this.awareness, [this.doc.clientID]));
    this.outbox.push(b64(encoding.toUint8Array(enc)));
  }

  /** Sends what's queued; returns the HTTP status. */
  async flush(): Promise<number> {
    if (this.outbox.length === 0) return 204;
    const messages = this.outbox.splice(0);
    const res = await this.app.app.request(`/api/live/pages/${this.pageId}/doc`, {
      method: 'POST',
      headers: this.headers,
      body: JSON.stringify({ conn_id: this.connId, messages }),
    });
    if (res.ok) for (const m of ((await res.json()) as { messages: string[] }).messages) this.handle(m);
    return res.status;
  }

  /** Applies streamed updates until `check` holds. */
  async until(check: () => boolean, ms = 3000) {
    const deadline = Date.now() + ms;
    while (!check()) {
      if (Date.now() > deadline) throw new Error(`timed out; text is ${JSON.stringify(this.text)}`);
      const frame = await this.sse
        .next((f) => ['sync', 'awareness', 'doc_closed', 'doc_base', 'doc_conflict'].includes(f.event), Math.max(50, deadline - Date.now()))
        .catch(() => null);
      if (frame?.event === 'sync' || frame?.event === 'awareness') this.handle(frame.data);
      if (frame?.event === 'doc_closed') this.closedReason = frame.data.reason;
      if (frame?.event === 'doc_base') this.baseRevision = frame.data.revision;
      if (frame?.event === 'doc_conflict') this.conflictRevision = frame.data.revision;
    }
  }

  closedReason: string | null = null;
  baseRevision: string | null = null;
  conflictRevision: string | null = null;

  post(route: 'save' | 'discard', body: Record<string, unknown> = {}) {
    return this.app.app.request(`/api/live/pages/${this.pageId}/${route}`, {
      method: 'POST',
      headers: this.headers,
      body: JSON.stringify({ conn_id: this.connId, ...body }),
    });
  }

  close() {
    return this.sse.close();
  }
}

describe('live documents', () => {
  it('starts every editor from the page in Git, title split off as the editor does', async () => {
    const { app } = await boot();
    const owner = await ownerHeaders(app);
    const page = await createPage(app, owner);
    const a = await new LiveClient(app, owner, page.page_id).connect();
    expect(a.canEdit).toBe(true);
    expect(a.text).toBe(BODY);
    expect(a.doc.getMap('meta').get('title')).toBe('Auth');
    expect(a.doc.getMap('meta').get('has_title_heading')).toBe(true);
  });

  it('merges two people typing at once', async () => {
    const { app } = await boot();
    const owner = await ownerHeaders(app);
    const ada = personHeaders(app, 'ada@example.com');
    const page = await createPage(app, owner);
    const a = await new LiveClient(app, owner, page.page_id).connect();
    const b = await new LiveClient(app, ada, page.page_id).connect();
    await a.flush();
    await b.flush();

    const text = a.doc.getText('body');
    text.insert(0, 'Owner was here. ');
    b.doc.getText('body').insert(b.text.length, '\nAda added a line.\n');
    expect(await a.flush()).toBe(200);
    expect(await b.flush()).toBe(200);
    await a.until(() => a.text.includes('Ada added a line.'));
    await b.until(() => b.text.includes('Owner was here.'));
    expect(a.text).toBe(b.text);
    expect(app.liveDocs.get(page.page_id)!.snapshot().body).toBe(a.text);
  });

  it('shares cursors and drops them when someone leaves', async () => {
    const { app } = await boot();
    const owner = await ownerHeaders(app);
    const ada = personHeaders(app, 'ada@example.com');
    const page = await createPage(app, owner);
    const a = await new LiveClient(app, owner, page.page_id).connect();
    const b = await new LiveClient(app, ada, page.page_id).connect();
    b.setCursor({ user: { name: 'Ada' }, cursor: { anchor: 3, head: 3 } });
    await b.flush();
    await a.until(() => [...a.awareness.getStates().values()].some((s: any) => s.user?.name === 'Ada'));
    await b.close();
    await a.until(() => ![...a.awareness.getStates().values()].some((s: any) => s.user?.name === 'Ada'));
  });

  it('brings commits made while nobody was editing into an unsaved draft', async () => {
    const first = await boot();
    const owner = await ownerHeaders(first.app);
    const page = await createPage(first.app, owner);
    const a = await new LiveClient(first.app, owner, page.page_id).connect();
    a.doc.getText('body').insert(a.text.length, '\n## Notes\n\nUnsaved live line.\n');
    expect(await a.flush()).toBe(200);
    await a.close();
    first.app.close();

    // Another writer commits while the draft is only on disk and its room isn't loaded.
    const { app } = await boot(first.dataDir);
    const again = await ownerHeaders(app);
    const update = await app.app.request('/api/page', {
      method: 'PUT',
      headers: again,
      body: JSON.stringify({
        page_path: page.page_path,
        expected_revision: page.revision,
        content_markdown: `# Auth\n\n${BODY.replace('seven', 'thirty')}`,
      }),
    });
    expect(update.status).toBe(200);

    const b = await new LiveClient(app, again, page.page_id).connect();
    expect(b.text).toContain('Cookies last thirty days.');
    expect(b.text).toContain('Unsaved live line.');
    expect((await b.post('save')).status).toBe(200);
  });

  it('lets viewers follow along but not edit', async () => {
    const { app } = await boot();
    const owner = await ownerHeaders(app);
    const page = await createPage(app, owner);
    const viewer = personHeaders(app, 'vi@example.com', 'viewer');
    const v = await new LiveClient(app, viewer, page.page_id).connect();
    expect(v.canEdit).toBe(false);
    v.doc.getText('body').insert(0, 'Sneaky ');
    expect(await v.flush()).toBe(403);
    expect(app.liveDocs.get(page.page_id)!.snapshot().body).toBe(BODY);
  });

  it('follows Git when an agent saves and nobody has unsaved live edits', async () => {
    const { app } = await boot();
    const owner = await ownerHeaders(app);
    const page = await createPage(app, owner);
    const a = await new LiveClient(app, owner, page.page_id).connect();
    await a.flush();
    await app.knowledge.updatePage(
      { subject: 'agent', clientId: 'pat', scopes: ['knowledge:read', 'knowledge:write'], workspaces: ['*'], authType: 'pat', actorType: 'agent' },
      {
        page_path: page.page_path,
        expected_revision: page.revision,
        content_markdown: `# Auth\n\n${BODY.replace('seven', 'fourteen')}`,
        actor: 'Claude',
        client: 'claude-code',
        authorization_basis: { mode: 'user_directed', user_intent_summary: 'test' },
      },
    );
    await a.until(() => a.text.includes('fourteen days'));
    expect(a.text).toBe(BODY.replace('seven', 'fourteen'));
  });

  it('moves the base when someone saves exactly what is live, so nobody sees a conflict', async () => {
    const { app } = await boot();
    const owner = await ownerHeaders(app);
    const page = await createPage(app, owner);
    const a = await new LiveClient(app, owner, page.page_id).connect();
    await a.flush();
    a.doc.getText('body').insert(0, 'Live first. ');
    await a.flush();
    const saved = await app.app.request('/api/page', {
      method: 'PUT',
      headers: owner,
      body: JSON.stringify({ page_path: page.page_path, expected_revision: page.revision, content_markdown: `# Auth\n\n${a.text}` }),
    });
    expect(saved.status).toBe(200);
    const { revision } = (await saved.json()) as { revision: string };
    await a.until(() => a.baseRevision === revision);
    expect(app.liveDocs.get(page.page_id)!.isDirty()).toBe(false);
    expect(a.text).toBe(`Live first. ${BODY}`);
  });

  it('keeps unsaved live edits across a restart', async () => {
    const { app, dataDir } = await boot();
    const owner = await ownerHeaders(app);
    const page = await createPage(app, owner);
    const a = await new LiveClient(app, owner, page.page_id).connect();
    await a.flush();
    a.doc.getText('body').insert(0, 'Not in Git yet. ');
    await a.flush();
    const epoch = a.epoch;
    await a.close();
    app.close();

    const { app: again } = await boot(dataDir);
    const owner2 = await ownerHeaders(again);
    const b = await new LiveClient(again, owner2, page.page_id).connect();
    expect(b.text).toBe(`Not in Git yet. ${BODY}`);
    expect(b.epoch).toBe(epoch);
  });

  it('closes the live document when the page is deleted', async () => {
    const { app } = await boot();
    const owner = await ownerHeaders(app);
    const page = await createPage(app, owner);
    const a = await new LiveClient(app, owner, page.page_id).connect();
    const del = await app.app.request('/api/page/delete', {
      method: 'POST',
      headers: owner,
      body: JSON.stringify({ page_path: page.page_path, expected_revision: page.revision }),
    });
    expect(del.status).toBe(200);
    await a.until(() => a.closedReason === 'deleted');
    expect(app.liveDocs.get(page.page_id)).toBeUndefined();
  });

  it("refuses garbage and other people's connections", async () => {
    const { app } = await boot();
    const owner = await ownerHeaders(app);
    const ada = personHeaders(app, 'ada@example.com');
    const page = await createPage(app, owner);
    const a = await new LiveClient(app, owner, page.page_id).connect();
    const post = (h: Record<string, string>, body: unknown) =>
      app.app.request(`/api/live/pages/${page.page_id}/doc`, { method: 'POST', headers: h, body: JSON.stringify(body) });
    expect((await post(owner, { conn_id: a.connId, messages: [b64(new Uint8Array([9, 9]))] })).status).toBe(400);
    expect((await post(owner, { conn_id: a.connId, messages: [] })).status).toBe(400);
    expect((await post(ada, { conn_id: a.connId, messages: [b64(new Uint8Array([0, 0, 0]))] })).status).toBe(404);
  });
});

describe('doc model', () => {
  it('splices only the changed middle, never splitting an emoji', () => {
    expect(textSplice('abc', 'abc')).toBeNull();
    expect(textSplice('hello world', 'hello brave world')).toEqual({ index: 6, remove: 0, insert: 'brave ' });
    expect(textSplice('a😀b', 'a😃b')).toEqual({ index: 1, remove: 2, insert: '😃' });
    const s = textSplice('x😀', 'x😀y');
    expect(s).toEqual({ index: 3, remove: 0, insert: 'y' });
  });

  it('round-trips a page through the live shape', () => {
    const page = { content_markdown: '# Auth\n\nBody\n', frontmatter: { title: 'Auth', page_type: 'note', status: 'active', tags: ['a'] } };
    const snap = snapshotFromPage(page);
    expect(snap.body).toBe('Body\n');
    expect(markdownOf(snap)).toBe('# Auth\n\nBody\n');
    const noHeading = snapshotFromPage({ ...page, content_markdown: 'Just text\n' });
    expect(markdownOf(noHeading)).toBe('Just text\n');
  });
});

describe('saving live edits and merging other commits', () => {
  const agent = {
    subject: 'agent',
    clientId: 'pat',
    scopes: ['knowledge:read', 'knowledge:write'] as Array<'knowledge:read' | 'knowledge:write'>,
    workspaces: ['*'],
    authType: 'pat' as const,
    actorType: 'agent' as const,
  };
  const SECTIONED = 'Intro line.\n\n## Sessions\n\nCookies last seven days.\n\n## Tokens\n\nTokens are scoped.\n';

  async function sectionedPage(app: DistralAppInstance, h: Record<string, string>) {
    const res = await app.app.request('/api/page', {
      method: 'POST',
      headers: h,
      body: JSON.stringify({ page_path: 'wiki/eng/auth.md', title: 'Auth', content_markdown: `# Auth\n\n${SECTIONED}` }),
    });
    return (await res.json()) as { page_id: string; revision: string; page_path: string };
  }

  it('saves one moment of the shared text, crediting co-editors, and keeps typing after it live', async () => {
    const { app } = await boot();
    const owner = await ownerHeaders(app);
    app.authStore.users.create({ subject: 'ada@example.com', email: 'ada@example.com', role: 'editor', status: 'active', display_name: 'Ada Lovelace' });
    const ada = personHeaders(app, 'ada@example.com');
    const page = await sectionedPage(app, owner);
    const a = await new LiveClient(app, owner, page.page_id).connect();
    const b = await new LiveClient(app, ada, page.page_id).connect();
    await a.flush();
    await b.flush();
    b.doc.getText('body').insert(0, 'Ada: ');
    await b.flush();
    await a.until(() => a.text.startsWith('Ada: '));

    const res = await a.post('save');
    expect(res.status).toBe(200);
    const saved = (await res.json()) as { revision: string; change_summary: string };
    expect(saved.change_summary).toBe('Edited live with Ada Lovelace');
    const read = (await (await app.app.request(`/api/page?path=wiki/eng/auth.md`, { headers: owner })).json()) as { content_markdown: string };
    expect(read.content_markdown).toBe(`# Auth\n\nAda: ${SECTIONED}`);
    await b.until(() => b.baseRevision === saved.revision);
    expect(app.liveDocs.get(page.page_id)!.isDirty()).toBe(false);

    // A second save after more typing uses the new base: no conflict.
    a.doc.getText('body').insert(a.text.length, 'More.\n');
    await a.flush();
    expect((await a.post('save', { change_summary: 'Second pass' })).status).toBe(200);
  });

  it('merges an agent commit into unsaved live edits when they touch different sections', async () => {
    const { app } = await boot();
    const owner = await ownerHeaders(app);
    const page = await sectionedPage(app, owner);
    const a = await new LiveClient(app, owner, page.page_id).connect();
    await a.flush();
    const text = a.doc.getText('body');
    text.insert(text.toString().indexOf('Cookies'), 'Live: ');
    await a.flush();

    await app.knowledge.updatePage(agent as any, {
      page_path: page.page_path,
      expected_revision: page.revision,
      content_markdown: `# Auth\n\n${SECTIONED.replace('Tokens are scoped.', 'Tokens are scoped to workspaces.')}`,
      actor: 'Claude',
      client: 'claude-code',
      authorization_basis: { mode: 'user_directed', user_intent_summary: 'test' },
    });
    await a.until(() => a.text.includes('scoped to workspaces'));
    expect(a.text).toContain('Live: Cookies last seven days.');
    // The live text now stands on the agent's commit, so saving it doesn't clash.
    expect((await a.post('save')).status).toBe(200);
    const read = (await (await app.app.request(`/api/page?path=wiki/eng/auth.md`, { headers: owner })).json()) as { content_markdown: string };
    expect(read.content_markdown).toContain('Live: Cookies');
    expect(read.content_markdown).toContain('scoped to workspaces');
  });

  it('leaves the live text alone and says so when an agent changed the same lines', async () => {
    const { app } = await boot();
    const owner = await ownerHeaders(app);
    const page = await sectionedPage(app, owner);
    const a = await new LiveClient(app, owner, page.page_id).connect();
    await a.flush();
    const text = a.doc.getText('body');
    const at = text.toString().indexOf('seven');
    text.delete(at, 'seven'.length);
    text.insert(at, 'ten');
    await a.flush();

    const committed = await app.knowledge.updatePage(agent as any, {
      page_path: page.page_path,
      expected_revision: page.revision,
      content_markdown: `# Auth\n\n${SECTIONED.replace('seven', 'fourteen')}`,
      actor: 'Claude',
      client: 'claude-code',
      authorization_basis: { mode: 'user_directed', user_intent_summary: 'test' },
    });
    await a.until(() => a.conflictRevision === committed.revision);
    expect(a.text).toContain('Cookies last ten days.');
    // Saving now would overwrite the agent: the server refuses with a conflict.
    expect((await a.post('save')).status).toBe(409);
  });

  it('keeps a shared draft after everyone leaves, shows it to readers, and discards it for everyone', async () => {
    const { app } = await boot();
    const owner = await ownerHeaders(app);
    const ada = personHeaders(app, 'ada@example.com');
    const page = await sectionedPage(app, owner);
    const a = await new LiveClient(app, owner, page.page_id).connect();
    await a.flush();
    a.doc.getText('body').insert(0, 'Draft. ');
    await a.flush();
    await a.close();
    await until(() => app.presence.connectionCount === 0);
    await app.liveDocs.get(page.page_id)!.flush();

    // A reader sees the draft waiting, and who wrote it; Git still has the saved page.
    const res = await app.app.request(`/api/live/pages/${page.page_id}/stream`, { headers: ada });
    const reader = sseReader(res);
    cleanups.push(() => reader.close().catch(() => undefined));
    const hello = await reader.next((f) => f.event === 'hello');
    expect(hello.data.draft.editors).toEqual(['admin']);
    const git = (await (await app.app.request('/api/page?path=wiki/eng/auth.md', { headers: owner })).json()) as { content_markdown: string };
    expect(git.content_markdown).not.toContain('Draft.');

    // Editors coming back pick it up; anyone may discard it, for everyone.
    const b = await new LiveClient(app, ada, page.page_id).connect();
    const c = await new LiveClient(app, owner, page.page_id).connect();
    expect(b.text.startsWith('Draft. ')).toBe(true);
    expect((await b.post('discard')).status).toBe(204);
    await c.until(() => c.text === SECTIONED);
    expect(await app.liveDocs.draftInfo(page.page_id)).toBeNull();
  });

  it("won't save for a viewer", async () => {
    const { app } = await boot();
    const owner = await ownerHeaders(app);
    const page = await sectionedPage(app, owner);
    const viewer = personHeaders(app, 'vi@example.com', 'viewer');
    const v = await new LiveClient(app, viewer, page.page_id).connect();
    expect((await v.post('save')).status).toBe(403);
    expect((await v.post('discard')).status).toBe(403);
  });

  it('serializes concurrent persists and flushes without temp-file collisions or stale drafts', async () => {
    const { app, dataDir } = await boot();
    const owner = await ownerHeaders(app);
    const page = await sectionedPage(app, owner);
    const a = await new LiveClient(app, owner, page.page_id).connect();
    await a.flush();
    a.doc.getText('body').insert(0, 'Concurrent draft. ');
    await a.flush();

    const room = app.liveDocs.get(page.page_id)!;
    await Promise.all(Array.from({ length: 12 }, () => room.flush()));

    const entries = (await fs.readdir(dataDir, { recursive: true })) as string[];
    expect(entries.filter((name) => name.endsWith('.tmp'))).toEqual([]);
    expect((await app.liveDocs.draftInfo(page.page_id))?.editors).toEqual(['admin']);

    // Verify persisted draft survives a fresh server reload
    await a.close();
    app.close();
    const { app: reloaded } = await boot(dataDir);
    const reloadedOwner = await ownerHeaders(reloaded);
    const b = await new LiveClient(reloaded, reloadedOwner, page.page_id).connect();
    expect(b.text.startsWith('Concurrent draft. ')).toBe(true);

    // Concurrent dirty flush followed by resetTo + flush must not leave a stale draft on disk
    const reloadedRoom = reloaded.liveDocs.get(page.page_id)!;
    const dirtyFlush = reloadedRoom.flush();
    const current = await reloaded.knowledge.readPage(agent as any, { page_id: page.page_id });
    reloadedRoom.resetTo(current.revision, snapshotFromPage(current));
    await Promise.all([dirtyFlush, reloadedRoom.flush()]);
    expect(await reloaded.liveDocs.draftInfo(page.page_id)).toBeNull();
    const afterEntries = (await fs.readdir(dataDir, { recursive: true })) as string[];
    expect(afterEntries.filter((name) => name.endsWith('.ydoc') || name.endsWith('.base.json'))).toEqual([]);
  });

  it('rejects concurrent /save with 409 without clearing the in-flight saving guard', async () => {
    const { app } = await boot();
    const owner = await ownerHeaders(app);
    const ada = personHeaders(app, 'ada@example.com');
    const page = await sectionedPage(app, owner);
    const a = await new LiveClient(app, owner, page.page_id).connect();
    const b = await new LiveClient(app, ada, page.page_id).connect();
    await a.flush();
    a.doc.getText('body').insert(0, 'Co-edit. ');
    await a.flush();

    const room = app.liveDocs.get(page.page_id)!;
    const origUpdate = app.knowledge.updatePage.bind(app.knowledge);
    let markEntered!: () => void;
    let release!: () => void;
    const entered = new Promise<void>((resolve) => {
      markEntered = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let calls = 0;
    app.knowledge.updatePage = async (...args) => {
      calls += 1;
      if (calls === 1) {
        markEntered();
        await gate;
      }
      return origUpdate(...args);
    };

    try {
      const firstSave = a.post('save');
      await entered;
      const inFlightGuard = room.saving;
      expect(inFlightGuard).not.toBeNull();

      const secondSave = await b.post('save');
      expect(secondSave.status).toBe(409);
      const secondBody = (await secondSave.json()) as { code: string };
      expect(secondBody.code).toBe('CONFLICT');
      expect(room.saving).toBe(inFlightGuard);

      release();
      const firstRes = await firstSave;
      expect(firstRes.status).toBe(200);
      const savedBody = (await firstRes.json()) as { revision: string };
      expect(room.saving).toBeNull();
      expect(room.base.revision).toBe(savedBody.revision);
      expect(calls).toBe(1);
    } finally {
      release();
      app.knowledge.updatePage = origUpdate;
    }
  });
});

const until = async (check: () => boolean, ms = 2000) => {
  const deadline = Date.now() + ms;
  while (!check()) {
    if (Date.now() > deadline) throw new Error('condition not met');
    await new Promise((r) => setTimeout(r, 20));
  }
};
