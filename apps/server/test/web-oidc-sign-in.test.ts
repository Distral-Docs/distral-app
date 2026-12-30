import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createDistralApp, type DistralAppInstance } from '../src/app.js';
import { loadServerConfig } from '../src/config.js';
import { CLOUD_FEATURES } from '../src/features.js';
import type { OidcBridge } from '../src/auth/oidc.js';

type Identity = { subject: string; email?: string; emailVerified?: boolean; name?: string };

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

/** A stand-in provider: whoever `next.identity` is signs in. */
function fakeIdp(next: { identity: Identity; endSession?: boolean }) {
  return {
    buildAuthorizationUrl: async ({ state }: { state: string }) => `https://idp.example/authorize?state=${state}`,
    exchangeCode: async () => next.identity,
    buildLogoutUrl: async (back: string) =>
      next.endSession ? `https://idp.example/logout?post_logout_redirect_uri=${encodeURIComponent(back)}` : null,
  } as unknown as OidcBridge;
}

async function boot(next: { identity: Identity; endSession?: boolean }, extraEnv: Record<string, string> = {}): Promise<DistralAppInstance> {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'distral-web-oidc-'));
  cleanups.push(() => fs.rm(dataDir, { recursive: true, force: true }));
  const app = await createDistralApp(
    loadServerConfig({
      PORT: '0',
      HOST: '127.0.0.1',
      BASE_URL: 'http://127.0.0.1:3994',
      DATA_DIR: dataDir,
      JWT_SECRET: 'web-oidc-test-jwt-secret-0123456789',
      AUTH_MODE: 'oidc',
      OIDC_ISSUER_URL: 'https://idp.example',
      OIDC_CLIENT_ID: 'distral',
      OIDC_ALLOWED_DOMAINS: 'example.org',
      ...extraEnv,
    }),
    { oidcBridge: fakeIdp(next), features: CLOUD_FEATURES },
  );
  cleanups.push(() => app.close());
  return app;
}

/** Runs the browser's side of "Continue with …" and returns where it lands and the session cookie. */
async function signIn(app: DistralAppInstance, returnTo = '/') {
  const start = await app.app.request(`/oauth/web/start?return_to=${encodeURIComponent(returnTo)}`);
  expect(start.status).toBe(302);
  const state = new URL(start.headers.get('location')!).searchParams.get('state')!;
  const callback = await app.app.request(`/oauth/callback?state=${state}&code=upstream-code`);
  expect(callback.status).toBe(302);
  const setCookie = callback.headers.get('set-cookie');
  return { location: callback.headers.get('location')!, cookie: setCookie ? setCookie.split(';')[0]! : '' };
}

async function me(app: DistralAppInstance, cookie: string) {
  return (await (await app.app.request('/api/auth/me', { headers: { cookie } })).json()) as any;
}

describe('signing in to the web app with OIDC', () => {
  it('offers the provider, signs the first person in as owner, and returns them where they started', async () => {
    const next = { identity: { subject: 'ana@example.org', email: 'ana@example.org', emailVerified: true, name: 'Ana' } };
    const app = await boot(next, { OIDC_PROVIDER_NAME: 'Acme SSO' });
    const anon = await me(app, '');
    expect(anon.authenticated).toBe(false);
    expect(anon.oidc).toEqual({ provider_name: 'Acme SSO', start_url: '/oauth/web/start' });

    const { location, cookie } = await signIn(app, '/p/handbook/onboarding');
    expect(location).toBe('/p/handbook/onboarding');
    const session = await me(app, cookie);
    expect(session.principal).toMatchObject({ subject: 'ana@example.org', role: 'owner', actorType: 'human' });
    expect(app.authStore.users.findBySubject('ana@example.org')?.display_name).toBe('Ana');

    // Later people get the default role.
    next.identity = { subject: 'ben@example.org', email: 'ben@example.org', emailVerified: true };
    const ben = await signIn(app);
    expect((await me(app, ben.cookie)).principal.role).toBe('editor');
  });

  it('only returns people to paths on this site', async () => {
    const app = await boot({ identity: { subject: 'ana@example.org', email: 'ana@example.org', emailVerified: true } });
    for (const evil of ['//evil.example/x', 'https://evil.example', '/\\evil.example']) {
      expect((await signIn(app, evil)).location).toBe('/');
    }
  });

  it('sends people outside the allowlist, or deactivated, back to the sign-in screen with a reason', async () => {
    const next = { identity: { subject: 'eve@other.example', email: 'eve@other.example', emailVerified: true } as Identity };
    const app = await boot(next);
    const outsider = await signIn(app);
    expect(outsider.cookie).toBe('');
    expect(decodeURIComponent(outsider.location)).toContain('/?sign_in_error=This account is not allowed');

    next.identity = { subject: 'ana@example.org', email: 'ana@example.org', emailVerified: true };
    await signIn(app); // owner
    next.identity = { subject: 'ben@example.org', email: 'ben@example.org', emailVerified: true };
    await signIn(app);
    const ben = app.authStore.users.findBySubject('ben@example.org')!;
    app.authStore.users.update(ben.id, { status: 'deactivated' });
    const refused = await signIn(app);
    expect(refused.cookie).toBe('');
    expect(decodeURIComponent(refused.location)).toContain('deactivated');
  });

  it('applies a role change to an open session without signing in again', async () => {
    const next = { identity: { subject: 'ana@example.org', email: 'ana@example.org', emailVerified: true } as Identity };
    const app = await boot(next);
    await signIn(app);
    next.identity = { subject: 'ben@example.org', email: 'ben@example.org', emailVerified: true };
    const ben = await signIn(app);
    const write = () =>
      app.app.request('/api/page', {
        method: 'POST',
        headers: { cookie: ben.cookie, 'content-type': 'application/json' },
        body: JSON.stringify({ page_path: `wiki/default/p-${Math.random()}.md`, title: 'P', content_markdown: '# P\n' }),
      });
    expect((await write()).status).toBe(201);
    app.authStore.users.update(app.authStore.users.findBySubject('ben@example.org')!.id, { role: 'viewer' });
    expect((await write()).status).toBe(403);
    expect((await me(app, ben.cookie)).principal.role).toBe('viewer');
  });

  it('still refuses password sign-in in OIDC mode', async () => {
    const app = await boot({ identity: { subject: 'ana@example.org', email: 'ana@example.org' } });
    const res = await app.app.request('/api/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'anything' }),
    });
    expect(res.status).toBe(400);
  });

  it('signs out of the provider too when it supports RP-initiated logout', async () => {
    const next = { identity: { subject: 'ana@example.org', email: 'ana@example.org', emailVerified: true }, endSession: true };
    const app = await boot(next);
    const { cookie } = await signIn(app);
    const res = await app.app.request('/api/auth/logout', { method: 'POST', headers: { cookie } });
    expect(await res.json()).toEqual({
      ok: true,
      logout_url: `https://idp.example/logout?post_logout_redirect_uri=${encodeURIComponent('http://127.0.0.1:3994/')}`,
    });
    expect((await me(app, cookie)).authenticated).toBe(false);

    // A provider without it: the local session still ends, and the browser stays here.
    next.endSession = false;
    const again = await signIn(app);
    expect(await (await app.app.request('/api/auth/logout', { method: 'POST', headers: { cookie: again.cookie } })).json()).toEqual({ ok: true });
    expect((await me(app, again.cookie)).authenticated).toBe(false);
  });

  it('refuses unverified OIDC emails even when OIDC_ALLOW_ANY_USER=true and email matches DISTRAL_OWNER_EMAILS', async () => {
    const next = {
      identity: {
        subject: 'attacker-sub',
        email: 'owner@example.org',
        emailVerified: false,
        name: 'Spoofer',
      } as Identity,
    };
    const app = await boot(next, {
      OIDC_ALLOW_ANY_USER: 'true',
      DISTRAL_OWNER_EMAILS: 'owner@example.org',
    });
    const attempt = await signIn(app);
    expect(attempt.cookie).toBe('');
    expect(decodeURIComponent(attempt.location)).toContain('sign_in_error=');
    expect(app.authStore.users.findByEmail('owner@example.org')).toBeNull();
  });

  it('goes back to the sign-in page with a message when the provider can’t be reached', async () => {
    const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'distral-web-oidc-'));
    cleanups.push(() => fs.rm(dataDir, { recursive: true, force: true }));
    const app = await createDistralApp(
      loadServerConfig({
        PORT: '0', HOST: '127.0.0.1', BASE_URL: 'http://127.0.0.1:3994/w/acme', DATA_DIR: dataDir,
        JWT_SECRET: 'web-oidc-test-jwt-secret-0123456789', AUTH_MODE: 'oidc', OIDC_ISSUER_URL: 'https://idp.example',
        OIDC_CLIENT_ID: 'distral', OIDC_ALLOWED_DOMAINS: 'example.org', OIDC_PROVIDER_NAME: 'Distral Cloud',
      }),
      { oidcBridge: { buildAuthorizationUrl: async () => { throw new Error('fetch failed'); } } as unknown as OidcBridge },
    );
    cleanups.push(() => app.close());
    const res = await app.app.request('/w/acme/oauth/web/start?return_to=%2Fw%2Facme%2F');
    expect(res.status).toBe(302);
    expect(decodeURIComponent(res.headers.get('location')!)).toBe('/w/acme/?sign_in_error=Distral Cloud didn’t answer. Try again.');
  });
});
