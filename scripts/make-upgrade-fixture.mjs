#!/usr/bin/env node
// Builds the data-directory fixture that the upgrade test boots the current
// server against. Run it once per release, from a checkout of that release:
//
//   git worktree add /tmp/rel v0.2.0 && cd /tmp/rel && npm ci && npm run build
//   node /path/to/main/scripts/make-upgrade-fixture.mjs /tmp/rel \
//     /path/to/main/apps/server/test/fixtures/data-v0.2.0.tar.gz
//
// It starts that release's server on an empty data directory, writes a page,
// a proposal and a comment through the API, signs in with a fixed access
// token, then stops the server and packs the data directory.
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const [releaseDir, outTar] = process.argv.slice(2);
if (!releaseDir || !outTar) {
  console.error('usage: make-upgrade-fixture.mjs <release checkout> <out .tar.gz>');
  process.exit(2);
}

export const FIXTURE_ENV = {
  LOCAL_ADMIN_USERNAME: 'admin',
  LOCAL_ADMIN_PASSWORD: 'fixture-admin-password',
  JWT_SECRET: 'upgrade-fixture-jwt-secret-0123456789',
  DISTRAL_BOOTSTRAP_PAT: 'dst_pat_upgradefixture0123456789abcdef0123456789abcd',
};

const port = 39000 + Math.floor(Math.random() * 500);
const base = `http://127.0.0.1:${port}`;
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'distral-fixture-'));
const server = spawn(process.execPath, [path.join(releaseDir, 'apps/server/dist/index.js')], {
  env: { ...process.env, ...FIXTURE_ENV, PORT: String(port), HOST: '127.0.0.1', BASE_URL: base, DATA_DIR: dataDir },
  stdio: 'inherit',
});

async function waitUp() {
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(`${base}/health`)).ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('server did not start');
}

async function call(method, url, body, cookie) {
  const res = await fetch(base + url, {
    method,
    headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) throw new Error(`${method} ${url} -> ${res.status} ${await res.text()}`);
  return res;
}

try {
  await waitUp();
  const login = await call('POST', '/api/auth/login', {
    username: FIXTURE_ENV.LOCAL_ADMIN_USERNAME,
    password: FIXTURE_ENV.LOCAL_ADMIN_PASSWORD,
  });
  const cookie = login.headers.get('set-cookie').split(';')[0];
  await call('POST', '/api/page', {
    page_path: 'upgrade/fixture-page.md',
    title: 'Upgrade fixture page',
    content_markdown: '# Upgrade fixture page\n\nWritten by an older release.\n',
  }, cookie);
  await call('POST', '/api/proposals', {
    operation: 'create',
    page_path: 'upgrade/proposed-page.md',
    title: 'Proposed page',
    content_markdown: '# Proposed page\n\nA proposal from an older release.\n',
    change_summary: 'Fixture proposal',
  }, cookie);
  await call('POST', '/api/comments', { page_path: 'wiki/upgrade/fixture-page.md', body: 'Fixture comment' }, cookie);
} finally {
  server.kill('SIGTERM');
  await new Promise((r) => server.once('exit', r));
}
execFileSync('tar', ['-czf', path.resolve(outTar), '-C', dataDir, '.']);
console.log(`wrote ${outTar}`);
