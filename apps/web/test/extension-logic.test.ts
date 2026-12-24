import { describe, expect, it } from 'vitest';
import type { InstalledExtension } from '../src/api';
import {
  defaultGrant,
  describeKinds,
  directoryEntryState,
  groupImportSources,
  formatWorkspaces,
  manifestIssueLines,
  parseManifestText,
  parseWorkspaces,
  summarizeContributions,
  toggleGrant,
} from '../src/ui/extension-logic';

function ext(overrides: Partial<InstalledExtension> = {}): InstalledExtension {
  return {
    id: 'acme.x',
    name: 'X',
    version: '1.0.0',
    description: 'd',
    publisher: { name: 'Acme' },
    homepage: null,
    license: null,
    source: 'admin',
    source_path: null,
    enabled: false,
    workspaces: ['*'],
    requested_permissions: ['pages:read', 'pages:write', 'events:metadata'],
    granted_permissions: [],
    runtime_host: 'ext.acme.example',
    has_signing_secret: false,
    contributions: [],
    installed_at: '',
    updated_at: '',
    enabled_at: null,
    enabled_by: null,
    ...overrides,
  };
}

describe('extension settings logic', () => {
  it('starts an off extension with what it asks for, minus direct writes', () => {
    expect(defaultGrant(ext())).toEqual(['pages:read', 'events:metadata']);
    expect(defaultGrant(ext({ enabled: true, granted_permissions: ['pages:write'] }))).toEqual(['pages:write']);
  });

  it('keeps events:content and events:metadata together', () => {
    expect(toggleGrant([], 'events:content', true)).toEqual(['events:metadata', 'events:content']);
    expect(toggleGrant(['events:metadata', 'events:content'], 'events:metadata', false)).toEqual([]);
    expect(toggleGrant(['import:files'], 'pages:read', true)).toEqual(['pages:read', 'import:files']);
  });

  it('reads and writes workspace lists', () => {
    expect(parseWorkspaces('')).toEqual(['*']);
    expect(parseWorkspaces(' Eng, handbook ,eng')).toEqual(['eng', 'handbook']);
    expect(parseWorkspaces('eng, *')).toEqual(['*']);
    expect(formatWorkspaces(['*'])).toBe('');
    expect(formatWorkspaces(['eng', 'handbook'])).toBe('eng, handbook');
  });

  it('summarizes contributions', () => {
    const c = (kind: InstalledExtension['contributions'][number]['kind']) => ({
      kind,
      name: kind,
      title: kind,
      active: true,
      missing_permissions: [],
    });
    expect(summarizeContributions([c('mcp_tools'), c('mcp_tools'), c('templates')])).toBe('2 MCP tools, 1 page template');
    expect(summarizeContributions([])).toBe('Nothing to add yet');
  });

  it('explains pasted text that is not JSON, and lists manifest issues', () => {
    expect(parseManifestText('')).toEqual({ ok: false, message: expect.stringContaining('distral-extension.json') });
    expect(parseManifestText('{').ok).toBe(false);
    expect(parseManifestText('{"a":1}')).toEqual({ ok: true, value: { a: 1 } });
    expect(
      manifestIssueLines({ issues: [{ path: 'permissions', message: 'Add x' }, { path: '(manifest)', message: 'Bad' }] }),
    ).toEqual(['permissions: Add x', 'Bad']);
    expect(manifestIssueLines(undefined)).toEqual([]);
  });
});

describe('delivery summaries', () => {
  it('lists only the statuses that have deliveries', async () => {
    const { summarizeDeliveries } = await import('../src/ui/extension-logic');
    expect(summarizeDeliveries({ delivered: 12, failed: 1, pending: 0, skipped: 0 })).toBe('12 delivered, 1 failed');
    expect(summarizeDeliveries({ delivered: 0, failed: 0, pending: 2, skipped: 1 })).toBe('2 waiting to retry, 1 skipped');
    expect(summarizeDeliveries({ delivered: 0, failed: 0, pending: 0, skipped: 0 })).toBe('');
  });
});

describe('groupImportSources', () => {
  it('puts extension importers in their own group and keeps only those allowed in the workspace', () => {
    const sources = [
      { id: 'markdown', label: 'Markdown' },
      { id: 'ext:acme.a/x', label: 'A', extension_id: 'acme.a', workspaces: ['*'] },
      { id: 'ext:acme.b/y', label: 'B', extension_id: 'acme.b', workspaces: ['eng'] },
      { id: 'ext:acme.c/z', label: 'C', extension_id: 'acme.c', workspaces: ['handbook'] },
    ];
    const grouped = groupImportSources(sources, 'eng');
    expect(grouped.builtIn.map((s) => s.id)).toEqual(['markdown']);
    expect(grouped.fromExtensions.map((s) => s.id)).toEqual(['ext:acme.a/x', 'ext:acme.b/y']);
  });
});

describe('directory entries', () => {
  it('names what an entry adds and whether it is added', () => {
    expect(describeKinds(['mcp_tools', 'blocks', 'nonsense'])).toBe('MCP tools · Editor blocks');
    expect(directoryEntryState({ version: '1.0.0', installed_version: null })).toEqual({ kind: 'add' });
    expect(directoryEntryState({ version: '1.0.0', installed_version: '1.0.0' })).toEqual({ kind: 'added' });
    expect(directoryEntryState({ version: '1.1.0', installed_version: '1.0.0' })).toEqual({ kind: 'newer', from: '1.0.0' });
  });
});
