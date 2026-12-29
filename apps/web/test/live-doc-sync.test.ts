import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createDistralApp, type DistralAppInstance } from '../../server/src/app.js';
import { loadServerConfig } from '../../server/src/config.js';
import { createPat } from '../../server/src/auth/tokens.js';
import { LivePageConnection, type LiveTransport } from '../src/live/connection';
import { LiveDocSync, mergeText, textSplice } from '../src/live/live-doc';

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

async function boot(existingDir?: string): Promise<DistralAppInstance> {
  const dataDir = existingDir ?? (await fs.mkdtemp(path.join(os.tmpdir(), 'distral-live-web-')));
  if (!existingDir) cleanups.push(() => fs.rm(dataDir, { recursive: true, force: true }));
  const app = await createDistralApp(
    loadServerConfig({
      PORT: '0',
      HOST: '127.0.0.1',
      BASE_URL: 'http://127.0.0.1:3999',
      DATA_DIR: dataDir,
      LOCAL_ADMIN_USERNAME: 'admin',
      LOCAL_ADMIN_PASSWORD: 'owner-password',
      JWT_SECRET: 'live-web-test-jwt-secret-0123456789',
    }),
  );
  let closed = false;
  const realClose = app.close.bind(app);
  app.close = () => {
    if (closed) return;
    closed = true;
    realClose();
  };
  cleanups.push(() => app.close());
  return Object.assign(app, { dataDir });
}

function person(app: DistralAppInstance, subject: string, role: 'editor' | 'viewer' = 'editor') {
  if (!app.authStore.users.findBySubject(subject)) app.authStore.users.create({ subject, email: subject, role, status: 'active' });
  const { token } = createPat(app.authStore, {
    label: subject,
    subject,
    scopes: ['knowledge:read', 'knowledge:write'],
    workspaces: ['*'],
    actorType: 'human',
  });
  return { authorization: `Bearer ${token}` };
}

/** Drives the real server in-process the way a browser's EventSource and fetch would. */
function transportFor(appOrHolder: DistralAppInstance | { app: DistralAppInstance; headers: Record<string, string> }, fixedHeaders?: Record<string, string>): LiveTransport {
  const holder = 'app' in appOrHolder && 'headers' in appOrHolder && !fixedHeaders
    ? (appOrHolder as { app: DistralAppInstance; headers: Record<string, string> })
    : { app: appOrHolder as DistralAppInstance, headers: fixedHeaders! };
  return {
    open(url, onEvent, onError) {
      const controller = { closed: false, reader: null as ReadableStreamDefaultReader<Uint8Array> | null };
      void (async () => {
        const res = await holder.app.app.request(url, { headers: holder.headers });
        if (!res.ok || !res.body) return onError();
        const reader = res.body.getReader();
        controller.reader = reader;
        const decoder = new TextDecoder();
        let buffer = '';
        while (!controller.closed) {
          const { value, done } = await reader.read().catch(() => ({ value: undefined, done: true }));
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          let idx;
          while ((idx = buffer.indexOf('\n\n')) >= 0) {
            const raw = buffer.slice(0, idx);
            buffer = buffer.slice(idx + 2);
            if (raw.startsWith(':')) continue;
            let event = 'message';
            const data: string[] = [];
            for (const line of raw.split('\n')) {
              if (line.startsWith('event:')) event = line.slice(6).trim();
              else if (line.startsWith('data:')) data.push(line.slice(5).trimStart());
            }
            onEvent(event, data.join('\n'));
          }
        }
      })();
      const close = () => {
        controller.closed = true;
        void controller.reader?.cancel().catch(() => undefined);
      };
      cleanups.push(close);
      return { close };
    },
    async post(url, body) {
      const res = await holder.app.app.request(url, {
        method: 'POST',
        headers: { ...holder.headers, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      return { status: res.status, json: () => res.json() };
    },
  };
}

async function createPage(app: DistralAppInstance, headers: Record<string, string>) {
  const res = await app.app.request('/api/page', {
    method: 'POST',
    headers: { ...headers, 'content-type': 'application/json' },
    body: JSON.stringify({ page_path: 'wiki/eng/notes.md', title: 'Notes', content_markdown: '# Notes\n\nFirst line.\n' }),
  });
  expect(res.status).toBe(201);
  return (await res.json()) as { page_id: string };
}

function editor(app: DistralAppInstance, headers: Record<string, string>, pageId: string) {
  const conn = new LivePageConnection(pageId, { state: 'editing', doc: true, transport: transportFor(app, headers) });
  const live = new LiveDocSync(conn);
  conn.open();
  cleanups.push(() => {
    live.destroy();
    conn.close();
  });
  return { conn, live };
}

const until = async (check: () => boolean, ms = 3000) => {
  const deadline = Date.now() + ms;
  while (!check()) {
    if (Date.now() > deadline) throw new Error('condition not met');
    await new Promise((r) => setTimeout(r, 20));
  }
};

describe('the browser side of live documents', () => {
  it('brings two editors to the same text as they type', async () => {
    const app = await boot();
    const ada = person(app, 'ada@example.com');
    const grace = person(app, 'grace@example.com');
    const page = await createPage(app, ada);
    const a = editor(app, ada, page.page_id);
    const g = editor(app, grace, page.page_id);
    await until(() => a.live.synced && g.live.synced);
    expect(a.live.text.toString()).toBe('First line.\n');

    a.live.text.insert(0, 'Ada: ');
    g.live.text.insert(g.live.text.length, 'Grace wrote this.\n');
    await until(() => a.live.text.toString() === g.live.text.toString() && a.live.text.toString().includes('Grace'));
    expect(a.live.text.toString()).toBe('Ada: First line.\nGrace wrote this.\n');
    expect(app.liveDocs.get(page.page_id)!.snapshot().body).toBe(a.live.text.toString());
  });

  it('lets the editor write in pending typing before a change from the server is applied', async () => {
    const app = await boot();
    const ada = person(app, 'ada@example.com');
    const grace = person(app, 'grace@example.com');
    const page = await createPage(app, ada);
    const a = editor(app, ada, page.page_id);
    const g = editor(app, grace, page.page_id);
    await until(() => a.live.synced && g.live.synced);

    // Ada's editor has typing it hasn't written into the document yet.
    let pending = 'First line. Ada typed this.\n';
    const seen: string[] = [];
    a.live.beforeRemote = () => {
      seen.push(a.live.text.toString());
      if (pending) {
        const splice = textSplice(a.live.text.toString(), pending)!;
        a.live.text.insert(splice.index, splice.insert);
        pending = '';
      }
    };
    g.live.text.insert(g.live.text.length, 'Grace wrote this.\n');
    await until(() => a.live.text.toString().includes('Grace') && g.live.text.toString().includes('Ada typed'));
    // The hook ran before Grace's change was in, so Ada's typing was diffed against the old text.
    expect(seen[0]).toBe('First line.\n');
    expect(a.live.text.toString()).toBe('First line. Ada typed this.\nGrace wrote this.\n');
    expect(g.live.text.toString()).toBe(a.live.text.toString());
  });

  it('sends edits made while disconnected once it is back', async () => {
    const app = await boot();
    const ada = person(app, 'ada@example.com');
    const page = await createPage(app, ada);
    const a = editor(app, ada, page.page_id);
    await until(() => a.live.synced);
    a.conn.reconnect();
    a.live.text.insert(0, 'Offline edit. ');
    await until(() => app.liveDocs.get(page.page_id)!.snapshot().body.startsWith('Offline edit.'));
  });

  it('starts a fresh copy, keeping unsent text, when the server lost its copy', async () => {
    const app = await boot();
    const ada = person(app, 'ada@example.com');
    const page = await createPage(app, ada);
    const a = editor(app, ada, page.page_id);
    await until(() => a.live.synced);
    const firstEpoch = a.live.epoch;
    let replaced = false;
    a.live.on('replaced', () => (replaced = true));

    // The server forgets the room (as if it crashed before saving), and we typed meanwhile.
    const room = app.liveDocs.get(page.page_id)!;
    (app.liveDocs as any).rooms.delete(page.page_id);
    room.dispose();
    a.live.text.insert(0, 'Kept. ');
    a.conn.reconnect();
    await until(() => replaced && a.live.synced);
    expect(a.live.epoch).not.toBe(firstEpoch);
    await until(() => app.liveDocs.get(page.page_id)?.snapshot().body === 'Kept. First line.\n');
    expect(a.live.text.toString()).toBe('Kept. First line.\n');
  });

  it('keeps typing the server had taken but lost when it stopped', async () => {
    const app = await boot();
    const ada = person(app, 'ada@example.com');
    const page = await createPage(app, ada);
    const a = editor(app, ada, page.page_id);
    await until(() => a.live.synced);
    a.live.text.insert(0, 'Taken, then lost. ');
    a.live.meta.set('title', 'Better notes');
    await a.conn.flush();
    expect(a.conn.pending).toBe(false);
    expect(app.liveDocs.get(page.page_id)!.snapshot().body).toBe('Taken, then lost. First line.\n');

    const room = app.liveDocs.get(page.page_id)!;
    (app.liveDocs as any).rooms.delete(page.page_id);
    room.dispose();
    await fs.rm(path.join((app as DistralAppInstance & { dataDir: string }).dataDir, 'live'), { recursive: true, force: true });
    a.conn.reconnect();
    await until(() => app.liveDocs.get(page.page_id)?.snapshot().body === 'Taken, then lost. First line.\n');
    expect(app.liveDocs.get(page.page_id)!.snapshot().meta.title).toBe('Better notes');
  });

  it('doesn’t bring back an older copy of the page when nothing was typed here', async () => {
    const app = await boot();
    const ada = person(app, 'ada@example.com');
    const page = await createPage(app, ada);
    const a = editor(app, ada, page.page_id);
    await until(() => a.live.synced);
    const room = app.liveDocs.get(page.page_id)!;
    (app.liveDocs as any).rooms.delete(page.page_id);
    room.dispose();
    const now = (await (await app.app.request('/api/page?path=wiki/eng/notes.md', { headers: ada })).json()) as { revision: string };
    const saved = await app.app.request('/api/page', {
      method: 'PUT',
      headers: { ...ada, 'content-type': 'application/json' },
      body: JSON.stringify({ page_path: 'wiki/eng/notes.md', title: 'Notes', content_markdown: '# Notes\n\nSaved elsewhere.\n', expected_revision: now.revision }),
    });
    expect(saved.status).toBe(200);
    a.conn.reconnect();
    await until(() => a.live.synced && a.live.text.toString() === 'Saved elsewhere.\n');
    await new Promise((r) => setTimeout(r, 300));
    expect(app.liveDocs.get(page.page_id)!.snapshot().body).toBe('Saved elsewhere.\n');
  });

  it('opens the stream again after the server answered with an error, and a save waits for it', async () => {
    const app = await boot();
    const ada = person(app, 'ada@example.com');
    const page = await createPage(app, ada);
    const real = transportFor(app, ada);
    let down = false;
    let opened = 0;
    let drop: (ended?: boolean) => void = () => undefined;
    const flaky: LiveTransport = {
      open(url, onEvent, onError) {
        opened++;
        if (down) {
          // What EventSource does with a 503: one error, and it never tries again.
          queueMicrotask(() => onError(true));
          return { close: () => undefined };
        }
        drop = onError;
        return real.open(url, onEvent, onError);
      },
      async post(url, body) {
        if (down) return { status: 503, json: async () => ({}) };
        return real.post(url, body);
      },
    };
    const conn = new LivePageConnection(page.page_id, { state: 'editing', doc: true, transport: flaky });
    const live = new LiveDocSync(conn);
    conn.open();
    cleanups.push(() => {
      live.destroy();
      conn.close();
    });
    await until(() => live.synced);
    down = true;
    drop(true);
    live.text.insert(0, 'Typed while asleep. ');
    const saving = conn.action('save');
    await until(() => opened >= 3, 6000);
    down = false;
    expect((await saving).status).toBe(200);
    const git = (await (await app.app.request('/api/page?path=wiki/eng/notes.md', { headers: ada })).json()) as { content_markdown: string };
    expect(git.content_markdown).toBe('# Notes\n\nTyped while asleep. First line.\n');
  }, 20000);

  it('keeps both sides when the page changed here and there', () => {
    const base = 'one two three';
    expect(mergeText(base, base, 'theirs')).toBe('theirs');
    expect(mergeText(base, 'mine', base)).toBe('mine');
    expect(mergeText(base, 'zero one two three', 'one two three four')).toBe('zero one two three four');
    expect(mergeText(base, 'one two three four', 'zero one two three')).toBe('zero one two three four');
    expect(mergeText(base, 'one 2 three', 'one TWO three')).toBe('one TWO2 three');
    expect(mergeText('a', 'a typed more', 'a typed')).toBe('a typed more');
    expect(mergeText('a', 'a typed', 'a typed more')).toBe('a typed more');
  });

  it('lets a viewer watch but not change the text', async () => {
    const app = await boot();
    const ada = person(app, 'ada@example.com');
    const viewer = person(app, 'vi@example.com', 'viewer');
    const page = await createPage(app, ada);
    const a = editor(app, ada, page.page_id);
    const v = editor(app, viewer, page.page_id);
    const errors: number[] = [];
    v.conn.on('doc_error', (e) => errors.push(e.status));
    await until(() => a.live.synced && v.live.synced);
    expect(v.live.canEdit).toBe(false);
    a.live.text.insert(0, 'Hello. ');
    await until(() => v.live.text.toString().startsWith('Hello.'));
    v.live.text.insert(0, 'Nope. ');
    await until(() => errors.includes(403));
    expect(app.liveDocs.get(page.page_id)!.snapshot().body).toBe('Hello. First line.\n');
  });

  it('picks up where it left off after the server restarts', async () => {
    const app = await boot();
    const ada = person(app, 'ada@example.com');
    const page = await createPage(app, ada);
    const holder = { app, headers: ada };
    const conn = new LivePageConnection(page.page_id, { state: 'editing', doc: true, transport: transportFor(holder) });
    const live = new LiveDocSync(conn);
    conn.open();
    cleanups.push(() => {
      live.destroy();
      conn.close();
    });
    await until(() => live.synced);
    const epoch = live.epoch;
    live.text.insert(0, 'Before restart. ');
    await conn.flush();

    app.close();
    const again = await boot((app as DistralAppInstance & { dataDir: string }).dataDir);
    holder.app = again;
    holder.headers = person(again, 'ada@example.com');
    let replaced = false;
    live.on('replaced', () => (replaced = true));
    conn.reconnect();
    await until(() => live.synced && conn.connectionId !== null);
    expect(live.epoch).toBe(epoch);
    expect(replaced).toBe(false);
    live.text.insert(live.text.length, 'After restart.\n');
    await until(() => again.liveDocs.get(page.page_id)?.snapshot().body === 'Before restart. First line.\nAfter restart.\n');
    expect(live.text.toString()).toBe('Before restart. First line.\nAfter restart.\n');
  });

  it('holds edits and retries when the server says it is busy', async () => {
    const app = await boot();
    const ada = person(app, 'ada@example.com');
    const page = await createPage(app, ada);
    const real = transportFor(app, ada);
    let refusals = 2;
    const busy: LiveTransport = {
      open: real.open,
      async post(url, body) {
        if (url.endsWith('/doc') && refusals > 0) {
          refusals--;
          return { status: 429, json: async () => ({ code: 'rate_limited' }) };
        }
        return real.post(url, body);
      },
    };
    const conn = new LivePageConnection(page.page_id, { state: 'editing', doc: true, transport: busy });
    const live = new LiveDocSync(conn);
    conn.open();
    cleanups.push(() => {
      live.destroy();
      conn.close();
    });
    await until(() => live.synced);
    live.text.insert(0, 'Busy but kept. ');
    const saved = await conn.action('save');
    expect(refusals).toBe(0);
    expect(saved.status).toBe(200);
    const git = (await (await app.app.request('/api/page?path=wiki/eng/notes.md', { headers: ada })).json()) as { content_markdown: string };
    expect(git.content_markdown).toBe('# Notes\n\nBusy but kept. First line.\n');
  }, 15000);

  it('splices only what changed', () => {
    expect(textSplice('abc', 'abXc')).toEqual({ index: 2, remove: 0, insert: 'X' });
    expect(textSplice('a😀', 'a')).toEqual({ index: 1, remove: 2, insert: '' });
  });
});
