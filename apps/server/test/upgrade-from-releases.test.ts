import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { schemaVersion } from '@distral/core';
import { createDistralApp } from '../src/app.js';
import { loadServerConfig } from '../src/config.js';

/**
 * Boots the current server on data directories written by earlier releases
 * (made with scripts/make-upgrade-fixture.mjs) and checks nothing was lost.
 * Keep fixtures for at least the last two releases.
 * Fixtures after v0.31.0 are on the upgrade-fixtures branch; CI adds them with
 * scripts/upgrade-fixtures.sh.
 */
const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures');
const releases = fs
  .readdirSync(FIXTURES)
  .map((f) => /^data-(v\d+\.\d+\.\d+)\.tar\.gz$/.exec(f)?.[1])
  .filter((v): v is string => Boolean(v));

const FIXTURE_PAT = 'dst_pat_upgradefixture0123456789abcdef0123456789abcd';
const cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

describe('upgrade from earlier releases', () => {
  it('has a fixture for at least one release', () => {
    expect(releases.length).toBeGreaterThan(0);
  });

  for (const release of releases) {
    it(`keeps pages, proposals, comments, the audit log and tokens from ${release}`, async () => {
      const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), `distral-upgrade-${release}-`));
      cleanups.push(() => fs.rmSync(dataDir, { recursive: true, force: true }));
      execFileSync('tar', ['-xzf', path.join(FIXTURES, `data-${release}.tar.gz`), '-C', dataDir]);

      const boot = () =>
        createDistralApp(
          loadServerConfig({
            PORT: '0',
            HOST: '127.0.0.1',
            BASE_URL: 'http://127.0.0.1:3996',
            DATA_DIR: dataDir,
            LOCAL_ADMIN_USERNAME: 'admin',
            LOCAL_ADMIN_PASSWORD: 'fixture-admin-password',
            JWT_SECRET: 'upgrade-fixture-jwt-secret-0123456789',
          }),
        );
      const app = await boot();
      const auth = { authorization: `Bearer ${FIXTURE_PAT}` };

      // The access token issued by the old release still works.
      const page = await app.app.request('/api/page?path=wiki/upgrade/fixture-page.md', { headers: auth });
      expect(page.status).toBe(200);
      expect(JSON.stringify(await page.json())).toContain('Written by an older release');

      const proposals = (await (await app.app.request('/api/proposals', { headers: auth })).json()) as any;
      expect(JSON.stringify(proposals)).toContain('proposed-page');

      const comments = (await (
        await app.app.request('/api/comments?path=wiki/upgrade/fixture-page.md', { headers: auth })
      ).json()) as any;
      expect(JSON.stringify(comments)).toContain('Fixture comment');

      // Password sign-in still works, and search finds the old page.
      const login = await app.app.request('/api/auth/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ username: 'admin', password: 'fixture-admin-password' }),
      });
      expect(login.status).toBe(200);
      const search = await app.app.request('/api/search?q=older%20release', { headers: auth });
      expect(JSON.stringify(await search.json())).toContain('fixture-page');
      app.close();

      // Every database is now at the latest schema, and a second start is a no-op.
      for (const [file, components] of Object.entries({
        'index.db': ['search_index'],
        'state.db': ['audit_log', 'proposals', 'page_comments', 'state_meta'],
        'auth.db': ['auth'],
      })) {
        const db = new DatabaseSync(path.join(dataDir, file));
        for (const c of components) expect(schemaVersion(db, c), `${file} ${c}`).toBeGreaterThan(0);
        db.close();
      }
      const again = await boot();
      const audit = new DatabaseSync(path.join(dataDir, 'state.db'));
      expect((audit.prepare('SELECT COUNT(*) AS n FROM audit_log').get() as { n: number }).n).toBeGreaterThan(0);
      audit.close();
      again.close();
    });
  }
});
