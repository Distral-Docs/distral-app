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
});
