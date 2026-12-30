import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createDistralApp, prepareIndexHtml, type DistralAppInstance } from '../src/app.js';
import { basePathFromBaseUrl, loadServerConfig } from '../src/config.js';
import { safeReturnPath } from '../src/auth/routes.js';

// A Distral Cloud workspace runs one ordinary Distral under a path prefix:
// https://cloud.distral.app/w/acme. The router in front forwards the path unchanged.

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()!();
});

const ORIGIN = 'https://cloud.example.test';
const INDEX_HTML = `<!doctype html><html><head><meta charset="UTF-8" /></head>
<body><div id="root"></div><script type="module" src="./assets/app.js"></script></body></html>`;

async function boot(baseUrl = `${ORIGIN}/w/acme`): Promise<DistralAppInstance> {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'distral-base-path-data-'));
  const webDir = await fs.mkdtemp(path.join(os.tmpdir(), 'distral-base-path-web-'));
  cleanups.push(() => fs.rm(dataDir, { recursive: true, force: true }));
  cleanups.push(() => fs.rm(webDir, { recursive: true, force: true }));
  await fs.writeFile(path.join(webDir, 'index.html'), INDEX_HTML);
  await fs.mkdir(path.join(webDir, 'assets'));
  await fs.writeFile(path.join(webDir, 'assets', 'app.js'), 'console.log(1);');
  await fs.writeFile(path.join(webDir, 'sw.js'), '// worker');
  const app = await createDistralApp(
    loadServerConfig({
      PORT: '0',
      HOST: '127.0.0.1',
      BASE_URL: baseUrl,
      DATA_DIR: dataDir,
      WEB_DIST_DIR: webDir,
      LOCAL_ADMIN_USERNAME: 'admin',
      LOCAL_ADMIN_PASSWORD: 'admin-password',
      JWT_SECRET: 'base-path-test-jwt-secret-0123456789',
    }),
  );
  cleanups.push(() => app.close());
  return app;
}

const get = (app: DistralAppInstance, p: string, init?: RequestInit) => app.app.request(`${ORIGIN}${p}`, init);

describe('BASE_URL with a path', () => {
  it('takes the base path from BASE_URL and refuses paths that could escape it', () => {
    expect(basePathFromBaseUrl('https://wiki.example.com')).toBe('');
    expect(basePathFromBaseUrl('https://wiki.example.com/')).toBe('');
    expect(basePathFromBaseUrl('https://cloud.distral.app/w/acme/')).toBe('/w/acme');
    expect(() => basePathFromBaseUrl('https://cloud.distral.app/w/../admin')).not.toThrow(); // URL() resolves it to /admin
    expect(basePathFromBaseUrl('https://cloud.distral.app/w/../admin')).toBe('/admin');
    expect(basePathFromBaseUrl('https://cloud.distral.app/w/%2e%2e')).toBe(''); // URL() resolves it too
    expect(() => basePathFromBaseUrl('https://cloud.distral.app/w/a%2fb')).toThrow();
    expect(() => basePathFromBaseUrl('https://cloud.distral.app/w/acme?x=1')).toThrow();
    expect(() => basePathFromBaseUrl('https://cloud.distral.app/w/.hidden')).toThrow();
  });

  it('serves every route under the prefix and nothing else at the root', async () => {
    const app = await boot();
    expect(app.config.basePath).toBe('/w/acme');
    expect((await get(app, '/w/acme/health')).status).toBe(200);
    const me = await get(app, '/w/acme/api/auth/me');
    expect(me.status).toBe(200);
    expect(await me.json()).toMatchObject({ authenticated: false });
    // The container health check still probes the host's root.
    expect((await get(app, '/health')).status).toBe(200);
    expect((await get(app, '/api/auth/me')).status).toBe(404);
    expect((await get(app, '/')).status).toBe(404);
    expect((await get(app, '/w/acmeother/api/auth/me')).status).toBe(404);
    // MCP is under the prefix and asks for a token.
    const mcp = await get(app, '/w/acme/mcp', { method: 'POST', body: '{}', headers: { 'content-type': 'application/json' } });
    expect(mcp.status).toBe(401);
    expect(mcp.headers.get('www-authenticate')).toContain(`${ORIGIN}/w/acme/.well-known/oauth-protected-resource`);
  });

  it('serves uploaded pictures under the prefix', async () => {
    const app = await boot();
    const login = await get(app, '/w/acme/api/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'admin-password' }),
    });
    expect(login.status).toBe(200);
    const cookie = login.headers.get('set-cookie')!.split(';')[0]!;
    const { csrf_token: csrf } = (await login.json()) as { csrf_token: string };
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
      'base64',
    );
    const form = new FormData();
    form.set('file', new File([png], 'floor plan.png', { type: 'image/png' }));
    const upload = await get(app, '/w/acme/api/assets', {
      method: 'POST',
      headers: { cookie, 'x-csrf-token': csrf, origin: ORIGIN },
      body: form,
    });
    expect(upload.status).toBe(201);
    const { asset_path: assetPath } = (await upload.json()) as { asset_path: string };
    expect(assetPath).toMatch(/^assets\//);

    const picture = await get(app, `/w/acme/api/${assetPath}`, { headers: { cookie } });
    expect(picture.status).toBe(200);
    expect(picture.headers.get('content-type')).toBe('image/png');
    expect(Buffer.from(await picture.arrayBuffer()).equals(png)).toBe(true);
    // Signing in is still needed, and a path outside assets/ is still refused.
    expect((await get(app, `/w/acme/api/${assetPath}`)).status).toBe(401);
    expect((await get(app, '/w/acme/api/assets/..%2F..%2Fwiki%2Findex.md', { headers: { cookie } })).status).toBe(400);
  });

  it('publishes OAuth metadata for its path issuer, at both well-known locations', async () => {
    const app = await boot();
    for (const p of ['/.well-known/oauth-authorization-server/w/acme', '/w/acme/.well-known/oauth-authorization-server']) {
      const res = await get(app, p);
      expect(res.status, p).toBe(200);
      expect(await res.json()).toMatchObject({
        issuer: `${ORIGIN}/w/acme`,
        authorization_endpoint: `${ORIGIN}/w/acme/oauth/authorize`,
        token_endpoint: `${ORIGIN}/w/acme/oauth/token`,
      });
    }
    for (const p of [
      '/.well-known/oauth-protected-resource/w/acme/mcp',
      '/.well-known/oauth-protected-resource/w/acme',
      '/w/acme/.well-known/oauth-protected-resource',
    ]) {
      const res = await get(app, p);
      expect(res.status, p).toBe(200);
      expect(await res.json()).toMatchObject({ resource: `${ORIGIN}/w/acme/mcp`, authorization_servers: [`${ORIGIN}/w/acme`] });
    }
    // Another workspace's discovery is not answered by this one.
    expect((await get(app, '/.well-known/oauth-authorization-server/w/other')).status).toBe(404);
  });

  it('tells the web app its base path and serves the app shell under it', async () => {
    const app = await boot();
    for (const p of ['/w/acme', '/w/acme/', '/w/acme/p/eng/auth', '/w/acme/index.html']) {
      const res = await get(app, p);
      expect(res.status, p).toBe(200);
      const html = await res.text();
      expect(html, p).toContain('<base href="/w/acme/" />');
      expect(html, p).toContain('<meta name="distral-base-path" content="/w/acme" />');
      expect(html, p).toContain(`<meta name="distral-public-url" content="${ORIGIN}/w/acme" />`);
    }
    expect((await get(app, '/w/acme/assets/app.js')).status).toBe(200);
    const sw = await get(app, '/w/acme/sw.js');
    expect(sw.status).toBe(200);
    // Nothing may widen the worker's scope past the workspace.
    expect(sw.headers.get('service-worker-allowed')).toBeNull();
    expect((await get(app, '/assets/app.js')).status).toBe(404);
  });

  it('scopes the session cookie to the workspace', async () => {
    const app = await boot();
    const res = await get(app, '/w/acme/api/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'admin-password' }),
    });
    expect(res.status).toBe(200);
    const cookie = res.headers.get('set-cookie')!;
    expect(cookie).toContain('Path=/w/acme;');
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('Secure');
  });

  it('keeps sign-in returns inside the workspace', () => {
    const base = '/w/acme';
    expect(safeReturnPath('/w/acme/p/eng', base)).toBe('/w/acme/p/eng');
    expect(safeReturnPath('/w/acme', base)).toBe('/w/acme');
    expect(safeReturnPath('/w/acme?page=wiki%2Fa.md', base)).toBe('/w/acme?page=wiki%2Fa.md');
    for (const bad of [
      undefined,
      '/',
      '/w/other/p/eng',
      '/w/acmeother',
      '/w/acme/../other',
      '/w/acme/%2e%2e/other',
      '/w/acme/%2E%2e/other',
      '/w/acme/x%2f..%2fother',
      '/w/acme\\..\\other',
      '//evil.example',
      'https://evil.example/w/acme',
    ]) {
      expect(safeReturnPath(bad, base), String(bad)).toBe('/w/acme/');
    }
    // A server at the root of its host is unchanged.
    expect(safeReturnPath('/p/eng')).toBe('/p/eng');
    expect(safeReturnPath('//evil.example')).toBe('/');
  });

  it('changes nothing for a server at the root of its host', async () => {
    const app = await boot('https://wiki.example.test');
    expect(app.config.basePath).toBe('');
    const res = await app.app.request('https://wiki.example.test/p/eng');
    const html = await res.text();
    expect(html).toContain('<base href="/" />');
    expect(html).toContain('<meta name="distral-base-path" content="" />');
    // The address to pass on comes from BASE_URL, not from the address this page was opened at.
    const local = await (await app.app.request('http://127.0.0.1:3333/')).text();
    expect(local).toContain('<meta name="distral-public-url" content="https://wiki.example.test" />');
    expect((await app.app.request('https://wiki.example.test/.well-known/oauth-authorization-server')).status).toBe(200);
  });

  it('adds the base tags right after <head>', () => {
    expect(prepareIndexHtml('<html><head><title>x</title></head></html>', '/w/a')).toBe(
      '<html><head>\n    <base href="/w/a/" />\n    <meta name="distral-base-path" content="/w/a" /><title>x</title></head></html>',
    );
  });
});
