import { describe, expect, it } from 'vitest';
import { EXTENSION_API_VERSION, type AuthPrincipal, type ExtensionManifestInput } from '@distral/shared';
import { AuditStore, ExtensionRegistry, blockUrl, extensionBlockOrigins, listExtensionBlocks, openStateDb } from '@distral/core';

const admin: AuthPrincipal = { subject: 'admin', clientId: 'web', scopes: ['admin'], workspaces: ['*'], authType: 'pat' };
const reader = (workspaces: string[]): AuthPrincipal => ({
  subject: 'ada',
  clientId: 'distral-web-ui',
  scopes: ['knowledge:read'],
  workspaces,
  authType: 'session',
});

function manifest(id: string, baseUrl: string, blocks = true): ExtensionManifestInput {
  return {
    api_version: EXTENSION_API_VERSION,
    id,
    name: `Name of ${id}`,
    version: '1.0.0',
    description: 'Draws things.',
    publisher: { name: 'Acme' },
    engines: { distral: '*' },
    permissions: [],
    runtime: { type: 'http', base_url: baseUrl },
    contributes: blocks
      ? { blocks: [{ name: 'bar', title: 'Bar chart', render_path: '/blocks/bar', initial_source: 'a,1', editable: true }] }
      : { mcp_tools: [{ name: 'noop', title: 'Noop', description: 'Does nothing.', input_schema: { type: 'object' }, annotations: { read_only: true }, endpoint: '/noop' }] },
  };
}

function setup() {
  const db = openStateDb(':memory:');
  const audit = new AuditStore(db);
  audit.init();
  const registry = new ExtensionRegistry({ db, audit, distralVersion: '0.17.0', secretKeyMaterial: 'k' });
  registry.init();
  return registry;
}

describe('extension blocks', () => {
  it('lists blocks of enabled extensions that the person can see, with the URL the frame loads', () => {
    const registry = setup();
    registry.install(admin, manifest('acme.chart', 'https://chart.example.com/app/'));
    expect(listExtensionBlocks(registry, reader(['*']))).toEqual([]);

    registry.enable(admin, 'acme.chart', { permissions: [], workspaces: ['eng'] });
    expect(listExtensionBlocks(registry, reader(['eng']))).toEqual([
      {
        info: 'ext:acme.chart/bar',
        extension_id: 'acme.chart',
        extension_name: 'Name of acme.chart',
        name: 'bar',
        title: 'Bar chart',
        url: 'https://chart.example.com/app/blocks/bar',
        default_height: 240,
        initial_source: 'a,1',
        editable: true,
        workspaces: ['eng'],
      },
    ]);
    expect(listExtensionBlocks(registry, reader(['handbook']))).toEqual([]);
    registry.disable(admin, 'acme.chart');
    expect(listExtensionBlocks(registry, reader(['eng']))).toEqual([]);
  });

  it('frames only the origins of enabled extensions that have blocks', () => {
    const registry = setup();
    registry.install(admin, manifest('acme.chart', 'https://chart.example.com/app'));
    registry.install(admin, manifest('acme.tools', 'https://tools.example.com', false));
    registry.install(admin, manifest('acme.off', 'https://off.example.com'));
    registry.enable(admin, 'acme.chart', { permissions: [], workspaces: ['*'] });
    registry.enable(admin, 'acme.tools', { permissions: [], workspaces: ['*'] });
    expect(extensionBlockOrigins(registry)).toEqual(['https://chart.example.com']);
  });

  it('joins base URL and render path without leaving the base path', () => {
    expect(blockUrl('https://x.example.com', '/b')).toBe('https://x.example.com/b');
    expect(blockUrl('https://x.example.com/svc/', '/b')).toBe('https://x.example.com/svc/b');
    expect(() => blockUrl('https://x.example.com', '//evil.example/x')).toThrow(/leaves the extension's service/);
  });
});
