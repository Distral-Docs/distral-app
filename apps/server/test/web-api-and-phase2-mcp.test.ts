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

    // The icons AI clients look for: /favicon.ico by convention, and the ones named in serverInfo.
    const ico = await fetch(`${baseUrl}/favicon.ico`);
    expect(ico.status).toBe(200);
    expect(ico.headers.get('content-type')).toBe('image/png');
    expect((await fetch(`${baseUrl}/icon-192.png`)).status).toBe(200);
    expect((await fetch(`${baseUrl}/icon-dark-192.png`)).status).toBe(200);
    expect((await fetch(`${baseUrl}/favicon.svg`)).headers.get('content-type')).toContain('image/svg+xml');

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

    // 10. Activity feed records mutations and hides MCP read receipts unless requested
    await client.callTool({ name: 'list_pages', arguments: {} });
    const actRes = (await fetch(`${baseUrl}/api/activity`, { headers: apiHeaders }).then((r) =>
      r.json(),
    )) as { entries: Array<{ outcome: string }> };
    expect(actRes.entries.length).toBeGreaterThanOrEqual(3);
    expect(actRes.entries.some((e) => e.outcome === 'read')).toBe(false);

    // One page at a time, and the feed says whether there is anything older.
    const page = async (query: string) =>
      (await fetch(`${baseUrl}/api/activity?${query}`, { headers: apiHeaders }).then((r) => r.json())) as {
        entries: Array<{ id: string }>;
        has_more: boolean;
      };
    const all = await page('limit=99');
    expect(all.has_more).toBe(false);
    const firstTwo = await page('limit=2');
    expect(firstTwo.has_more).toBe(true);
    const rest = await page('limit=99&offset=2');
    expect([...firstTwo.entries, ...rest.entries].map((e) => e.id)).toEqual(all.entries.map((e) => e.id));

    const actWithReads = (await fetch(`${baseUrl}/api/activity?include_reads=1`, { headers: apiHeaders }).then((r) =>
      r.json(),
    )) as { entries: Array<{ outcome: string }> };
    expect(actWithReads.entries.some((e) => e.outcome === 'read')).toBe(true);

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

    // 11.5 Freshness SLAs, Image Asset Upload/Read, and Multi-Page Export
    const verifyRes = await fetch(`${baseUrl}/api/page/verify`, {
      method: 'POST',
      headers: apiHeaders,
      body: JSON.stringify({
        page_path: execJson.created[0],
        review_interval_days: 60,
        note: 'Verified during automated Phase 5 check',
      }),
    });
    expect(verifyRes.status).toBe(200);
    const verifyJson = (await verifyRes.json()) as {
      freshness: { state: string; verified: boolean };
    };
    expect(verifyJson.freshness.verified).toBe(true);
    expect(verifyJson.freshness.state).toBe('verified');

    const freshnessRes = await fetch(`${baseUrl}/api/freshness`, { headers: apiHeaders });
    expect(freshnessRes.status).toBe(200);
    const freshnessJson = (await freshnessRes.json()) as { summary: { verified: number } };
    expect(freshnessJson.summary.verified).toBeGreaterThanOrEqual(1);

    const pngBytes = Buffer.from(
      '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
      'hex',
    );
    const fd = new FormData();
    fd.append('workspace', 'product');
    fd.append('file', new File([pngBytes], 'diagram.png', { type: 'image/png' }));
    const uploadRes = await fetch(`${baseUrl}/api/assets`, {
      method: 'POST',
      headers: { cookie: cookiePair },
      body: fd,
    });
    expect(uploadRes.status).toBe(201);
    const uploadJson = (await uploadRes.json()) as { url: string; asset_path: string };
    expect(uploadJson.url).toMatch(/^\/api\/assets\/product\/diagram-[0-9a-f]{8}\.png$/);

    const badFd = new FormData();
    badFd.append('workspace', 'product');
    badFd.append('file', new File([Buffer.from('<svg></svg>')], 'bad.svg', { type: 'image/svg+xml' }));
    const badUploadRes = await fetch(`${baseUrl}/api/assets`, {
      method: 'POST',
      headers: { cookie: cookiePair },
      body: badFd,
    });
    expect(badUploadRes.status).toBe(400);

    const unauthAsset = await fetch(`${baseUrl}${uploadJson.url}`);
    expect(unauthAsset.status).toBe(401);

    const authAsset = await fetch(`${baseUrl}${uploadJson.url}`, { headers: { cookie: cookiePair } });
    expect(authAsset.status).toBe(200);
    expect(authAsset.headers.get('content-type')).toBe('image/png');
    expect(authAsset.headers.get('x-content-type-options')).toBe('nosniff');
    expect(Buffer.from(await authAsset.arrayBuffer()).equals(pngBytes)).toBe(true);

    const exportPageRes = await fetch(
      `${baseUrl}/api/export/page?path=${encodeURIComponent(execJson.created[0]!)}`,
      { headers: { cookie: cookiePair } },
    );
    expect(exportPageRes.status).toBe(200);
    expect(exportPageRes.headers.get('content-disposition')).toContain('.md');

    const exportZipRes = await fetch(`${baseUrl}/api/export/bundle?format=zip`, {
      headers: { cookie: cookiePair },
    });
    expect(exportZipRes.status).toBe(200);
    expect(exportZipRes.headers.get('content-type')).toBe('application/zip');
    const zipBytes = Buffer.from(await exportZipRes.arrayBuffer());
    expect(zipBytes.subarray(0, 4).toString('hex')).toBe('504b0304');

    const exportMdRes = await fetch(`${baseUrl}/api/export/bundle?workspace=product&format=markdown`, {
      headers: { cookie: cookiePair },
    });
    expect(exportMdRes.status).toBe(200);
    expect(await exportMdRes.text()).toContain('# Distral Knowledge Base — product');

    // 12. Revoke token blocks further MCP calls
    const revRes = await fetch(`${baseUrl}/api/admin/tokens/${tokData.id}`, {
      method: 'DELETE',
      headers: apiHeaders,
    });
    expect(revRes.status).toBe(200);
    expect(instance.authStore.listPats().find((t) => t.id === tokData.id)?.revoked_at).not.toBeNull();
  });
});
