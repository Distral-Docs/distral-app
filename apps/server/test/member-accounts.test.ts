import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDistralApp, type DistralAppInstance } from '../src/app.js';
import { COMMUNITY_FEATURES } from '@distral/shared';
import { createPat } from '../src/auth/tokens.js';
import { signInOptions, userForSignIn } from '../src/auth/users.js';
import { loadServerConfig } from '../src/config.js';

/**
 * A plain self-hosted server: no sign-in provider and no mail server. The owner adds someone with a
 * username and a first password, and that person gets all the way in, in the browser and through an AI tool.
 */
const BASE = 'http://127.0.0.1:3994';
const OWNER = { username: 'admin', password: 'owner-password' };
const FIRST = 'first-password';
const OWN = 'my-own-password';

let app: DistralAppInstance;
let dataDir: string;
let ip = 0;
const boot = (env: Record<string, string> = {}) =>
  createDistralApp(
    loadServerConfig({
      PORT: '0', HOST: '127.0.0.1', BASE_URL: BASE, DATA_DIR: dataDir, LOCAL_ADMIN_PASSWORD: OWNER.password,
      JWT_SECRET: 'member-accounts-test-jwt-secret-01234', ...env,
    }),
  );

beforeEach(async () => {
  dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'distral-members-'));
  app = await boot();
});
afterEach(async () => {
  vi.useRealTimers();
  await app.close();
  await fs.rm(dataDir, { recursive: true, force: true });
});

type Answer = { status: number; body: any; cookie: string };
/** Requests come from a new address each time unless `from` says otherwise. */
async function send(method: string, url: string, body?: object, cookie = '', from = `10.0.0.${++ip}`): Promise<Answer> {
  const res = await app.app.request(
    url,
    { method, headers: { cookie, 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) },
    { incoming: { socket: { remoteAddress: from, remotePort: 1, remoteFamily: 'IPv4' } } },
  );
  return { status: res.status, body: await res.json().catch(() => null), cookie: res.headers.get('set-cookie')?.split(';')[0] ?? '' };
}
const signIn = (username: string, password: string, extra: object = {}, from?: string) =>
  send('POST', '/api/auth/login', { username, password, ...extra }, '', from);
const owner = async () => (await signIn(OWNER.username, OWNER.password)).cookie;

/** Adds Ana, who has already chosen her own password unless `first` is set. */
async function addAna(as: string, { first = false } = {}) {
  const { body } = await send('POST', '/api/admin/users', { username: 'Ana', password: FIRST, display_name: 'Ana Ruiz' }, as);
  const cookie = first ? '' : (await signIn('ana', FIRST, { new_password: OWN })).cookie;
  return { id: body.user.id as string, cookie };
}

/** An AI tool connecting: the sign-in page's form, then the code for tokens. */
async function aiTool() {
  const verifier = randomBytes(32).toString('base64url');
  const redirect_uri = 'https://claude.ai/api/mcp/auth_callback';
  const { body: client } = await send('POST', '/oauth/register', { client_name: 'Claude', redirect_uris: [redirect_uri], token_endpoint_auth_method: 'none' });
  const form = {
    client_id: client.client_id, redirect_uri, state: 's', scope: 'knowledge:read knowledge:write', resource: `${BASE}/mcp`,
    code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256',
  };
  const approve = (fields: Record<string, string>) =>
    app.app.request('/oauth/authorize', {
      method: 'POST',
      headers: { origin: BASE, 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ ...form, ...fields }).toString(),
    });
  const token = (fields: Record<string, string>) => send('POST', '/oauth/token', { client_id: client.client_id, ...fields });
  const redeem = async (res: Response) => {
    const code = new URL(res.headers.get('location')!).searchParams.get('code')!;
    return (await token({ grant_type: 'authorization_code', code, redirect_uri, code_verifier: verifier })).body;
  };
  return { approve, redeem, token };
}
const mcp = async (accessToken: string) =>
  (
    await app.app.request('/mcp', {
      method: 'POST',
      headers: { authorization: `Bearer ${accessToken}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    })
  ).status;

describe('adding people without a sign-in provider', () => {
  it('gets a new person from the owner’s form into the wiki, on a password only they know', async () => {
    const as = await owner();
    const added = await send('POST', '/api/admin/users', { username: ' Ana ', password: FIRST, display_name: 'Ana Ruiz' }, as);
    expect(added.status).toBe(201);
    expect(added.body.user).toMatchObject({ subject: 'ana', display_name: 'Ana Ruiz', role: 'editor', status: 'active', sign_in: 'temporary_password' });

    // The first password opens nothing by itself.
    const first = await signIn('ana', FIRST);
    expect(first).toMatchObject({ status: 403, cookie: '', body: { code: 'PASSWORD_CHANGE_REQUIRED' } });
    expect((await signIn('ana', FIRST, { new_password: 'short' })).body.message).toBe('Password must be at least 8 characters.');
    expect((await signIn('ana', FIRST, { new_password: FIRST })).status).toBe(400);

    const ana = await signIn('Ana', FIRST, { new_password: OWN });
    expect(ana).toMatchObject({ status: 200, body: { authenticated: true, principal: { subject: 'ana', role: 'editor' } } });
    expect(ana.body.principal.scopes).not.toContain('admin');
    expect((await send('POST', '/api/page', { page_path: 'wiki/eng/a.md', title: 'A', content_markdown: '# A\n\nBody.\n' }, ana.cookie)).status).toBe(201);
    expect((await send('GET', '/api/admin/users', undefined, ana.cookie)).status).toBe(403);
    expect((await send('GET', '/api/auth/me', undefined, ana.cookie)).body.local_password_managed_by).toBe('db');

    expect((await signIn('ana', FIRST)).status).toBe(401);
    expect((await signIn('ana', OWN)).status).toBe(200);
  });

  it('stores passwords hashed and never sends one back', async () => {
    const as = await owner();
    await addAna(as);
    const list = await send('GET', '/api/admin/users', undefined, as);
    expect(list.body.added_by).toBe('password');
    expect(list.body.users.map((u: any) => [u.subject, u.sign_in])).toEqual([['admin', 'built_in'], ['ana', 'password']]);
    expect(JSON.stringify(list.body)).not.toMatch(/scrypt|password_hash|my-own|first-password/);
    app.authStore.close();
    const files = (await fs.readdir(dataDir, { recursive: true })).filter((f) => f.includes('auth.db'));
    for (const f of files) expect(await fs.readFile(path.join(dataDir, f), 'latin1')).not.toMatch(/my-own-password|first-password/);
    app = await boot();
    expect((await signIn('ana', OWN)).status).toBe(200);
  });

  it('refuses names that are taken, reserved or unusable, weak passwords, and email invites', async () => {
    const as = await owner();
    await addAna(as);
    createPat(app.authStore, { label: 'bot', subject: 'build-bot', scopes: ['knowledge:read'] });
    const add = (body: object) => send('POST', '/api/admin/users', body, as);
    for (const username of ['ana', 'ANA', 'admin', 'Admin', 'build-bot']) {
      expect((await add({ username, password: FIRST })).status, username).toBe(409);
    }
    for (const username of ['', 'two words', '-dash', 'a'.repeat(65), '<b>']) {
      expect((await add({ username, password: FIRST })).status, username).toBe(400);
    }
    expect((await add({ username: 'ben', password: 'short' })).body.message).toBe('Password must be at least 8 characters.');
    expect((await add({ email: 'ben@example.org' })).body.message).toMatch(/no sign-in provider/);
    expect((await add({ username: 'ben', password: FIRST, role: 'viewer' })).body.code).toBe('FEATURE_NOT_LICENSED');
    expect(app.authStore.users.count()).toBe(2);
  });

  it('slows down guessing one person’s password from many addresses, without stopping anyone else', async () => {
    const as = await owner();
    const ana = await addAna(as);
    for (let i = 0; i < 10; i++) expect((await signIn('ana', `guess-${i}`)).status).toBe(401);
    expect((await signIn('ana', OWN)).body.code).toBe('RATE_LIMITED');
    expect((await signIn(OWNER.username, OWNER.password)).status).toBe(200);
    // A new password from the owner lets them straight back in.
    await send('POST', `/api/admin/users/${ana.id}/password`, { password: 'second-password' }, as);
    expect((await signIn('ana', 'second-password', { new_password: 'another-password' })).status).toBe(200);

    // A name nobody has is treated the same, and no number of failures stops the owner's own account.
    for (let i = 0; i < 10; i++) expect((await signIn('nobody', FIRST)).body).toEqual({ code: 'UNAUTHORIZED', message: 'Invalid username or password' });
    expect((await signIn('nobody', FIRST)).status).toBe(429);
    for (let i = 0; i < 12; i++) await signIn(OWNER.username, 'wrong-password');
    expect((await signIn(OWNER.username, OWNER.password)).status).toBe(200);
  });

  it('lets a member change their own password, which signs out their other browsers', async () => {
    const ana = await addAna(await owner());
    const other = (await signIn('ana', OWN)).cookie;
    const change = (current_password: string, new_password: string) => send('POST', '/api/auth/password', { current_password, new_password }, ana.cookie);
    expect((await change('wrong-password', 'new-password-1')).status).toBe(401);
    expect((await change(OWN, OWN)).status).toBe(400);
    const changed = await change(OWN, 'new-password-1');
    expect(changed.status).toBe(200);
    expect((await send('GET', '/api/tree', undefined, other)).status).toBe(401);
    expect((await send('GET', '/api/tree', undefined, changed.cookie)).status).toBe(200);
    expect((await signIn('ana', OWN)).status).toBe(401);
    // The owner's own password is a different one.
    expect((await signIn(OWNER.username, OWNER.password)).status).toBe(200);
  });

  it('ends sessions when the owner deactivates someone, and leaves the server’s own account alone', async () => {
    const as = await owner();
    const ana = await addAna(as);
    expect((await send('PATCH', `/api/admin/users/${ana.id}`, { status: 'deactivated' }, as)).status).toBe(200);
    expect((await send('GET', '/api/tree', undefined, ana.cookie)).status).toBe(401);
    expect((await signIn('ana', OWN)).body.message).toBe('This account has been deactivated.');
    await send('PATCH', `/api/admin/users/${ana.id}`, { status: 'active' }, as);
    expect((await signIn('ana', OWN)).status).toBe(200);

    const me = app.authStore.users.findBySubject('admin')!;
    const reset = await send('POST', `/api/admin/users/${me.id}/password`, { password: 'taken-over-1' }, as);
    expect(reset.status).toBe(409);
    expect((await signIn(OWNER.username, OWNER.password)).status).toBe(200);
  });

  it('explains what to do about an email invite that nobody can accept', async () => {
    const as = await owner();
    const invited = app.authStore.users.create({ subject: null, email: 'old@example.org', role: 'editor', status: 'invited' });
    const res = await send('POST', `/api/admin/users/${invited.id}/password`, { password: FIRST }, as);
    expect(res).toMatchObject({ status: 409, body: { message: expect.stringContaining('Cancel the invite') } });
    expect((await send('DELETE', `/api/admin/users/${invited.id}`, undefined, as)).body.deleted).toBe(true);
    expect((await send('POST', '/api/admin/users', { username: 'old@example.org', password: FIRST }, as)).status).toBe(201);
  });
});

describe('AI tools for people added with a password', () => {
  it('connects with their own username, choosing a password on the way if they haven’t yet', async () => {
    await addAna(await owner(), { first: true });
    const claude = await aiTool();
    const asked = await claude.approve({ username: 'ana', password: FIRST });
    expect(asked.status).toBe(401);
    const page = await asked.text();
    expect(page).toContain('Choose your own password to finish.');
    expect(page).toContain('name="new_password"');
    expect(page).toContain('value="ana"');
    expect(await (await claude.approve({ username: 'ana', password: FIRST, new_password: 'short' })).text()).toContain('at least 8 characters');

    const approved = await claude.approve({ username: 'ana', password: FIRST, new_password: OWN });
    expect(approved.status).toBe(302);
    expect(await mcp((await claude.redeem(approved)).access_token)).toBe(200);
    expect((await signIn('ana', OWN)).status).toBe(200);
    expect((await claude.approve({ username: 'ana', password: 'wrong-password' })).status).toBe(401);
  });

  it('disconnects them when the owner resets the password', async () => {
    const as = await owner();
    const ana = await addAna(as);
    const claude = await aiTool();
    const tokens = await claude.redeem(await claude.approve({ username: 'ANA', password: OWN }));
    expect(await mcp(tokens.access_token)).toBe(200);

    vi.useFakeTimers({ now: Date.now() + 2000, toFake: ['Date'] });
    expect((await send('POST', `/api/admin/users/${ana.id}/password`, { password: 'second-password' }, as)).status).toBe(200);
    expect(await mcp(tokens.access_token)).toBe(401);
    expect((await claude.token({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token })).status).toBe(400);
    expect((await send('GET', '/api/tree', undefined, ana.cookie)).status).toBe(401);

    // Still cut off once they have a new password, until they connect again.
    const again = await claude.approve({ username: 'ana', password: 'second-password', new_password: 'third-password' });
    expect(await mcp(tokens.access_token)).toBe(401);
    expect(await mcp((await claude.redeem(again)).access_token)).toBe(200);
  });
});

it('leaves passwords to the provider when the server has one', async () => {
  const as = await owner();
  await addAna(as);
  const { body: cleo } = await send('POST', '/api/admin/users', { username: 'Cleo@example.org', password: FIRST }, as);
  await app.close();
  app = await boot({ AUTH_MODE: 'oidc', OIDC_ISSUER_URL: 'https://idp.example', OIDC_CLIENT_ID: 'distral', OIDC_ALLOWED_DOMAINS: 'example.org' });
  expect((await signIn('ana', OWN)).status).toBe(400);
  const { token } = createPat(app.authStore, { label: 'o', subject: 'admin', scopes: ['admin', 'knowledge:read'], actorType: 'human' });
  const post = (url: string, body: object) =>
    app.app.request(url, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  expect((await post('/api/admin/users', { username: 'ben', password: FIRST })).status).toBe(400);
  expect((await post('/api/admin/users', { email: 'ben@example.org' })).status).toBe(201);
  // Someone whose username is the address they have at the provider keeps their account.
  const identity = { subject: 'Cleo@Example.org', email: 'Cleo@Example.org', emailVerified: true };
  expect(userForSignIn(app.authStore, identity, signInOptions(app.config, COMMUNITY_FEATURES)).id).toBe(cleo.user.id);
  const ana = app.authStore.users.findBySubject('ana')!;
  expect((await post(`/api/admin/users/${ana.id}/password`, { password: FIRST })).status).toBe(409);
});
