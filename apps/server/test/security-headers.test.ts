import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDistralApp, type DistralAppInstance } from '../src/app.js';
import { loadServerConfig } from '../src/config.js';

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  vi.restoreAllMocks();
  while (cleanups.length > 0) await cleanups.pop()!();
});

const THEME_SCRIPT = "document.documentElement.dataset.theme = 'light';";
const INDEX_HTML = `<!doctype html><html><head><script>${THEME_SCRIPT}</script></head>
<body><div id="root"></div><script type="module" src="/assets/app.js"></script></body></html>`;

async function boot(): Promise<DistralAppInstance> {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'distral-headers-data-'));
  const webDir = await fs.mkdtemp(path.join(os.tmpdir(), 'distral-headers-web-'));
  cleanups.push(() => fs.rm(dataDir, { recursive: true, force: true }));
  cleanups.push(() => fs.rm(webDir, { recursive: true, force: true }));
  await fs.writeFile(path.join(webDir, 'index.html'), INDEX_HTML);
  await fs.mkdir(path.join(webDir, 'assets'));
  await fs.writeFile(path.join(webDir, 'assets', 'app.js'), 'console.log(1);');
  const app = await createDistralApp(
    loadServerConfig({
      PORT: '0',
      HOST: '127.0.0.1',
      BASE_URL: 'http://127.0.0.1:3997',
      DATA_DIR: dataDir,
      WEB_DIST_DIR: webDir,
      LOCAL_ADMIN_USERNAME: 'admin',
      LOCAL_ADMIN_PASSWORD: 'admin-password',
      JWT_SECRET: 'security-headers-test-jwt-secret-32ch',
    }),
  );
  cleanups.push(() => app.close());
  return app;
}

describe('web app security headers', () => {
  it('serves index.html and assets with a CSP that pins the inline theme script', async () => {
    const app = await boot();
    const hash = createHash('sha256').update(THEME_SCRIPT, 'utf8').digest('base64');

    for (const url of ['/', '/some/client/route', '/assets/app.js']) {
      const res = await app.app.request(url);
      expect(res.status, url).toBe(200);
      const csp = res.headers.get('content-security-policy') ?? '';
      expect(csp, url).toContain(`script-src 'self' 'sha256-${hash}'`);
      expect(csp, url).not.toMatch(/script-src[^;]*'unsafe-inline'/);
      expect(csp, url).toContain("object-src 'none'");
      expect(csp, url).toContain("frame-ancestors 'none'");
      expect(res.headers.get('x-frame-options'), url).toBe('DENY');
      expect(res.headers.get('x-content-type-options'), url).toBe('nosniff');
      expect(res.headers.get('referrer-policy'), url).toBe('same-origin');
    }
  });

  it('lets the app page frame the editor blocks of enabled extensions, and nothing else', async () => {
    const app = await boot();
    const frameSrc = async () =>
      ((await app.app.request('/')).headers.get('content-security-policy') ?? '').split('; ').find((d) => d.startsWith('frame-src'));
    expect(await frameSrc()).toBe("frame-src 'self'");

    const admin = { subject: 'admin', clientId: 'web', scopes: ['admin'], workspaces: ['*'], authType: 'pat' } as const;
    app.extensions.install(admin, {
      api_version: 'distral.extension/v1',
      id: 'acme.chart',
      name: 'Charts',
      version: '1.0.0',
      description: 'Draws charts.',
      publisher: { name: 'Acme' },
      engines: { distral: '*' },
      permissions: [],
      runtime: { type: 'http', base_url: 'https://chart.example.com/svc' },
      contributes: { blocks: [{ name: 'bar', title: 'Bar chart', render_path: '/blocks/bar' }] },
    });
    expect(await frameSrc()).toBe("frame-src 'self'");
    app.extensions.enable(admin, 'acme.chart', { permissions: [], workspaces: ['*'] });
    expect(await frameSrc()).toBe("frame-src 'self' https://chart.example.com");
    app.extensions.disable(admin, 'acme.chart');
    expect(await frameSrc()).toBe("frame-src 'self'");
  });

  it('sends nosniff and Referrer-Policy on API responses and keeps the OAuth pages own CSP', async () => {
    const app = await boot();
    const health = await app.app.request('/health');
    expect(health.headers.get('x-content-type-options')).toBe('nosniff');
    expect(health.headers.get('referrer-policy')).toBe('same-origin');

    const authorize = await app.app.request('/oauth/authorize');
    expect(authorize.headers.get('content-security-policy')).toBe("frame-ancestors 'none'");
    expect(authorize.headers.get('x-content-type-options')).toBe('nosniff');
  });
});

describe('search engines', () => {
  it('asks search engines not to index any page of a Distral server', async () => {
    const app = await boot();
    for (const url of ['/', '/some/client/route', '/assets/app.js', '/health', '/oauth/authorize', '/api/auth/me', '/robots.txt']) {
      const res = await app.app.request(url);
      expect(res.headers.get('x-robots-tag'), url).toBe('noindex, nofollow');
    }
  });

  it('serves a robots.txt that keeps crawlers off the API, MCP and OAuth endpoints', async () => {
    const app = await boot();
    const res = await app.app.request('/robots.txt');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/plain');
    const body = await res.text();
    expect(body).toContain('User-agent: *');
    for (const path of ['/api/', '/mcp', '/oauth/']) expect(body).toContain(`Disallow: ${path}`);
    // The app shell stays crawlable so the noindex header is seen.
    expect(body).not.toMatch(/^Disallow: \/$/m);
  });
});

describe('internal API errors', () => {
  it('logs the real error and returns a generic message with a request ID', async () => {
    const app = await boot();
    const login = await app.app.request('/api/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'admin-password' }),
    });
    expect(login.status).toBe(200);
    const cookie = login.headers.get('set-cookie')!.split(';')[0]!;

    const secret = 'SQLITE_ERROR: no such table pages_fts at /data/private/index.db';
    vi.spyOn(app.knowledge, 'getSchema').mockRejectedValue(new Error(secret));
    // Errors are JSON lines on stderr.
    const logged = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);

    const res = await app.app.request('/api/schema', { headers: { cookie } });
    expect(res.status).toBe(500);
    const body = (await res.json()) as { code: string; message: string; request_id: string };
    expect(body.code).toBe('INTERNAL_ERROR');
    expect(JSON.stringify(body)).not.toContain('SQLITE_ERROR');
    expect(body.request_id).toMatch(/^[0-9a-f-]{36}$/);
    expect(body.message).toContain(body.request_id);
    expect(res.headers.get('x-request-id')).toBe(body.request_id);

    const lines = logged.mock.calls.map((args) => String(args[0]));
    logged.mockRestore();
    const errorLine = lines.map((l) => JSON.parse(l)).find((e) => e.msg === 'internal error');
    expect(errorLine).toMatchObject({ level: 'error', request_id: body.request_id, where: 'GET /api/schema' });
    expect(errorLine.err.message).toContain('SQLITE_ERROR');
  });
});
