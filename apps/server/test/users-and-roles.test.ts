import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { UserRole } from '@distral/shared';
import { createDistralApp, type DistralAppInstance } from '../src/app.js';
import { loadServerConfig } from '../src/config.js';
import { CLOUD_FEATURES } from '../src/features.js';
import { AuthStore } from '../src/auth/store.js';
import { createPat } from '../src/auth/tokens.js';
import { userForSignIn, SignInRefusedError } from '../src/auth/users.js';
import type { WorkspaceGrant } from '../src/auth/user-store.js';

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

async function tempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  cleanups.push(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}

async function boot(): Promise<{ app: DistralAppInstance; dataDir: string }> {
  const dataDir = await tempDir('distral-users-');
  const app = await createDistralApp(
    loadServerConfig({
      PORT: '0',
      HOST: '127.0.0.1',
      BASE_URL: 'http://127.0.0.1:3995',
      DATA_DIR: dataDir,
      LOCAL_ADMIN_USERNAME: 'admin',
      LOCAL_ADMIN_PASSWORD: 'owner-password',
      JWT_SECRET: 'users-and-roles-test-jwt-secret-32c',
    }),
    { features: CLOUD_FEATURES },
  );
  cleanups.push(() => app.close());
  return { app, dataDir };
}

/** A user plus an access token for them that asks for everything (the role caps it). */
function member(app: DistralAppInstance, email: string, role: UserRole, grants: WorkspaceGrant[] = []) {
  const user = app.authStore.users.create({ subject: email, email, role, status: 'active' });
  if (grants.length) app.authStore.users.setGrants(user.id, grants);
  const { token } = createPat(app.authStore, {
    label: email,
    subject: email,
    scopes: ['knowledge:read', 'knowledge:write', 'raw:write', 'admin'],
    workspaces: ['*'],
    actorType: 'human',
  });
  return { user, auth: { authorization: `Bearer ${token}`, 'content-type': 'application/json' } };
}

async function ownerCookie(app: DistralAppInstance): Promise<Record<string, string>> {
  const res = await app.app.request('/api/auth/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: 'owner-password' }),
  });
  expect(res.status).toBe(200);
  return { cookie: res.headers.get('set-cookie')!.split(';')[0]!, 'content-type': 'application/json' };
}

function createPage(app: DistralAppInstance, headers: Record<string, string>, pagePath: string) {
  return app.app.request('/api/page', {
    method: 'POST',
    headers,
    body: JSON.stringify({ page_path: pagePath, title: path.basename(pagePath, '.md'), content_markdown: `# ${pagePath}\n\nBody.\n` }),
  });
}

describe('roles', () => {
  it('makes the local admin the first owner', async () => {
    const { app } = await boot();
    const me = (await (await app.app.request('/api/auth/me', { headers: await ownerCookie(app) })).json()) as any;
    expect(me.principal.role).toBe('owner');
    expect(me.principal.scopes).toContain('admin');
  });

  it('lets viewers read but not write, whatever their token asks for', async () => {
    const { app } = await boot();
    const owner = await ownerCookie(app);
    expect((await createPage(app, owner, 'wiki/default/existing.md')).status).toBe(201);

    const viewer = member(app, 'vera@example.com', 'viewer');
    expect((await app.app.request('/api/page?path=wiki/default/existing.md', { headers: viewer.auth })).status).toBe(200);
    const write = await createPage(app, viewer.auth, 'wiki/default/nope.md');
    expect(write.status).toBe(403);
    expect(((await write.json()) as any).code).toBe('INSUFFICIENT_SCOPE');
    expect((await app.app.request('/api/admin/tokens', { headers: viewer.auth })).status).toBe(403);
  });

  it('limits editors to their workspace grants, with read-only grants enforced', async () => {
    const { app } = await boot();
    const owner = await ownerCookie(app);
    expect((await createPage(app, owner, 'wiki/handbook/policy.md')).status).toBe(201);
    expect((await createPage(app, owner, 'wiki/secret/plans.md')).status).toBe(201);

    const ed = member(app, 'ed@example.com', 'editor', [
      { workspace: 'eng', access: 'write' },
      { workspace: 'handbook', access: 'read' },
    ]);
    expect((await createPage(app, ed.auth, 'wiki/eng/design.md')).status).toBe(201);
    expect((await app.app.request('/api/page?path=wiki/handbook/policy.md', { headers: ed.auth })).status).toBe(200);

    const blocked = await createPage(app, ed.auth, 'wiki/handbook/edit.md');
    expect(blocked.status).toBe(403);
    expect(((await blocked.json()) as any).code).toBe('WORKSPACE_FORBIDDEN');
    expect((await app.app.request('/api/page?path=wiki/secret/plans.md', { headers: ed.auth })).status).toBe(403);

    // Only admins rebuild the index.
    expect((await app.app.request('/api/admin/rebuild-index', { method: 'POST', headers: ed.auth })).status).toBe(403);
  });

  it('records the user in the commit trailer and the activity feed', async () => {
    const { app, dataDir } = await boot();
    const ed = member(app, 'ed@example.com', 'editor');
    app.authStore.users.update(ed.user.id, { display_name: 'Ed Example' });
    // An agent acting for Ed names itself as the actor; the trailer still records Ed.
    await app.knowledge.createPage(
      { subject: 'ed@example.com', clientId: 'mcp', scopes: ['knowledge:read', 'knowledge:write'], workspaces: ['*'], authType: 'pat' },
      {
        page_path: 'wiki/default/by-ed.md',
        title: 'By Ed',
        content_markdown: '# By Ed\n',
        actor: 'claude-code',
        client: 'mcp',
        authorization_basis: { mode: 'user_directed', user_intent_summary: 'Ed asked for this page' },
      },
    );
    const msg = execFileSync('git', ['-C', path.join(dataDir, 'repo'), 'log', '-1', '--format=%B'], { encoding: 'utf8' });
    expect(msg).toContain('Distral-Actor: claude-code');
    expect(msg).toContain('Distral-User: ed@example.com');
    const feed = (await (await app.app.request('/api/activity', { headers: ed.auth })).json()) as any;
    expect(feed.entries[0].user_name).toBe('Ed Example');
  });
});

describe('managing members', () => {
  it('adds people, changes roles and deactivates, ending the member’s tokens', async () => {
    const { app } = await boot();
    const owner = await ownerCookie(app);
    const added = await app.app.request('/api/admin/users', {
      method: 'POST',
      headers: owner,
      body: JSON.stringify({ username: 'New@Example.com', password: 'first-password', role: 'viewer' }),
    });
    expect(added.status).toBe(201);
    expect(((await added.json()) as any).user).toMatchObject({ subject: 'new@example.com', role: 'viewer', status: 'active' });
    const dup = await app.app.request('/api/admin/users', {
      method: 'POST',
      headers: owner,
      body: JSON.stringify({ username: 'new@example.com', password: 'first-password', role: 'viewer' }),
    });
    expect(dup.status).toBe(409);

    const ed = member(app, 'ed@example.com', 'editor');
    expect((await app.app.request('/api/tree', { headers: ed.auth })).status).toBe(200);
    const off = await app.app.request(`/api/admin/users/${ed.user.id}`, {
      method: 'PATCH',
      headers: owner,
      body: JSON.stringify({ status: 'deactivated' }),
    });
    expect(off.status).toBe(200);
    expect((await app.app.request('/api/tree', { headers: ed.auth })).status).toBe(401);
    const mcp = await app.app.request('/mcp', {
      method: 'POST',
      headers: { ...ed.auth, accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    expect(mcp.status).toBe(401);
  });

  it('keeps admins from managing admins, anyone from changing their own role, and the last owner', async () => {
    const { app } = await boot();
    const owner = await ownerCookie(app);
    const ownerId = ((await (await app.app.request('/api/auth/me', { headers: owner })).json()) as any).principal.userId;
    const adm = member(app, 'ada@example.com', 'admin');
    const ed = member(app, 'ed@example.com', 'editor');

    const patch = (headers: Record<string, string>, id: string, body: object) =>
      app.app.request(`/api/admin/users/${id}`, { method: 'PATCH', headers, body: JSON.stringify(body) });

    expect((await patch(adm.auth, ed.user.id, { role: 'viewer' })).status).toBe(200);
    expect((await patch(adm.auth, ed.user.id, { role: 'admin' })).status).toBe(403);
    expect((await patch(adm.auth, ownerId, { status: 'deactivated' })).status).toBe(403);
    expect((await patch(owner, ownerId, { role: 'editor' })).status).toBe(403);

    // The owner promotes Ada, then Ada can't demote the only other owner... until there are two.
    expect((await patch(owner, adm.user.id, { role: 'owner' })).status).toBe(200);
    expect((await patch(adm.auth, ownerId, { role: 'admin' })).status).toBe(200);
    const lastOwner = await patch(owner, adm.user.id, { role: 'editor' });
    expect(lastOwner.status).toBe(403);
  });
});

describe('first sign-in', () => {
  it('makes the first person an owner, accepts invites and refuses deactivated users', async () => {
    const dir = await tempDir('distral-signin-');
    const store = new AuthStore(path.join(dir, 'auth.db'));
    store.init();
    cleanups.push(() => store.close());
    const opts = { defaultRole: 'editor' as const, ownerEmails: ['boss@example.com'] };

    expect(userForSignIn(store, { subject: 'first@example.com', email: 'first@example.com' }, opts).role).toBe('owner');
    expect(userForSignIn(store, { subject: 'second@example.com', email: 'second@example.com' }, opts).role).toBe('editor');
    expect(userForSignIn(store, { subject: 'boss@example.com', email: 'Boss@example.com' }, opts).role).toBe('owner');

    const invited = store.users.create({ subject: null, email: 'vic@example.com', role: 'viewer', status: 'invited' });
    const accepted = userForSignIn(store, { subject: 'sub-123', email: 'VIC@example.com' }, opts);
    expect(accepted).toMatchObject({ id: invited.id, subject: 'sub-123', role: 'viewer', status: 'active' });

    store.users.update(accepted.id, { status: 'deactivated' });
    expect(() => userForSignIn(store, { subject: 'sub-123', email: 'vic@example.com' }, opts)).toThrow(SignInRefusedError);
  });
});
