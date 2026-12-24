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
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'distral-reviews-'));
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

describe('reviews of proposed changes', () => {
  it('asks reviewers, discusses the proposal, and tells the proposer how it ended', async () => {
    const { admin, bob, eve, tool } = await start();
    const propose = async (page_path: string, text: string, reviewers?: string[]) => {
      const read = await tool('read_page', { page_path });
      const res = await tool('propose_change', {
        operation: 'update',
        page_path,
        expected_revision: read.data.revision,
        content_markdown: `# Runbook\n\n${text}\n`,
        actor: 'claude-code',
        client: 'claude-code',
        change_summary: text,
        authorization_basis: { mode: 'user_directed', user_intent_summary: 'Suggest an edit' },
        ...(reviewers ? { reviewers } : {}),
      });
      expect(res.isError).toBe(false);
      expect(res.data.status).toBe('pending_review');
      return res.data;
    };
    const inbox = async (who: Call) => (await who('GET', '/api/notifications')).json.notifications;

    // Named reviewer: only Bob hears; Maya (the page's watcher) doesn't, as someone was asked.
    const p1 = await propose(PAGE, 'Shorter steps.', ['@bob']);
    expect((await inbox(bob))[0]).toMatchObject({ kind: 'review_requested', proposal_id: p1.id, actor_type: 'agent' });
    expect(await inbox(admin)).toHaveLength(0);

    // No reviewer named: the page's watchers hear.
    const p2 = await propose(PAGE, 'Longer steps.');
    expect((await inbox(admin))[0]).toMatchObject({ kind: 'proposal_created', proposal_id: p2.id });

    // No reviewer and no watchers: the workspace's owners and admins hear, so nothing waits unseen.
    await admin('PUT', '/api/watch', { page_path: SECRET_PAGE, watching: false });
    await admin('POST', '/api/notifications/read', { all: true });
    await propose(SECRET_PAGE, 'Clause 4 rewritten.');
    expect((await inbox(admin))[0]).toMatchObject({ kind: 'proposal_created', page_path: SECRET_PAGE });

    // Bob starts a discussion on p1: the agent that proposed it hears. It stays off the page's own threads.
    const thread = await bob('POST', '/api/comments', { proposal_id: p1.id, body: 'Why drop step two?' });
    expect(thread.status).toBe(201);
    expect(thread.json.comment.proposal_id).toBe(p1.id);
    const agentInbox = await tool('list_notifications', {});
    expect(agentInbox.data.notifications[0]).toMatchObject({ kind: 'proposal_comment', proposal_id: p1.id });
    expect((await bob('GET', `/api/comments?path=${PAGE}`)).json.comments).toHaveLength(0);
    const fromMcp = await tool('list_comments', { page_path: PAGE, proposal_id: p1.id });
    expect(fromMcp.data.threads).toHaveLength(1);

    // The agent answers in the thread; Bob hears it as a reply.
    await tool('add_comment', { reply_to: thread.json.comment.id, body: 'Step two duplicated step one.' });
    expect((await inbox(bob))[0]).toMatchObject({ kind: 'reply' });

    const review = (await admin('GET', `/api/proposals/${p1.id}/review`)).json;
    expect(review.author).toMatchObject({ kind: 'agent', name: 'Claude Code', on_behalf_of: 'Maya Chen' });
    expect(review.reviewers.map((r: any) => r.handle)).toEqual(['bob']);
    expect(review.threads[0].replies).toHaveLength(1);

    // Asking more reviewers: unknown handles and people who can't read the page are reported.
    const asked = await admin('POST', `/api/proposals/${p1.id}/reviewers`, { handles: ['eve', 'nobody'] });
    expect(asked.json).toMatchObject({ added: ['eve'], unknown: ['nobody'], cannot_read: [] });
    expect((await inbox(eve))[0]).toMatchObject({ kind: 'review_requested', actor_name: 'Maya Chen' });
    const pSecret = (await tool('list_proposals', { status: 'pending_review' })).data.proposals.find(
      (p: any) => p.target_path === SECRET_PAGE,
    );
    const denied = await admin('POST', `/api/proposals/${pSecret.id}/reviewers`, { handles: ['eve'] });
    expect(denied.json.cannot_read).toEqual(['eve']);

    // Bob rejects with a note: the agent and Eve hear, Bob doesn't.
    await bob('POST', `/api/proposals/${p1.id}/resolve`, { action: 'reject', resolution_note: 'Keep step two for now.' });
    const resolved = (await tool('list_notifications', {})).data.notifications[0];
    expect(resolved).toMatchObject({ kind: 'proposal_resolved', excerpt: 'Rejected: Keep step two for now. (Runbook)' });
    expect((await inbox(eve))[0].kind).toBe('proposal_resolved');
    expect((await inbox(bob)).some((n: any) => n.kind === 'proposal_resolved')).toBe(false);
    expect((await admin('POST', `/api/proposals/${p1.id}/reviewers`, { handles: ['bob'] })).status).toBe(400);

    // Removing a reviewer.
    const removed = await admin('DELETE', `/api/proposals/${p2.id}/reviewers`, { recipient: 'user:bob' });
    expect(removed.json.reviewers).toEqual([]);
  });

  it('discusses a proposal for a page that does not exist yet', async () => {
    const { admin, tool } = await start();
    const res = await tool('propose_change', {
      operation: 'create',
      page_path: 'wiki/eng/new-service.md',
      title: 'New service',
      page_type: 'spec',
      content_markdown: '# New service\n\nPlan.\n',
      actor: 'claude-code',
      client: 'claude-code',
      authorization_basis: { mode: 'user_directed', user_intent_summary: 'Draft a spec' },
    });
    expect(res.data.status).toBe('pending_review');
    const thread = await admin('POST', '/api/comments', { proposal_id: res.data.id, body: 'Name it after the team?' });
    expect(thread.status).toBe(201);
    expect(thread.json.comment.page_path).toBe('wiki/eng/new-service.md');
    await tick();
    expect((await tool('list_notifications', {})).data.notifications[0].kind).toBe('proposal_comment');
  });
});
