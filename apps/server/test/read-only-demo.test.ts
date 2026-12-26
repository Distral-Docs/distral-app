import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createDistralApp, type DistralAppInstance } from '../src/app.js';
import { loadServerConfig } from '../src/config.js';

const tempDirs: string[] = [];
const apps: DistralAppInstance[] = [];

async function makeDemoApp() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'distral-demo-test-'));
  tempDirs.push(dataDir);
  const config = loadServerConfig({
    DATA_DIR: dataDir,
    BASE_URL: 'https://demo.distral.app',
    READ_ONLY_DEMO: 'true',
  });
  const instance = await createDistralApp(config);
  apps.push(instance);
  // Seed one page directly via KnowledgeService (human owner) so reads have content.
  await instance.knowledge.createPage(
    {
      subject: 'seeder',
      clientId: 'test',
      scopes: ['knowledge:read', 'knowledge:write', 'admin'],
      workspaces: ['*'],
      authType: 'oauth',
      actorType: 'human',
      role: 'owner',
    },
    {
      page_path: 'wiki/engineering/sample.md',
      title: 'Sample Architecture',
      workspace: 'engineering',
      page_type: 'architecture',
      content_markdown: '# Sample Architecture\n\nRead-only demo content.',
      actor: 'seeder',
      client: 'test',
      authorization_basis: { mode: 'user_directed', user_intent_summary: 'Seed test page' },
    },
  );
  return instance;
}

afterEach(() => {
  while (apps.length > 0) apps.pop()!.close();
  while (tempDirs.length > 0) fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

describe('READ_ONLY_DEMO mode', () => {
  it('reports read_only_demo on /health and returns a demo viewer principal on /api/auth/me', async () => {
    const { app } = await makeDemoApp();

    const health = (await (await app.request('/health')).json()) as Record<string, unknown>;
    expect(health.read_only_demo).toBe(true);

    const meRes = await app.request('/api/auth/me');
    expect(meRes.status).toBe(200);
    const me = (await meRes.json()) as {
      authenticated: boolean;
      read_only_demo: boolean;
      principal: { role: string; scopes: string[] };
    };
    expect(me.authenticated).toBe(true);
    expect(me.read_only_demo).toBe(true);
    expect(me.principal.role).toBe('viewer');
    expect(me.principal.scopes).toEqual(['knowledge:read']);
  });

  it('allows unauthenticated web read endpoints and refuses mutations, admin, shares, and OAuth', async () => {
    const { app } = await makeDemoApp();

    const treeRes = await app.request('/api/tree');
    expect(treeRes.status).toBe(200);
    const treeText = await treeRes.text();
    expect(treeText).toContain('wiki/engineering/sample.md');

    const pageRes = await app.request('/api/page?path=wiki/engineering/sample.md');
    expect(pageRes.status).toBe(200);

    for (const req of [
      new Request('http://localhost/api/page', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ page_path: 'wiki/evil.md', title: 'Evil', content_markdown: 'nope' }),
      }),
      new Request('http://localhost/api/page', { method: 'PUT', body: '{}' }),
      new Request('http://localhost/api/auth/login', { method: 'POST', body: '{}' }),
      new Request('http://localhost/api/auth/logout', { method: 'POST' }),
      new Request('http://localhost/api/comments/cmt_1', { method: 'DELETE' }),
      new Request('http://localhost/api/admin/tokens', { method: 'GET' }),
      new Request('http://localhost/api/admin/users', { method: 'GET' }),
      new Request('http://localhost/api/shares', { method: 'GET' }),
      new Request('http://localhost/oauth/authorize', { method: 'GET' }),
      new Request('http://localhost/oauth/register', { method: 'POST', body: '{}' }),
    ]) {
      const res = await app.request(req);
      expect(res.status, `${req.method} ${new URL(req.url).pathname}`).toBe(403);
      const body = (await res.json()) as { code: string };
      expect(body.code).toBe('READ_ONLY_DEMO');
    }
  });

  it('serves only read-only MCP tools without authentication and rejects write tools', async () => {
    const { app } = await makeDemoApp();
    const mcpPost = (payload: unknown) =>
      app.request('/mcp', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify(payload),
      });

    const listRes = await mcpPost({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} });
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as { result: { tools: Array<{ name: string }> } };
    const names = listBody.result.tools.map((t) => t.name).sort();
    expect(names).toEqual([
      'explain_claim',
      'extract_actions',
      'find_affected_pages',
      'get_revision',
      'get_schema',
      'list_comments',
      'list_freshness',
      'list_import_sources',
      'list_pages',
      'list_proposals',
      'list_trash',
      'query_knowledge',
      'read_page',
      'search_knowledge',
      'suggest_route',
    ]);

    const searchRes = await mcpPost({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'search_knowledge', arguments: { query: 'Sample Architecture' } },
    });
    expect(searchRes.status).toBe(200);
    const searchText = await searchRes.text();
    expect(searchText).toContain('wiki/engineering/sample.md');

    for (const [id, name, args] of [
      [
        3,
        'create_page',
        {
          page_path: 'wiki/nope.md',
          title: 'Nope',
          content_markdown: 'Should fail',
          actor: 'anon',
          client: 'test',
          authorization_basis: { mode: 'user_directed', user_intent_summary: 'Attempt write' },
        },
      ],
      [
        4,
        'ingest_observation',
        {
          source_kind: 'ai_agent',
          raw_text: 'Should be rejected in demo mode',
          authorization_basis: { mode: 'user_directed', user_intent_summary: 'Attempt ingest' },
        },
      ],
      [
        5,
        'reconcile_claims',
        {
          action: 'list_conflicts',
        },
      ],
    ] as const) {
      const deniedRes = await mcpPost({
        jsonrpc: '2.0',
        id,
        method: 'tools/call',
        params: { name, arguments: args },
      });
      const deniedBody = (await deniedRes.json()) as {
        error?: { message: string };
        result?: { isError?: boolean };
      };
      expect(Boolean(deniedBody.error || deniedBody.result?.isError), name).toBe(true);
    }
  });
});
