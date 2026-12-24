import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  BlockFrameMessageSchema,
  EXTENSION_API_VERSION,
  ExtensionEventSchema,
  ImportResponseSchema,
  ToolCallResponseSchema,
  blockFenceInfo,
  extensionManifestJsonSchema,
  isValidVersionRange,
  namespacedToolName,
  parseBlockFenceInfo,
  parseExtensionManifest,
  requiredPermissions,
  satisfiesVersionRange,
  type ExtensionManifestInput,
} from '@distral/shared';

function manifest(overrides: Partial<ExtensionManifestInput> = {}): ExtensionManifestInput {
  return {
    api_version: EXTENSION_API_VERSION,
    id: 'acme.slack-notify',
    name: 'Slack notify',
    version: '1.0.0',
    description: 'Posts to Slack when a decision page changes.',
    publisher: { name: 'Acme' },
    engines: { distral: '>=0.17.0' },
    permissions: ['events:metadata'],
    runtime: { type: 'http', base_url: 'https://ext.acme.example' },
    contributes: {
      event_handlers: [
        {
          name: 'post_to_slack',
          title: 'Post to Slack',
          purpose: 'notify',
          events: ['page.created', 'page.updated'],
          endpoint: '/events',
        },
      ],
    },
    ...overrides,
  };
}

function issuesOf(input: unknown, options?: Parameters<typeof parseExtensionManifest>[1]) {
  const res = parseExtensionManifest(input, options);
  return res.ok ? [] : res.issues;
}

describe('extension manifests', () => {
  it('accepts a complete manifest and fills in defaults', () => {
    const res = parseExtensionManifest(manifest());
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.manifest.contributes.templates).toEqual([]);
    expect(res.manifest.contributes.event_handlers[0]!.include_content).toBe(false);
    expect(res.warnings).toEqual([]);
  });

  it('accepts a declarative-only manifest without a runtime or permissions', () => {
    const res = parseExtensionManifest(
      manifest({
        permissions: [],
        runtime: undefined,
        contributes: {
          templates: [
            { name: 'incident', title: 'Incident review', page_type: 'runbook', markdown: '# {{title}}\n\n## Timeline\n' },
          ],
          ontology: {
            types: { runbook: { properties: { severity: { type: 'enum', values: ['sev1', 'sev2'] } } } },
            relations: { caused_by: { from: ['runbook'], to: ['*'] } },
          },
          prompts: [{ name: 'summarize', title: 'Summarize a page', text: 'Summarize {{page}}', arguments: [{ name: 'page', required: true }] }],
        },
      }),
    );
    expect(res.ok).toBe(true);
  });

  it('rejects unknown top-level and contribution keys', () => {
    expect(issuesOf({ ...manifest(), extra: true }).length).toBeGreaterThan(0);
    expect(issuesOf(manifest({ contributes: { themes: [] } as never })).length).toBeGreaterThan(0);
  });

  it('says plainly when a field is missing or unknown', () => {
    const { version: _v, ...noVersion } = manifest();
    expect(issuesOf(noVersion)).toContainEqual({ path: 'version', message: 'Missing' });
    expect(issuesOf({ ...manifest(), colour: 'red' })[0]!.message).toMatch(/^Not a known field:.*colour/);
  });

  it('rejects an unsupported api_version', () => {
    expect(issuesOf(manifest({ api_version: 'distral.extension/v0' as never }))[0]!.path).toBe('api_version');
  });

  it('checks the id format and reserves the distral publisher', () => {
    expect(issuesOf(manifest({ id: 'NoDots' }))[0]!.path).toBe('id');
    expect(issuesOf(manifest({ id: 'acme..x' }))[0]!.path).toBe('id');
    expect(issuesOf(manifest({ id: 'distral.official' }))[0]!.message).toMatch(/reserved/);
    expect(parseExtensionManifest(manifest({ id: 'distral.official' }), { allowReservedPublisher: true }).ok).toBe(true);
  });

  it('needs a runtime for code contributions', () => {
    const issues = issuesOf(manifest({ runtime: undefined }));
    expect(issues).toContainEqual(expect.objectContaining({ path: 'runtime' }));
  });

  it('warns about a runtime nothing uses', () => {
    const res = parseExtensionManifest(manifest({ permissions: [], contributes: {} }));
    expect(res.ok && res.warnings[0]!.path).toBe('runtime');
  });

  it('only allows https runtimes, or http on localhost, with no credentials or query', () => {
    const bad = ['http://ext.acme.example', 'https://u:p@ext.acme.example', 'https://ext.acme.example/?k=1', 'ftp://x', 'not a url'];
    for (const base_url of bad) {
      expect(issuesOf(manifest({ runtime: { type: 'http', base_url } })).length, base_url).toBeGreaterThan(0);
    }
    for (const base_url of ['http://localhost:4000', 'http://127.0.0.1:4000/ext', 'https://ext.acme.example/base']) {
      expect(parseExtensionManifest(manifest({ runtime: { type: 'http', base_url } })).ok, base_url).toBe(true);
    }
  });

  it('refuses endpoints that leave the runtime', () => {
    const handler = { name: 'h', title: 'H', purpose: 'notify' as const, events: ['page.created' as const] };
    for (const endpoint of ['events', 'https://evil.example/x', '/a/../b', '/a?b=1']) {
      expect(issuesOf(manifest({ contributes: { event_handlers: [{ ...handler, endpoint }] } })).length, endpoint).toBeGreaterThan(0);
    }
  });

  it('requires the permissions its contributions need', () => {
    expect(issuesOf(manifest({ permissions: [] }))).toContainEqual({
      path: 'permissions',
      message: expect.stringContaining('events:metadata'),
    });
    const withContent = manifest({
      contributes: {
        event_handlers: [
          { name: 'sync', title: 'Sync', purpose: 'sync', events: ['page.updated'], include_content: true, endpoint: '/sync' },
        ],
      },
    });
    expect(issuesOf(withContent)).toContainEqual(expect.objectContaining({ message: expect.stringContaining('events:content') }));
    expect(issuesOf({ ...manifest(), permissions: ['events:content'] })).toContainEqual(
      expect.objectContaining({ message: '"events:content" also needs "events:metadata"' }),
    );
  });

  it('lists required permissions in a stable order', () => {
    const res = parseExtensionManifest(
      manifest({
        permissions: ['events:metadata', 'events:content', 'import:files'],
        contributes: {
          importers: [{ name: 'docx', title: 'Word', file_extensions: ['.docx'], endpoint: '/import' }],
          event_handlers: [
            { name: 'sync', title: 'Sync', purpose: 'sync', events: ['page.updated'], include_content: true, endpoint: '/sync' },
          ],
        },
      }),
    );
    expect(res.ok).toBe(true);
    if (res.ok) expect(requiredPermissions(res.manifest.contributes)).toEqual(['events:metadata', 'events:content', 'import:files']);
  });

  it('rejects duplicate names within a contribution kind', () => {
    const tool = {
      name: 'word_count',
      title: 'Word count',
      description: 'Counts words',
      input_schema: { type: 'object' as const },
      endpoint: '/tools/word_count',
    };
    const issues = issuesOf(manifest({ permissions: [], contributes: { mcp_tools: [tool, tool] } }));
    expect(issues).toContainEqual({ path: 'contributes.mcp_tools[1].name', message: '"word_count" is used twice' });
  });

  it('keeps namespaced tool names within 64 characters', () => {
    const id = 'averyveryverylongpublishername.averyveryverylongextensionname';
    const tool = {
      name: 'a_tool_with_a_long_name',
      title: 'T',
      description: 'D',
      input_schema: { type: 'object' as const },
      endpoint: '/t',
    };
    const issues = issuesOf(manifest({ id, permissions: [], contributes: { mcp_tools: [tool] } }));
    expect(issues[0]!.message).toMatch(/longer than 64/);
  });

  it('rejects tools that are read_only and destructive, and non-object input schemas', () => {
    const base = { name: 't', title: 'T', description: 'D', endpoint: '/t' };
    expect(
      issuesOf(
        manifest({
          permissions: [],
          contributes: { mcp_tools: [{ ...base, input_schema: { type: 'object' }, annotations: { read_only: true, destructive: true } }] },
        }),
      ).length,
    ).toBe(1);
    expect(
      issuesOf(manifest({ permissions: [], contributes: { mcp_tools: [{ ...base, input_schema: { type: 'string' } as never }] } })).length,
    ).toBeGreaterThan(0);
  });

  it('checks engines.distral against the running version', () => {
    expect(parseExtensionManifest(manifest(), { distralVersion: '0.17.0' }).ok).toBe(true);
    expect(issuesOf(manifest(), { distralVersion: '0.16.0' })[0]!.message).toMatch(/this server is 0.16.0/);
    expect(issuesOf(manifest({ engines: { distral: 'latest' } }))[0]!.path).toBe('engines.distral');
  });

  it('reports issue paths an author can follow', () => {
    const issues = issuesOf(
      manifest({ contributes: { event_handlers: [{ name: 'Bad Name', title: 'x', purpose: 'notify', events: [], endpoint: '/e' }] } }),
    );
    const paths = issues.map((i) => i.path);
    expect(paths).toContain('contributes.event_handlers[0].name');
    expect(paths).toContain('contributes.event_handlers[0].events');
  });
});

describe('version ranges', () => {
  const cases: Array<[string, string, boolean]> = [
    ['0.17.0', '*', true],
    ['0.17.0', '>=0.17.0', true],
    ['0.16.9', '>=0.17.0', false],
    ['0.17.5', '^0.17.0', true],
    ['0.18.0', '^0.17.0', false],
    ['1.4.0', '^1.2.0', true],
    ['2.0.0', '^1.2.0', false],
    ['0.0.4', '^0.0.3', false],
    ['0.17.3', '~0.17.1', true],
    ['0.18.0', '~0.17.1', false],
    ['0.17.9', '0.17.x', true],
    ['0.18.0', '0.17.x', false],
    ['1.9.0', '1.x', true],
    ['0.17.0', '>=0.16.0 <0.18.0', true],
    ['0.18.0', '>=0.16.0 <0.18.0', false],
    ['0.17.0-beta.1', '>=0.17.0', false],
    ['0.17.0', '0.17.0', true],
    ['0.17.0', '=0.17.1', false],
  ];
  it.each(cases)('%s in %s is %s', (version, range, expected) => {
    expect(satisfiesVersionRange(version, range)).toBe(expected);
  });

  it('rejects ranges it does not understand', () => {
    for (const range of ['', 'latest', '>= ', '1.2.3.4', '^x', 'a b c d e']) expect(isValidVersionRange(range), range).toBe(false);
  });
});

describe('names and fences', () => {
  it('namespaces tool names', () => {
    expect(namespacedToolName('acme.slack-notify', 'post')).toBe('acme_slack_notify__post');
  });

  it('round-trips block fence info strings', () => {
    const info = blockFenceInfo('acme.charts', 'bar_chart');
    expect(info).toBe('ext:acme.charts/bar_chart');
    expect(parseBlockFenceInfo(info)).toEqual({ extensionId: 'acme.charts', blockName: 'bar_chart' });
    for (const other of ['mermaid', 'ext:', 'ext:acme/bar', 'ext:acme.charts/', 'ext:acme.charts/Bad-Name', 'ext:../x/y']) {
      expect(parseBlockFenceInfo(other), other).toBeNull();
    }
  });
});

describe('runtime call shapes', () => {
  it('validates events, tool results, import results and block messages', () => {
    expect(
      ExtensionEventSchema.safeParse({
        api_version: EXTENSION_API_VERSION,
        id: 'evt_1',
        type: 'page.moved',
        occurred_at: '2026-12-23T19:00:00Z',
        workspace: 'default',
        actor: { subject: 'atreya', client: 'web', type: 'human' },
        data: { page_id: 'p1', page_path: 'wiki/a.md', previous_path: 'wiki/b.md' },
      }).success,
    ).toBe(true);
    expect(ToolCallResponseSchema.safeParse({ content: [] }).success).toBe(false);
    expect(ToolCallResponseSchema.parse({ content: [{ type: 'text', text: 'ok' }] }).is_error).toBe(false);
    expect(ImportResponseSchema.parse({ documents: [{ filename: 'a.docx', title: 'A', markdown: '# A' }] }).documents[0]!.warnings).toEqual([]);
    expect(BlockFrameMessageSchema.safeParse({ type: 'distral:block:resize', height: 10 }).success).toBe(false);
    expect(BlockFrameMessageSchema.safeParse({ type: 'distral:block:navigate', url: 'https://evil.example' }).success).toBe(false);
  });
});

describe('published files', () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

  it('keeps docs/extensions/distral-extension.schema.json in step with the schema (npm run extensions:schema)', () => {
    const onDisk = fs.readFileSync(path.join(root, 'docs/extensions/distral-extension.schema.json'), 'utf8');
    expect(onDisk).toBe(`${JSON.stringify(extensionManifestJsonSchema(), null, 2)}\n`);
  });

  it('accepts every example manifest in the docs', () => {
    const dir = path.join(root, 'docs/extensions/examples');
    const files = fs.readdirSync(dir).filter((f) => f.endsWith('.distral-extension.json'));
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      const res = parseExtensionManifest(JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8')));
      expect(res.ok ? [] : res.issues, file).toEqual([]);
    }
  });
});
