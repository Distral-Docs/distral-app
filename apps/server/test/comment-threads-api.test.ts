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

const PASSWORD = 'comment-threads-password';
const PAGE = 'wiki/team/runbook.md';
const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()!();
});

async function start() {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'distral-threads-api-'));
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
      JWT_SECRET: 'comment-threads-jwt-secret-at-least-32-chars',
    }),
  );
  const app = inst;
  cleanups.push(() => new Promise<void>((resolve) => server.close(() => (app.close(), resolve()))));

  const login = await app.app.request('/api/auth/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: PASSWORD }),
  });
  const cookie = login.headers.get('set-cookie')!.split(';')[0]!;
  const call = async (method: string, url: string, body?: unknown) => {
    const res = await app.app.request(url, {
      method,
      headers: { cookie, 'content-type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, json: (await res.json()) as any };
  };
  return { app, baseUrl, call };
}

describe('comment threads over the web API and MCP', () => {
  it('replies, edits and names authors, people and agents alike', async () => {
    const { app, baseUrl, call } = await start();
    app.authStore.users.update(app.authStore.users.findBySubject('admin')!.id, { display_name: 'Atreya' });
    expect(
      (
        await call('POST', '/api/page', {
          page_path: PAGE,
          title: 'Runbook',
          page_type: 'runbook',
          content_markdown: '# Runbook\n\n## Restart\nRun the restart script.\n',
        })
      ).status,
    ).toBe(201);

    const root = await call('POST', '/api/comments', { page_path: PAGE, section_heading: 'Restart', body: 'Which script?' });
    expect(root.status).toBe(201);
    expect(root.json.comment).toMatchObject({ author: 'admin', author_name: 'Atreya', parent_id: null });

    // An agent joins the thread over MCP.
    const { token } = createPat(app.authStore, {
      label: 'Claude Code',
      subject: 'admin',
      scopes: ['knowledge:read', 'knowledge:write'],
      workspaces: ['*'],
      actorType: 'agent',
    });
    const client = new Client({ name: 'threads-test', version: '0.1.0' });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
        requestInit: { headers: { Authorization: `Bearer ${token}` } },
      }),
    );
    cleanups.push(() => client.close().catch(() => {}));
    const listed = (await client.callTool({ name: 'list_comments', arguments: { page_path: PAGE } })) as any;
    expect(JSON.parse(listed.content[0].text).threads[0].body).toBe('Which script?');
    const replied = (await client.callTool({
      name: 'add_comment',
      arguments: { reply_to: root.json.comment.id, body: 'scripts/restart.sh, added to the page.' },
    })) as any;
    expect(replied.isError).toBeFalsy();
    const missing = (await client.callTool({ name: 'add_comment', arguments: { body: 'where?' } })) as any;
    expect(missing.isError).toBe(true);

    const reply = await call('POST', '/api/comments', { parent_id: root.json.comment.id, body: 'Thanks!' });
    expect(reply.status).toBe(201);
    const edited = await call('PATCH', `/api/comments/${reply.json.comment.id}`, { body: 'Thanks, that works.' });
    expect(edited.json.comment.edited_at).toBeTruthy();

    const threads = await call('GET', `/api/comments?path=${encodeURIComponent(PAGE)}`);
    expect(threads.json.comments).toHaveLength(1);
    const [agentReply, personReply] = threads.json.comments[0].replies;
    expect(agentReply).toMatchObject({ author_type: 'agent', author_name: 'Atreya', author_client_name: 'Claude Code' });
    expect(personReply).toMatchObject({ author_type: 'human', body: 'Thanks, that works.', author_client_name: null });

    const one = await call('GET', `/api/comments/${agentReply.id}`);
    expect(one.json.thread.id).toBe(root.json.comment.id);

    // Agents close threads too, but cannot merge them into the page.
    const resolved = (await client.callTool({
      name: 'resolve_comment',
      arguments: { comment_id: root.json.comment.id, action: 'resolve' },
    })) as any;
    expect(JSON.parse(resolved.content[0].text).comment.status).toBe('resolved');
    const merge = (await client.callTool({
      name: 'resolve_comment',
      arguments: { comment_id: root.json.comment.id, action: 'merge' },
    })) as any;
    expect(merge.isError).toBe(true);

    const bad = await call('POST', '/api/comments', { body: 'no page or thread' });
    expect(bad.status).toBe(400);
  });
});
