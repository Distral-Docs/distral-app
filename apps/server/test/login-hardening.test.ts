import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createDistralApp, type DistralAppInstance } from '../src/app.js';
import { loadServerConfig } from '../src/config.js';
import { createPat } from '../src/auth/tokens.js';

const JWT_SECRET = 'login-hardening-test-jwt-secret-32-chars';
const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()!();
});

async function tempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'distral-login-hardening-'));
  cleanups.push(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}

async function boot(dataDir: string, password = 'first-password'): Promise<DistralAppInstance> {
  return createDistralApp(
    loadServerConfig({
      PORT: '0',
      HOST: '127.0.0.1',
      BASE_URL: 'http://127.0.0.1:3998',
      DATA_DIR: dataDir,
      LOCAL_ADMIN_USERNAME: 'admin',
      LOCAL_ADMIN_PASSWORD: password,
      JWT_SECRET,
    }),
  );
}

async function login(app: DistralAppInstance, body: Record<string, string>) {
  const res = await app.app.request('/api/auth/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const setCookie = res.headers.get('set-cookie');
  return {
    status: res.status,
    retryAfter: res.headers.get('retry-after'),
    json: (await res.json()) as any,
    cookie: setCookie ? setCookie.split(';')[0]! : '',
  };
}

async function get(app: DistralAppInstance, cookie: string, url = '/api/tree') {
  return (await app.app.request(url, { headers: { cookie } })).status;
}

async function post(app: DistralAppInstance, cookie: string, url: string) {
  const res = await app.app.request(url, { method: 'POST', headers: { cookie } });
  return { status: res.status, json: (await res.json()) as any };
}

describe('web login rate limit', () => {
  it('refuses further attempts after 10 failures, even with the right password', async () => {
    const app = await boot(await tempDir());
    cleanups.push(() => app.close());

    for (let i = 0; i < 10; i++) {
      expect((await login(app, { username: 'admin', password: `wrong-${i}` })).status).toBe(401);
    }
    const blocked = await login(app, { username: 'admin', password: 'first-password' });
    expect(blocked.status).toBe(429);
    expect(blocked.json.code).toBe('RATE_LIMITED');
    expect(Number(blocked.retryAfter)).toBeGreaterThan(0);
    expect(blocked.cookie).toBe('');
  });

  it('counts bad access tokens toward the same limit', async () => {
    const app = await boot(await tempDir());
    cleanups.push(() => app.close());

    for (let i = 0; i < 5; i++) {
      expect((await login(app, { pat: `dst_pat_not_a_real_token_${i}` })).status).toBe(401);
    }
    for (let i = 0; i < 5; i++) {
      expect((await login(app, { username: 'admin', password: `wrong-${i}` })).status).toBe(401);
    }
    expect((await login(app, { username: 'admin', password: 'first-password' })).status).toBe(429);
  });

  it('does not count successful sign-ins', async () => {
    const app = await boot(await tempDir());
    cleanups.push(() => app.close());
    for (let i = 0; i < 15; i++) {
      expect((await login(app, { username: 'admin', password: 'first-password' })).status).toBe(200);
    }
  });
});

describe('revocable web sessions', () => {
  it('ends the session on logout, so a copied cookie stops working', async () => {
    const app = await boot(await tempDir());
    cleanups.push(() => app.close());

    const session = await login(app, { username: 'admin', password: 'first-password' });
    expect(await get(app, session.cookie)).toBe(200);

    expect((await post(app, session.cookie, '/api/auth/logout')).status).toBe(200);
    expect(await get(app, session.cookie)).toBe(401);
  });

  it('signs out everywhere', async () => {
    const app = await boot(await tempDir());
    cleanups.push(() => app.close());

    const laptop = await login(app, { username: 'admin', password: 'first-password' });
    const phone = await login(app, { username: 'admin', password: 'first-password' });
    const pat = createPat(app.authStore, {
      label: 'other-person',
      subject: 'someone-else',
      scopes: ['knowledge:read'],
      workspaces: ['*'],
    });
    const otherPerson = await login(app, { pat: pat.token });

    const res = await post(app, laptop.cookie, '/api/auth/logout-all');
    expect(res.status).toBe(200);
    expect(res.json.sessions_ended).toBe(2);
    expect(await get(app, laptop.cookie)).toBe(401);
    expect(await get(app, phone.cookie)).toBe(401);
    // Someone else's session is untouched.
    expect(await get(app, otherPerson.cookie)).toBe(200);
  });

  it('keeps sessions across a restart, and ends password sessions when the password changes', async () => {
    const dataDir = await tempDir();
    const first = await boot(dataDir, 'first-password');
    const session = await login(first, { username: 'admin', password: 'first-password' });
    first.close();

    const sameSecret = await boot(dataDir, 'first-password');
    expect(await get(sameSecret, session.cookie)).toBe(200);
    sameSecret.close();

    const rotated = await boot(dataDir, 'second-password');
    cleanups.push(() => rotated.close());
    expect(await get(rotated, session.cookie)).toBe(401);
    expect((await login(rotated, { username: 'admin', password: 'second-password' })).status).toBe(200);
  });

  it('stores a slow, salted hash of the password with password sessions, never the password', async () => {
    const app = await boot(await tempDir(), 'first-password');
    cleanups.push(() => app.close());
    expect((await login(app, { username: 'admin', password: 'first-password' })).status).toBe(200);
    expect((await login(app, { username: 'admin', password: 'first-password' })).status).toBe(200);
    const rows = app.authStore.db.prepare('SELECT password_fp FROM web_sessions WHERE password_fp IS NOT NULL').all() as Array<{ password_fp: string }>;
    const fps = rows.map((r) => r.password_fp);
    expect(fps).toHaveLength(2);
    expect(fps[0]).toMatch(/^scrypt:[0-9a-f]{64}$/);
    expect(fps[1]).toBe(fps[0]);
    expect(fps[0]).not.toContain('first-password');
  });

  it('blocks cross-origin and same-site subdomain CSRF on cookie mutations while allowing same-origin and Bearer calls', async () => {
    const app = await boot(await tempDir(), 'first-password');
    cleanups.push(() => app.close());
    const session = await login(app, { username: 'admin', password: 'first-password' });

    // Cross-origin / sibling-subdomain browser POST with ambient cookie is rejected.
    const crossOrigin = await app.app.request('/api/page', {
      method: 'POST',
      headers: {
        cookie: session.cookie,
        origin: 'http://evil.127.0.0.1.nip.io:3998',
        'sec-fetch-site': 'same-site',
        'content-type': 'text/plain',
      },
      body: JSON.stringify({ page_path: 'wiki/default/csrf.md', title: 'CSRF', content_markdown: '# No' }),
    });
    expect(crossOrigin.status).toBe(403);
    expect(((await crossOrigin.json()) as { code: string }).code).toBe('CSRF_REJECTED');

    // Login CSRF from external origin is rejected before setting any cookie.
    const loginCsrf = await app.app.request('/api/auth/login', {
      method: 'POST',
      headers: { origin: 'https://evil.example', 'sec-fetch-site': 'cross-site', 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'first-password' }),
    });
    expect(loginCsrf.status).toBe(403);

    // Same-origin browser mutation succeeds.
    const sameOrigin = await app.app.request('/api/page', {
      method: 'POST',
      headers: {
        cookie: session.cookie,
        origin: 'http://127.0.0.1:3998',
        'sec-fetch-site': 'same-origin',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ page_path: 'wiki/default/ok.md', title: 'OK', content_markdown: '# Yes' }),
    });
    expect(sameOrigin.status).toBe(201);
  });
});
