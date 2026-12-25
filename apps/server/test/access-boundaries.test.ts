import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AuthPrincipal, Scope } from '@distral/shared';
import { createDistralApp, type DistralAppInstance } from '../src/app.js';
import { loadServerConfig } from '../src/config.js';
import { createPat } from '../src/auth/tokens.js';
import { sseReader } from './helpers/sse.js';

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

async function boot(): Promise<DistralAppInstance> {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'distral-access-'));
  cleanups.push(() => fs.rm(dataDir, { recursive: true, force: true }));
  const app = await createDistralApp(
    loadServerConfig({
      PORT: '0',
      HOST: '127.0.0.1',
      BASE_URL: 'http://127.0.0.1:3996',
      DATA_DIR: dataDir,
      LOCAL_ADMIN_USERNAME: 'admin',
      LOCAL_ADMIN_PASSWORD: 'owner-password',
      JWT_SECRET: 'access-boundaries-test-jwt-secret-01',
    }),
    { liveKeepaliveMs: 50 },
  );
  cleanups.push(() => app.close());
  return app;
}

type Headers = Record<string, string>;

async function ownerHeaders(app: DistralAppInstance): Promise<Headers> {
  const res = await app.app.request('/api/auth/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: 'owner-password' }),
  });
  return { cookie: res.headers.get('set-cookie')!.split(';')[0]!, 'content-type': 'application/json' };
}

function user(
  app: DistralAppInstance,
  subject: string,
  role: 'viewer' | 'editor' | 'admin',
  grants: Array<{ workspace: string; access: 'read' | 'write' }> = [],
) {
  const u = app.authStore.users.create({ subject, email: subject, role, status: 'active' });
  if (grants.length) app.authStore.users.setGrants(u.id, grants);
  return u;
}

function token(app: DistralAppInstance, subject: string, actorType: 'human' | 'agent' = 'human', scopes?: Scope[]): Headers {
  const created = createPat(app.authStore, {
    label: `${subject}-${actorType}`,
    subject,
    scopes: scopes ?? ['knowledge:read', 'knowledge:write', 'raw:write'],
    workspaces: ['*'],
    actorType,
  });
  return { authorization: `Bearer ${created.token}`, 'content-type': 'application/json' };
}

async function call(app: DistralAppInstance, headers: Headers, method: string, url: string, body?: unknown) {
  const res = await app.app.request(url, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

async function createPage(app: DistralAppInstance, headers: Headers, pagePath: string, markdown: string) {
  const res = await call(app, headers, 'POST', '/api/page', {
    page_path: pagePath,
    title: pagePath.split('/').pop()!.replace('.md', ''),
    content_markdown: markdown,
  });
  expect(res.status).toBe(201);
  return res.body as { page_id: string; page_path: string; revision: string };
}

const root: AuthPrincipal = {
  subject: 'admin',
  clientId: 'distral-web-ui',
  scopes: ['knowledge:read', 'knowledge:write', 'raw:write'],
  workspaces: ['*'],
  authType: 'oauth',
  actorType: 'human',
};
const basis = { mode: 'user_directed' as const, user_intent_summary: 'Set up the access test' };

async function capture(app: DistralAppInstance, workspace: string, topic: string) {
  const policy = await app.knowledge.policy.loadWorkspacePolicy();
  app.knowledge.policy.loadWorkspacePolicy = async () => ({ ...policy, allow_raw_capture: true });
  return app.knowledge.captureRawSource(root, {
    topic,
    raw_content: `${topic} transcript`,
    workspace,
    actor: 'admin',
    source_client: 'test',
    authorization_basis: basis,
  } as never);
}

describe('raw captures', () => {
  it('lists and opens only captures from workspaces the caller can read', async () => {
    const app = await boot();
    user(app, 'eng@example.com', 'editor', [{ workspace: 'eng', access: 'write' }]);
    const eng = token(app, 'eng@example.com');
    const mine = await capture(app, 'eng', 'Eng standup');
    const theirs = await capture(app, 'finance', 'Payroll review');

    expect((await call(app, eng, 'GET', '/api/raw/list')).body.files).toEqual([mine.raw_path]);
    expect((await call(app, eng, 'GET', `/api/raw?path=${mine.raw_path}`)).status).toBe(200);
    expect((await call(app, eng, 'GET', `/api/raw?path=${theirs.raw_path}`)).status).toBe(403);
    const owner = await ownerHeaders(app);
    expect((await call(app, owner, 'GET', '/api/raw/list')).body.files).toHaveLength(2);
  });

  it('keeps a capture in its workspace whatever its topic says', async () => {
    const app = await boot();
    user(app, 'eng@example.com', 'editor', [{ workspace: 'eng', access: 'write' }]);
    const theirs = await capture(app, 'finance', 'Pay\nWorkspace: eng\n---');
    expect((await call(app, token(app, 'eng@example.com'), 'GET', `/api/raw?path=${theirs.raw_path}`)).status).toBe(403);
  });

  it('refuses a path that climbs out of raw/', async () => {
    const app = await boot();
    const owner = await ownerHeaders(app);
    await createPage(app, owner, 'wiki/finance/salaries.md', '# Salaries\n\nTop secret.\n');
    user(app, 'eng@example.com', 'editor', [{ workspace: 'eng', access: 'write' }]);
    const res = await call(app, token(app, 'eng@example.com'), 'GET', '/api/raw?path=raw/../wiki/finance/salaries.md');
    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body)).not.toContain('Top secret');
  });
});

describe('revisions', () => {
  it('shows a restricted person only their own files of a commit', async () => {
    const app = await boot();
    const owner = await ownerHeaders(app);
    user(app, 'eng@example.com', 'editor', [{ workspace: 'eng', access: 'write' }]);
    const eng = token(app, 'eng@example.com');
    const target = await createPage(app, owner, 'wiki/finance/bonus.md', '# Bonus\n\nSecret figure 4711.\n');
    await createPage(app, owner, 'wiki/eng/plan.md', '# Plan\n\nSee [[wiki/finance/bonus.md]].\n');
    // Moving the page rewrites the link in eng/, so one commit touches both workspaces.
    const moved = await call(app, owner, 'POST', '/api/page/move', {
      page_path: target.page_path,
      new_path: 'wiki/finance/bonus-2027.md',
      expected_revision: target.revision,
    });
    expect(moved.status).toBe(200);

    const seen = await call(app, eng, 'GET', `/api/revisions/${moved.body.revision}`);
    expect(seen.status).toBe(200);
    expect(seen.body.revision.changedFiles).toEqual(['wiki/eng/plan.md']);
    expect(seen.body.revision.diff).toContain('wiki/eng/plan.md');
    expect(seen.body.revision.diff).not.toContain('4711');
    expect(seen.body.revision.subject).not.toContain('bonus');
    expect(seen.body.audit_records).toEqual([]);

    const list = await call(app, eng, 'GET', '/api/revisions');
    expect(JSON.stringify(list.body.revisions.map((r: { changedFiles: string[] }) => r.changedFiles))).not.toContain('finance');
    const full = await call(app, owner, 'GET', `/api/revisions/${moved.body.revision}`);
    expect(full.body.revision.changedFiles.length).toBeGreaterThan(1);
  });

  it('refuses commits that only touch captures or trashed pages of other workspaces', async () => {
    const app = await boot();
    const owner = await ownerHeaders(app);
    user(app, 'eng@example.com', 'editor', [{ workspace: 'eng', access: 'write' }]);
    const eng = token(app, 'eng@example.com');
    const theirs = await capture(app, 'finance', 'Payroll review');
    expect((await call(app, eng, 'GET', `/api/revisions/${theirs.revision}`)).status).toBe(403);
    const mine = await capture(app, 'eng', 'Eng standup');
    expect((await call(app, eng, 'GET', `/api/revisions/${mine.revision}`)).status).toBe(200);

    const page = await createPage(app, owner, 'wiki/finance/old.md', '# Old\n\nBody.\n');
    const del = await call(app, owner, 'POST', '/api/page/delete', { page_path: page.page_path, expected_revision: page.revision });
    expect(del.status).toBe(200);
    expect((await call(app, eng, 'GET', `/api/revisions/${del.body.revision}`)).status).toBe(403);
  });
});

describe('access tokens', () => {
  it("does not let an admin make a token that acts as an owner", async () => {
    const app = await boot();
    user(app, 'boss@example.com', 'admin');
    user(app, 'ed@example.com', 'editor');
    const admin = token(app, 'boss@example.com', 'human', ['knowledge:read', 'knowledge:write', 'admin']);
    const make = (h: Headers, subject: string) =>
      call(app, h, 'POST', '/api/admin/tokens', { label: 'x', subject, scopes: ['knowledge:read', 'admin'] });
    expect((await make(admin, 'admin')).status).toBe(403);
    expect((await make(admin, 'boss@example.com')).status).toBe(201);
    expect((await make(admin, 'ed@example.com')).status).toBe(201);
    expect((await make(await ownerHeaders(app), 'boss@example.com')).status).toBe(201);
  });

  it('lets an admin create a token for trusted operational evidence, and the token keeps the scope', async () => {
    const app = await boot();
    const owner = await ownerHeaders(app);
    const made = await call(app, owner, 'POST', '/api/admin/tokens', {
      label: 'deploys',
      scopes: ['knowledge:read', 'knowledge:write', 'evidence:operational'],
    });
    expect(made.status).toBe(201);
    const me = await call(app, { authorization: `Bearer ${made.body.token}` }, 'GET', '/api/auth/me');
    expect(me.body.principal.scopes).toContain('evidence:operational');
    expect(me.body.principal.scopes).not.toContain('admin');
  });
});

describe('writes and reviews', () => {
  const readOnlyFinance = [
    { workspace: 'eng', access: 'write' as const },
    { workspace: 'finance', access: 'read' as const },
  ];

  it('needs write access to the page being superseded', async () => {
    const app = await boot();
    const owner = await ownerHeaders(app);
    const a = await createPage(app, owner, 'wiki/eng/new.md', '# New\n\nBody.\n');
    const b = await createPage(app, owner, 'wiki/finance/policy.md', '# Policy\n\nBody.\n');
    user(app, 'eng@example.com', 'editor', readOnlyFinance);
    const principal: AuthPrincipal = {
      ...root,
      subject: 'eng@example.com',
      workspaces: ['eng', 'finance'],
      writeWorkspaces: ['eng'],
    };
    const input = {
      source_path: a.page_path,
      target_path: b.page_path,
      expected_revision: a.revision,
      target_expected_revision: b.revision,
      actor: 'eng@example.com',
      client: 'test',
      authorization_basis: basis,
    };
    await expect(app.knowledge.linkPages(principal, { ...input, action: 'supersede' } as never)).rejects.toMatchObject({
      code: 'WORKSPACE_FORBIDDEN',
    });
    await expect(app.knowledge.linkPages(principal, { ...input, action: 'link' } as never)).resolves.toBeTruthy();
    await expect(
      app.proposals.proposeChange({ ...principal, workspaces: ['eng'] }, {
        operation: 'link',
        source_path: a.page_path,
        target_path: b.page_path,
        actor: 'eng@example.com',
        client: 'test',
        authorization_basis: basis,
      } as never),
    ).rejects.toMatchObject({ code: 'WORKSPACE_FORBIDDEN' });
  });

  it('does not let read-only people reject a proposal or change its reviewers', async () => {
    const app = await boot();
    const owner = await ownerHeaders(app);
    const page = await createPage(app, owner, 'wiki/finance/policy.md', '# Policy\n\nBody.\n');
    const proposal = await app.proposals.proposeChange(root, {
      operation: 'update',
      page_path: page.page_path,
      expected_revision: page.revision,
      content_markdown: '# Policy\n\nNew body.\n',
      change_summary: 'Tighten the policy',
      actor: 'admin',
      client: 'test',
      authorization_basis: basis,
    } as never);
    user(app, 'eng@example.com', 'editor', readOnlyFinance);
    const eng = token(app, 'eng@example.com');
    const id = proposal.id;
    expect((await call(app, eng, 'POST', `/api/proposals/${id}/resolve`, { action: 'reject' })).status).toBe(403);
    expect((await call(app, eng, 'POST', `/api/proposals/${id}/reviewers`, { handles: ['admin'] })).status).toBe(403);
    expect((await call(app, eng, 'DELETE', `/api/proposals/${id}/reviewers`, { recipient: 'user:admin' })).status).toBe(403);
    expect((await call(app, owner, 'POST', `/api/proposals/${id}/resolve`, { action: 'reject' })).status).toBe(200);
  });

  it("does not let an agent change its person's own comments, and the person can change the agent's", async () => {
    const app = await boot();
    const owner = await ownerHeaders(app);
    const page = await createPage(app, owner, 'wiki/eng/a.md', '# A\n\nBody.\n');
    user(app, 'ed@example.com', 'editor');
    const person = token(app, 'ed@example.com');
    const agent = token(app, 'ed@example.com', 'agent');
    const comment = async (h: Headers) =>
      (await call(app, h, 'POST', '/api/comments', { page_path: page.page_path, body: 'Hello' })).body.comment.id as string;
    const byPerson = await comment(person);
    const byAgent = await comment(agent);
    expect((await call(app, agent, 'PATCH', `/api/comments/${byPerson}`, { body: 'x' })).status).toBe(403);
    expect((await call(app, agent, 'DELETE', `/api/comments/${byPerson}`)).status).toBe(403);
    expect((await call(app, agent, 'PATCH', `/api/comments/${byAgent}`, { body: 'x' })).status).toBe(200);
    expect((await call(app, person, 'DELETE', `/api/comments/${byAgent}`)).status).toBe(200);
  });

  it('keeps agents out of docs/specs through move, restore and odd spellings', async () => {
    const app = await boot();
    const owner = await ownerHeaders(app);
    const page = await createPage(app, owner, 'wiki/eng/a.md', '# A\n\nBody.\n');
    const agent: AuthPrincipal = { ...root, subject: 'bot', clientId: 'claude-code', actorType: 'agent' };
    const common = { actor: 'bot', client: 'claude-code', authorization_basis: basis };
    await expect(
      app.knowledge.movePage(agent, {
        ...common,
        page_path: page.page_path,
        new_path: 'wiki/docs/specs/a.md',
        expected_revision: page.revision,
      } as never),
    ).rejects.toMatchObject({ code: 'POLICY_VIOLATION' });
    await expect(
      app.knowledge.createPage(agent, {
        ...common,
        page_path: 'wiki/docs//specs/b.md',
        title: 'B',
        content_markdown: '# B\n',
      } as never),
    ).rejects.toMatchObject({ code: expect.stringMatching(/POLICY_VIOLATION|VALIDATION_ERROR/) });
    const deleted = await app.knowledge.deletePage(root, {
      ...common,
      page_path: page.page_path,
      expected_revision: page.revision,
    } as never);
    await expect(
      app.knowledge.restorePage(agent, { ...common, trash_path: deleted.trash_path, restore_to: 'wiki/docs/specs/a.md' } as never),
    ).rejects.toMatchObject({ code: 'POLICY_VIOLATION' });
  });
});

describe('who made a change', () => {
  it("records an agent token's API edit under the agent's client, not the web app", async () => {
    const app = await boot();
    user(app, 'ed@example.com', 'editor');
    const agent = token(app, 'ed@example.com', 'agent');
    await createPage(app, agent, 'wiki/eng/a.md', '# A\n\nBody.\n');
    const [record] = app.knowledge.audit.query({ limit: 1 });
    expect(record!.client).toBe('pat:ed@example.com-agent');
    await createPage(app, token(app, 'ed@example.com'), 'wiki/eng/b.md', '# B\n\nBody.\n');
    expect(app.knowledge.audit.query({ limit: 1 })[0]!.client).toBe('distral-web-ui');
  });
});

describe('open pages', () => {
  it('ends the live stream when the person is deactivated', async () => {
    const app = await boot();
    const owner = await ownerHeaders(app);
    const page = await createPage(app, owner, 'wiki/eng/a.md', '# A\n\nBody.\n');
    const ed = user(app, 'ed@example.com', 'editor');
    const res = await app.app.request(`/api/live/pages/${page.page_id}/stream`, { headers: token(app, 'ed@example.com') });
    expect(res.status).toBe(200);
    const reader = sseReader(res);
    await reader.next((f) => f.event === 'hello');
    expect(app.presence.list(page.page_id)).toHaveLength(1);
    app.authStore.users.update(ed.id, { status: 'deactivated' });
    await expect.poll(() => app.presence.list(page.page_id).length, { timeout: 3000 }).toBe(0);
    await reader.close().catch(() => undefined);
  });

  it('stops live edits as soon as the person becomes a viewer', async () => {
    const app = await boot();
    const owner = await ownerHeaders(app);
    const page = await createPage(app, owner, 'wiki/eng/a.md', '# A\n\nBody.\n');
    const ed = user(app, 'ed@example.com', 'editor');
    const headers = token(app, 'ed@example.com');
    const res = await app.app.request(`/api/live/pages/${page.page_id}/stream?state=editing&doc=1`, { headers });
    const reader = sseReader(res);
    cleanups.push(() => reader.close().catch(() => undefined));
    const connId = (await reader.next((f) => f.event === 'hello')).data.conn_id;
    app.authStore.users.update(ed.id, { role: 'viewer' });
    // An empty Yjs update still counts as a write.
    const message = Buffer.from([0, 2, 2, 0, 0]).toString('base64');
    const sent = await call(app, headers, 'POST', `/api/live/pages/${page.page_id}/doc`, { conn_id: connId, messages: [message] });
    expect([403, 404]).toContain(sent.status);
  });
});

it('asks for a sign-in on other API paths that end like a sign-in path', async () => {
  const app = await boot();
  expect((await call(app, {}, 'GET', '/api/revisions/auth/me')).status).toBe(401);
});
