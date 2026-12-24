import http from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { EXTENSION_API_VERSION, EXTENSION_DIRECTORY_VERSION, type AuthPrincipal } from '@distral/shared';
import { AuditStore, ExtensionCaller, ExtensionRegistry, fetchExtensionManifest, openStateDb, readExtensionDirectories } from '@distral/core';

const admin: AuthPrincipal = { subject: 'admin', clientId: 'web', scopes: ['admin'], workspaces: ['*'], authType: 'pat' };
const servers: http.Server[] = [];
afterEach(async () => {
  while (servers.length) await new Promise<void>((r) => servers.pop()!.close(() => r()));
});

async function serve(routes: Record<string, { status?: number; body: string; headers?: Record<string, string> }>) {
  const server = http.createServer((req, res) => {
    const route = routes[req.url ?? ''];
    if (!route) {
      res.statusCode = 404;
      return res.end('{}');
    }
    res.statusCode = route.status ?? 200;
    for (const [k, v] of Object.entries(route.headers ?? {})) res.setHeader(k, v);
    res.setHeader('content-type', 'application/json');
    res.end(route.body);
  });
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  return `http://localhost:${(server.address() as { port: number }).port}`;
}

const entry = (id: string, version = '1.0.0') => ({
  id,
  name: `Name ${id}`,
  description: 'Does a thing.',
  publisher: { name: 'Acme' },
  version,
  manifest_url: `https://${id}.example/distral-extension.json`,
  permissions: ['import:files'],
  kinds: ['importers'],
});

describe('extension directories', () => {
  it('lists entries, marks what is installed, and reports directories that fail', async () => {
    const base = await serve({
      '/good.json': { body: JSON.stringify({ api_version: EXTENSION_DIRECTORY_VERSION, name: 'Acme list', extensions: [entry('acme.one'), entry('acme.two', '2.0.0')] }) },
      '/wrong.json': { body: JSON.stringify({ hello: 'world' }) },
      '/redirect.json': { status: 302, body: '{}', headers: { location: 'https://elsewhere.example/' } },
    });
    const db = openStateDb(':memory:');
    const audit = new AuditStore(db);
    audit.init();
    const registry = new ExtensionRegistry({ db, audit, distralVersion: '0.17.0', secretKeyMaterial: 'k' });
    registry.init();
    registry.install(admin, {
      api_version: EXTENSION_API_VERSION,
      id: 'acme.two',
      name: 'Two',
      version: '1.5.0',
      description: 'Installed already.',
      publisher: { name: 'Acme' },
      engines: { distral: '*' },
      permissions: [],
      contributes: { prompts: [{ name: 'p', title: 'P', description: 'A prompt.', text: 'Hi' }] },
    });

    const caller = new ExtensionCaller({ timeoutMs: 2000 });
    const listings = await readExtensionDirectories(caller, registry, [`${base}/good.json`, `${base}/wrong.json`, `${base}/redirect.json`, `${base}/missing.json`]);
    expect(listings[0]).toMatchObject({ name: 'Acme list', error: null });
    expect(listings[0]!.entries.map((e) => [e.id, e.installed_version])).toEqual([
      ['acme.one', null],
      ['acme.two', '1.5.0'],
    ]);
    expect(listings[1]!.error).toMatch(/not with an extension directory/);
    expect(listings[2]!.error).toMatch(/redirect/);
    expect(listings[3]!.error).toMatch(/answered 404/);
  });

  it('fetches only https or local http addresses, without credentials or metadata addresses', async () => {
    const caller = new ExtensionCaller({ timeoutMs: 2000 });
    await expect(fetchExtensionManifest(caller, 'http://ext.example.com/m.json')).rejects.toThrow(/https/);
    await expect(fetchExtensionManifest(caller, 'https://user:pw@ext.example.com/m.json')).rejects.toThrow(/user name or password/);
    await expect(fetchExtensionManifest(caller, 'https://169.254.169.254/latest/meta-data')).rejects.toThrow(/may not reach/);
    await expect(fetchExtensionManifest(caller, 'not a url')).rejects.toThrow(/not a web address/);
    const base = await serve({ '/m.json': { body: '{"id":"acme.x"}' } });
    expect(await fetchExtensionManifest(caller, `${base}/m.json`)).toEqual({ id: 'acme.x' });
  });
});
