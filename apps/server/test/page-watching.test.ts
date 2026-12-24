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

const PASSWORD = 'mentions-test-password';
const PAGE = 'wiki/eng/runbook.md';
const SECRET_PAGE = 'wiki/legal/contract.md';
const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()!();
});

type Call = (method: string, url: string, body?: unknown) => Promise<{ status: number; json: any }>;

async function start() {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'distral-watching-'));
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

const tick = () => new Promise((r) => setTimeout(r, 20));

describe('page watching and the activity feed', () => {
  it('watches pages people create, edit or comment on, and tells watchers about changes by others', async () => {
    const { admin, bob, eve, tool } = await start();
    // Maya created both pages in the web app, so she watches them.
    expect((await admin('GET', `/api/watch?path=${PAGE}`)).json).toMatchObject({ watching: true, reason: 'created' });
    expect((await bob('GET', `/api/watch?path=${PAGE}`)).json.watching).toBe(false);

    const edit = async (who: Call, text: string, summary: string) => {
      const page = await who('GET', `/api/page?path=${PAGE}`);
      const res = await who('PUT', '/api/page', {
        page_path: PAGE,
        expected_revision: page.json.revision,
        content_markdown: `# Runbook\n\n${text}\n`,
        change_summary: summary,
      });
      expect(res.status).toBe(200);
      await tick();
    };

    // Bob edits twice: Maya gets one unread notification, refreshed; Bob now watches too.
    await edit(bob, 'Step one.', 'Add step one');
    await edit(bob, 'Step one. Step two.', 'Add step two');
    let maya = (await admin('GET', '/api/notifications')).json;
    expect(maya.notifications.filter((n: any) => n.kind === 'page_updated')).toHaveLength(1);
    expect(maya.notifications[0]).toMatchObject({ kind: 'page_updated', actor_name: 'Bob Ito', excerpt: 'edited: Add step two' });
    expect((await bob('GET', `/api/watch?path=${PAGE}`)).json.reason).toBe('edited');
    expect((await bob('GET', '/api/notifications')).json.notifications).toHaveLength(0);

    // An agent edits over MCP: both watchers hear, labelled as the agent's app.
    const read = await tool('read_page', { page_path: PAGE });
    const updated = await tool('update_page', {
      page_path: PAGE,
      expected_revision: read.data.revision,
      content_markdown: '# Runbook\n\nStep one. Step two. Step three.\n',
      actor: 'claude-code',
      client: 'claude-code',
      change_summary: 'Add step three',
      authorization_basis: { mode: 'user_directed', user_intent_summary: 'Finish the runbook' },
    });
    expect(updated.isError).toBe(false);
    await tick();
    const bobInbox = (await bob('GET', '/api/notifications')).json.notifications;
    expect(bobInbox[0]).toMatchObject({ kind: 'page_updated', actor_type: 'agent', actor_client_name: 'claude-code' });
    // The agent works for Maya, so Maya isn't told about her own agent's edit.
    maya = (await admin('GET', '/api/notifications')).json;
    expect(maya.notifications.filter((n: any) => n.kind === 'page_updated')).toHaveLength(1);

    // A new thread tells watchers; Eve, who watches nothing, hears nothing.
    await bob('POST', '/api/comments', { page_path: PAGE, body: 'Is step three safe?' });
    maya = (await admin('GET', '/api/notifications')).json;
    expect(maya.notifications[0]).toMatchObject({ kind: 'page_comment', actor_name: 'Bob Ito' });
    expect((await eve('GET', '/api/notifications')).json.notifications).toHaveLength(0);

    // Maya unwatches: later edits don't tell her, and commenting doesn't quietly re-watch.
    expect((await admin('PUT', '/api/watch', { page_path: PAGE, watching: false })).json.watching).toBe(false);
    await admin('POST', '/api/notifications/read', { all: true });
    await admin('POST', '/api/comments', { page_path: PAGE, body: 'Looks fine.' });
    await edit(bob, 'Step one. Step two. Step three. Done.', 'Wrap up');
    expect((await admin('GET', '/api/notifications/unread-count')).json.unread_count).toBe(0);
    expect((await admin('GET', `/api/watch?path=${PAGE}`)).json.watching).toBe(false);

    // Eve starts watching by hand and sees the page in her list.
    expect((await eve('PUT', '/api/watch', { page_path: PAGE, watching: true })).json.watchers).toBe(2);
    expect((await eve('GET', '/api/watches')).json.watches.map((w: any) => w.page_path)).toEqual([PAGE]);

    // Activity: one page's changes, and changes to the pages you watch (no reads).
    const pageActivity = (await eve('GET', `/api/activity?path=${PAGE}`)).json.entries;
    expect(pageActivity.length).toBeGreaterThanOrEqual(4);
    expect(pageActivity.every((e: any) => e.pagePaths.includes(PAGE) && e.outcome === 'committed')).toBe(true);
    const watched = (await eve('GET', '/api/activity?watching=1')).json.entries;
    expect(watched.every((e: any) => e.pagePaths.includes(PAGE))).toBe(true);
    expect((await bob('GET', '/api/activity?watching=1')).json.entries.some((e: any) => e.pagePaths.includes(SECRET_PAGE))).toBe(false);
  });

  it('keeps watches when a page moves and refuses pages you cannot read', async () => {
    const { admin, eve } = await start();
    const page = await admin('GET', `/api/page?path=${PAGE}`);
    const moved = await admin('POST', '/api/page/move', {
      page_path: PAGE,
      new_path: 'wiki/eng/runbook-2.md',
      expected_revision: page.json.revision,
    });
    expect(moved.status).toBe(200);
    await tick();
    expect((await admin('GET', '/api/watch?path=wiki/eng/runbook-2.md')).json.watching).toBe(true);
    expect((await eve('PUT', '/api/watch', { page_path: SECRET_PAGE, watching: true })).status).toBe(403);
  });
});
