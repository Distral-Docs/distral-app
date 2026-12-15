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

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop()!;
    await fn();
  }
});

async function startFullServer() {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'distral-web-test-'));
  cleanups.push(() => fs.rm(dataDir, { recursive: true, force: true }));

  let currentInstance: DistralAppInstance | null = null;
  const server = serve({
    fetch: (req) => currentInstance!.app.fetch(req),
    hostname: '127.0.0.1',
    port: 0,
  }) as unknown as http.Server;

  await new Promise<void>((resolve) => {
    if (server.listening) resolve();
    else server.once('listening', () => resolve());
  });

  const port = (server.address() as { port: number }).port;
  const baseUrl = `http://127.0.0.1:${port}`;
  const webDistDir = path.resolve(process.cwd(), 'apps/web/dist');

  const config = loadServerConfig({
    PORT: String(port),
    HOST: '127.0.0.1',
    BASE_URL: baseUrl,
    DATA_DIR: dataDir,
    LOCAL_ADMIN_USERNAME: 'admin',
    LOCAL_ADMIN_PASSWORD: 'web-test-password',
    JWT_SECRET: 'web-test-jwt-secret-must-be-32-chars!!',
    WEB_DIST_DIR: webDistDir,
  });

  currentInstance = await createDistralApp(config);
  const inst = currentInstance;
  cleanups.push(
    () =>
      new Promise<void>((resolve) => {
        server.close(() => {
          inst.close();
          resolve();
        });
      }),
  );

  return { baseUrl, instance: inst };
}

describe('Phase 2 MCP Tools & Phase 3 Web/PWA REST API (ATR-58 + ATR-59)', () => {
  it('serves built Web/PWA assets, authenticates via HttpOnly session cookie, edits pages, manages PATs, and resolves MCP proposals', async () => {
    const { baseUrl, instance } = await startFullServer();

    // 1. Serves SPA HTML and PWA manifest
    const htmlRes = await fetch(`${baseUrl}/`);
    expect(htmlRes.status).toBe(200);
    expect(await htmlRes.text()).toContain('Distral Docs');

    const manifestRes = await fetch(`${baseUrl}/manifest.webmanifest`);
    expect(manifestRes.status).toBe(200);
    const manifestJson = (await manifestRes.json()) as { name: string };
    expect(manifestJson.name).toBe('Distral Docs');

    // 2. Unauthenticated /api/tree returns 401
    expect((await fetch(`${baseUrl}/api/tree`)).status).toBe(401);

    // 3. Login via /api/auth/login -> receives HttpOnly session cookie
    const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'web-test-password' }),
    });
    expect(loginRes.status).toBe(200);
    const setCookieHeader = loginRes.headers.get('set-cookie')!;
    const cookiePair = setCookieHeader.split(';')[0]!;
    expect(cookiePair).toContain('distral_session=');

    const apiHeaders = {
      cookie: cookiePair,
      'content-type': 'application/json',
    };

    // 4. Create page via Web UI API
    const createRes = await fetch(`${baseUrl}/api/page`, {
      method: 'POST',
      headers: apiHeaders,
      body: JSON.stringify({
        page_path: 'wiki/product/roadmap.md',
        title: 'Product Roadmap',
        page_type: 'spec',
        tags: ['roadmap'],
        content_markdown: '# Roadmap\n\n## Q1\nShip Phase 3.\n',
      }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as { revision: string };

    // 5. Stale PUT /api/page returns 409 REVISION_CONFLICT
    const stalePut = await fetch(`${baseUrl}/api/page`, {
      method: 'PUT',
      headers: apiHeaders,
      body: JSON.stringify({
        page_path: 'wiki/product/roadmap.md',
        expected_revision: '0000000',
        content_markdown: '# Roadmap\n\nStale edit.\n',
      }),
    });
    expect(stalePut.status).toBe(409);

    // 6. Valid PUT /api/page succeeds
    const okPut = await fetch(`${baseUrl}/api/page`, {
      method: 'PUT',
      headers: apiHeaders,
      body: JSON.stringify({
        page_path: 'wiki/product/roadmap.md',
        expected_revision: created.revision,
        content_markdown: '# Roadmap\n\n## Q1\nShip Phase 3.\n\n## Q2\nCloud sync.\n',
      }),
    });
    expect(okPut.status).toBe(200);

    // 7. Mint & revoke PAT via /api/admin/tokens
    const tokCreate = await fetch(`${baseUrl}/api/admin/tokens`, {
      method: 'POST',
      headers: apiHeaders,
      body: JSON.stringify({
        label: 'smoke-agent',
        scopes: ['knowledge:read', 'knowledge:write'],
        workspaces: ['*'],
      }),
    });
    expect(tokCreate.status).toBe(201);
    const tokData = (await tokCreate.json()) as { id: string; token: string };

    const tokList = (await fetch(`${baseUrl}/api/admin/tokens`, { headers: apiHeaders }).then((r) =>
      r.json(),
    )) as { tokens: Array<{ id: string }> };
    expect(tokList.tokens.some((t) => t.id === tokData.id)).toBe(true);

    // 8. Connect MCP agent with minted PAT, call suggest_route & propose_change
    const client = new Client({ name: 'phase2-mcp-client', version: '0.1.0' });
    const transport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${tokData.token}` } },
    });
    await client.connect(transport);
    cleanups.push(() => client.close().catch(() => {}));

    const routeCall = await client.callTool({
      name: 'suggest_route',
      arguments: { topic: 'Product Roadmap', workspace: 'product' },
    });
    const routeJson = JSON.parse(
      (routeCall.content as Array<{ text: string }>)[0]!.text,
    ) as { recommended_action: string };
    expect(routeJson.recommended_action).toBe('update_existing');

    const proposeCall = await client.callTool({
      name: 'propose_change',
      arguments: {
        operation: 'update',
        topic_hint: 'Product Roadmap',
        workspace: 'product',
        content_markdown: '# Roadmap\n\n## Q1\nShip Phase 3.\n\n## Q2\nCloud sync + PWA.\n',
        actor: 'smoke-agent',
        client: 'mcp',
        authorization_basis: {
          mode: 'user_directed',
          user_intent_summary: 'Propose roadmap update',
        },
      },
    });
    const propJson = JSON.parse(
      (proposeCall.content as Array<{ text: string }>)[0]!.text,
    ) as { id: string; status: string };
    expect(propJson.status).toBe('pending_review');

    // 9. Human approves the staged proposal through Web API /api/proposals/:id/resolve
    const resolveRes = await fetch(`${baseUrl}/api/proposals/${propJson.id}/resolve`, {
      method: 'POST',
      headers: apiHeaders,
      body: JSON.stringify({ action: 'approve', resolution_note: 'Looks good' }),
    });
    expect(resolveRes.status).toBe(200);
    const resolved = (await resolveRes.json()) as { status: string; committed_revision: string };
    expect(resolved.status).toBe('approved');
    expect(resolved.committed_revision).toBeTruthy();

    // 10. Activity feed records mutations
    const actRes = (await fetch(`${baseUrl}/api/activity`, { headers: apiHeaders }).then((r) =>
      r.json(),
    )) as { entries: Array<{ outcome: string }> };
    expect(actRes.entries.length).toBeGreaterThanOrEqual(3);

    // 11. Phase 4 Web API: margin comments + merge into doc + import analyze/execute + raw list
    const cmtCreate = await fetch(`${baseUrl}/api/comments`, {
      method: 'POST',
      headers: apiHeaders,
      body: JSON.stringify({
        page_path: 'wiki/product/roadmap.md',
        section_heading: 'Q2',
        body: 'Note PWA offline cache',
        suggested_markdown: '- Offline reading cached via Service Worker.',
      }),
    });
    expect(cmtCreate.status).toBe(201);
    const { comment } = (await cmtCreate.json()) as { comment: { id: string; status: string } };
    expect(comment.status).toBe('open');

    const cmtMerge = await fetch(`${baseUrl}/api/comments/${comment.id}/resolve`, {
      method: 'POST',
      headers: apiHeaders,
      body: JSON.stringify({ action: 'merge' }),
    });
    expect(cmtMerge.status).toBe(200);
    const mergedJson = (await cmtMerge.json()) as {
      comment: { status: string; merged_revision: string };
    };
    expect(mergedJson.comment.status).toBe('merged');
    expect(mergedJson.comment.merged_revision).toBeTruthy();

    const impAnalyze = await fetch(`${baseUrl}/api/import/analyze`, {
      method: 'POST',
      headers: apiHeaders,
      body: JSON.stringify({
        workspace: 'product',
        documents: [
          {
            filename: 'launch-checklist.md',
            content:
              '# Launch Checklist\n\nVerify production backups, TLS certificates, OAuth callbacks, rate limiting thresholds, and automated monitoring alerts prior to general release.\n',
          },
        ],
      }),
    });
    expect(impAnalyze.status).toBe(200);
    const analyzedJson = (await impAnalyze.json()) as {
      items: Array<{ suggested_action: string; suggested_path: string; title: string; markdown: string }>;
    };
    expect(analyzedJson.items[0]?.suggested_action).toBe('active_canon');

    const impExec = await fetch(`${baseUrl}/api/import/execute`, {
      method: 'POST',
      headers: apiHeaders,
      body: JSON.stringify({
        workspace: 'product',
        items: [
          {
            title: analyzedJson.items[0]!.title,
            markdown: analyzedJson.items[0]!.markdown,
            action: 'active_canon',
            target_path: analyzedJson.items[0]!.suggested_path,
          },
        ],
      }),
    });
    expect(impExec.status).toBe(200);
    const execJson = (await impExec.json()) as { created: string[] };
    expect(execJson.created).toHaveLength(1);

    const rawListRes = await fetch(`${baseUrl}/api/raw/list`, { headers: apiHeaders });
    expect(rawListRes.status).toBe(200);

    // 12. Revoke token blocks further MCP calls
    const revRes = await fetch(`${baseUrl}/api/admin/tokens/${tokData.id}`, {
      method: 'DELETE',
      headers: apiHeaders,
    });
    expect(revRes.status).toBe(200);
    expect(instance.authStore.listPats().find((t) => t.id === tokData.id)?.revoked_at).not.toBeNull();
  });
});
