import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { serve } from '@hono/node-server';
import { afterEach, describe, expect, it } from 'vitest';
import { createDistralApp, type DistralAppInstance } from '../src/app.js';
import { createPat } from '../src/auth/tokens.js';
import { loadServerConfig } from '../src/config.js';
import { runSync } from '../../../actions/sync-docs/sync-pr.mjs';

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()!();
});

async function startFixture() {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'distral-sync-action-'));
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
      LOCAL_ADMIN_PASSWORD: 'sync-action-password',
      JWT_SECRET: 'sync-action-jwt-secret-at-least-32-chars',
    }),
  );
  const app = inst;
  cleanups.push(
    () => new Promise<void>((resolve) => server.close(() => (app.close(), resolve()))),
  );

  const { token } = createPat(app.authStore, {
    label: 'gh-sync',
    subject: 'github-actions@test',
    scopes: ['knowledge:read', 'knowledge:write', 'admin'],
    workspaces: ['*'],
  });

  await app.knowledge.createPage(
    {
      subject: 'admin@test',
      clientId: 'test',
      scopes: ['knowledge:read', 'knowledge:write', 'admin'],
      workspaces: ['*'],
      authType: 'pat',
      actorType: 'human',
      role: 'owner',
    },
    {
      page_path: 'wiki/default/auth.md',
      title: 'Auth Service',
      page_type: 'architecture',
      content_markdown: '# Auth Service\n\nUses OAuth 2.1.',
      code_paths: ['Distral-Docs/demo:src/auth/**'],
      actor: 'admin@test',
      client: 'test',
      authorization_basis: { mode: 'user_directed', user_intent_summary: 'Seed auth page' },
    },
  );

  return { app, baseUrl, token };
}

describe('actions/sync-docs/sync-pr.mjs', () => {
  it('posts idempotent comments and proposals, skips unmatched files, and respects auto_sync_mode=off', async () => {
    const { app, baseUrl, token } = await startFixture();
    const baseEnv = {
      INPUT_DISTRAL_URL: baseUrl,
      INPUT_DISTRAL_TOKEN: token,
      INPUT_REPO: 'Distral-Docs/demo',
      INPUT_PR_NUMBER: '42',
      INPUT_PR_TITLE: 'Add PKCE rotation',
      INPUT_PR_URL: 'https://github.com/Distral-Docs/demo/pull/42',
      INPUT_COMMIT_SHA: 'abcdef1234567890',
      INPUT_FILES: 'src/auth/pkce.ts\npackage-lock.json',
      INPUT_INCLUDE_SEARCH_FALLBACK: 'false',
    };

    // Unmatched files -> no action
    const unmatched = await runSync({ ...baseEnv, INPUT_FILES: 'src/unrelated/foo.ts' });
    expect(unmatched.affected).toEqual([]);
    expect(unmatched.actions).toEqual([]);

    // Comment mode -> comments once, then skips duplicate
    const c1 = await runSync({ ...baseEnv, INPUT_MODE: 'comment' });
    expect(c1.actions).toEqual([{ page_path: 'wiki/default/auth.md', action: 'commented' }]);
    const c2 = await runSync({ ...baseEnv, INPUT_MODE: 'comment' });
    expect(c2.actions).toEqual([{ page_path: 'wiki/default/auth.md', action: 'skipped_duplicate_comment' }]);

    // Propose mode -> proposes once, then skips duplicate
    const p1 = await runSync({ ...baseEnv, INPUT_MODE: 'propose' });
    expect(p1.actions[0]).toMatchObject({ page_path: 'wiki/default/auth.md', action: 'proposed' });
    const p2 = await runSync({ ...baseEnv, INPUT_MODE: 'propose' });
    expect(p2.actions).toEqual([{ page_path: 'wiki/default/auth.md', action: 'skipped_duplicate_proposal' }]);

    // auto_sync_mode=off -> skips everything
    await app.knowledge.updateAutoSyncMode(
      {
        subject: 'admin@test',
        clientId: 'test',
        scopes: ['knowledge:read', 'knowledge:write', 'admin'],
        workspaces: ['*'],
        authType: 'pat',
        actorType: 'human',
        role: 'owner',
      },
      'off',
      'admin@test',
      'test',
    );
    const offRes = await runSync({ ...baseEnv, INPUT_MODE: 'comment' });
    expect(offRes.skipped).toBe('auto_sync_off');
    expect(offRes.actions).toEqual([]);
  });

  it('supports Day-1 auto fallback, GITHUB_STEP_SUMMARY, summary-only, and sticky pr-comment mode', async () => {
    const { app, baseUrl, token } = await startFixture();

    // Summary-only mode + GITHUB_STEP_SUMMARY output
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'distral-sync-sum-'));
    cleanups.push(() => fs.rm(tmpDir, { recursive: true, force: true }));
    const summaryFile = path.join(tmpDir, 'summary.md');

    const sumRes = await runSync({
      INPUT_DISTRAL_URL: `${baseUrl}/mcp`,
      INPUT_DISTRAL_TOKEN: token,
      INPUT_REPO: 'Distral-Docs/demo',
      INPUT_PR_NUMBER: '7',
      INPUT_PR_TITLE: 'Update PKCE',
      INPUT_FILES: 'src/auth/pkce.ts',
      INPUT_MODE: 'summary-only',
      INPUT_INCLUDE_SEARCH_FALLBACK: 'auto',
      GITHUB_STEP_SUMMARY: summaryFile,
    });
    expect(sumRes.affected).toEqual(['wiki/default/auth.md']);
    expect(sumRes.actions).toEqual([{ page_path: 'wiki/default/auth.md', action: 'listed' }]);
    const summaryText = await fs.readFile(summaryFile, 'utf8');
    expect(summaryText).toContain('### Distral Docs Sync');
    expect(summaryText).toContain('Auth Service');
    expect(summaryText).toContain('`listed`');

    // Mock GitHub API for sticky pr-comment creation and PATCH update
    const ghComments: Array<{ id: number; body: string }> = [];
    const requests: Array<{ method: string; url: string }> = [];
    const ghServer = http.createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk as Buffer);
      const raw = Buffer.concat(chunks).toString('utf8');
      requests.push({ method: req.method ?? '', url: req.url ?? '' });
      res.setHeader('content-type', 'application/json');
      if (req.method === 'GET') {
        res.end(JSON.stringify(ghComments));
        return;
      }
      if (req.method === 'POST') {
        const body = JSON.parse(raw) as { body: string };
        const created = { id: 101, body: body.body };
        ghComments.push(created);
        res.statusCode = 201;
        res.end(JSON.stringify(created));
        return;
      }
      if (req.method === 'PATCH') {
        const body = JSON.parse(raw) as { body: string };
        ghComments[0]!.body = body.body;
        res.end(JSON.stringify(ghComments[0]));
        return;
      }
      res.statusCode = 404;
      res.end('{}');
    });
    await new Promise<void>((resolve) => ghServer.listen(0, '127.0.0.1', () => resolve()));
    cleanups.push(() => new Promise<void>((resolve) => ghServer.close(() => resolve())));
    const ghAddr = ghServer.address();
    const ghUrl = `http://127.0.0.1:${typeof ghAddr === 'object' && ghAddr ? ghAddr.port : 0}`;

    const prEnv = {
      INPUT_DISTRAL_URL: baseUrl,
      INPUT_DISTRAL_TOKEN: token,
      INPUT_GITHUB_TOKEN: 'ghp_test',
      GITHUB_API_URL: ghUrl,
      INPUT_REPO: 'Distral-Docs/demo',
      INPUT_PR_NUMBER: '42',
      INPUT_PR_TITLE: 'Update PKCE',
      INPUT_FILES: 'src/auth/pkce.ts',
      INPUT_MODE: 'pr-comment',
      INPUT_INCLUDE_SEARCH_FALLBACK: 'auto',
    };

    const created = await runSync(prEnv);
    expect(created.actions[0]).toMatchObject({ action: 'pr_comment_created', comment_id: 101 });
    expect(ghComments[0]!.body).toContain('<!-- distral-docs-sync -->');
    expect(ghComments[0]!.body).toContain('Auth Service');

    const updated = await runSync(prEnv);
    expect(updated.actions[0]).toMatchObject({ action: 'pr_comment_updated', comment_id: 101 });
    expect(requests.some((r) => r.method === 'PATCH' && r.url.endsWith('/issues/comments/101'))).toBe(true);

    // Day-1 fallback: remove code_paths from auth.md so mapped_pages_count === 0
    const authPage = await app.knowledge.readPage(
      {
        subject: 'admin@test',
        clientId: 'test',
        scopes: ['knowledge:read', 'knowledge:write', 'admin'],
        workspaces: ['*'],
        authType: 'pat',
        actorType: 'human',
        role: 'owner',
      },
      { page_path: 'wiki/default/auth.md' },
    );
    await app.knowledge.updatePage(
      {
        subject: 'admin@test',
        clientId: 'test',
        scopes: ['knowledge:read', 'knowledge:write', 'admin'],
        workspaces: ['*'],
        authType: 'pat',
        actorType: 'human',
        role: 'owner',
      },
      {
        page_path: 'wiki/default/auth.md',
        expected_revision: authPage.revision,
        content_markdown: '# Auth Service\n\nUses OAuth 2.1.',
        code_paths: [],
        actor: 'admin@test',
        client: 'test',
        authorization_basis: { mode: 'user_directed', user_intent_summary: 'Clear code_paths' },
      },
    );

    const dayOneComment = await runSync({
      ...prEnv,
      INPUT_MODE: 'comment',
      INPUT_PR_NUMBER: '99',
      INPUT_FILES: 'src/auth/oauth.ts',
    });
    expect(dayOneComment.mapped_pages_count).toBe(0);
    expect(dayOneComment.actions).toEqual([{ page_path: 'wiki/default/auth.md', action: 'commented' }]);
    const commentsRes = await app.app.request('/api/comments?path=wiki/default/auth.md', {
      headers: { authorization: `Bearer ${token}` },
    });
    const commentsJson = (await commentsRes.json()) as { comments: Array<{ body: string }> };
    expect(commentsJson.comments.some((c) => c.body.includes('0 pages declare `code_paths` yet'))).toBe(true);
  });
});
