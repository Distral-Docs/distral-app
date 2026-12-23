import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createDistralApp, type DistralAppInstance } from '../src/app.js';
import { loadServerConfig } from '../src/config.js';
import { hashLocalPassword, verifyLocalPasswordHash } from '../src/auth/local-credentials.js';

const JWT_SECRET = 'first-run-setup-test-jwt-secret-32-chars';
const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()!();
});

async function tempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'distral-first-run-setup-'));
  cleanups.push(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}

async function boot(
  dataDir: string,
  envOverrides: Record<string, string | undefined> = {},
): Promise<DistralAppInstance> {
  return createDistralApp(
    loadServerConfig({
      PORT: '0',
      HOST: '127.0.0.1',
      BASE_URL: 'http://127.0.0.1:3999',
      DATA_DIR: dataDir,
      JWT_SECRET,
      ...envOverrides,
    }),
  );
}

function cookieFrom(res: Response): string {
  const setCookie = res.headers.get('set-cookie');
  return setCookie ? setCookie.split(';')[0]! : '';
}

describe('local password scrypt hashing', () => {
  it('hashes and verifies passwords with per-hash salt', () => {
    const h1 = hashLocalPassword('correct horse battery staple');
    const h2 = hashLocalPassword('correct horse battery staple');
    expect(h1.startsWith('scrypt$16384$8$1$')).toBe(true);
    expect(h1).not.toBe(h2);
    expect(verifyLocalPasswordHash('correct horse battery staple', h1)).toBe(true);
    expect(verifyLocalPasswordHash('wrong-password', h1)).toBe(false);
    expect(verifyLocalPasswordHash('correct horse battery staple', 'malformed')).toBe(false);
  });
});

describe('browser first-run /setup flow', () => {
  it('requires setup on a fresh localhost install without creating .local-admin-password', async () => {
    const dataDir = await tempDir();
    const app = await boot(dataDir);
    let closed = false;
    cleanups.push(() => {
      if (!closed) app.close();
    });

    // No plaintext password file is generated on disk.
    await expect(fs.access(path.join(dataDir, '.local-admin-password'))).rejects.toThrow();

    const meRes = await app.app.request('/api/auth/me');
    expect(meRes.status).toBe(200);
    const me = (await meRes.json()) as Record<string, unknown>;
    expect(me.authenticated).toBe(false);
    expect(me.setup_required).toBe(true);
    expect(me.setup_token_required).toBe(true);
    const token = app.localCredentials.getSetupToken();

    // A localhost BASE_URL doesn't prove the caller is local, so setup without the token is refused.
    const unclaimed = await app.app.request('/api/auth/setup', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'eve', password: 'eve-secret-password' }),
    });
    expect(unclaimed.status).toBe(403);
    expect(app.localCredentials.isSetupRequired()).toBe(true);

    // Login is refused until setup finishes.
    const loginBefore = await app.app.request('/api/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'password123' }),
    });
    expect(loginBefore.status).toBe(409);
    expect(((await loginBefore.json()) as { code: string }).code).toBe('SETUP_REQUIRED');

    // Validation rejects short passwords and bad usernames.
    const shortRes = await app.app.request('/api/auth/setup', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'owner', password: 'short', token }),
    });
    expect(shortRes.status).toBe(400);

    // Completing setup creates the owner, signs them in, and locks /setup permanently.
    const setupRes = await app.app.request('/api/auth/setup', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'alice', password: 'alice-secret-password', token }),
    });
    expect(setupRes.status).toBe(201);
    const cookie = cookieFrom(setupRes);
    expect(cookie).toContain('distral_session=');
    expect((await app.app.request('/api/tree', { headers: { cookie } })).status).toBe(200);

    const meAfter = (await (await app.app.request('/api/auth/me', { headers: { cookie } })).json()) as Record<
      string,
      unknown
    >;
    expect(meAfter.authenticated).toBe(true);
    expect(meAfter.setup_required).toBe(false);
    expect(meAfter.local_password_managed_by).toBe('db');

    // Second setup attempt is rejected.
    const secondSetup = await app.app.request('/api/auth/setup', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'eve', password: 'eve-secret-password' }),
    });
    expect(secondSetup.status).toBe(409);

    // Restart preserves credentials in auth.db and accepts password login.
    app.close();
    closed = true;
    const restarted = await boot(dataDir);
    cleanups.push(() => restarted.close());
    expect(restarted.localCredentials.isSetupRequired()).toBe(false);

    const wrongLogin = await restarted.app.request('/api/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'alice', password: 'wrong-password' }),
    });
    expect(wrongLogin.status).toBe(401);

    const okLogin = await restarted.app.request('/api/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'alice', password: 'alice-secret-password' }),
    });
    expect(okLogin.status).toBe(200);
    expect(cookieFrom(okLogin)).toContain('distral_session=');
  });

  it('requires a one-time setup token when BASE_URL is non-localhost', async () => {
    const dataDir = await tempDir();
    const app = await boot(dataDir, { BASE_URL: 'https://wiki.example.com' });
    cleanups.push(() => app.close());

    const me = (await (await app.app.request('/api/auth/me')).json()) as Record<string, unknown>;
    expect(me.setup_required).toBe(true);
    expect(me.setup_token_required).toBe(true);
    const token = app.localCredentials.getSetupToken();
    expect(token).toBeTruthy();

    const missingToken = await app.app.request('/api/auth/setup', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'super-secret-password' }),
    });
    expect(missingToken.status).toBe(403);

    const wrongToken = await app.app.request('/api/auth/setup', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'super-secret-password', token: 'wrong-token' }),
    });
    expect(wrongToken.status).toBe(403);

    const okRes = await app.app.request('/api/auth/setup', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'super-secret-password', token }),
    });
    expect(okRes.status).toBe(201);
    expect(app.localCredentials.isSetupRequired()).toBe(false);
    expect(app.localCredentials.getSetupToken()).toBeNull();
  });

  it('changes password in place, keeps current session valid, and signs out other sessions', async () => {
    const dataDir = await tempDir();
    const app = await boot(dataDir);
    let closed = false;
    cleanups.push(() => {
      if (!closed) app.close();
    });

    const setupRes = await app.app.request('/api/auth/setup', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'initial-password-1', token: app.localCredentials.getSetupToken() }),
    });
    expect(setupRes.status).toBe(201);

    const laptopRes = await app.app.request('/api/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'initial-password-1' }),
    });
    const phoneRes = await app.app.request('/api/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'initial-password-1' }),
    });
    const laptopCookie = cookieFrom(laptopRes);
    const phoneCookie = cookieFrom(phoneRes);

    // Wrong current password rejected.
    const badChange = await app.app.request('/api/auth/password', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: laptopCookie },
      body: JSON.stringify({ current_password: 'nope', new_password: 'updated-password-2' }),
    });
    expect(badChange.status).toBe(401);

    // Valid password change issues a new cookie for laptop and invalidates phone.
    const okChange = await app.app.request('/api/auth/password', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: laptopCookie },
      body: JSON.stringify({ current_password: 'initial-password-1', new_password: 'updated-password-2' }),
    });
    expect(okChange.status).toBe(200);
    const rotatedCookie = cookieFrom(okChange);
    expect(rotatedCookie).toContain('distral_session=');

    expect((await app.app.request('/api/tree', { headers: { cookie: rotatedCookie } })).status).toBe(200);
    expect((await app.app.request('/api/tree', { headers: { cookie: phoneCookie } })).status).toBe(401);

    // Old password fails, new password succeeds.
    expect(
      (
        await app.app.request('/api/auth/login', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ username: 'admin', password: 'initial-password-1' }),
        })
      ).status,
    ).toBe(401);
    expect(
      (
        await app.app.request('/api/auth/login', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ username: 'admin', password: 'updated-password-2' }),
        })
      ).status,
    ).toBe(200);
  });

  it('refuses password change via API when LOCAL_ADMIN_PASSWORD is set in env', async () => {
    const dataDir = await tempDir();
    const app = await boot(dataDir, { LOCAL_ADMIN_PASSWORD: 'env-managed-password' });
    cleanups.push(() => app.close());

    expect(app.localCredentials.isSetupRequired()).toBe(false);
    expect(app.localCredentials.getManagedBy()).toBe('env');

    const loginRes = await app.app.request('/api/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'env-managed-password' }),
    });
    const cookie = cookieFrom(loginRes);
    const changeRes = await app.app.request('/api/auth/password', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ current_password: 'env-managed-password', new_password: 'new-db-password-1' }),
    });
    expect(changeRes.status).toBe(409);
    expect(((await changeRes.json()) as { code: string }).code).toBe('PASSWORD_MANAGED_BY_ENV');
  });

  it('honors a legacy .local-admin-password file and migrates it to auth.db on password change', async () => {
    const dataDir = await tempDir();
    const legacyPath = path.join(dataDir, '.local-admin-password');
    await fs.writeFile(legacyPath, 'legacy-file-password\n', { mode: 0o600 });

    const app = await boot(dataDir);
    cleanups.push(() => app.close());

    expect(app.localCredentials.isSetupRequired()).toBe(false);
    expect(app.localCredentials.getManagedBy()).toBe('legacy_file');

    const loginRes = await app.app.request('/api/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'legacy-file-password' }),
    });
    expect(loginRes.status).toBe(200);
    const cookie = cookieFrom(loginRes);

    const changeRes = await app.app.request('/api/auth/password', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ current_password: 'legacy-file-password', new_password: 'migrated-password-1' }),
    });
    expect(changeRes.status).toBe(200);
    expect(app.localCredentials.getManagedBy()).toBe('db');
    await expect(fs.access(legacyPath)).rejects.toThrow();

    expect(
      (
        await app.app.request('/api/auth/login', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ username: 'admin', password: 'migrated-password-1' }),
        })
      ).status,
    ).toBe(200);
  });

  it('does not require setup in READ_ONLY_DEMO mode', async () => {
    const dataDir = await tempDir();
    const app = await boot(dataDir, { READ_ONLY_DEMO: 'true' });
    cleanups.push(() => app.close());

    expect(app.localCredentials.isSetupRequired()).toBe(false);
  });
});
