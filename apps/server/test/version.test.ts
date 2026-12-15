import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createDistralApp, type DistralAppInstance } from '../src/app.js';
import { loadServerConfig } from '../src/config.js';
import { DISTRAL_VERSION } from '../src/version.js';

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

describe('one version source', () => {
  it('reports the root package.json version on /health', async () => {
    const rootPkg = JSON.parse(await fs.readFile(path.resolve(__dirname, '../../../package.json'), 'utf8'));
    expect(DISTRAL_VERSION).toBe(rootPkg.version);

    const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'distral-version-'));
    cleanups.push(() => fs.rm(dataDir, { recursive: true, force: true }));
    const app: DistralAppInstance = await createDistralApp(
      loadServerConfig({
        PORT: '0',
        HOST: '127.0.0.1',
        BASE_URL: 'http://127.0.0.1:3997',
        DATA_DIR: dataDir,
        LOCAL_ADMIN_PASSWORD: 'version-test-password',
        JWT_SECRET: 'version-test-jwt-secret-0123456789ab',
      }),
    );
    cleanups.push(() => app.close());
    const health = (await (await app.app.request('/health')).json()) as { version: string };
    expect(health.version).toBe(rootPkg.version);
  });
});
