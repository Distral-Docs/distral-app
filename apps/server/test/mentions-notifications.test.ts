import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { serve } from '@hono/node-server';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { afterEach, describe, expect, it } from 'vitest';
import { createDistralApp, type DistralAppInstance } from '../src/app.js';
import { createPat } from '../src/auth/tokens.js';
import { loadServerConfig } from '../src/config.js';
import { extractMentionHandles, slugHandle } from '../src/collaboration.js';

const PASSWORD = 'mentions-test-password';
const PAGE = 'wiki/eng/runbook.md';
const SECRET_PAGE = 'wiki/legal/contract.md';
const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()!();
});

type Call = (method: string, url: string, body?: unknown) => Promise<{ status: number; json: any }>;

async function start() {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'distral-mentions-'));
  cleanups.push(() => fs.rm(dataDir, { recursive: true, force: true }));
  let inst: DistralAppInstance | null = null;
  const server = serve({ fetch: (req) => inst!.app.fetch(req), hostname: '127.0.0.1', port: 0 }) as unknown as http.Server;
  await new Promise<void>((resolve) => (server.listening ? resolve() : server.once('listening', () => resolve())));
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 3333;
  const baseUrl = `http://127.0.0.1:${port}`;
  inst = await createDistralApp(
    loadServerConfig({
      PORT: String(port),
      HOST: '127.0.0.1',
      BASE_URL: baseUrl,
      DATA_DIR: dataDir,
      LOCAL_ADMIN_USERNAME: 'admin',
      LOCAL_ADMIN_PASSWORD: PASSWORD,
      JWT_SECRET: 'mentions-test-jwt-secret-at-least-32-chars',
    }),
  );
  const app = inst;
  cleanups.push(() => new Promise<void>((resolve) => server.close(() => (app.close(), resolve()))));

  const as = (headers: Record<string, string>): Call => async (method, url, body) => {
    const res = await app.app.request(url, {
      method,
      headers: { ...headers, 'content-type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, json: (await res.json()) as any };
  };
  const login = await app.app.request('/api/auth/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: PASSWORD }),
  });
  const admin = as({ cookie: login.headers.get('set-cookie')!.split(';')[0]! });
  app.authStore.users.update(app.authStore.users.findBySubject('admin')!.id, {
    display_name: 'Maya Chen',
    email: 'maya@example.com',
  });

  // A second person, editor everywhere; a third who can only read the eng workspace.
  const person = (subject: string, email: string, name: string, grants?: Array<{ workspace: string; access: 'read' | 'write' }>) => {
    const u = app.authStore.users.create({ subject, email, display_name: name, role: 'editor', status: 'active' });
    if (grants) app.authStore.users.setGrants(u.id, grants);
    const { token } = createPat(app.authStore, {
      label: `${subject}-browser`,
      subject,
      clientId: 'distral-web-ui',
      scopes: ['knowledge:read', 'knowledge:write'],
      workspaces: ['*'],
      actorType: 'human',
    });
    return as({ authorization: `Bearer ${token}` });
  };
  const bob = person('bob', 'bob@example.com', 'Bob Ito');
  const eve = person('eve', 'eve@example.com', 'Eve Ruiz', [{ workspace: 'eng', access: 'write' }]);

  // An agent with its own access token.
  const { token: agentToken } = createPat(app.authStore, {
    label: 'Claude Code',
    subject: 'admin',
    scopes: ['knowledge:read', 'knowledge:write'],
    workspaces: ['*'],
    actorType: 'agent',
  });
  const agent = new Client({ name: 'mentions-test', version: '0.1.0' });
  await agent.connect(
    new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${agentToken}` } },
    }),
  );
  cleanups.push(() => agent.close().catch(() => {}));
  const tool = async (name: string, args: Record<string, unknown>) => {
    const res = (await agent.callTool({ name, arguments: args })) as any;
    return { isError: Boolean(res.isError), data: JSON.parse(res.content[0].text) };
  };

  for (const [page_path, title] of [
    [PAGE, 'Runbook'],
    [SECRET_PAGE, 'Contract'],
  ]) {
    const made = await admin('POST', '/api/page', {
      page_path,
      title,
      page_type: 'runbook',
      content_markdown: `# ${title}\n\n## Steps\nDo the thing.\n`,
    });
    expect(made.status).toBe(201);
  }
  return { app, admin, bob, eve, tool };
}

describe('mention handles', () => {
  it('finds handles in text and ignores emails written in prose', () => {
    expect(extractMentionHandles('Hey @bob, can you and @Claude-Code look? cc @eve@example.com.')).toEqual([
      'bob',
      'claude-code',
      'eve@example.com',
    ]);
    expect(extractMentionHandles('mail me at maya@example.com')).toEqual([]);
    expect(slugHandle('Claude Code (laptop)')).toBe('claude-code-laptop');
  });
});

describe('mentions and notifications', () => {
  it('notifies people and agents who are mentioned, repliers in a thread, and thread starters on resolve', async () => {
    const { admin, bob, eve, tool } = await start();

    const people = await bob('GET', '/api/people?workspace=eng');
    expect(people.json.people).toEqual(
      expect.arrayContaining([
        { kind: 'person', handle: 'maya', name: 'Maya Chen' },
        { kind: 'person', handle: 'bob', name: 'Bob Ito' },
        { kind: 'person', handle: 'eve', name: 'Eve Ruiz' },
        { kind: 'agent', handle: 'claude-code', name: 'Claude Code' },
      ]),
    );
    // Names for recorded sign-ins: only the ones asked about, and only people who are here.
    const names = await bob('GET', `/api/people/names?id=${encodeURIComponent('eve')}&id=nobody%40example.com`);
    expect(names.json.names).toEqual({ eve: 'Eve Ruiz' });
    expect((await bob('GET', '/api/people/names')).json.names).toEqual({});

    const legalPeople = await bob('GET', '/api/people?workspace=legal');
    expect(legalPeople.json.people.map((p: any) => p.handle)).not.toContain('eve');

    // Maya mentions Bob and the agent; she isn't told about her own comment.
    const thread = await admin('POST', '/api/comments', {
      page_path: PAGE,
      body: '@bob and @claude-code, please check the steps. @maya is me.',
    });
    expect(thread.status).toBe(201);
    const bobInbox = await bob('GET', '/api/notifications');
    expect(bobInbox.json.unread_count).toBe(1);
    expect(bobInbox.json.notifications[0]).toMatchObject({
      kind: 'mention',
      actor_name: 'Maya Chen',
      page_path: PAGE,
      thread_id: thread.json.comment.id,
    });
    expect((await admin('GET', '/api/notifications')).json.unread_count).toBe(0);

    const agentInbox = await tool('list_notifications', {});
    expect(agentInbox.data.notifications).toHaveLength(1);
    expect(agentInbox.data.notifications[0].kind).toBe('mention');

    // The agent replies: Maya (thread starter) gets a reply notification. Bob wrote nothing, so no.
    const replied = await tool('add_comment', { reply_to: thread.json.comment.id, body: 'Checked, the steps work.' });
    expect(replied.isError).toBe(false);
    const mayaInbox = await admin('GET', '/api/notifications');
    expect(mayaInbox.json.notifications[0]).toMatchObject({
      kind: 'reply',
      actor_type: 'agent',
      actor_client_name: 'Claude Code',
    });
    expect((await bob('GET', '/api/notifications/unread-count')).json.unread_count).toBe(1);

    // Bob replies: Maya and the agent (both wrote in the thread) are told, Bob is not.
    await bob('POST', '/api/comments', { parent_id: thread.json.comment.id, body: 'Thanks both.' });
    expect((await admin('GET', '/api/notifications/unread-count')).json.unread_count).toBe(2);
    expect((await tool('list_notifications', {})).data.unread_count).toBe(2);

    // Bob resolves; Maya, who started the thread, is told.
    await bob('POST', `/api/comments/${thread.json.comment.id}/resolve`, { action: 'resolve' });
    const afterResolve = await admin('GET', '/api/notifications');
    expect(afterResolve.json.notifications[0].kind).toBe('thread_resolved');

    // Marking read.
    const ids = bobInbox.json.notifications.map((n: any) => n.id);
    expect((await bob('POST', '/api/notifications/read', { ids })).json.unread_count).toBe(0);
    expect((await admin('POST', '/api/notifications/read', { all: true })).json.unread_count).toBe(0);
    expect((await tool('mark_notifications_read', { all: true })).data.unread_count).toBe(0);
    expect((await bob('POST', '/api/notifications/read', {})).status).toBe(400);

    // Eve was never mentioned.
    expect((await eve('GET', '/api/notifications')).json.notifications).toHaveLength(0);
  });

  it('tells nobody about a page they cannot read, and only about mentions an edit adds', async () => {
    const { admin, eve } = await start();
    const secret = await admin('POST', '/api/comments', { page_path: SECRET_PAGE, body: '@eve see clause 4' });
    expect(secret.status).toBe(201);
    expect((await eve('GET', '/api/notifications')).json.notifications).toHaveLength(0);

    const c = await admin('POST', '/api/comments', { page_path: PAGE, body: 'Draft note' });
    await admin('PATCH', `/api/comments/${c.json.comment.id}`, { body: 'Draft note for @eve' });
    await admin('PATCH', `/api/comments/${c.json.comment.id}`, { body: 'Draft note for @eve, updated' });
    expect((await eve('GET', '/api/notifications')).json.notifications).toHaveLength(1);

    // Deleting the comment takes its notification away.
    await admin('DELETE', `/api/comments/${c.json.comment.id}`);
    expect((await eve('GET', '/api/notifications')).json.notifications).toHaveLength(0);
  });
});
