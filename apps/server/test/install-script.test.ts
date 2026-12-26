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
  "compose config --images")
    image="\${DISTRAL_IMAGE:-$(sed -n 's/^DISTRAL_IMAGE=//p' .env)}"
    echo "\${image:-registry.distral.app/distral-docs/distral-app:latest}" ;;
  "compose pull") "$0" compose config --images >> "$PULLS" ;;
  "compose ps -q --status running") if [ -f started ]; then echo abc; fi ;;
  "compose up"*) touch started ;;
esac
`;
const CURL = `#!/usr/bin/env bash
case "$*" in
  *distral.app/install/done*)
    [ -z "\${REPORT_FAILS:-}" ] || exit 22
    echo "$*" >> "$REPORTS.args"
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
      PULLS: path.join(dir, 'pulls.log'),
      ...env,
    },
  });
  expect(run.stderr).toBe('');
  expect(run.status).toBe(0);
  return run.stdout;
}

const pulls = () => fs.readFileSync(path.join(dir, 'pulls.log'), 'utf8').trim().split('\n');
const settings = () => fs.readFileSync(path.join(dir, 'server/.env'), 'utf8');
const reports = () => {
  const file = path.join(dir, 'reports.log');
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf8').trim().split('\n')
    .map((line) => Object.fromEntries(line.trim().split(' ').map((field) => field.split('=') as [string, string])));
};

describe('install.sh reporting a finished install', () => {
  it('counts a new server once, then reports updates under the same ID', () => {
    expect(install()).toContain('https://distral.app/privacy/#install');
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
    install({ REPORT_FAILS: '1' });
    const old = settings().replace(/^DISTRAL_INSTALL_ID=.*\n/m, '');
    fs.writeFileSync(path.join(dir, 'server/.env'), old);
    install();
    install();
    const sent = reports();
    expect(sent.map((r) => r.event)).toEqual(['update', 'update']);
    expect(sent[0]!.id).toBe(sent[1]!.id);
  });

  it('says in one line what is counted, before it starts the server', () => {
    const lines = install().split('\n');
    const notice = lines.findIndex((line) => line.includes('this install is counted'));
    expect(lines[notice]).toContain('country');
    expect(notice).toBeLessThan(lines.findIndex((line) => line.startsWith('Waiting for')));
    expect(lines.filter((line) => line.includes('/privacy/'))).toHaveLength(1);
  });

  it('gives up on a report within seconds', () => {
    install();
    expect(fs.readFileSync(path.join(dir, 'reports.log.args'), 'utf8')).toContain('--max-time 2 ');
  });

  it.each([{ DISTRAL_TELEMETRY: '0' }, { DO_NOT_TRACK: '1' }])('skips the report and registry.distral.app with %o, for later upgrades too', (env) => {
    expect(install(env)).not.toContain('is counted');
    install();
    expect(reports()).toEqual([]);
    expect(pulls()).toEqual(Array(2).fill('ghcr.io/distral-docs/distral-app:latest'));
    expect(fs.statSync(path.join(dir, 'server/.env')).mode & 0o777).toBe(0o600);
  });

  it.each([
    ['in .env', 'DISTRAL_IMAGE=registry.distral.app/distral-docs/distral-app:0.24', {}, '0.24'],
    ['missing from .env', '', {}, 'latest'],
    ['from the shell', '', { DISTRAL_IMAGE: 'registry.distral.app/distral-docs/distral-app:0.23' }, '0.23'],
  ])('moves an existing server to the same image on GitHub when it opts out, with the image %s', (_name, line, env, tag) => {
    install();
    const old = settings();
    fs.writeFileSync(path.join(dir, 'server/.env'), old.replace(/^DISTRAL_IMAGE=.*$/m, line));
    install({ ...env, DISTRAL_TELEMETRY: '0' });
    expect(pulls()[1]).toBe(`ghcr.io/distral-docs/distral-app:${tag}`);
    expect(settings()).toContain(old.match(/^JWT_SECRET=.*$/m)![0]);
    expect(reports()).toHaveLength(1);
  });

  it('leaves an image from somewhere else alone when opting out', () => {
    install({ DISTRAL_TELEMETRY: '0', DISTRAL_IMAGE: 'example.com/mirror:1' });
    expect(pulls()).toEqual(['example.com/mirror:1']);
  });

  it.each([
    ['automated runs', { CI: 'true' }],
    ['a local image', { DISTRAL_PULL: '0' }],
    ['the image from GitHub', { DISTRAL_IMAGE: 'ghcr.io/distral-docs/distral-app:latest' }],
  ])('sends nothing with %s', (_name, env) => {
    install(env);
    expect(reports()).toEqual([]);
  });
});
