import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { generateKeyPair, exportJWK, SignJWT } from 'jose';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDistralApp, type DistralAppInstance } from '../src/app.js';
import { loadServerConfig } from '../src/config.js';
import { CLOUD_FEATURES } from '../src/features.js';
import { OidcBridge, roleFromClaim } from '../src/auth/oidc.js';
import type { UserRole } from '@distral/shared';

type Identity = { subject: string; email?: string; emailVerified?: boolean; name?: string; role?: UserRole };

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  vi.unstubAllGlobals();
  while (cleanups.length) await cleanups.pop()!();
});

function fakeIdp(next: { identity: Identity }) {
  return {
    buildAuthorizationUrl: async ({ state }: { state: string }) => `https://idp.example/authorize?state=${state}`,
    exchangeCode: async () => next.identity,
    buildLogoutUrl: async () => null,
  } as unknown as OidcBridge;
}

async function boot(next: { identity: Identity }, extraEnv: Record<string, string> = {}): Promise<DistralAppInstance> {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'distral-role-sync-'));
  cleanups.push(() => fs.rm(dataDir, { recursive: true, force: true }));
  const app = await createDistralApp(
    loadServerConfig({
      PORT: '0',
      HOST: '127.0.0.1',
      BASE_URL: 'http://127.0.0.1:3993',
      DATA_DIR: dataDir,
      JWT_SECRET: 'role-sync-test-jwt-secret-0123456789',
      AUTH_MODE: 'oidc',
      OIDC_ISSUER_URL: 'https://idp.example',
      OIDC_CLIENT_ID: 'distral',
      OIDC_ALLOWED_DOMAINS: 'example.org',
      OIDC_ROLE_CLAIM: 'distral_role',
      ...extraEnv,
    }),
    { oidcBridge: fakeIdp(next), features: CLOUD_FEATURES },
  );
  cleanups.push(() => app.close());
  return app;
}

async function signIn(app: DistralAppInstance) {
  const start = await app.app.request('/oauth/web/start?return_to=%2F');
  const state = new URL(start.headers.get('location')!).searchParams.get('state')!;
  const callback = await app.app.request(`/oauth/callback?state=${state}&code=upstream-code`);
  expect(callback.status).toBe(302);
  return callback.headers.get('set-cookie')!.split(';')[0]!;
}

async function roleOf(app: DistralAppInstance, cookie: string): Promise<string> {
  const me = (await (await app.app.request('/api/auth/me', { headers: { cookie } })).json()) as { principal: { role: string } };
  return me.principal.role;
}

describe('reading the role claim', () => {
  it('accepts the four Distral roles, in any case, and nothing else', () => {
    expect(roleFromClaim({ distral_role: 'editor' }, 'distral_role')).toBe('editor');
    expect(roleFromClaim({ distral_role: ' Owner ' }, 'distral_role')).toBe('owner');
    expect(roleFromClaim({ distral_role: 'superuser' }, 'distral_role')).toBeUndefined();
    expect(roleFromClaim({ distral_role: ['admin'] }, 'distral_role')).toBeUndefined();
    expect(roleFromClaim({ distral_role: 'admin' }, undefined)).toBeUndefined();
    expect(roleFromClaim({ other: 'admin' }, 'distral_role')).toBeUndefined();
  });

  it('only takes a claim name that looks like one', () => {
    const base = { DATA_DIR: '/tmp/x', AUTH_MODE: 'oidc', OIDC_ISSUER_URL: 'https://idp.example', OIDC_CLIENT_ID: 'c', OIDC_ALLOW_ANY_USER: 'true', JWT_SECRET: 'j'.repeat(32) };
    expect(loadServerConfig({ ...base, OIDC_ROLE_CLAIM: 'distral_role' }).oidc?.roleClaim).toBe('distral_role');
    expect(loadServerConfig({ ...base, OIDC_ROLE_CLAIM: 'https://example.org/claims:role' }).oidc).toBeTruthy();
    expect(loadServerConfig(base).oidc?.roleClaim).toBeUndefined();
    expect(() => loadServerConfig({ ...base, OIDC_ROLE_CLAIM: 'bad claim!' })).toThrow();
  });

  it('reads the claim from a verified ID token, and ignores it when the token is not verified', async () => {
    const { publicKey, privateKey } = await generateKeyPair('ES256');
    const jwk = { ...(await exportJWK(publicKey)), kid: 'k1', alg: 'ES256' };
    let nonce = '';
    let signWith = privateKey;
    vi.stubGlobal('fetch', async (input: string | URL | Request) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.endsWith('/.well-known/openid-configuration')) {
        return Response.json({
          issuer: 'https://idp.example',
          authorization_endpoint: 'https://idp.example/authorize',
          token_endpoint: 'https://idp.example/token',
          jwks_uri: 'https://idp.example/jwks',
        });
      }
      if (url.endsWith('/jwks')) return Response.json({ keys: [jwk] });
      if (url.endsWith('/token')) {
        const idToken = await new SignJWT({ email: 'ana@example.org', distral_role: 'admin', nonce })
          .setProtectedHeader({ alg: 'ES256', kid: 'k1' })
          .setIssuer('https://idp.example')
          .setAudience('distral')
          .setSubject('ana')
          .setIssuedAt()
          .setExpirationTime('5m')
          .sign(signWith);
        return Response.json({ id_token: idToken });
      }
      return new Response('not found', { status: 404 });
    });
    const bridge = new OidcBridge({ issuerUrl: 'https://idp.example', clientId: 'distral', scopes: 'openid', callbackUrl: 'http://x/cb', roleClaim: 'distral_role' });
    nonce = 'n-1';
    const identity = await bridge.exchangeCode({ code: 'c', codeVerifier: 'v', expectedNonce: 'n-1' });
    expect(identity).toMatchObject({ subject: 'ana@example.org', role: 'admin' });

    // Signed by someone else: refused outright, so no role is ever read from it.
    signWith = (await generateKeyPair('ES256')).privateKey;
    nonce = 'n-2';
    await expect(bridge.exchangeCode({ code: 'c', codeVerifier: 'v', expectedNonce: 'n-2' })).rejects.toThrow();

    // Without OIDC_ROLE_CLAIM the claim is ignored.
    signWith = privateKey;
    const plain = new OidcBridge({ issuerUrl: 'https://idp.example', clientId: 'distral', scopes: 'openid', callbackUrl: 'http://x/cb' });
    nonce = 'n-3';
    expect((await plain.exchangeCode({ code: 'c', codeVerifier: 'v', expectedNonce: 'n-3' })).role).toBeUndefined();
  });
});

describe('syncing the role at sign-in', () => {
  it('uses the claim for new people, over DISTRAL_OWNER_EMAILS and the default role', async () => {
    const next = { identity: { subject: 'ana@example.org', email: 'ana@example.org', emailVerified: true, role: 'viewer' as UserRole } };
    const app = await boot(next, { DISTRAL_OWNER_EMAILS: 'ana@example.org' });
    const cookie = await signIn(app);
    expect(await roleOf(app, cookie)).toBe('viewer');
  });

  it('follows the provider when the role changes there, up and down', async () => {
    const next = { identity: { subject: 'ben@example.org', email: 'ben@example.org', emailVerified: true, role: 'editor' as UserRole } };
    const app = await boot(next);
    expect(await roleOf(app, await signIn(app))).toBe('editor');

    next.identity = { ...next.identity, role: 'admin' };
    const promoted = await signIn(app);
    expect(await roleOf(app, promoted)).toBe('admin');
    expect(app.authStore.users.findBySubject('ben@example.org')?.role).toBe('admin');

    next.identity = { ...next.identity, role: 'viewer' };
    const demoted = await signIn(app);
    expect(await roleOf(app, demoted)).toBe('viewer');
    // The older session, opened as admin, now has the viewer's rights too: rights follow the stored role.
    expect(await roleOf(app, promoted)).toBe('viewer');
    expect((await app.app.request('/api/admin/users', { headers: { cookie: promoted } })).status).toBe(403);
  });

  it('leaves the role alone when the claim is missing, or when the server is not set to read it', async () => {
    const next = { identity: { subject: 'cy@example.org', email: 'cy@example.org', emailVerified: true } as Identity };
    const app = await boot(next);
    expect(await roleOf(app, await signIn(app))).toBe('owner'); // first person in
    next.identity = { ...next.identity };
    expect(await roleOf(app, await signIn(app))).toBe('owner');
  });

  it('accepts an invite and then applies the claimed role', async () => {
    const next = { identity: { subject: 'dee-sub', email: 'dee@example.org', emailVerified: true, role: 'editor' as UserRole } };
    const app = await boot(next);
    app.authStore.users.create({ subject: null, email: 'dee@example.org', role: 'viewer', status: 'invited' });
    expect(await roleOf(app, await signIn(app))).toBe('editor');
    expect(app.authStore.users.findByEmail('dee@example.org')).toMatchObject({ subject: 'dee-sub', status: 'active', role: 'editor' });
  });

  it('never brings back a deactivated account', async () => {
    const next = { identity: { subject: 'eve@example.org', email: 'eve@example.org', emailVerified: true, role: 'owner' as UserRole } };
    const app = await boot(next);
    const user = app.authStore.users.create({ subject: 'eve@example.org', email: 'eve@example.org', role: 'viewer', status: 'deactivated' });
    const start = await app.app.request('/oauth/web/start?return_to=%2F');
    const state = new URL(start.headers.get('location')!).searchParams.get('state')!;
    const callback = await app.app.request(`/oauth/callback?state=${state}&code=upstream-code`);
    expect(callback.headers.get('set-cookie') ?? '').not.toContain('distral_session=ey');
    expect(app.authStore.users.findById(user.id)).toMatchObject({ role: 'viewer', status: 'deactivated' });
  });
});
