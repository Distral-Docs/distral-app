// Copyright Distral. Licensed under the Distral Commercial License (ee/LICENSE).
// Not covered by the Apache-2.0 license of the rest of the repository.

import { generateKeyPairSync } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { PaidFeature } from '@distral/shared';
import { signLicenseKey } from '@distral/ee-licensing';
import { createDistralApp, type DistralAppInstance } from '@distral/server/app';
import { createPat } from '@distral/server/auth/tokens';
import { userForSignIn } from '@distral/server/auth/users';
import { loadServerConfig } from '@distral/server/config';
import { enterpriseOptions } from '../src/index';

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

const SCIM_TOKEN = 'scim-test-token-0123456789-0123456789';
const keys = generateKeyPairSync('ed25519');
const publicKey = keys.publicKey.export({ type: 'spki', format: 'pem' }).toString();
const privateKey = keys.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
const day = 86_400_000;

const licenseFor = (features: PaidFeature[], expiresIn = day): string =>
  signLicenseKey(
    {
      license_id: 'lic_test',
      licensee: 'Example Co',
      edition: 'enterprise',
      features,
      issued_at: new Date(Date.now() - 2 * day).toISOString(),
      expires_at: new Date(Date.now() + expiresIn).toISOString(),
    },
    privateKey,
  );

const stopped = new WeakSet<DistralAppInstance>();

async function boot(licenseKey: string | undefined, at: { dataDir?: string; community?: boolean } = {}): Promise<DistralAppInstance> {
  const dataDir = at.dataDir ?? (await fs.mkdtemp(path.join(os.tmpdir(), 'distral-ee-')));
  cleanups.push(() => fs.rm(dataDir, { recursive: true, force: true }));
  // The Community build is the same server without this folder's options.
  const options = at.community
    ? {}
    : enterpriseOptions({ licenseKey, licensePublicKey: publicKey, scim: { bearerToken: SCIM_TOKEN } }).app;
  const app = await createDistralApp(
    loadServerConfig({
      PORT: '0',
      HOST: '127.0.0.1',
      BASE_URL: 'http://127.0.0.1:3995',
      DATA_DIR: dataDir,
      LOCAL_ADMIN_USERNAME: 'admin',
      LOCAL_ADMIN_PASSWORD: 'owner-password',
      JWT_SECRET: 'enterprise-test-jwt-secret-012345',
    }),
    options,
  );
  cleanups.push(() => (stopped.has(app) ? undefined : app.close()));
  return app;
}

const scim = (app: DistralAppInstance, method: string, url: string, body?: unknown, token = SCIM_TOKEN) =>
  app.app.request(`/scim/v2${url}`, {
    method,
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/scim+json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

const token = (app: DistralAppInstance, subject: string, scopes: Array<'knowledge:read' | 'knowledge:write' | 'admin'>, workspaces = ['*']) =>
  createPat(app.authStore, { label: subject, subject, scopes, workspaces, actorType: 'human' }).token;

const exported = (app: DistralAppInstance, query: string, pat: string) =>
  app.app.request(`/api/admin/audit/export${query}`, { headers: { authorization: `Bearer ${pat}` } });

const savePage = (app: DistralAppInstance, pat: string, page_path: string, change_summary = `Add ${page_path}`) =>
  app.app.request('/api/page', {
    method: 'POST',
    headers: { authorization: `Bearer ${pat}`, 'content-type': 'application/json' },
    body: JSON.stringify({ page_path, title: 'A page', content_markdown: 'Text.', change_summary }),
  });

type User = { id: string; userName: string; displayName?: string; active: boolean };
const user = async (res: Response) => (await res.json()) as User;

describe('without a license that allows them', () => {
  it.each([
    ['no key', undefined],
    ['an expired key', licenseFor(['scim_provisioning', 'audit_log_export'], -day)],
    ['a key signed by someone else', licenseFor(['scim_provisioning', 'audit_log_export']).replace(/\.[^.]+$/, `.${Buffer.alloc(64, 1).toString('base64url')}`)],
    ['a key for other features', licenseFor(['member_roles'])],
  ])('paid features answer 402 with %s, and the wiki works', async (_name, key) => {
    const app = await boot(key);
    const admin = token(app, 'admin', ['knowledge:read', 'knowledge:write', 'admin']);
    expect((await scim(app, 'GET', '/Users')).status).toBe(402);
    expect((await exported(app, '', admin)).status).toBe(402);
    expect((await savePage(app, admin, 'wiki/eng/a.md')).status).toBe(201);
  });

  it('a Community build has neither feature, and lets nobody back in who was removed while licensed', async () => {
    const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'distral-ee-'));
    const licensed = await boot(licenseFor(['scim_provisioning', 'member_roles']), { dataDir });
    const { id } = await user(await scim(licensed, 'POST', '/Users', { userName: 'ana@example.com', active: true }));
    expect((await scim(licensed, 'DELETE', `/Users/${id}`)).ok).toBe(true);
    await licensed.close();
    stopped.add(licensed);

    const app = await boot(undefined, { dataDir, community: true });
    const admin = token(app, 'admin', ['knowledge:read', 'knowledge:write', 'admin']);
    expect((await exported(app, '', admin)).status).toBe(404);
    for (const method of ['GET', 'POST']) {
      const res = await scim(app, method, '/Users', method === 'POST' ? { userName: 'eve@example.com', active: true } : undefined);
      expect(res.headers.get('content-type') ?? '').not.toContain('scim');
    }
    expect(app.authStore.users.findByEmail('eve@example.com')).toBeNull();
    expect(() =>
      userForSignIn(app.authStore, { subject: 'idp|42', email: 'ana@example.com', emailVerified: true }, { defaultRole: 'viewer', ownerEmails: [], community: { namedEmails: ['ana@example.com'] } }),
    ).toThrow(/deactivated/);
  });
});

describe('SCIM', () => {
  const licensed = () => boot(licenseFor(['scim_provisioning', 'member_roles']));
  const ana = { schemas: ['urn:ietf:params:scim:schemas:core:2.0:User'], userName: 'Ana@Example.com', displayName: 'Ana', active: true };

  it('needs its own token', async () => {
    const app = await licensed();
    const admin = token(app, 'admin', ['knowledge:read', 'admin']);
    for (const wrong of ['', 'nope', `${SCIM_TOKEN}x`, admin]) {
      expect((await scim(app, 'GET', '/Users', undefined, wrong)).status).toBe(401);
    }
  });

  it('adds someone who then signs in with the provider, as the same person', async () => {
    const app = await licensed();
    const made = await scim(app, 'POST', '/Users', ana);
    expect(made.status).toBe(201);
    const body = await user(made);
    expect(body).toMatchObject({ userName: 'ana@example.com', displayName: 'Ana', active: true });
    expect(made.headers.get('location')).toBe(`http://127.0.0.1:3995/scim/v2/Users/${body.id}`);
    expect((await scim(app, 'POST', '/Users', ana)).status).toBe(409);

    const signedIn = userForSignIn(app.authStore, { subject: 'idp|42', email: 'ana@example.com', emailVerified: true }, { defaultRole: 'viewer', ownerEmails: [] });
    expect(signedIn).toMatchObject({ id: body.id, role: 'editor', status: 'active', subject: 'idp|42' });
  });

  // Entra sends "False" as a string, in more than one shape. Read as true, the person would keep access.
  it.each([
    ['a boolean', 'PATCH', { Operations: [{ op: 'replace', path: 'active', value: false }] }],
    ['the string "False"', 'PATCH', { Operations: [{ op: 'Replace', path: 'active', value: 'False' }] }],
    ['an object without a path', 'PATCH', { Operations: [{ op: 'Replace', value: { active: 'False' } }] }],
    ['a whole user', 'PUT', { ...ana, active: false }],
    ['a delete', 'DELETE', undefined],
  ])('ends all access with %s', async (_name, method, body) => {
    const app = await licensed();
    const { id } = await user(await scim(app, 'POST', '/Users', ana));
    userForSignIn(app.authStore, { subject: 'idp|42', email: 'ana@example.com', emailVerified: true }, { defaultRole: 'viewer', ownerEmails: [] });
    const pat = token(app, 'idp|42', ['knowledge:read']);
    const read = () => app.app.request('/api/tree', { headers: { authorization: `Bearer ${pat}` } });
    expect((await read()).status).toBe(200);

    expect((await scim(app, method, `/Users/${id}`, body)).ok).toBe(true);
    expect((await read()).status).toBe(401);
    expect((await user(await scim(app, 'GET', `/Users/${id}`))).active).toBe(false);
    expect(() =>
      userForSignIn(app.authStore, { subject: 'idp|42', email: 'ana@example.com', emailVerified: true }, { defaultRole: 'viewer', ownerEmails: [] }),
    ).toThrow(/deactivated/);

    await scim(app, 'PATCH', `/Users/${id}`, { Operations: [{ op: 'replace', path: 'active', value: 'True' }] });
    expect(app.authStore.users.findById(id)?.status).toBe('active');
  });

  it('refuses what it can not read instead of guessing', async () => {
    const app = await licensed();
    const { id } = await user(await scim(app, 'POST', '/Users', ana));
    for (const value of ['no', 0, null, {}]) {
      expect((await scim(app, 'PATCH', `/Users/${id}`, { Operations: [{ op: 'replace', path: 'active', value }] })).status).toBe(400);
    }
    expect((await scim(app, 'GET', '/Users?filter=title%20co%20%22x%22')).status).toBe(400);
    expect((await scim(app, 'POST', '/Users', { userName: 'not-an-email' })).status).toBe(400);
    expect((await user(await scim(app, 'GET', `/Users/${id}`))).active).toBe(true);
  });

  it('never removes the last owner', async () => {
    const app = await licensed();
    const owner = app.authStore.users.list().find((u) => u.role === 'owner')!;
    expect((await scim(app, 'DELETE', `/Users/${owner.id}`)).status).toBe(409);
    expect(app.authStore.users.findById(owner.id)?.status).toBe('active');
  });

  it('finds, pages and renames people', async () => {
    const app = await licensed();
    await scim(app, 'POST', '/Users', ana);
    const ben = await user(await scim(app, 'POST', '/Users', { userName: 'ben', emails: [{ value: 'ben@example.com', primary: true }] }));
    const query = async (q: string) => (await (await scim(app, 'GET', `/Users?${q}`)).json()) as { totalResults: number; Resources: User[] };
    expect((await query('filter=userName%20eq%20%22ANA%40example.com%22')).Resources.map((u) => u.userName)).toEqual(['ana@example.com']);
    const page = await query('startIndex=2&count=1');
    expect(page.totalResults).toBe(3);
    expect(page.Resources).toHaveLength(1);

    const rename = (email: string) => scim(app, 'PATCH', `/Users/${ben.id}`, { Operations: [{ op: 'replace', path: 'userName', value: email }] });
    expect((await rename('ana@example.com')).status).toBe(409);
    expect((await user(await rename('benjamin@example.com'))).userName).toBe('benjamin@example.com');
  });
});

describe('audit log export', () => {
  const licensed = () => boot(licenseFor(['audit_log_export']));

  it('gives every record in order, and can go on from the last one', async () => {
    const app = await licensed();
    const admin = token(app, 'admin', ['knowledge:read', 'knowledge:write', 'admin']);
    // More than the 100 records a query gives at most, and more than one batch.
    for (let i = 0; i < 620; i += 1) {
      app.knowledge.audit.record({
        actor: 'admin', client: 'test', subject: 'admin', operation: 'read', workspace: 'eng',
        pageIds: [], pagePaths: [], sources: [], outcome: 'read', summary: `Read ${i}`,
      });
    }
    const res = await exported(app, '', admin);
    expect(res.headers.get('x-distral-audit-chain-valid')).toBe('true');
    const records = (await res.text()).trim().split('\n').map((line) => JSON.parse(line) as { seq: number; receiptHash: string });
    expect(records.length).toBeGreaterThanOrEqual(620);
    expect(records.map((r) => r.seq)).toEqual(records.map((_, i) => i + 1));
    expect(records.at(-1)!.receiptHash).toBe(res.headers.get('x-distral-audit-head-hash'));

    const rest = (await (await exported(app, `?after=${records.length - 2}`, admin)).text()).trim().split('\n');
    expect(rest).toHaveLength(2);
  });

  it('writes CEF that text from a page can not break', async () => {
    const app = await licensed();
    const admin = token(app, 'admin', ['knowledge:read', 'knowledge:write', 'admin']);
    await savePage(app, admin, 'wiki/eng/a.md', 'a|b=c\\d\nCEF:0|forged');
    const lines = (await (await exported(app, '?format=cef', admin)).text()).trim().split('\n');
    const line = lines.find((l) => l.includes('forged'))!;
    expect(lines.every((l) => l.startsWith('CEF:0|Distral|Distral Docs|'))).toBe(true);
    expect(line).toContain('a\\|b=c\\\\d\\nCEF:0\\|forged|');
    expect(line).toContain('msg=a|b\\=c\\\\d\\nCEF:0|forged');
    expect(line).toContain('cs1=eng');
  });

  it('is for admins, and keeps to the spaces of the token', async () => {
    const app = await licensed();
    const admin = token(app, 'admin', ['knowledge:read', 'knowledge:write', 'admin']);
    await savePage(app, admin, 'wiki/eng/a.md');
    await savePage(app, admin, 'wiki/hr/secret.md');
    expect((await exported(app, '', token(app, 'admin', ['knowledge:read', 'knowledge:write']))).status).toBe(403);
    expect((await exported(app, '?format=xml', admin)).status).toBe(400);

    const narrow = token(app, 'admin', ['knowledge:read', 'admin'], ['eng']);
    const text = await (await exported(app, '', narrow)).text();
    expect(text).toContain('wiki/eng/a.md');
    expect(text).not.toContain('secret');
    expect(await (await exported(app, '?workspace=hr', narrow)).text()).toBe('');
  });
});
