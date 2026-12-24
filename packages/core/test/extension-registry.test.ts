import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { EXTENSION_API_VERSION, type AuthPrincipal, type ExtensionManifestInput } from '@distral/shared';
import { AuditStore, ExtensionRegistry, openStateDb } from '@distral/core';

const admin: AuthPrincipal = {
  subject: 'admin',
  clientId: 'web',
  scopes: ['knowledge:read', 'knowledge:write', 'admin'],
  workspaces: ['*'],
  authType: 'pat',
};

function manifest(overrides: Partial<ExtensionManifestInput> = {}): ExtensionManifestInput {
  return {
    api_version: EXTENSION_API_VERSION,
    id: 'acme.notify',
    name: 'Notify',
    version: '1.0.0',
    description: 'Tells a channel about changes.',
    publisher: { name: 'Acme' },
    engines: { distral: '>=0.1.0' },
    permissions: ['events:metadata', 'events:content'],
    runtime: { type: 'http', base_url: 'https://ext.acme.example' },
    contributes: {
      templates: [{ name: 'incident', title: 'Incident', page_type: 'runbook', markdown: '# {{title}}' }],
      event_handlers: [
        { name: 'notify', title: 'Notify', purpose: 'notify', events: ['page.created'], endpoint: '/events' },
        { name: 'mirror', title: 'Mirror', purpose: 'sync', events: ['page.updated'], include_content: true, endpoint: '/sync' },
      ],
    },
    ...overrides,
  };
}

const temps: string[] = [];
afterEach(() => {
  while (temps.length) fs.rmSync(temps.pop()!, { recursive: true, force: true });
});

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'distral-ext-'));
  temps.push(dir);
  const db = openStateDb(':memory:');
  const audit = new AuditStore(db);
  audit.init();
  const registry = new ExtensionRegistry({ db, audit, distralVersion: '0.17.0', secretKeyMaterial: 'test-secret' });
  registry.init();
  const write = (rel: string, value: unknown) => {
    const file = path.join(dir, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value));
  };
  return { dir, db, audit, registry, write };
}

describe('ExtensionRegistry', () => {
  it('loads folder manifests switched off and reports files that do not validate', () => {
    const { dir, registry, write } = setup();
    write('notify/distral-extension.json', manifest());
    write('templates.distral-extension.json', manifest({ id: 'acme.templates', permissions: [], runtime: undefined, contributes: {} }));
    write('broken/distral-extension.json', '{ not json');
    write('bad.distral-extension.json', manifest({ id: 'acme.bad', permissions: [] }));
    write('future.distral-extension.json', manifest({ id: 'acme.future', engines: { distral: '>=9.0.0' } }));
    write('ignored.json', manifest({ id: 'acme.ignored' }));

    const res = registry.loadDirectory(dir);
    expect(res.loaded.sort()).toEqual(['acme.notify', 'acme.templates']);
    expect(res.problems.map((p) => p.file).sort()).toEqual([
      'bad.distral-extension.json',
      path.join('broken', 'distral-extension.json'),
      'future.distral-extension.json',
    ]);
    expect(res.problems.find((p) => p.file.startsWith('future'))!.issues[0]!.message).toMatch(/this server is 0.17.0/);
    expect(registry.list().every((e) => !e.enabled && e.source === 'directory')).toBe(true);
    expect(registry.active()).toEqual([]);
  });

  it('refuses oversized manifest files', () => {
    const { dir, registry, write } = setup();
    write('huge.distral-extension.json', JSON.stringify({ ...manifest(), description: 'x'.repeat(600 * 1024) }));
    expect(registry.loadDirectory(dir).problems[0]!.issues[0]!.message).toMatch(/Larger than 512 KB/);
  });

  it('copes with a missing folder', () => {
    const { registry } = setup();
    expect(registry.loadDirectory(path.join(os.tmpdir(), 'no-such-distral-dir'))).toEqual({ loaded: [], removed: [], problems: [] });
  });

  it('enables with a subset of permissions, leaving contributions that need the rest off', () => {
    const { registry } = setup();
    registry.install(admin, manifest());
    const { extension, signing_secret } = registry.enable(admin, 'acme.notify', {
      permissions: ['events:metadata'],
      workspaces: ['eng'],
    });
    expect(extension.enabled).toBe(true);
    expect(extension.granted_permissions).toEqual(['events:metadata']);
    const byName = Object.fromEntries(extension.contributions.map((c) => [c.name, c]));
    expect(byName.incident!.active).toBe(true);
    expect(byName.notify!.active).toBe(true);
    expect(byName.mirror).toMatchObject({ active: false, missing_permissions: ['events:content'] });
    expect(signing_secret).toMatch(/^dst_ext_[A-Za-z0-9_-]{43}$/);
    expect(registry.signingSecret('acme.notify')).toBe(signing_secret);
  });

  it('shows the signing secret once, keeps it encrypted, and rotates it', () => {
    const { db, registry } = setup();
    registry.install(admin, manifest());
    const first = registry.enable(admin, 'acme.notify', { permissions: [], workspaces: ['*'] }).signing_secret!;
    expect(registry.enable(admin, 'acme.notify', { permissions: [], workspaces: ['*'] }).signing_secret).toBeNull();
    const stored = (db.prepare('SELECT signing_secret FROM extensions').get() as { signing_secret: string }).signing_secret;
    expect(stored).not.toContain(first.slice(8));
    const rotated = registry.rotateSecret(admin, 'acme.notify');
    expect(rotated).not.toBe(first);
    expect(registry.signingSecret('acme.notify')).toBe(rotated);
    registry.disable(admin, 'acme.notify');
    expect(registry.signingSecret('acme.notify')).toBeNull();
  });

  it('refuses permissions the manifest did not ask for, and bad workspace lists', () => {
    const { registry } = setup();
    registry.install(admin, manifest());
    expect(() => registry.enable(admin, 'acme.notify', { permissions: ['pages:write'], workspaces: ['*'] })).toThrow(/doesn't ask for/);
    expect(() => registry.enable(admin, 'acme.notify', { permissions: ['nope'], workspaces: ['*'] })).toThrow(/Unknown permission/);
    expect(() => registry.enable(admin, 'acme.notify', { permissions: ['events:content'], workspaces: ['*'] })).toThrow(/together with/);
    expect(() => registry.enable(admin, 'acme.notify', { permissions: [], workspaces: [] })).toThrow(/at least one/);
    expect(() => registry.enable(admin, 'acme.notify', { permissions: [], workspaces: ['*', 'eng'] })).toThrow(/alone/);
    expect(() => registry.enable(admin, 'acme.notify', { permissions: [], workspaces: ['../x'] })).toThrow(/not a workspace/);
    expect(() => registry.enable(admin, 'acme.missing', { permissions: [], workspaces: ['*'] })).toThrow(/No extension/);
  });

  it('only gives declarative-only extensions no secret', () => {
    const { registry } = setup();
    registry.install(admin, manifest({ id: 'acme.templates', permissions: [], runtime: undefined, contributes: { templates: [] } }));
    expect(registry.enable(admin, 'acme.templates', { permissions: [], workspaces: ['*'] }).signing_secret).toBeNull();
    expect(() => registry.rotateSecret(admin, 'acme.templates')).toThrow(/no signing secret/);
  });

  it('filters active extensions by workspace', () => {
    const { registry } = setup();
    registry.install(admin, manifest());
    registry.install(admin, manifest({ id: 'acme.everywhere' }));
    registry.enable(admin, 'acme.notify', { permissions: [], workspaces: ['eng'] });
    registry.enable(admin, 'acme.everywhere', { permissions: [], workspaces: ['*'] });
    expect(registry.active('eng').map((e) => e.id)).toEqual(['acme.everywhere', 'acme.notify']);
    expect(registry.active('handbook').map((e) => e.id)).toEqual(['acme.everywhere']);
  });

  it('keeps grants across updates, minus permissions a new version drops', () => {
    const { dir, registry, write } = setup();
    write('notify/distral-extension.json', manifest());
    registry.loadDirectory(dir);
    registry.enable(admin, 'acme.notify', { permissions: ['events:metadata', 'events:content'], workspaces: ['*'] });

    write(
      'notify/distral-extension.json',
      manifest({
        version: '1.1.0',
        permissions: ['events:metadata', 'pages:read'],
        contributes: { event_handlers: [{ name: 'notify', title: 'Notify', purpose: 'notify', events: ['page.created'], endpoint: '/events' }] },
      }),
    );
    registry.loadDirectory(dir);
    const ext = registry.get('acme.notify');
    expect(ext.version).toBe('1.1.0');
    expect(ext.enabled).toBe(true);
    // pages:read is new, so it waits for an admin; events:content was dropped.
    expect(ext.granted_permissions).toEqual(['events:metadata']);
    expect(ext.requested_permissions).toEqual(['events:metadata', 'pages:read']);
  });

  it('switches an extension off and drops its secret when its service moves to another host', () => {
    const { registry } = setup();
    registry.install(admin, manifest());
    registry.enable(admin, 'acme.notify', { permissions: [], workspaces: ['*'] });
    registry.install(admin, manifest({ version: '1.0.1', runtime: { type: 'http', base_url: 'https://elsewhere.example' } }));
    const ext = registry.get('acme.notify');
    expect(ext).toMatchObject({ enabled: false, has_signing_secret: false, runtime_host: 'elsewhere.example' });
  });

  it('removes folder extensions whose file is gone, and keeps admin-added ones', () => {
    const { dir, registry, write } = setup();
    write('notify/distral-extension.json', manifest());
    registry.loadDirectory(dir);
    registry.install(admin, manifest({ id: 'acme.manual' }));
    fs.rmSync(path.join(dir, 'notify'), { recursive: true });
    expect(registry.loadDirectory(dir).removed).toEqual(['acme.notify']);
    expect(registry.list().map((e) => e.id)).toEqual(['acme.manual']);
  });

  it('keeps folder and admin extensions with the same id apart', () => {
    const { dir, registry, write } = setup();
    registry.install(admin, manifest());
    write('notify/distral-extension.json', manifest());
    expect(registry.loadDirectory(dir).problems[0]!.issues[0]!.message).toMatch(/already added by an admin/);

    const other = setup();
    other.write('notify/distral-extension.json', manifest());
    other.registry.loadDirectory(other.dir);
    expect(() => other.registry.install(admin, manifest())).toThrow(/extensions folder/);
    expect(() => other.registry.uninstall(admin, 'acme.notify')).toThrow(/delete that file/);
  });

  it('rejects invalid manifests on install with their issues', () => {
    const { registry } = setup();
    try {
      registry.install(admin, manifest({ permissions: [] }));
      expect.unreachable();
    } catch (err) {
      expect((err as { details?: { issues?: unknown[] } }).details?.issues?.length).toBeGreaterThan(0);
    }
  });

  it('writes every change to the audit log', () => {
    const { audit, registry } = setup();
    registry.install(admin, manifest());
    registry.enable(admin, 'acme.notify', { permissions: ['events:metadata'], workspaces: ['eng'] });
    registry.rotateSecret(admin, 'acme.notify');
    registry.disable(admin, 'acme.notify');
    registry.uninstall(admin, 'acme.notify');
    const ops = audit.query({}).map((r) => r.operation);
    expect(ops).toEqual(
      expect.arrayContaining([
        'extension:install',
        'extension:enable',
        'extension:rotate-secret',
        'extension:disable',
        'extension:remove',
      ]),
    );
    expect(audit.verifyChain().valid).toBe(true);
  });
});
