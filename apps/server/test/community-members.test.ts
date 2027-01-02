import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { COMMUNITY_FEATURES, type FeatureSet } from '@distral/shared';
import { createDistralApp, type DistralAppInstance } from '../src/app.js';
import type { OidcBridge } from '../src/auth/oidc.js';
import { AuthStore } from '../src/auth/store.js';
import { createPat } from '../src/auth/tokens.js';
import { signInOptions, userForSignIn } from '../src/auth/users.js';
import { loadServerConfig } from '../src/config.js';
import { CLOUD_FEATURES, featuresFor } from '../src/features.js';

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

async function tempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'distral-community-'));
  cleanups.push(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}

type Identity = { subject: string; email?: string; emailVerified?: boolean; role?: 'owner' | 'admin' | 'editor' | 'viewer' };
type Next = { identity: Identity };
const person = (email: string, extra: Partial<Identity> = {}): Identity => ({ subject: email, email, emailVerified: true, ...extra });

/** A server with a sign-in provider; whoever `next.identity` is signs in. */
async function boot(dataDir: string, next: Next, env: Record<string, string> = {}, features?: FeatureSet): Promise<DistralAppInstance> {
  const oidcBridge = {
    buildAuthorizationUrl: async ({ state }: { state: string }) => `https://idp.example/authorize?state=${state}`,
    exchangeCode: async () => next.identity,
  } as unknown as OidcBridge;
  const app = await createDistralApp(
    loadServerConfig({
      PORT: '0', HOST: '127.0.0.1', BASE_URL: 'http://127.0.0.1:3993', DATA_DIR: dataDir,
      JWT_SECRET: 'community-test-jwt-secret-0123456789', AUTH_MODE: 'oidc', OIDC_ISSUER_URL: 'https://idp.example',
      OIDC_CLIENT_ID: 'distral', OIDC_ALLOWED_DOMAINS: 'example.org', ...env,
    }),
    { oidcBridge, ...(features ? { features } : {}) },
  );
  return app;
}

/** Signs `next.identity` in. `call` acts as them; `refused` is why the server said no. */
async function signIn(app: DistralAppInstance) {
  const start = await app.app.request('/oauth/web/start?return_to=/');
  const state = new URL(start.headers.get('location')!).searchParams.get('state')!;
  const back = await app.app.request(`/oauth/callback?state=${state}&code=c`);
  const cookie = back.headers.get('set-cookie')?.split(';')[0] ?? '';
  const refused = new URL(back.headers.get('location')!, 'http://x').searchParams.get('sign_in_error');
  const call = async (method: string, url: string, body?: object) => {
    const res = await app.app.request(url, {
      method,
      headers: { cookie, 'content-type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    return { status: res.status, body: (await res.json()) as any };
  };
  return { refused, call };
}

const page = (p: string) => ({ page_path: p, title: 'Page', content_markdown: '# Page\n\nBody.\n' });

describe('Community: owners and members', () => {
  it('is what every server runs that isn’t a Cloud workspace', () => {
    expect(featuresFor({})).toBe(COMMUNITY_FEATURES);
    const oidc = { issuerUrl: 'https://idp.example' } as any;
    expect(featuresFor({ oidc })).toBe(COMMUNITY_FEATURES);
    expect(featuresFor({ oidc: { ...oidc, issuerUrl: 'https://cloud.distral.app.evil.example' } })).toBe(COMMUNITY_FEATURES);
    expect(featuresFor({ oidc: { ...oidc, issuerUrl: 'https://cloud.distral.app' } })).toBe(CLOUD_FEATURES);
  });

  it('lets in the first person as owner, then only people who were invited or named', async () => {
    const next: Next = { identity: person('ana@example.org') };
    const app = await boot(await tempDir(), next, { OIDC_ALLOWED_EMAILS: 'named@elsewhere.example' });
    cleanups.push(() => app.close());
    const owner = await signIn(app);
    expect((await owner.call('GET', '/api/auth/me')).body.principal.role).toBe('owner');

    // In the allowed domain, but nobody invited them.
    next.identity = person('ben@example.org');
    expect((await signIn(app)).refused).toBe('Ask the owner of this Distral server to invite you, then sign in again.');
    expect(app.authStore.users.findByEmail('ben@example.org')).toBeNull();

    const invite = await owner.call('POST', '/api/admin/users', { email: 'ben@example.org' });
    expect(invite.status).toBe(201);
    expect(invite.body.user.role).toBe('editor');
    const ben = await signIn(app);
    expect((await ben.call('POST', '/api/page', page('wiki/eng/a.md'))).status).toBe(201);
    expect((await ben.call('GET', '/api/admin/users')).status).toBe(403);

    // A role from the provider is ignored, whichever it is.
    next.identity = person('named@elsewhere.example', { role: 'owner' });
    expect((await (await signIn(app)).call('GET', '/api/auth/me')).body.principal.role).toBe('editor');
  });

  it('has no other roles or space limits to give', async () => {
    const next: Next = { identity: person('ana@example.org') };
    const app = await boot(await tempDir(), next);
    cleanups.push(() => app.close());
    const owner = await signIn(app);
    for (const role of ['owner', 'admin', 'viewer']) {
      const res = await owner.call('POST', '/api/admin/users', { email: 'new@example.org', role });
      expect(res).toMatchObject({ status: 402, body: { code: 'FEATURE_NOT_LICENSED' } });
      expect(res.body.message).toBe('Choosing roles and spaces for members needs a Distral Enterprise or Cloud license.');
    }
    const grants = [{ workspace: 'eng', access: 'read' }];
    expect((await owner.call('POST', '/api/admin/users', { email: 'new@example.org', grants })).status).toBe(402);
    expect(app.authStore.users.findByEmail('new@example.org')).toBeNull();

    const { user } = (await owner.call('POST', '/api/admin/users', { email: 'ben@example.org', role: 'editor' })).body;
    expect((await owner.call('PATCH', `/api/admin/users/${user.id}`, { role: 'viewer' })).status).toBe(402);
    expect((await owner.call('PATCH', `/api/admin/users/${user.id}`, { grants })).status).toBe(402);
    expect(app.authStore.users.findById(user.id)).toMatchObject({ role: 'editor', grants: [] });

    // The same calls work on Cloud.
    const cloud = await boot(await tempDir(), next, {}, CLOUD_FEATURES);
    cleanups.push(() => cloud.close());
    const cloudOwner = await signIn(cloud);
    expect((await cloudOwner.call('POST', '/api/admin/users', { email: 'v@example.org', role: 'viewer', grants })).status).toBe(201);
  });

  it('makes access tokens that reach every space, and leaves a limit that is already there', async () => {
    const dir = await tempDir();
    // Uses a token made on the server itself, as `npm run pat:create` does, so no browser is needed.
    const env = { AUTH_MODE: 'local', LOCAL_ADMIN_USERNAME: 'admin', LOCAL_ADMIN_PASSWORD: 'owner-password' };
    const as = (app: DistralAppInstance, token: string) => async (method: string, url: string, body?: object) => {
      const res = await app.app.request(url, {
        method,
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      return { status: res.status, body: (await res.json()) as any };
    };
    const start = async (features?: FeatureSet) => {
      const app = await boot(dir, { identity: person('unused@example.org') }, env, features);
      const admin = createPat(app.authStore, { label: 'ops', subject: 'admin', scopes: ['knowledge:read', 'knowledge:write', 'admin'], actorType: 'human' });
      return { app, owner: as(app, admin.token) };
    };
    const limited = { label: 'eng only', scopes: ['knowledge:read'], workspaces: ['eng'] };

    const cloud = await start(CLOUD_FEATURES);
    for (const space of ['eng', 'sales']) expect((await cloud.owner('POST', '/api/page', page(`wiki/${space}/a.md`))).status).toBe(201);
    const before = await cloud.owner('POST', '/api/admin/tokens', limited);
    expect(before.status).toBe(201);
    await cloud.app.close();

    const { app, owner } = await start();
    cleanups.push(() => app.close());
    const refused = await owner('POST', '/api/admin/tokens', limited);
    expect(refused).toMatchObject({ status: 402, body: { code: 'FEATURE_NOT_LICENSED' } });
    expect(refused.body.message).toBe('Limiting an access token to some spaces needs a Distral Enterprise or Cloud license.');
    for (const body of [{ label: 'a', scopes: ['knowledge:read'] }, { label: 'b', scopes: ['knowledge:read'], workspaces: ['*'] }]) {
      const made = await owner('POST', '/api/admin/tokens', body);
      expect(made.status).toBe(201);
      expect((await as(app, made.body.token)('GET', '/api/page?path=wiki/sales/a.md')).status).toBe(200);
    }
    const kept = as(app, before.body.token);
    expect((await kept('GET', '/api/page?path=wiki/eng/a.md')).status).toBe(200);
    expect((await kept('GET', '/api/page?path=wiki/sales/a.md')).status).toBe(403);
  });

  it('starts on data that already has all four roles, and gives nobody more access until the owner does', async () => {
    const dir = await tempDir();
    const next: Next = { identity: person('ana@example.org') };
    const before = await boot(dir, next, {}, CLOUD_FEATURES);
    const setup = await signIn(before);
    expect((await setup.call('POST', '/api/page', page('wiki/eng/a.md'))).status).toBe(201);
    expect((await setup.call('POST', '/api/page', page('wiki/sales/a.md'))).status).toBe(201);
    for (const [email, role, grants] of [
      ['adam@example.org', 'admin', []],
      ['ed@example.org', 'editor', [{ workspace: 'eng', access: 'write' }]],
      ['vic@example.org', 'viewer', []],
      ['later@example.org', 'viewer', []],
    ] as const) {
      expect((await setup.call('POST', '/api/admin/users', { email, role, grants })).status).toBe(201);
      if (email === 'later@example.org') continue;
      next.identity = person(email);
      expect((await signIn(before)).refused).toBeNull();
    }
    await before.close();

    const app = await boot(dir, next);
    cleanups.push(() => app.close());
    const roleOf = async (email: string) => {
      next.identity = person(email);
      const who = await signIn(app);
      return { ...who, role: (await who.call('GET', '/api/auth/me')).body.principal?.role };
    };
    const ana = await roleOf('ana@example.org');
    expect(ana.role).toBe('owner');
    expect((await roleOf('adam@example.org')).role).toBe('admin');
    // Someone invited to read before the upgrade still only reads when they join after it.
    expect((await roleOf('later@example.org')).role).toBe('viewer');
    const ed = await roleOf('ed@example.org');
    expect((await ed.call('POST', '/api/page', page('wiki/sales/b.md'))).status).toBe(403);
    const vic = await roleOf('vic@example.org');
    expect((await vic.call('POST', '/api/page', page('wiki/eng/b.md'))).status).toBe(403);

    // The owner turns them into members.
    for (const email of ['vic@example.org', 'ed@example.org', 'adam@example.org']) {
      const id = app.authStore.users.findByEmail(email)!.id;
      expect((await ana.call('PATCH', `/api/admin/users/${id}`, { role: 'editor', grants: [] })).status).toBe(200);
    }
    expect((await vic.call('POST', '/api/page', page('wiki/eng/b.md'))).status).toBe(201);
    expect((await ed.call('POST', '/api/page', page('wiki/sales/b.md'))).status).toBe(201);
  });
});

describe('who owns a Community server', () => {
  const setup = async (env: Record<string, string>) => {
    const store = new AuthStore(path.join(await tempDir(), 'auth.db'));
    store.init();
    cleanups.push(() => store.close());
    const config = loadServerConfig({
      AUTH_MODE: 'oidc', OIDC_ISSUER_URL: 'https://idp.example', OIDC_CLIENT_ID: 'd', OIDC_ALLOWED_DOMAINS: 'example.org',
      DATA_DIR: await tempDir(), ...env,
    });
    const arrive = (email: string) => userForSignIn(store, person(email), signInOptions(config, COMMUNITY_FEATURES)).role;
    return { store, arrive };
  };

  it('lets the owner back in after the switch from the built-in login', async () => {
    const { store, arrive } = await setup({ DISTRAL_OWNER_EMAILS: 'ana@example.org' });
    store.users.create({ subject: 'admin', role: 'owner', status: 'active' });
    // They were invited as a member first, which used to leave the server without an owner who could sign in.
    store.users.create({ subject: null, email: 'ana@example.org', role: 'editor', status: 'invited' });
    expect(arrive('ana@example.org')).toBe('owner');
  });

  it('hands over when a new owner is listed, and changes nobody while a listed owner is active', async () => {
    const { store, arrive } = await setup({ DISTRAL_OWNER_EMAILS: 'ana@example.org,ben@example.org' });
    store.users.create({ subject: 'ben@example.org', email: 'ben@example.org', role: 'editor', status: 'active' });
    expect(arrive('ana@example.org')).toBe('owner');
    expect(arrive('ben@example.org')).toBe('editor');
    store.users.update(store.users.findByEmail('ana@example.org')!.id, { status: 'deactivated' });
    expect(arrive('ben@example.org')).toBe('owner');
  });

  it('doesn’t let named newcomers edit when the server was set to let them only read', async () => {
    const env = { OIDC_ALLOWED_EMAILS: 'cy@example.org', DISTRAL_DEFAULT_ROLE: 'viewer' };
    const { arrive } = await setup(env);
    expect(arrive('ana@example.org')).toBe('owner');
    expect(() => arrive('cy@example.org')).toThrow('invite you');
  });
});
