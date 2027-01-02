import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createDistralApp, type DistralAppInstance } from '../src/app.js';
import type { OidcBridge } from '../src/auth/oidc.js';
import { createPat } from '../src/auth/tokens.js';
import { loadServerConfig } from '../src/config.js';

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

/** A Community server whose owner tried every setting that limits members somewhere else. */
async function boot() {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'distral-no-controls-'));
  cleanups.push(() => fs.rm(dataDir, { recursive: true, force: true }));
  let email = 'owner@example.org';
  const app = await createDistralApp(
    loadServerConfig({
      PORT: '0', HOST: '127.0.0.1', BASE_URL: 'http://127.0.0.1:3992', DATA_DIR: dataDir,
      JWT_SECRET: 'no-controls-test-jwt-secret-01234567', AUTH_MODE: 'oidc', OIDC_ISSUER_URL: 'https://idp.example',
      OIDC_CLIENT_ID: 'distral', OIDC_ALLOWED_EMAILS: 'owner@example.org,mia@example.org',
      DISTRAL_PUBLIC_DOCS: 'true', DISTRAL_LICENSE_KEY: 'not-a-license', SCIM_BEARER_TOKEN: 'x'.repeat(40),
      OIDC_ROLE_CLAIM: 'role', OIDC_GROUP_ROLE_MAP: '{"Staff":"viewer","Boss":"admin"}', OIDC_GROUP_WORKSPACE_MAP: '{"Staff":["eng"]}',
    }),
    {
      oidcBridge: {
        buildAuthorizationUrl: async ({ state }: { state: string }) => `https://idp.example/authorize?state=${state}`,
        exchangeCode: async () => ({ subject: email, email, emailVerified: true, role: 'viewer', groups: ['Staff'] }),
      } as unknown as OidcBridge,
    },
  );
  cleanups.push(() => app.close());
  const signIn = async (who: string) => {
    email = who;
    const start = await app.app.request('/oauth/web/start?return_to=/');
    const state = new URL(start.headers.get('location')!).searchParams.get('state')!;
    const back = await app.app.request(`/oauth/callback?state=${state}&code=c`);
    const cookie = back.headers.get('set-cookie')!.split(';')[0]!;
    return async (method: string, url: string, body?: object) => {
      const res = await app.app.request(url, {
        method, headers: { cookie, 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}),
      });
      const text = await res.text();
      return { status: res.status, text, body: (() => { try { return JSON.parse(text); } catch { return null; } })() as any };
    };
  };
  return { app, owner: await signIn('owner@example.org'), member: await signIn('mia@example.org') };
}

const page = (page_path: string, extra: object = {}) => ({ page_path, title: 'Plan', content_markdown: '# Plan\n', ...extra });

async function toolNames(app: DistralAppInstance, subject: string): Promise<string[]> {
  const { token } = createPat(app.authStore, { label: 't', subject, scopes: ['knowledge:read', 'knowledge:write'], workspaces: ['*'] });
  const res = await app.app.request('/mcp', {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
  });
  return [...(await res.text()).matchAll(/"name":"([a-z_]+)","title"/g)].map((m) => m[1]!);
}

describe('Community', () => {
  it('has an owner and members, and no setting, route or tool that limits a member', async () => {
    const { app, owner, member } = await boot();
    expect((await owner('GET', '/api/auth/me')).body.principal.role).toBe('owner');
    expect((await member('GET', '/api/auth/me')).body.principal.role).toBe('editor');
    expect((await owner('GET', '/api/admin/users')).body.users.map((u: any) => [u.role, u.grants])).toEqual(expect.arrayContaining([['owner', []], ['editor', []]]));

    // A member reads and edits every space.
    for (const space of ['eng', 'finance']) {
      expect((await member('POST', '/api/page', page(`wiki/${space}/plan.md`))).status).toBe(201);
      expect((await owner('GET', `/api/page?path=wiki/${space}/plan.md`)).status).toBe(200);
    }
    // Roles and spaces can't be given, by invite or afterwards.
    const mia = app.authStore.users.findByEmail('mia@example.org')!;
    for (const body of [{ role: 'viewer' }, { role: 'admin' }, { grants: [{ workspace: 'eng', access: 'read' }] }]) {
      expect((await owner('PATCH', `/api/admin/users/${mia.id}`, body)).status).toBe(402);
      expect((await owner('POST', '/api/admin/users', { email: 'new@example.org', ...body })).status).toBe(402);
    }
    expect((await owner('GET', '/api/admin/audit/export')).status).toBe(404);
    const scim = await app.app.request('/scim/v2/Users', { headers: { authorization: `Bearer ${'x'.repeat(40)}` } });
    expect(scim.headers.get('content-type') ?? '').not.toContain('json');

    const tools = await toolNames(app, 'mia@example.org');
    expect(tools.length).toBeGreaterThan(20);
    expect(tools.filter((n) => /role|grant|rule|member|user|permission|audit|scim|publish/.test(n))).toEqual([]);

    // A rules file that names people tells nobody apart: what it closes is closed to the owner too.
    const rules = path.join(app.knowledge.store.repoDir, '.distral', 'policies.yaml');
    await fs.mkdir(path.dirname(rules), { recursive: true });
    await fs.writeFile(rules, 'version: 1\nrules:\n  - { id: pay, effect: deny, match: { subjects: [mia@example.org], path_prefixes: [wiki/finance] } }\n');
    for (const who of [owner, member]) {
      expect((await who('GET', '/api/page?path=wiki/eng/plan.md')).status).toBe(200);
      expect((await who('GET', '/api/page?path=wiki/finance/plan.md')).status).toBe(403);
      expect((await who('GET', '/api/tree')).text).not.toContain('wiki/finance');
      expect((await who('GET', '/api/freshness?include_problems=true')).text).not.toContain('wiki/finance');
      expect((await who('POST', '/api/ontology/query', {})).text).not.toContain('wiki/finance');
    }
  });

  it('puts on the internet only what the owner made public, and nothing a rules file closes', async () => {
    const { app, owner, member } = await boot();
    expect((await member('POST', '/api/page', page('wiki/eng/plan.md'))).status).toBe(201);
    expect((await member('POST', '/api/page', page('wiki/eng/open.md', { visibility: 'public', status: 'active' }))).status).toBe(403);
    expect((await owner('POST', '/api/page', page('wiki/eng/open.md', { visibility: 'public', status: 'active' }))).status).toBe(201);
    const pages = async () => (await app.app.request('/public/api/navigation')).text();
    const first = await pages();
    expect(first).toContain('wiki/eng/open.md');
    expect(first).not.toContain('wiki/eng/plan.md');

    const rules = path.join(app.knowledge.store.repoDir, '.distral', 'policies.yaml');
    await fs.mkdir(path.dirname(rules), { recursive: true });
    await fs.writeFile(rules, 'version: 1\nrules:\n  - { id: eng, effect: deny, match: { roles: [viewer], path_prefixes: [wiki/eng] } }\n');
    expect(await pages()).not.toContain('wiki/eng/open.md');
    expect((await app.app.request('/public/api/page?path=wiki/eng/open.md')).status).toBe(404);
  });
});
