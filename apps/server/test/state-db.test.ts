import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { AuditStore, CommentService, KnowledgeService, ProposalService } from '@distral/core';
import { createDistralApp, type DistralAppInstance } from '../src/app.js';
import { loadServerConfig } from '../src/config.js';

const PASSWORD = 'state-db-test-password';
const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()!();
});

async function tempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'distral-state-db-'));
  cleanups.push(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}

async function boot(dataDir: string): Promise<DistralAppInstance> {
  return createDistralApp(
    loadServerConfig({
      PORT: '0',
      HOST: '127.0.0.1',
      BASE_URL: 'http://127.0.0.1:3999',
      DATA_DIR: dataDir,
      LOCAL_ADMIN_USERNAME: 'admin',
      LOCAL_ADMIN_PASSWORD: PASSWORD,
      JWT_SECRET: 'state-db-test-jwt-secret-must-be-32-chars',
    }),
  );
}

async function session(app: DistralAppInstance) {
  const login = await app.app.request('/api/auth/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: PASSWORD }),
  });
  const cookie = login.headers.get('set-cookie')!.split(';')[0]!;
  return async (method: string, url: string, body?: unknown) => {
    const res = await app.app.request(url, {
      method,
      headers: { cookie, 'content-type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, json: (await res.json()) as any };
  };
}

async function removeIndexDb(dataDir: string) {
  for (const suffix of ['', '-wal', '-shm']) {
    await fs.rm(path.join(dataDir, `index.db${suffix}`), { force: true });
  }
}

describe('state.db keeps what the search index cannot rebuild', () => {
  it('keeps proposals, comments and the audit log when index.db is deleted', async () => {
    const dataDir = await tempDir();
    const first = await boot(dataDir);
    const call = await session(first);

    const page = await call('POST', '/api/page', {
      page_path: 'wiki/eng/plan.md',
      title: 'Plan',
      content_markdown: '# Plan\n\nShip it.\n',
    });
    expect(page.status).toBe(201);

    const proposal = await call('POST', '/api/proposals', {
      page_path: 'wiki/eng/plan.md',
      operation: 'update',
      expected_revision: page.json.revision,
      content_markdown: '# Plan\n\nShip it on Friday.\n',
      change_summary: 'Add a date',
    });
    expect(proposal.status).toBeLessThan(300);

    const comment = await call('POST', '/api/comments', {
      page_path: 'wiki/eng/plan.md',
      body: 'Which Friday?',
    });
    expect(comment.status).toBeLessThan(300);

    const before = await call('GET', '/api/activity');
    expect(before.status).toBe(200);
    first.close();

    await removeIndexDb(dataDir);
    await expect(fs.stat(path.join(dataDir, 'state.db'))).resolves.toBeTruthy();

    const second = await boot(dataDir);
    cleanups.push(() => second.close());
    const again = await session(second);

    const proposals = await again('GET', '/api/proposals');
    expect(proposals.json.proposals).toHaveLength(1);

    const comments = await again('GET', '/api/comments?path=wiki/eng/plan.md');
    expect(comments.json.comments).toHaveLength(1);
    expect(comments.json.comments[0].body).toBe('Which Friday?');

    const after = await again('GET', '/api/activity');
    expect(JSON.stringify(after.json)).toEqual(JSON.stringify(before.json));

    // The search index came back from Git.
    const search = await again('GET', '/api/search?q=ship');
    expect(search.status).toBe(200);
  });

  it('moves data from an older index.db into state.db once', async () => {
    const dataDir = await tempDir();

    // Write state the old way: every store on index.db.
    const seed = await boot(dataDir);
    const call = await session(seed);
    const page = await call('POST', '/api/page', {
      page_path: 'wiki/eng/old.md',
      title: 'Old',
      content_markdown: '# Old\n',
    });
    expect(page.status).toBe(201);
    const legacyDb = new DatabaseSync(path.join(dataDir, 'index.db'));
    const legacyKnowledge = seed.knowledge as KnowledgeService;
    new AuditStore(legacyDb).init();
    const legacyProposals = new ProposalService({ db: legacyDb, knowledge: legacyKnowledge });
    legacyProposals.init();
    const legacyComments = new CommentService({ db: legacyDb, knowledge: legacyKnowledge });
    legacyComments.init();
    legacyDb
      .prepare(
        `INSERT INTO page_comments (id, page_path, workspace, body, author, status, created_at)
         VALUES ('cmt_legacy', 'wiki/eng/old.md', 'eng', 'From before state.db', 'admin', 'open', '2026-12-01T00:00:00.000Z')`,
      )
      .run();
    legacyDb
      .prepare(
        `INSERT INTO audit_log (id, timestamp, actor, client, subject, operation, workspace, page_ids_json, page_paths_json, source_refs_json, outcome, summary)
         VALUES ('aud_legacy', '2026-12-01T00:00:00.000Z', 'admin', 'test', 'admin', 'update_page', 'eng', '[]', '["wiki/eng/old.md"]', '[]', 'committed', 'legacy entry')`,
      )
      .run();
    legacyDb.close();
    seed.close();
    // Simulate a data folder from before state.db.
    for (const suffix of ['', '-wal', '-shm']) {
      await fs.rm(path.join(dataDir, `state.db${suffix}`), { force: true });
    }

    const upgraded = await boot(dataDir);
    const after = await session(upgraded);
    const comments = await after('GET', '/api/comments?path=wiki/eng/old.md');
    expect(comments.json.comments.map((c: any) => c.id)).toContain('cmt_legacy');
    const activity = await after('GET', '/api/activity');
    expect(JSON.stringify(activity.json)).toContain('legacy entry');

    // Deleting a migrated comment must not bring it back on the next start.
    expect((await after('DELETE', '/api/comments/cmt_legacy')).status).toBe(200);
    upgraded.close();

    const restarted = await boot(dataDir);
    cleanups.push(() => restarted.close());
    const last = await session(restarted);
    const remaining = await last('GET', '/api/comments?path=wiki/eng/old.md');
    expect(remaining.json.comments.map((c: any) => c.id)).not.toContain('cmt_legacy');
  });
});
