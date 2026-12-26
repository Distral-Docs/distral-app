import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const INSTALLER = fileURLToPath(new URL('../../../install.sh', import.meta.url));

/** Enough of docker and curl for install.sh to finish. Reports to distral.app go to reports.log. */
const DOCKER = `#!/usr/bin/env bash
case "$*" in
  "compose config --images") sed -n 's/^DISTRAL_IMAGE=//p' .env ;;
  "compose ps -q --status running") if [ -f started ]; then echo abc; fi ;;
  "compose up"*) touch started ;;
esac
`;
const CURL = `#!/usr/bin/env bash
case "$*" in
  *distral.app/install/done*)
    [ -z "\${REPORT_FAILS:-}" ] || exit 22
    fields=""
    while [ $# -gt 0 ]; do [ "$1" = --data-urlencode ] && fields="$fields$2 "; shift; done
    echo "$fields" >> "$REPORTS" ;;
  *docker-compose.yml*) [ "$3" != -o ] || echo "services: {distral: {}}" > "$4" ;;
  */health*) echo '{"status":"ok","version":"1.2.3","commit":"x"}' ;;
  *) exit 7 ;;
esac
`;

let dir: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'distral-install-'));
  fs.mkdirSync(path.join(dir, 'bin'));
  for (const [name, script] of Object.entries({ docker: DOCKER, curl: CURL, lsof: '#!/bin/sh\n' })) {
    fs.writeFileSync(path.join(dir, 'bin', name), script, { mode: 0o755 });
  }
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

function install(env: Record<string, string> = {}) {
  // Piped in, as in "curl … | bash". A clean environment, because CI itself sets CI=true.
  const run = spawnSync('bash', [], {
    input: fs.readFileSync(INSTALLER),
    cwd: dir,
    encoding: 'utf8',
    env: {
      PATH: `${path.join(dir, 'bin')}:${process.env.PATH}`,
      HOME: dir,
      DISTRAL_DIR: path.join(dir, 'server'),
      REPORTS: path.join(dir, 'reports.log'),
      ...env,
    },
  });
  expect(run.stderr).toBe('');
  expect(run.status).toBe(0);
  return run.stdout;
}

const settings = () => fs.readFileSync(path.join(dir, 'server/.env'), 'utf8');
const reports = () => {
  const file = path.join(dir, 'reports.log');
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf8').trim().split('\n')
    .map((line) => Object.fromEntries(line.trim().split(' ').map((field) => field.split('=') as [string, string])));
};

describe('install.sh reporting a finished install', () => {
  it('counts a new server once, then reports updates under the same ID', () => {
    expect(install()).toContain('To opt out');
    install();
    const [first, second] = reports();
    expect(first).toMatchObject({ event: 'install', version: '1.2.3', os: os.type() });
    expect(first!.id).toMatch(/^[0-9a-f]{32}$/);
    expect(second).toMatchObject({ event: 'update', id: first!.id });
    expect(settings()).toContain(`\nDISTRAL_INSTALL_ID=${first!.id}\n`);
    expect(fs.statSync(path.join(dir, 'server/.env')).mode & 0o777).toBe(0o600);
  });

  it('finishes when the report fails, and counts the server as new next time', () => {
    expect(install({ REPORT_FAILS: '1' })).toContain('Distral Docs is running.');
    expect(settings()).toMatch(/^DISTRAL_INSTALL_ID=pending-/m);
    install();
    expect(reports().map((r) => r.event)).toEqual(['install']);
  });

  it('reports a server from before IDs as an update, not a new install', () => {
    install({ DISTRAL_TELEMETRY: '0' });
    const old = settings().replace(/^DISTRAL_(INSTALL_ID|TELEMETRY)=.*\n/gm, '');
    fs.writeFileSync(path.join(dir, 'server/.env'), old);
    install();
    install();
    const sent = reports();
    expect(sent.map((r) => r.event)).toEqual(['update', 'update']);
    expect(sent[0]!.id).toBe(sent[1]!.id);
  });

  it('keeps an opt-out for later upgrades', () => {
    expect(install({ DISTRAL_TELEMETRY: '0' })).not.toContain('tells distral.app');
    install();
    expect(reports()).toEqual([]);
  });

  it.each([
    ['DO_NOT_TRACK', { DO_NOT_TRACK: '1' }],
    ['automated runs', { CI: 'true' }],
    ['a local image', { DISTRAL_PULL: '0' }],
    ['the image from GitHub', { DISTRAL_IMAGE: 'ghcr.io/distral-docs/distral-app:latest' }],
  ])('sends nothing with %s', (_name, env) => {
    install(env);
    expect(reports()).toEqual([]);
  });
});
