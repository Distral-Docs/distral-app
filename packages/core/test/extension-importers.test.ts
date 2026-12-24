import http from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { EXTENSION_API_VERSION, type AuthPrincipal, type ExtensionManifestInput } from '@distral/shared';
import {
  AuditStore,
  ExtensionCaller,
  ExtensionRegistry,
  extensionImportSources,
  importers,
  listExtensionImporters,
  openStateDb,
  verifyExtensionSignature,
} from '@distral/core';

const admin: AuthPrincipal = { subject: 'admin', clientId: 'web', scopes: ['admin'], workspaces: ['*'], authType: 'pat' };
const person: AuthPrincipal = {
  subject: 'atreya',
  clientId: 'distral-web-ui',
  scopes: ['knowledge:read', 'knowledge:write'],
  workspaces: ['eng'],
  authType: 'session',
  actorType: 'human',
};

const servers: http.Server[] = [];
afterEach(async () => {
  while (servers.length) await new Promise<void>((r) => servers.pop()!.close(() => r()));
});

interface Hit {
  url: string;
  body: any;
  signed: boolean;
}

/**
 * A converter for a made-up outline format: each line `- Title` becomes a document, and an
 * indented line becomes a child. `fail.outline` answers 503, `odd.outline` answers nonsense.
 */
async function outlineService(getSecret: () => string | null) {
  const hits: Hit[] = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      const body = JSON.parse(raw);
      hits.push({ url: req.url ?? '', body, signed: verifyExtensionSignature(getSecret() ?? '', raw, req.headers['distral-signature'] as string) });
      res.setHeader('content-type', 'application/json');
      if (body.file.filename === 'fail.outline') {
        res.statusCode = 503;
        return res.end('{}');
      }
      if (body.file.filename === 'odd.outline') return res.end('{"pages":[]}');
      const text = Buffer.from(body.file.content_base64, 'base64').toString('utf8');
      const documents: any[] = [];
      let parent: string | undefined;
      for (const line of text.split('\n').filter(Boolean)) {
        const child = line.startsWith('  ');
        const title = line.replace(/^\s*-\s*/, '');
        const key = title.toLowerCase().replace(/\s+/g, '-');
        documents.push({
          filename: `${key}.md`,
          title,
          key,
          ...(child && parent ? { parent_key: parent } : {}),
          markdown: child ? `Part of [[distral-import:page:${parent}|the parent]].` : `Top of ${body.file.path}. ![logo](distral-import:file:${encodeURIComponent('img/logo.png')})`,
          tags: child ? [] : ['outline'],
          ...(title === 'Lossy' ? { warnings: ['Colours were dropped.'] } : {}),
        });
        if (!child) parent = key;
      }
      res.end(JSON.stringify({ documents }));
    });
  });
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  return { baseUrl: `http://127.0.0.1:${(server.address() as { port: number }).port}`, hits };
}

function manifest(baseUrl: string, overrides: Partial<ExtensionManifestInput> = {}): ExtensionManifestInput {
  return {
    api_version: EXTENSION_API_VERSION,
    id: 'acme.outline',
    name: 'Outline Converter',
    version: '1.0.0',
    description: 'Imports outlines.',
    publisher: { name: 'Acme' },
    engines: { distral: '*' },
    permissions: ['import:files'],
    runtime: { type: 'http', base_url: baseUrl },
    contributes: {
      importers: [
        { name: 'outline', title: 'Outline files', file_extensions: ['.outline'], max_bytes: 200, endpoint: '/import' },
      ],
    },
    ...overrides,
  };
}

function tree(files: Record<string, string | Buffer>) {
  return new importers.SourceTree(
    Object.entries(files).map(([path, data]) => ({ path, data: typeof data === 'string' ? Buffer.from(data) : data })),
  );
}

async function setup(workspaces = ['*']) {
  let secret: string | null = null;
  const svc = await outlineService(() => secret);
  const db = openStateDb(':memory:');
  const audit = new AuditStore(db);
  audit.init();
  const registry = new ExtensionRegistry({ db, audit, distralVersion: '0.17.0', secretKeyMaterial: 'k' });
  registry.init();
  registry.install(admin, manifest(svc.baseUrl));
  secret = registry.enable(admin, 'acme.outline', { permissions: ['import:files'], workspaces }).signing_secret ?? null;
  const deps = { registry, caller: new ExtensionCaller({ timeoutMs: 2000 }), distralUrl: 'https://docs.example.com' };
  return { svc, registry, deps, sources: (ws = 'eng') => extensionImportSources(deps, ws, person) };
}

describe('extension importers', () => {
  it('turns every matching file into pages, keeping hierarchy, links, images and folders', async () => {
    const { svc, sources } = await setup();
    const t = tree({
      'Plans/roadmap.outline': '- Roadmap\n  - Q1\n- Lossy\n',
      'img/logo.png': Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]),
      'notes.txt': 'not for the importer',
    });
    const exp = await importers.readExport(t, 'ext:acme.outline/outline', undefined, sources());

    expect(svc.hits).toHaveLength(1);
    expect(svc.hits[0]!.signed).toBe(true);
    expect(svc.hits[0]!.url).toBe('/import');
    expect(svc.hits[0]!.body).toMatchObject({
      api_version: EXTENSION_API_VERSION,
      importer: 'outline',
      file: { filename: 'roadmap.outline', path: 'Plans/roadmap.outline' },
      context: { workspace: 'eng', actor: { subject: 'atreya', type: 'human' }, distral_url: 'https://docs.example.com' },
    });

    expect(exp.source).toBe('ext:acme.outline/outline');
    expect(exp.pages.map((p) => [p.key, p.parentKey ?? null, p.folders ?? null])).toEqual([
      ['roadmap', null, ['Plans']],
      ['q1', 'roadmap', null],
      ['lossy', null, ['Plans']],
    ]);
    expect(exp.issues).toContainEqual({ kind: 'warning', sourcePath: 'Plans/roadmap.outline', message: 'Lossy: Colours were dropped.' });

    const plan = importers.planImport(exp, { workspace: 'eng' });
    const byKey = new Map(plan.pages.map((p) => [p.key, p]));
    expect(byKey.get('roadmap')!.path).toMatch(/^wiki\/eng\/plans\/roadmap/);
    expect(byKey.get('q1')!.path.startsWith(byKey.get('roadmap')!.path.replace(/\.md$/, ''))).toBe(true);
    expect(byKey.get('q1')!.body).toContain(`[[${byKey.get('roadmap')!.path.replace(/\.md$/, '')}`);
    expect(plan.assets).toHaveLength(1);
    // notes.txt wasn't for the importer, so the report says it was left out; the .outline file isn't.
    expect(plan.report.issues.some((i) => i.sourcePath === 'notes.txt')).toBe(true);
    expect(plan.report.issues.some((i) => i.kind === 'skipped' && i.sourcePath === 'Plans/roadmap.outline')).toBe(false);
  });

  it('reports files it could not convert and carries on with the rest', async () => {
    const { sources } = await setup();
    const t = tree({
      'a.outline': '- Alpha\n',
      'fail.outline': '- Never\n',
      'odd.outline': '- Never\n',
      'big.outline': `- ${'x'.repeat(300)}\n`,
    });
    const exp = await importers.readExport(t, 'ext:acme.outline/outline', undefined, sources());
    expect(exp.pages.map((p) => p.title)).toEqual(['Alpha']);
    const skipped = exp.issues.filter((i) => i.kind === 'skipped').map((i) => [i.sourcePath, i.message]);
    expect(skipped).toHaveLength(3);
    expect(skipped.find(([p]) => p === 'fail.outline')![1]).toMatch(/could not convert this file: The extension answered 503/);
    expect(skipped.find(([p]) => p === 'odd.outline')![1]).toMatch(/shape Distral doesn't understand/);
    expect(skipped.find(([p]) => p === 'big.outline')![1]).toMatch(/larger than/);
  });

  it('keeps keys unique when two files use the same ones, without breaking their links', async () => {
    const { sources } = await setup();
    const t = tree({ 'a/x.outline': '- Home\n  - Child\n', 'b/y.outline': '- Home\n  - Child\n' });
    const exp = await importers.readExport(t, 'ext:acme.outline/outline', undefined, sources());
    const keys = exp.pages.map((p) => p.key);
    expect(new Set(keys).size).toBe(4);
    const second = exp.pages.filter((p) => p.sourcePath === 'b/y.outline');
    expect(second[1]!.parentKey).toBe(second[0]!.key);
    expect(second[1]!.body).toContain(encodeURIComponent(second[0]!.key));
  });

  it('is picked by "auto" only when the export is mostly its files, and only where it is allowed', async () => {
    const { sources, registry } = await setup(['eng']);
    const outlines = tree({ 'one.outline': '- One\n', 'two.outline': '- Two\n' });
    expect(importers.detectImportSource(outlines, sources())?.id).toBe('ext:acme.outline/outline');

    const vault = tree({ 'Home.md': '# Home\n[[Other]]', 'Other.md': '# Other', 'extra.outline': '- Stray\n' });
    expect(importers.detectImportSource(vault, sources())?.id).toBe('markdown');

    // Not allowed in this workspace, or switched off: gone from the list.
    expect(sources('handbook')).toEqual([]);
    expect(listExtensionImporters(registry).map((s) => s.id)).toEqual(['ext:acme.outline/outline']);
    registry.disable(admin, 'acme.outline');
    expect(sources()).toEqual([]);
    expect(listExtensionImporters(registry)).toEqual([]);
  });

  it('is not offered without the import:files grant', async () => {
    const { registry, deps } = await setup();
    registry.enable(admin, 'acme.outline', { permissions: [], workspaces: ['*'] });
    expect(extensionImportSources(deps, 'eng', person)).toEqual([]);
  });
});
