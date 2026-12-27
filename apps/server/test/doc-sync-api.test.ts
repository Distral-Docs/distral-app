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

const PASSWORD = 'doc-sync-api-password';
const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()!();
});

async function startServer() {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'distral-doc-sync-api-'));
  cleanups.push(() => fs.rm(dataDir, { recursive: true, force: true }));
  let inst: DistralAppInstance | null = null;
  const server = serve({
    fetch: (req) => inst!.app.fetch(req),
    hostname: '127.0.0.1',
    port: 0,
  }) as unknown as http.Server;
  await new Promise<void>((resolve) =>
    server.listening ? resolve() : server.once('listening', () => resolve()),
  );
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
      JWT_SECRET: 'doc-sync-api-jwt-secret-at-least-32-chars',
    }),
  );
  const app = inst;
  cleanups.push(
    () => new Promise<void>((resolve) => server.close(() => (app.close(), resolve()))),
  );

  const login = await app.app.request('/api/auth/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: PASSWORD }),
  });
  const cookie = login.headers.get('set-cookie')!.split(';')[0]!;
  return { app, baseUrl, cookie };
}

describe('doc sync REST API and MCP find_affected_pages', () => {
  it('supports code_paths on pages, sources on proposals, sync policy gating, and find_affected_pages over MCP', async () => {
    const { app, baseUrl, cookie } = await startServer();

    // 1. Create page with code_paths via REST
    const createRes = await app.app.request('/api/page', {
      method: 'POST',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({
        page_path: 'wiki/default/auth-arch.md',
        title: 'Authentication Architecture',
        page_type: 'architecture',
        content_markdown: '# Authentication Architecture\n\nHandles OAuth and PKCE.',
        code_paths: ['Distral-Docs/demo-repo:src/auth/**'],
      }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as { page_path: string; revision: string };

    // 2. Read back and update code_paths via PUT /api/page
    const readRes = await app.app.request('/api/page?path=wiki/default/auth-arch.md', {
      headers: { cookie },
    });
    const readJson = (await readRes.json()) as { frontmatter: { code_paths: string[] } };
    expect(readJson.frontmatter.code_paths).toEqual(['Distral-Docs/demo-repo:src/auth/**']);

    const updateRes = await app.app.request('/api/page', {
      method: 'PUT',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({
        page_path: created.page_path,
        expected_revision: created.revision,
        content_markdown: '# Authentication Architecture\n\nHandles OAuth 2.1 and PKCE.',
        code_paths: ['demo-repo:src/auth/**'],
      }),
    });
    expect(updateRes.status).toBe(200);
    const updated = (await updateRes.json()) as { revision: string };

    // 3. Reader PAT can call POST /api/sync/affected and GET /api/sync/policy, NOT PUT /api/admin/sync-policy
    const { token: readerToken } = createPat(app.authStore, {
      label: 'ci-reader',
      subject: 'ci@test',
      scopes: ['knowledge:read'],
      workspaces: ['*'],
    });
    const affectedRes = await app.app.request('/api/sync/affected', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${readerToken}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        repo: 'Distral-Docs/demo-repo',
        files: ['src/auth/oidc.ts'],
        include_search_fallback: 'auto',
      }),
    });
    expect(affectedRes.status).toBe(200);
    const affected = (await affectedRes.json()) as {
      auto_sync_mode: string;
      mapped_pages_count: number;
      affected: Array<{ page_path: string; matched_by: string }>;
    };
    expect(affected.auto_sync_mode).toBe('direct_when_in_scope');
    expect(affected.mapped_pages_count).toBe(1);
    expect(affected.affected).toHaveLength(1);
    expect(affected.affected[0]).toMatchObject({
      page_path: 'wiki/default/auth-arch.md',
      matched_by: 'code_path',
    });

    const policyRes = await app.app.request('/api/sync/policy', {
      headers: { authorization: `Bearer ${readerToken}` },
    });
    expect(policyRes.status).toBe(200);
    expect(await policyRes.json()).toEqual({
      auto_sync_mode: 'direct_when_in_scope',
      mapped_pages: 1,
      total_pages: 2, // includes seeded wiki/index.md
    });

    const forbiddenAdmin = await app.app.request('/api/admin/sync-policy', {
      method: 'PUT',
      headers: {
        authorization: `Bearer ${readerToken}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ auto_sync_mode: 'off' }),
    });
    expect(forbiddenAdmin.status).toBe(403);

    // 4. Admin can update sync policy
    const setPolicyRes = await app.app.request('/api/admin/sync-policy', {
      method: 'PUT',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ auto_sync_mode: 'propose' }),
    });
    expect(setPolicyRes.status).toBe(200);
    expect(await setPolicyRes.json()).toEqual({ auto_sync_mode: 'propose' });

    // 5. POST /api/proposals persists structured sources
    const propRes = await app.app.request('/api/proposals', {
      method: 'POST',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({
        operation: 'update',
        page_path: created.page_path,
        expected_revision: updated.revision,
        content_markdown: '# Authentication Architecture\n\nUpdated from PR #42.',
        change_summary: 'Sync PR #42',
        sources: [{ type: 'pr', ref: 'Distral-Docs/demo-repo#42', title: 'Update OIDC' }],
      }),
    });
    expect(propRes.status).toBe(201);
    const prop = (await propRes.json()) as {
      operation: string;
      payload: { sources?: Array<{ ref: string }> };
    };
    expect(prop.payload.sources).toEqual([
      { type: 'pr', ref: 'Distral-Docs/demo-repo#42', title: 'Update OIDC' },
    ]);

    // 6. MCP find_affected_pages returns exact match + audit_receipt
    const client = new Client({ name: 'sync-test', version: '1.0.0' });
    const transport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
      requestInit: { headers: { authorization: `Bearer ${readerToken}` } },
    });
    await client.connect(transport);
    cleanups.push(() => client.close());

    const callRes = await client.callTool({
      name: 'find_affected_pages',
      arguments: {
        repo: 'Distral-Docs/demo-repo',
        files: ['src/auth/pkce.ts'],
        include_search_fallback: false,
      },
    });
    const payload = JSON.parse(
      ((callRes.content as Array<{ text: string }>)[0]!).text,
    ) as {
      auto_sync_mode: string;
      affected: Array<{ page_path: string; matched_by: string }>;
      audit_receipt?: { receipt_id: string };
    };
    expect(payload.auto_sync_mode).toBe('propose');
    expect(payload.affected[0]).toMatchObject({
      page_path: 'wiki/default/auth-arch.md',
      matched_by: 'code_path',
    });
    expect(payload.audit_receipt?.receipt_id).toBeTruthy();
  });

  it('shows reviewers which model wrote a proposed update, when the client says so', async () => {
    const { app, cookie } = await startServer();
    const send = async (route: string, body: object) =>
      (await app.app.request(route, { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify(body) })).json() as Promise<any>;
    const page = await send('/api/page', { page_path: 'wiki/default/limits.md', title: 'Limits', content_markdown: '# Limits\n\nTen.\n' });
    const update = { operation: 'update', page_path: 'wiki/default/limits.md', expected_revision: page.revision, content_markdown: '# Limits\n\nTwenty.\n' };

    const written = await send('/api/proposals', { ...update, drafted_with: 'anthropic/some-model' });
    expect(written.provider_metadata).toEqual({
      mode: 'llm_assisted',
      provider: 'anthropic',
      model: 'some-model',
      data_flow_disclosure: 'client:drafted_with:anthropic/some-model',
    });
    expect((await send('/api/proposals', { ...update, drafted_with: 'house-model' })).provider_metadata).toEqual({
      mode: 'llm_assisted',
      model: 'house-model',
      data_flow_disclosure: 'client:drafted_with:house-model',
    });
    expect((await send('/api/proposals', update)).provider_metadata.mode).toBe('deterministic');
  });
});
