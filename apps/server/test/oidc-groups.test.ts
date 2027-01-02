import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { COMMUNITY_FEATURES, createFeatureSet, type FeatureSet } from '@distral/shared';
import { createDistralApp, type DistralAppInstance } from '../src/app.js';
import { loadServerConfig } from '../src/config.js';
import { groupsFromClaim, type OidcBridge } from '../src/auth/oidc.js';
import { createPat } from '../src/auth/tokens.js';

const ENTERPRISE = createFeatureSet({ edition: 'enterprise', features: ['member_roles'] });
const ROLES = JSON.stringify({ 'Docs admins': 'admin', Staff: 'editor', Guests: 'viewer' });
const SPACES = JSON.stringify({ Engineering: ['eng:write', 'handbook'], Support: ['support:write', 'handbook:write', 'eng'] });

type Identity = { subject: string; email?: string; groups?: string[] };

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

const env = (dataDir: string, extra: Record<string, string>) => ({
  PORT: '0',
  HOST: '127.0.0.1',
  BASE_URL: 'http://127.0.0.1:3994',
  DATA_DIR: dataDir,
  JWT_SECRET: 'oidc-groups-test-jwt-secret-01234567',
  AUTH_MODE: 'oidc',
  OIDC_ISSUER_URL: 'https://idp.example',
  OIDC_CLIENT_ID: 'distral',
  OIDC_ALLOW_ANY_USER: 'true',
  ...extra,
});

async function boot(extra: Record<string, string>, features: FeatureSet = ENTERPRISE, onDataOf?: string) {
  const dataDir = onDataOf ?? (await fs.mkdtemp(path.join(os.tmpdir(), 'distral-groups-')));
  if (!onDataOf) cleanups.push(() => fs.rm(dataDir, { recursive: true, force: true }));
  let identity: Identity = { subject: 'owner', email: 'owner@example.org' };
  const app = await createDistralApp(loadServerConfig(env(dataDir, extra)), {
    oidcBridge: {
      buildAuthorizationUrl: async ({ state }: { state: string }) => `https://idp.example/authorize?state=${state}`,
      exchangeCode: async () => identity,
      buildLogoutUrl: async () => null,
    } as unknown as OidcBridge,
    features,
  });
  const close = () => app.close();
  cleanups.push(close);
  const signIn = async (subject: string, groups?: string[], email = `${subject}@example.org`) => {
    identity = { subject, email, ...(groups ? { groups } : {}) };
    const start = await app.app.request('/oauth/web/start?return_to=%2F');
    const state = new URL(start.headers.get('location')!).searchParams.get('state')!;
    const callback = await app.app.request(`/oauth/callback?state=${state}&code=upstream-code`);
    const signedIn = Boolean(callback.headers.get('set-cookie'));
    return { signedIn, user: app.authStore.users.findBySubject(subject)! };
  };
  await signIn('owner', []); // the first person in owns the server
  /** Stops the server early, for a test that starts another one on its data. */
  const stop = async () => {
    cleanups.splice(cleanups.indexOf(close), 1);
    await close();
  };
  return { app, signIn, dataDir, stop };
}

async function canOpen(app: DistralAppInstance, token: string, pagePath: string): Promise<number> {
  const res = await app.app.request(`/api/page?path=${pagePath}`, { headers: { authorization: `Bearer ${token}` } });
  return res.status;
}

describe('roles from groups', () => {
  it('takes the strongest role of all the groups, and takes it away again with the group', async () => {
    const { signIn } = await boot({ OIDC_GROUP_ROLE_MAP: ROLES, DISTRAL_DEFAULT_ROLE: 'viewer' });
    expect((await signIn('mia', ['Staff', 'Docs admins', 'Lunch club'])).user.role).toBe('admin');
    expect((await signIn('mia', ['Staff'])).user.role).toBe('editor');
    expect((await signIn('mia', [])).user.role).toBe('viewer');
    expect((await signIn('mia', ['Docs admins'])).user.role).toBe('admin');
    // The provider stopped sending groups at all: nobody keeps what a group once gave them.
    expect((await signIn('mia')).user.role).toBe('viewer');
  });

  it('never leaves the server without an owner', async () => {
    const { signIn } = await boot({ OIDC_GROUP_ROLE_MAP: ROLES });
    expect((await signIn('owner', ['Guests'])).user.role).toBe('owner');
  });

  it('is not fooled by a group named like something every object has', async () => {
    const { signIn } = await boot({ OIDC_GROUP_ROLE_MAP: ROLES, OIDC_GROUP_WORKSPACE_MAP: SPACES });
    expect(await signIn('mia', ['constructor', '__proto__', 'toString'])).toMatchObject({ signedIn: false });
  });
});

describe('spaces from groups', () => {
  it('adds up every group, and narrows again when one is gone', async () => {
    const { signIn } = await boot({ OIDC_GROUP_WORKSPACE_MAP: SPACES });
    const grants = (user: { grants: Array<{ workspace: string; access: string }> }) =>
      Object.fromEntries(user.grants.map((g) => [g.workspace, g.access]));
    expect(grants((await signIn('mia', ['Engineering', 'Support'])).user)).toEqual({ eng: 'write', handbook: 'write', support: 'write' });
    expect(grants((await signIn('mia', ['Engineering'])).user)).toEqual({ eng: 'write', handbook: 'read' });
  });

  it('leaves someone removed from every group with nothing, not with everything', async () => {
    const { app, signIn } = await boot({ OIDC_GROUP_WORKSPACE_MAP: SPACES });
    const root = {
      subject: 'owner', clientId: 'test', scopes: ['knowledge:read', 'knowledge:write'] as const, workspaces: ['*'],
      authType: 'pat' as const, actorType: 'human' as const,
    };
    for (const space of ['eng', 'finance']) {
      await app.knowledge.createPage({ ...root, scopes: [...root.scopes] }, {
        page_path: `wiki/${space}/plan.md`, title: 'Plan', content_markdown: '# Plan\n', actor: 'owner', client: 'test',
        authorization_basis: { mode: 'user_directed', user_intent_summary: 'test' },
      });
    }
    expect((await signIn('mia', ['Engineering'])).signedIn).toBe(true);
    // A token she made while she was in the group goes the same way.
    const { token } = createPat(app.authStore, { label: 'cli', subject: 'mia', scopes: ['knowledge:read'], workspaces: ['*'] });
    expect([await canOpen(app, token, 'wiki/eng/plan.md'), await canOpen(app, token, 'wiki/finance/plan.md')]).toEqual([200, 403]);

    expect((await signIn('mia', [])).signedIn).toBe(false);
    expect([await canOpen(app, token, 'wiki/eng/plan.md'), await canOpen(app, token, 'wiki/finance/plan.md')]).toEqual([403, 403]);

    expect((await signIn('mia', ['Engineering'])).signedIn).toBe(true);
    expect(await canOpen(app, token, 'wiki/eng/plan.md')).toBe(200);
  });
});

describe('Community', () => {
  it('has no roles or spaces to give, whatever the settings say', async () => {
    const { signIn } = await boot(
      { OIDC_GROUP_ROLE_MAP: ROLES, OIDC_GROUP_WORKSPACE_MAP: SPACES, OIDC_ALLOW_ANY_USER: 'false', OIDC_ALLOWED_EMAILS: 'owner@example.org,mia@example.org' },
      COMMUNITY_FEATURES,
    );
    const { signedIn, user } = await signIn('mia', ['Guests', 'Engineering']);
    expect(signedIn).toBe(true);
    expect(user).toMatchObject({ role: 'editor', grants: [] });
  });

  it('opens nothing that groups had closed when a licensed server goes on without its license', async () => {
    const maps = { OIDC_GROUP_ROLE_MAP: ROLES, OIDC_GROUP_WORKSPACE_MAP: SPACES };
    const licensed = await boot(maps);
    const owner = createPat(licensed.app.authStore, { label: 'o', subject: 'owner', scopes: ['knowledge:read', 'knowledge:write'], workspaces: ['*'] });
    for (const space of ['eng', 'finance']) {
      const res = await licensed.app.app.request('/api/page', {
        method: 'POST',
        headers: { authorization: `Bearer ${owner.token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ page_path: `wiki/${space}/plan.md`, title: 'Plan', content_markdown: '# Plan\n' }),
      });
      expect(res.status).toBe(201);
    }
    await licensed.signIn('gus', ['Guests', 'Engineering']);
    await licensed.signIn('mia', ['Engineering']);
    await licensed.signIn('mia', []); // out of every group, so nothing is open to them
    const before = ['gus', 'mia'].map((s) => licensed.app.authStore.users.findBySubject(s)!);
    await licensed.stop();

    const { app, signIn } = await boot(maps, COMMUNITY_FEATURES, licensed.dataDir);
    for (const [i, subject] of ['gus', 'mia'].entries()) {
      // Signing in again, with other groups, changes nothing either.
      await signIn(subject, ['Docs admins', 'Engineering']);
      expect(app.authStore.users.findBySubject(subject)).toMatchObject({ role: before[i]!.role, grants: before[i]!.grants });
      const { token } = createPat(app.authStore, { label: 'cli', subject, scopes: ['knowledge:read'], workspaces: ['*'] });
      expect(await canOpen(app, token, 'wiki/finance/plan.md')).toBe(403);
      expect(await canOpen(app, token, 'wiki/eng/plan.md')).toBe(subject === 'gus' ? 200 : 403);
    }
  });
});

describe('reading groups and maps', () => {
  it('never splits a group name', () => {
    expect(groupsFromClaim({ groups: 'CN=Docs Team,OU=Groups' }, 'groups')).toEqual(['CN=Docs Team,OU=Groups']);
    expect(groupsFromClaim({ groups: ['Docs Team', ' Docs Team ', 7, ''] }, 'groups')).toEqual(['Docs Team']);
    expect(groupsFromClaim({}, 'constructor')).toEqual([]);
  });

  it.each([
    ['OIDC_GROUP_ROLE_MAP', 'Docs admins=admin'],
    ['OIDC_GROUP_ROLE_MAP', '{"Docs admins":"boss"}'],
    ['OIDC_GROUP_ROLE_MAP', '{}'],
    ['OIDC_GROUP_WORKSPACE_MAP', '{"Engineering":"eng"}'],
    ['OIDC_GROUP_WORKSPACE_MAP', '{"Engineering":[]}'],
    ['OIDC_GROUP_WORKSPACE_MAP', '{"Engineering":["eng:wrtie"]}'],
    ['OIDC_GROUP_WORKSPACE_MAP', '["eng"]'],
  ])('refuses to start with a %s it cannot use: %s', (name, value) => {
    expect(() => loadServerConfig(env(os.tmpdir(), { [name]: value }))).toThrow(name);
  });
});
