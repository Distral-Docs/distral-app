import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  COMMUNITY_FEATURES,
  createFeatureSet,
  FeatureNotLicensedError,
  PAID_FEATURES,
  requireFeature,
} from '@distral/shared';
import { createDistralApp, type DistralAppInstance } from '../src/app.js';
import { loadServerConfig } from '../src/config.js';

const PASSWORD = 'features-test-password';
const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

async function makeApp(options: Parameters<typeof createDistralApp>[1] = {}): Promise<DistralAppInstance> {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'distral-features-'));
  cleanups.push(() => fs.rm(dataDir, { recursive: true, force: true }));
  const app = await createDistralApp(
    loadServerConfig({
      PORT: '0',
      HOST: '127.0.0.1',
      BASE_URL: 'http://127.0.0.1:3998',
      DATA_DIR: dataDir,
      LOCAL_ADMIN_PASSWORD: PASSWORD,
      JWT_SECRET: 'features-test-jwt-secret-0123456789ab',
    }),
    options,
  );
  cleanups.push(() => app.close());
  return app;
}

async function getFeatures(app: DistralAppInstance) {
  const login = await app.app.request('/api/auth/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: PASSWORD }),
  });
  const cookie = login.headers.get('set-cookie')!.split(';')[0]!;
  const res = await app.app.request('/api/features', { headers: { cookie } });
  return { status: res.status, body: (await res.json()) as any };
}

describe('editions and paid features', () => {
  it('runs Community, with every paid feature off, by default', async () => {
    const app = await makeApp();
    expect(app.features).toBe(COMMUNITY_FEATURES);
    const health = (await (await app.app.request('/health')).json()) as { edition: string };
    expect(health.edition).toBe('community');

    const { status, body } = await getFeatures(app);
    expect(status).toBe(200);
    expect(body.edition).toBe('community');
    expect(body.licensee).toBeNull();
    expect(body.features).toHaveLength(Object.keys(PAID_FEATURES).length);
    expect(body.features.every((f: { enabled: boolean }) => !f.enabled)).toBe(true);
  });

  it('needs a session to list features', async () => {
    const app = await makeApp();
    expect((await app.app.request('/api/features')).status).toBe(401);
  });

  it('reports the feature set a licensed build passes in', async () => {
    const features = createFeatureSet({
      edition: 'enterprise',
      features: ['audit_log_export'],
      licensee: 'Example Co',
      expiresAt: '2027-01-01T00:00:00.000Z',
    });
    const app = await makeApp({ features });
    const { body } = await getFeatures(app);
    expect(body).toMatchObject({ edition: 'enterprise', licensee: 'Example Co' });
    expect(body.features.filter((f: { enabled: boolean }) => f.enabled).map((f: { key: string }) => f.key)).toEqual([
      'audit_log_export',
    ]);
  });

  it('refuses a paid feature that is off with 402 FEATURE_NOT_LICENSED', () => {
    expect(() => requireFeature(COMMUNITY_FEATURES, 'scim_provisioning')).toThrow(FeatureNotLicensedError);
    try {
      requireFeature(COMMUNITY_FEATURES, 'scim_provisioning');
    } catch (err) {
      expect((err as FeatureNotLicensedError).httpStatus).toBe(402);
      expect((err as FeatureNotLicensedError).code).toBe('FEATURE_NOT_LICENSED');
    }
    expect(() =>
      requireFeature(createFeatureSet({ edition: 'cloud', features: ['scim_provisioning'] }), 'scim_provisioning'),
    ).not.toThrow();
  });
});
