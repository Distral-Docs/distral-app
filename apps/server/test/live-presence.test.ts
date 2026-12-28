import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createDistralApp, type DistralAppInstance } from '../src/app.js';
import { loadServerConfig } from '../src/config.js';
import { createPat } from '../src/auth/tokens.js';
import { MAX_CONNECTIONS_PER_PAGE, PresenceHub, PresenceLimitError } from '../src/live/presence.js';
import { sseReader } from './helpers/sse.js';

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

async function boot(): Promise<DistralAppInstance> {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'distral-live-'));
  cleanups.push(() => fs.rm(dataDir, { recursive: true, force: true }));
  const app = await createDistralApp(
    loadServerConfig({
      PORT: '0',
      HOST: '127.0.0.1',
      BASE_URL: 'http://127.0.0.1:3997',
      DATA_DIR: dataDir,
      LOCAL_ADMIN_USERNAME: 'admin',
      LOCAL_ADMIN_PASSWORD: 'owner-password',
      JWT_SECRET: 'live-presence-test-jwt-secret-0123',
    }),
    { liveKeepaliveMs: 50 },
  );
  cleanups.push(() => app.close());
  return app;
}

async function ownerHeaders(app: DistralAppInstance) {
  const res = await app.app.request('/api/auth/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: 'owner-password' }),
  });
  return { cookie: res.headers.get('set-cookie')!.split(';')[0]!, 'content-type': 'application/json' };
}

function personHeaders(
  app: DistralAppInstance,
  subject: string,
  opts: { role?: 'editor' | 'viewer'; displayName?: string; workspaces?: string[] } = {},
) {
  app.authStore.users.create({
    subject,
    email: subject,
    role: opts.role ?? 'editor',
    status: 'active',
    ...(opts.displayName ? { display_name: opts.displayName } : {}),
  });
  const { token } = createPat(app.authStore, {
    label: subject,
    subject,
    scopes: ['knowledge:read', 'knowledge:write'],
    workspaces: opts.workspaces ?? ['*'],
    actorType: 'human',
  });
  return { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
}

async function createPage(app: DistralAppInstance, h: Record<string, string>, pagePath = 'wiki/eng/auth.md') {
  const res = await app.app.request('/api/page', {
    method: 'POST',
    headers: h,
    body: JSON.stringify({ page_path: pagePath, title: 'Auth', content_markdown: '# Auth\n\nBody\n' }),
  });
  expect(res.status).toBe(201);
  return (await res.json()) as { page_id: string; revision: string; page_path: string };
}

async function open(app: DistralAppInstance, h: Record<string, string>, pageId: string, state = 'viewing') {
  const res = await app.app.request(`/api/live/pages/${pageId}/stream?state=${state}`, { headers: h });
  expect(res.status).toBe(200);
  expect(res.headers.get('content-type')).toContain('text/event-stream');
  const sse = sseReader(res);
  cleanups.push(() => sse.close().catch(() => undefined));
  const hello = await sse.next((f) => f.event === 'hello');
  return { sse, connId: hello.data.conn_id as string, hello };
}

const until = async (check: () => boolean, ms = 2000) => {
  const deadline = Date.now() + ms;
  while (!check()) {
    if (Date.now() > deadline) throw new Error('condition not met');
    await new Promise((r) => setTimeout(r, 20));
  }
};

describe('live presence over SSE', () => {
  it('shows who has a page open, and drops them when they leave', async () => {
    const app = await boot();
    const owner = await ownerHeaders(app);
    const page = await createPage(app, owner);
    const ada = personHeaders(app, 'ada@example.com', { displayName: 'Ada Lovelace' });

    const a = await open(app, owner, page.page_id, 'editing');
    expect(a.hello.data.you.state).toBe('editing');
    const b = await open(app, ada, page.page_id);

    const seen = await a.sse.next(
      (f) => f.event === 'presence' && f.data.members.length === 2,
    );
    const names = seen.data.members.map((m: any) => `${m.name}:${m.state}`).sort();
    expect(names).toEqual(['Ada Lovelace:viewing', 'admin:editing']);
    // Subjects (often emails) never go out; a hashed key does.
    expect(JSON.stringify(seen.data)).not.toContain('ada@example.com');
    expect(seen.data.members.every((m: any) => /^[0-9a-f]{16}$/.test(m.user_key))).toBe(true);

    // Switching to editing is heard by the others.
    const touched = await app.app.request(`/api/live/pages/${page.page_id}/presence`, {
      method: 'POST',
      headers: ada,
      body: JSON.stringify({ conn_id: b.connId, state: 'editing' }),
    });
    expect(touched.status).toBe(204);
    await a.sse.next(
      (f) => f.event === 'presence' && f.data.members.some((m: any) => m.name === 'Ada Lovelace' && m.state === 'editing'),
    );

    await b.sse.close();
    await a.sse.next((f) => f.event === 'presence' && f.data.members.length === 1);
    await until(() => app.presence.connectionCount === 1);
  });

  it('clamps editing presence to viewing without workspace write access', async () => {
    const app = await boot();
    const owner = await ownerHeaders(app);
    const page = await createPage(app, owner, 'wiki/eng/acl.md');
    const other = personHeaders(app, 'other@example.com', { displayName: 'Other', workspaces: ['eng', 'handbook'] });
    // Read-only grant on eng while keeping write access via another workspace.
    const user = app.authStore.users.list().find((u) => u.subject === 'other@example.com')!;
    app.authStore.users.setGrants(user.id, [
      { workspace: 'eng', access: 'read' },
      { workspace: 'handbook', access: 'write' },
    ]);
    const conn = await open(app, other, page.page_id, 'editing');
    expect(conn.hello.data.you.state).toBe('viewing');
    const touched = await app.app.request(`/api/live/pages/${page.page_id}/presence`, {
      method: 'POST',
      headers: other,
      body: JSON.stringify({ conn_id: conn.connId, state: 'editing' }),
    });
    expect(touched.status).toBe(204);
    expect(app.presence.list(page.page_id)[0]?.state).toBe('viewing');
  });

  it('keeps the stream alive with comments', async () => {
    const app = await boot();
    const owner = await ownerHeaders(app);
    const page = await createPage(app, owner);
    const a = await open(app, owner, page.page_id);
    await a.sse.waitForComment();
  });

  it('tells everyone on the page when it is saved, by whom, and whether it was them', async () => {
    const app = await boot();
    const owner = await ownerHeaders(app);
    const page = await createPage(app, owner);
    const ada = personHeaders(app, 'ada@example.com', { displayName: 'Ada Lovelace' });
    const a = await open(app, owner, page.page_id, 'editing');
    const b = await open(app, ada, page.page_id, 'editing');

    const saved = await app.app.request('/api/page', {
      method: 'PUT',
      headers: ada,
      body: JSON.stringify({ page_path: page.page_path, expected_revision: page.revision, content_markdown: '# Auth\n\nNew\n' }),
    });
    expect(saved.status).toBe(200);
    const { revision } = (await saved.json()) as { revision: string };

    const forOwner = await a.sse.next((f) => f.event === 'page_changed');
    expect(forOwner.data).toMatchObject({
      page_id: page.page_id,
      operation: 'update',
      revision,
      page_paths: ['wiki/eng/auth.md'],
      by: { name: 'Ada Lovelace', kind: 'human' },
      by_you: false,
    });
    const forAda = await b.sse.next((f) => f.event === 'page_changed');
    expect(forAda.data.by_you).toBe(true);
  });

  it('says when a comment thread on the page changes, without sending what it says', async () => {
    const app = await boot();
    const owner = await ownerHeaders(app);
    const page = await createPage(app, owner);
    const other = await createPage(app, owner, 'wiki/eng/other.md');
    const ada = personHeaders(app, 'ada@example.com', { displayName: 'Ada Lovelace' });
    const a = await open(app, ada, page.page_id);
    const elsewhere = await open(app, ada, other.page_id);
    const told = () => a.sse.next((f) => f.event === 'comments_changed');
    const call = async (method: string, url: string, body?: unknown) => {
      const res = await app.app.request(url, { method, headers: owner, ...(body ? { body: JSON.stringify(body) } : {}) });
      expect(res.status).toBeLessThan(300);
      return res.json() as Promise<any>;
    };

    const { comment } = await call('POST', '/api/comments', {
      page_path: page.page_path, body: 'Is this still right?', quote_text: 'Body', section_heading: 'Auth',
    });
    expect(comment.quote_text).toBe('Body');
    const first = await told();
    expect(first.data).toMatchObject({ page_id: page.page_id, thread_id: comment.id });
    expect(JSON.stringify(first.data)).not.toContain('still right');

    const reply = await call('POST', '/api/comments', { parent_id: comment.id, body: 'Yes' });
    expect((await told()).data.thread_id).toBe(comment.id);
    await call('POST', `/api/comments/${comment.id}/resolve`, { action: 'resolve' });
    await told();
    await call('DELETE', `/api/comments/${reply.comment.id}`);
    await told();
    await elsewhere.sse.waitForComment();
    expect(elsewhere.sse.frames.some((f) => f.event === 'comments_changed')).toBe(false);
  });

  it('names agents and the client they wrote through', async () => {
    const app = await boot();
    const owner = await ownerHeaders(app);
    const page = await createPage(app, owner);
    const a = await open(app, owner, page.page_id);
    const agent = {
      subject: 'claude-agent',
      clientId: 'pat',
      scopes: ['knowledge:read', 'knowledge:write'] as const,
      workspaces: ['*'],
      authType: 'pat' as const,
      actorType: 'agent' as const,
    };
    await app.knowledge.updatePage({ ...agent, scopes: [...agent.scopes] } as any, {
      page_path: page.page_path,
      expected_revision: page.revision,
      content_markdown: '# Auth\n\nFrom an agent\n',
      actor: 'Claude',
      client: 'claude-code',
      authorization_basis: { mode: 'user_directed', user_intent_summary: 'test' },
    });
    const changed = await a.sse.next((f) => f.event === 'page_changed');
    expect(changed.data.by).toMatchObject({ kind: 'agent', via: 'claude-code' });
  });

  it('only tells a page about its own changes', async () => {
    const app = await boot();
    const owner = await ownerHeaders(app);
    const page = await createPage(app, owner);
    const other = await createPage(app, owner, 'wiki/eng/other.md');
    const events: string[] = [];
    app.pageEvents.subscribe((e) => events.push(e.page_ids.join(',')));
    const a = await open(app, owner, page.page_id);

    const otherSave = await app.app.request('/api/page', {
      method: 'PUT',
      headers: owner,
      body: JSON.stringify({ page_path: other.page_path, expected_revision: other.revision, content_markdown: '# Other\n\nx\n' }),
    });
    expect(otherSave.status).toBe(200);
    await until(() => events.length >= 1);
    await new Promise((r) => setTimeout(r, 150));
    expect(a.sse.frames.some((f) => f.event === 'page_changed')).toBe(false);
    expect(events).toEqual([other.page_id]);
  });

  it('follows read rights: no stream without access, and viewers only view', async () => {
    const app = await boot();
    const owner = await ownerHeaders(app);
    const page = await createPage(app, owner);

    const outsider = personHeaders(app, 'out@example.com', { workspaces: ['ops'] });
    const denied = await app.app.request(`/api/live/pages/${page.page_id}/stream`, { headers: outsider });
    expect(denied.status).toBeGreaterThanOrEqual(400);
    expect(denied.status).toBeLessThan(500);

    const missing = await app.app.request('/api/live/pages/no-such-page/stream', { headers: owner });
    expect([400, 404]).toContain(missing.status);

    const unauthenticated = await app.app.request(`/api/live/pages/${page.page_id}/stream`);
    expect(unauthenticated.status).toBe(401);

    const viewer = personHeaders(app, 'vi@example.com', { role: 'viewer' });
    const v = await open(app, viewer, page.page_id, 'editing');
    expect(v.hello.data.you.state).toBe('viewing');
    const promote = await app.app.request(`/api/live/pages/${page.page_id}/presence`, {
      method: 'POST',
      headers: viewer,
      body: JSON.stringify({ conn_id: v.connId, state: 'editing' }),
    });
    expect(promote.status).toBe(204);
    expect(app.presence.list(page.page_id)[0]!.state).toBe('viewing');
  });

  it("won't let anyone beat on someone else's connection", async () => {
    const app = await boot();
    const owner = await ownerHeaders(app);
    const page = await createPage(app, owner);
    const a = await open(app, owner, page.page_id);
    const ada = personHeaders(app, 'ada@example.com');
    const hijack = await app.app.request(`/api/live/pages/${page.page_id}/presence`, {
      method: 'POST',
      headers: ada,
      body: JSON.stringify({ conn_id: a.connId, state: 'editing' }),
    });
    expect(hijack.status).toBe(404);
    const unknown = await app.app.request(`/api/live/pages/${page.page_id}/presence`, {
      method: 'POST',
      headers: owner,
      body: JSON.stringify({ conn_id: 'gone' }),
    });
    expect(unknown.status).toBe(404);
  });
});

describe('PresenceHub', () => {
  it('drops connections that stop beating', () => {
    let now = 1_000_000;
    const hub = new PresenceHub({ ttlMs: 1000, now: () => now, sweepEveryMs: 0 });
    const heard: number[] = [];
    hub.subscribe('p', (m) => heard.push(m.length));
    const a = hub.join('p', { subject: 'a', name: 'A', kind: 'human', state: 'viewing' });
    hub.join('p', { subject: 'b', name: 'B', kind: 'human', state: 'viewing' });
    now += 600;
    expect(hub.touch('p', a.conn_id, 'a')).toBe(true);
    now += 600;
    hub.sweep();
    expect(hub.list('p').map((m) => m.name)).toEqual(['A']);
    expect(heard).toEqual([1, 2, 1]);
    now += 2000;
    hub.sweep();
    expect(hub.connectionCount).toBe(0);
  });

  it('gives a person the same key and colour on every tab', () => {
    const hub = new PresenceHub({ sweepEveryMs: 0 });
    const one = hub.join('p', { subject: 'a@x', name: 'A', kind: 'human', state: 'viewing' });
    const two = hub.join('q', { subject: 'a@x', name: 'A', kind: 'human', state: 'editing' });
    expect(one.user_key).toBe(two.user_key);
    expect(one.color).toBe(two.color);
    expect(one.conn_id).not.toBe(two.conn_id);
  });

  it('caps connections per page', () => {
    const hub = new PresenceHub({ sweepEveryMs: 0 });
    for (let i = 0; i < MAX_CONNECTIONS_PER_PAGE; i++) {
      hub.join('p', { subject: `u${i}`, name: 'U', kind: 'human', state: 'viewing' });
    }
    expect(() => hub.join('p', { subject: 'x', name: 'X', kind: 'human', state: 'viewing' })).toThrow(PresenceLimitError);
    expect(() => hub.join('q', { subject: 'x', name: 'X', kind: 'human', state: 'viewing' })).not.toThrow();
  });
});
