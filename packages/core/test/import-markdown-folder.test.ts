import { describe, expect, it } from 'vitest';
import { buildZipArchive, importers } from '@distral/core';

const { SourceTree, planImport, readExport, renderPageBody, sourceTreeFromZip, detectImportSource } = importers;

/** A real PNG header followed by padding: enough for Distral's image check. */
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 1)]);
const PDF = Buffer.from('%PDF-1.7\n%âãÏÓ\n1 0 obj\n<<>>\nendobj\n');

/** Shaped like an Obsidian vault zipped from Finder: one wrapping folder, settings, attachments, a trash. */
function vault(): Array<{ name: string; data: Buffer }> {
  const f = (name: string, text: string) => ({ name: `My Vault/${name}`, data: Buffer.from(text) });
  return [
    f('.obsidian/app.json', '{"attachmentFolderPath":"Attachments"}'),
    f('.obsidian/workspace.json', '{}'),
    f('.trash/Old idea.md', 'forgotten'),
    f(
      'Home.md',
      [
        '---',
        'tags: [start, "#hub"]',
        'aliases: [Index, Start here]',
        'created: 2025-03-04',
        'updated: 2026-11-30T10:00:00Z',
        'author: Ada',
        '---',
        'Welcome. See [[Projects/Apollo]] and the [[Meeting Notes|meetings]].',
        'Jump to [[#Later|later]].',
        '',
        '## Later',
        'Nothing yet.',
      ].join('\n'),
    ),
    f('Projects/Apollo.md', '# Apollo\n\nGoals and scope. Design lives in [[Design]].'),
    f(
      'Projects/Apollo/Design.md',
      [
        'Architecture of Apollo.',
        '',
        '![[diagram.png|400]]',
        '![[Tasks]]',
        'Spec: ![[spec.pdf]] and [the spec](../../Attachments/spec.pdf).',
        'Back to [[Apollo#Goals|goals]].',
        '',
        '```ts',
        'const x = "[[Not a link]]"; // ![](nope.png)',
        '```',
        'Inline `[[also not]]` stays.',
      ].join('\n'),
    ),
    f('Projects/Apollo/Tasks.md', '- [ ] ship it'),
    f('Areas/Ops/README.md', '# Operations\n\nOn-call lives in [Runbook](Runbook.md).'),
    f('Areas/Ops/Runbook.md', 'Incident steps.\n\n![Pager](<../../Attachments/pager shot.png>)'),
    f(
      'Daily/2026-12-01.md',
      ['---', 'date: 2026-12-01', 'mood: good', 'people: [Ada, Lin]', 'meta:', '  nested: 1', '---', 'Daily note. Read [Design](../Projects/Apollo/Design.md#notes).'].join('\n'),
    ),
    f('Meeting Notes.md', 'Agenda: [[Missing Page]] and [external](https://example.com/x) and [Home](Home.md).'),
    { name: 'My Vault/Attachments/diagram.png', data: PNG },
    { name: 'My Vault/Attachments/pager shot.png', data: PNG },
    { name: 'My Vault/Attachments/unused.png', data: PNG },
    { name: 'My Vault/Attachments/spec.pdf', data: PDF },
    { name: 'My Vault/.DS_Store', data: Buffer.from([0, 0, 0, 1]) },
  ];
}

async function planVault() {
  const zip = await buildZipArchive(vault());
  const { tree } = sourceTreeFromZip(zip);
  expect(detectImportSource(tree)?.id).toBe('markdown');
  const exp = await readExport(tree, 'auto');
  return planImport(exp, { workspace: 'eng', existingPaths: ['wiki/eng/home.md'] });
}

describe('Markdown / Obsidian import', () => {
  it('keeps the folder hierarchy, with folder notes as parent pages', async () => {
    const plan = await planVault();
    const byTitle = Object.fromEntries(plan.pages.map((p) => [p.title, p.path]));
    expect(byTitle).toEqual({
      Home: 'wiki/eng/home-2.md', // wiki/eng/home.md already exists and is never overwritten
      Apollo: 'wiki/eng/projects/apollo.md',
      Design: 'wiki/eng/projects/apollo/design.md',
      Tasks: 'wiki/eng/projects/apollo/tasks.md',
      Operations: 'wiki/eng/areas/operations.md',
      Runbook: 'wiki/eng/areas/operations/runbook.md',
      '2026-12-01': 'wiki/eng/daily/2026-12-01.md',
      'Meeting Notes': 'wiki/eng/meeting-notes.md',
    });
    // Settings, the trash and OS files are not pages and not reported.
    expect(plan.report.issues.some((i) => i.sourcePath?.includes('.obsidian') || i.sourcePath?.includes('.trash'))).toBe(false);
  });

  it('rewrites wikilinks, embeds and relative links to Distral links, but not inside code', async () => {
    const plan = await planVault();
    const page = (title: string) => plan.pages.find((p) => p.title === title)!;

    expect(page('Home').body).toContain('See [[wiki/eng/projects/apollo.md|Apollo]] and the [[wiki/eng/meeting-notes.md|meetings]].');
    expect(page('Home').body).toContain('Jump to later.');
    expect(page('Apollo').body).toBe('Goals and scope. Design lives in [[wiki/eng/projects/apollo/design.md|Design]].');

    const design = page('Design').body;
    expect(design).toContain('![diagram](distral-import:asset:Attachments%2Fdiagram.png)');
    expect(design).toContain('[[wiki/eng/projects/apollo/tasks.md|Tasks]]');
    expect(design).toContain('Spec: *(Image not imported: spec.pdf)* and the spec *(Attachment not imported: spec.pdf)*.');
    expect(design).toContain('Back to [[wiki/eng/projects/apollo.md|goals]].');
    expect(design).toContain('const x = "[[Not a link]]"; // ![](nope.png)');
    expect(design).toContain('Inline `[[also not]]` stays.');

    expect(page('Operations').body).toBe('On-call lives in [[wiki/eng/areas/operations/runbook.md|Runbook]].');
    expect(page('Runbook').body).toContain('![Pager](distral-import:asset:Attachments%2Fpager%20shot.png)');
    expect(page('2026-12-01').body).toContain('[[wiki/eng/projects/apollo/design.md|Design]]');
    expect(page('Meeting Notes').body).toBe(
      'Agenda: Missing Page and [external](https://example.com/x) and [[wiki/eng/home-2.md|Home]].',
    );
  });

  it('keeps frontmatter as tags, dates, author and properties', async () => {
    const plan = await planVault();
    const home = plan.pages.find((p) => p.title === 'Home')!;
    expect(home.tags).toEqual(['imported', 'start', 'hub']);
    expect(home.createdAt).toBe('2025-03-04T00:00:00.000Z');
    expect(home.updatedAt).toBe('2026-11-30T10:00:00.000Z');
    expect(home.author).toBe('Ada');
    expect(home.properties).toEqual({ aliases: ['Index', 'Start here'] });
    expect(home.sources[0]).toMatchObject({ type: 'other', ref: 'Markdown: Home.md' });

    const daily = plan.pages.find((p) => p.title === '2026-12-01')!;
    expect(daily.createdAt).toBe('2026-12-01T00:00:00.000Z');
    expect(daily.properties).toEqual({ mood: 'good', people: ['Ada', 'Lin'] });
  });

  it('plans each image once and reports everything that did not come along', async () => {
    const plan = await planVault();
    expect(plan.assets.map((a) => a.sourcePath)).toEqual(['Attachments/diagram.png', 'Attachments/pager shot.png']);
    expect(plan.report).toMatchObject({ source: 'markdown', pages: 8, images: 2, linksUnresolved: 1, filesSkipped: 1 });
    const messages = plan.report.issues.map((i) => `${i.kind} ${i.sourcePath ?? ''}: ${i.message}`);
    expect(messages).toContain('skipped Attachments/unused.png: No page uses this file, so it was not imported.');
    expect(messages).toContain(
      `warning Meeting Notes.md: A link to "Missing Page" points at a page that wasn't in the export; it was kept as plain text.`,
    );
    expect(messages).toContain(
      'warning Projects/Apollo/Design.md: "spec.pdf" was not imported because Distral stores images only. A note marks its place.',
    );
    expect(messages).toContain(
      `warning Projects/Apollo/Design.md: An embedded note ("Tasks") became a link, because Distral doesn't show one page inside another.`,
    );
    expect(messages).toContain(`warning Daily/2026-12-01.md: The property "meta" holds nested data, so it wasn't imported.`);
    expect(plan.report.linksRewritten).toBe(8);
  });

  it('puts uploaded image URLs into the body', async () => {
    const plan = await planVault();
    const design = plan.pages.find((p) => p.title === 'Design')!;
    expect(design.assetKeys).toEqual(['Attachments/diagram.png']);
    const body = renderPageBody(design, new Map([['Attachments/diagram.png', '/api/assets/eng/diagram-1a2b3c4d.png']]));
    expect(body).toContain('![diagram](/api/assets/eng/diagram-1a2b3c4d.png)');
    expect(renderPageBody(design, new Map())).toContain('*(Image not imported: diagram.png)*');
  });

  it('keeps titles in any script readable in paths, and puts the import in a folder when asked', async () => {
    const tree = new SourceTree([
      { path: 'Notes/Überblick.md', data: Buffer.from('# Überblick\n\nText') },
      { path: 'Notes/会議メモ.md', data: Buffer.from('本文 [[Überblick]]') },
      { path: 'Inbox.md', data: Buffer.from('Inbox') },
    ]);
    const plan = planImport(await readExport(tree, 'markdown'), { workspace: 'team', folder: 'From Obsidian' });
    expect(plan.pages.map((p) => p.path)).toEqual([
      'wiki/team/from-obsidian/inbox.md',
      'wiki/team/from-obsidian/notes/uberblick.md',
      'wiki/team/from-obsidian/notes/会議メモ.md',
    ]);
    expect(plan.pages[2]!.body).toBe('本文 [[wiki/team/from-obsidian/notes/uberblick.md|Überblick]]');
  });

  it('re-imports a Distral ZIP export with its page types and dates', async () => {
    const tree = new SourceTree([
      {
        path: 'distral-export/wiki/eng/runbooks/db-failover.md',
        data: Buffer.from(
          [
            '---',
            'id: dst_db_failover',
            'title: DB failover',
            'workspace: eng',
            'page_type: runbook',
            'status: active',
            'tags: [db]',
            'created_at: 2026-01-02T03:04:05.000Z',
            'updated_at: 2026-02-03T04:05:06.000Z',
            '---',
            'Steps. ![chart](../../../assets/eng/chart-0a1b2c3d.png)',
          ].join('\n'),
        ),
      },
      { path: 'distral-export/assets/eng/chart-0a1b2c3d.png', data: PNG },
      { path: 'distral-export/INDEX.md', data: Buffer.from('# Index\n\n- [[wiki/eng/runbooks/db-failover.md]]') },
    ]);
    const plan = planImport(await readExport(tree), { workspace: 'eng' });
    expect(plan.pages[0]).toMatchObject({
      path: 'wiki/eng/runbooks/db-failover.md',
      title: 'DB failover',
      pageType: 'runbook',
      tags: ['imported', 'db'],
      createdAt: '2026-01-02T03:04:05.000Z',
      updatedAt: '2026-02-03T04:05:06.000Z',
      assetKeys: ['assets/eng/chart-0a1b2c3d.png'],
    });
    expect(plan.pages).toHaveLength(1);
    expect(plan.pages[0]!.properties).toEqual({});
  });
});
