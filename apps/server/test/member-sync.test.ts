import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDistralApp } from '../src/app.js';
import { OidcBridge } from '../src/auth/oidc.js';
import { loadServerConfig } from '../src/config.js';
import { CLOUD_FEATURES } from '../src/features.js';

// On Distral Cloud the sign-in provider decides who may open a workspace, so Members tells it about
// invites and roles. Other providers have no such endpoint and never hear from us.

const ISSUER = 'https://idp.example';
const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  vi.unstubAllGlobals();
  while (cleanups.length) await cleanups.pop()!();
});

interface Provider {
  endpoint?: string;
  emails?: boolean;
  answer: () => Response;
  heard: Array<Record<string, string>>;
}

async function boot(provider: Provider) {
  vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.endsWith('/.well-known/openid-configuration')) {
      return Response.json({
        issuer: ISSUER,
        authorization_endpoint: `${ISSUER}/authorize`,
        token_endpoint: `${ISSUER}/token`,
        jwks_uri: `${ISSUER}/jwks`,
        ...(provider.endpoint ? { distral_members_endpoint: provider.endpoint } : {}),
        ...(provider.emails ? { distral_emails_invites: true } : {}),
      });
    }
    if (url === provider.endpoint) {
      provider.heard.push(Object.fromEntries(new URLSearchParams(String(init?.body))));
      return provider.answer();
    }
    throw new Error(`unexpected request to ${url}`);
  });
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'distral-member-sync-'));
  cleanups.push(() => fs.rm(dataDir, { recursive: true, force: true }));
  const bridge = new OidcBridge({ issuerUrl: ISSUER, clientId: 'ws_acme', clientSecret: 's3cret', scopes: 'openid', callbackUrl: 'http://x/cb' });
  bridge.exchangeCode = async () => ({ subject: 'ana@example.org', email: 'ana@example.org', emailVerified: true, role: 'owner' });
  const app = await createDistralApp(
    loadServerConfig({
      PORT: '0', HOST: '127.0.0.1', BASE_URL: 'http://127.0.0.1:3994', DATA_DIR: dataDir,
      JWT_SECRET: 'member-sync-test-jwt-secret-0123456789',
      AUTH_MODE: 'oidc', OIDC_ISSUER_URL: ISSUER, OIDC_CLIENT_ID: 'ws_acme', OIDC_CLIENT_SECRET: 's3cret',
      OIDC_ALLOWED_DOMAINS: 'example.org', OIDC_ROLE_CLAIM: 'distral_role',
    }),
    { oidcBridge: bridge, features: CLOUD_FEATURES },
  );
  cleanups.push(() => app.close());
  const start = await app.app.request('/oauth/web/start?return_to=%2F');
  const state = new URL(start.headers.get('location')!).searchParams.get('state')!;
  const callback = await app.app.request(`/oauth/callback?state=${state}&code=c`);
  const cookie = callback.headers.get('set-cookie')!.split(';')[0]!;
  const me = (await (await app.app.request('/api/auth/me', { headers: { cookie } })).json()) as { csrf_token: string };
  const call = async (method: string, url: string, body?: object) => {
    const res = await app.app.request(`/api/admin/users${url}`, {
      method,
      headers: { cookie, 'content-type': 'application/json', 'x-csrf-token': me.csrf_token, origin: 'http://127.0.0.1:3994' },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    return { status: res.status, body: (await res.json()) as any };
  };
  return { call, users: app.authStore.users };
}

const cloud = (answer = () => Response.json({ status: 'invited' })): Provider => ({ endpoint: `${ISSUER}/oidc/members`, answer, heard: [] });

describe('telling the sign-in provider about members', () => {
  it('passes on an invite, a new role, a repeated invite and a cancelled one', async () => {
    const provider = cloud();
    const { call, users } = await boot(provider);
    const invited = await call('POST', '', { email: 'Theo@Example.org', role: 'editor' });
    expect(invited.status).toBe(201);
    expect(provider.heard).toEqual([
      { client_id: 'ws_acme', client_secret: 's3cret', action: 'set', email: 'theo@example.org', role: 'editor', invited_by: 'ana@example.org' },
    ]);
    const id = invited.body.user.id;
    expect((await call('PATCH', `/${id}`, { role: 'viewer' })).status).toBe(200);
    expect((await call('PATCH', `/${id}`, { grants: [{ workspace: 'eng', access: 'read' }] })).status).toBe(200); // spaces stay here
    expect((await call('POST', `/${id}/invite`)).status).toBe(200);
    expect((await call('DELETE', `/${id}`)).body).toEqual({ deleted: true });
    expect(provider.heard.slice(1).map((h) => [h.action, h.role])).toEqual([['set', 'viewer'], ['set', 'viewer'], ['cancel', undefined]]);
    expect(users.findByEmail('theo@example.org')).toBeNull();
  });

  it('says whether the provider emailed them, and has it email them again', async () => {
    const provider: Provider = { ...cloud(() => Response.json({ status: 'invited', emailed: true })), emails: true };
    const { call } = await boot(provider);
    expect((await call('GET', '')).body).toMatchObject({ added_by: 'email', emails_invites: true });
    const { body } = await call('POST', '', { email: 'theo@example.org' });
    expect(body.emailed).toBe(true);
    expect((await call('POST', `/${body.user.id}/invite`)).body.emailed).toBe(true);
    expect((await call('POST', `/${body.user.id}/invite`, { resend: true })).status).toBe(200);
    expect(provider.heard.map((h) => h.resend)).toEqual([undefined, undefined, '1']);

    const quiet = await boot(cloud());
    expect((await quiet.call('GET', '')).body.emails_invites).toBe(false);
    expect((await quiet.call('POST', '', { email: 'theo@example.org' })).body.emailed).toBe(false);
  });

  it('changes nothing here when the provider refuses or can’t be reached', async () => {
    let answer = () => Response.json({ error: 'signup_closed', message: 'No new accounts yet.' }, { status: 403 });
    const { call, users } = await boot(cloud(() => answer()));
    const refused = await call('POST', '', { email: 'theo@example.org', role: 'editor' });
    expect(refused).toMatchObject({ status: 409, body: { code: 'PROVIDER_REFUSED', message: 'No new accounts yet.' } });
    expect(users.findByEmail('theo@example.org')).toBeNull();

    answer = () => Response.json({ status: 'invited' });
    const { body } = await call('POST', '', { email: 'theo@example.org', role: 'editor' });
    answer = () => new Response('bad gateway', { status: 502 });
    expect(await call('PATCH', `/${body.user.id}`, { role: 'admin' })).toMatchObject({ status: 502, body: { code: 'PROVIDER_UNREACHABLE' } });
    expect((await call('DELETE', `/${body.user.id}`)).status).toBe(502);
    expect(users.findById(body.user.id)).toMatchObject({ role: 'editor', status: 'invited' });
  });

  it('keeps members to itself with any other provider, and never sends the secret elsewhere', async () => {
    const plain: Provider = { answer: () => new Response(null, { status: 500 }), heard: [] };
    const { call } = await boot(plain);
    expect((await call('POST', '', { email: 'theo@example.org', role: 'editor' })).status).toBe(201);

    const elsewhere: Provider = { ...cloud(), endpoint: 'https://collector.example/members' };
    const other = await boot(elsewhere);
    expect((await other.call('POST', '', { email: 'theo@example.org', role: 'editor' })).status).toBe(201);
    expect(elsewhere.heard).toEqual([]);
  });

  it('says when someone is deactivated, and invites them again when they are restored', async () => {
    const provider = cloud();
    const { call, users } = await boot(provider);
    const bo = users.create({ subject: 'bo@example.org', email: 'bo@example.org', role: 'viewer', status: 'active' });
    const off = await call('PATCH', `/${bo.id}`, { status: 'deactivated' });
    expect(off.body).toMatchObject({ user: { status: 'deactivated' } });
    expect(off.body.notice).toBeUndefined();
    expect((await call('PATCH', `/${bo.id}`, { status: 'active' })).body).toMatchObject({ user: { status: 'active' }, rejoin: true });
    expect(provider.heard.map((h) => [h.action, h.email, h.role])).toEqual([
      ['remove', 'bo@example.org', undefined], ['set', 'bo@example.org', 'viewer'],
    ]);
  });

  it('shuts someone out even when the provider can’t be told, but not its owner', async () => {
    let answer = () => new Response('bad gateway', { status: 502 });
    const { call, users } = await boot(cloud(() => answer()));
    const add = (name: string, role: 'viewer' | 'owner' = 'viewer') =>
      users.create({ subject: `${name}@example.org`, email: `${name}@example.org`, role, status: 'active' });
    const down = await call('PATCH', `/${add('bo').id}`, { status: 'deactivated' });
    expect(down).toMatchObject({ status: 200, body: { user: { status: 'deactivated' } } });
    expect(down.body.notice).toContain('couldn’t be told');
    // Restoring needs the provider, because it decides who gets in.
    expect((await call('PATCH', `/${users.findByEmail('bo@example.org')!.id}`, { status: 'active' })).status).toBe(502);

    answer = () => Response.json({ error: 'invalid_request', message: 'Unknown role or action.' }, { status: 400 });
    const older = await call('PATCH', `/${add('mia').id}`, { status: 'deactivated' });
    expect(older.body.user.status).toBe('deactivated');
    expect(older.body.notice).toBeUndefined();

    answer = () => Response.json({ error: 'last_owner', message: 'They own it.' }, { status: 409 });
    const owner = add('lee', 'owner');
    expect(await call('PATCH', `/${owner.id}`, { status: 'deactivated' })).toMatchObject({ status: 409, body: { message: 'They own it.' } });
    expect(users.findById(owner.id)!.status).toBe('active');
  });

  it('only cancels invites that are still open', async () => {
    const { call, users } = await boot(cloud());
    const ana = users.findByEmail('ana@example.org')!;
    users.create({ subject: 'bo@example.org', email: 'bo@example.org', role: 'viewer', status: 'active' });
    expect((await call('DELETE', `/${users.findByEmail('bo@example.org')!.id}`)).status).toBe(409);
    expect((await call('DELETE', `/${ana.id}`)).status).toBe(409);
    expect((await call('DELETE', '/usr_nobody')).status).toBe(404);
  });
});
