import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createDistralApp } from '../src/app.js';
import { loadServerConfig } from '../src/config.js';

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

async function makeApp(extraEnv: Record<string, string> = {}) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'distral-directories-'));
  cleanups.push(() => fs.rm(dataDir, { recursive: true, force: true }));
  const app = await createDistralApp(
    loadServerConfig({
      PORT: '0',
      HOST: '127.0.0.1',
      BASE_URL: 'http://127.0.0.1:3998',
      DATA_DIR: dataDir,
      LOCAL_ADMIN_PASSWORD: 'directories-test-password',
      JWT_SECRET: 'directories-test-jwt-secret-0123456789',
      ...extraEnv,
    }),
  );
  cleanups.push(() => app.close());
  return app.app;
}

describe('ChatGPT domain verification', () => {
  it('returns 404 when no challenge token is configured', async () => {
    const app = await makeApp();
    const res = await app.request('/.well-known/openai-apps-challenge');
    expect(res.status).toBe(404);
  });

  it('returns the token alone as plain text', async () => {
    const app = await makeApp({ OPENAI_APPS_CHALLENGE: '  abc123-XYZ_token  ' });
    const res = await app.request('/.well-known/openai-apps-challenge');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toMatch(/^text\/plain/);
    expect(await res.text()).toBe('abc123-XYZ_token');
  });

  it('is reachable without signing in', async () => {
    const app = await makeApp({ OPENAI_APPS_CHALLENGE: 'tok' });
    const res = await app.request('/.well-known/openai-apps-challenge', { headers: { Authorization: 'Bearer nope' } });
    expect(res.status).toBe(200);
  });

  it('rejects a token with spaces or line breaks', () => {
    expect(() =>
      loadServerConfig({ DATA_DIR: os.tmpdir(), LOCAL_ADMIN_PASSWORD: 'x', OPENAI_APPS_CHALLENGE: 'two words' }),
    ).toThrow(/OPENAI_APPS_CHALLENGE/);
  });
});
