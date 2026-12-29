import { describe, expect, it } from 'vitest';
import { buildZipArchive, importers } from '@distral/core';

const { planImport, readExport, sourceTreeFromZip, detectImportSource, parseCsv, notionIdOf, notionTitleOf } = importers;

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 1)]);

const ID = {
  wiki: '1a2b3c4d5e6f708192a3b4c5d6e7f809',
  onboarding: '2b3c4d5e6f708192a3b4c5d6e7f8091a',
  runbook: '3c4d5e6f708192a3b4c5d6e7f8091a2b',
  laptop: '4d5e6f708192a3b4c5d6e7f8091a2b3c',
  projects: '5e6f708192a3b4c5d6e7f8091a2b3c4d',
  apollo: '6f708192a3b4c5d6e7f8091a2b3c4d5e',
  hermes: '708192a3b4c5d6e7f8091a2b3c4d5e6f',
};
const enc = (s: string) => s.replace(/ /g, '%20');

/** Shaped like Notion's "Export all workspace content" as Markdown & CSV, split into a part ZIP. */
async function notionMarkdownExport(): Promise<Buffer> {
  const root = `Engineering Wiki ${ID.wiki}`;
  const f = (name: string, text: string | Buffer) => ({ name, data: typeof text === 'string' ? Buffer.from(text) : text });
  const csv = [
    'Name,Status,Owner,Tags,Created time,Last edited time,Related',
    `Apollo,In progress,Ada Lovelace,"backend, q3","January 5, 2024 3:10 PM","March 2, 2024 9:00 AM",Runbook (../${enc(`Runbook ${ID.runbook}`)}.md)`,
    'Hermes,Done,Lin,frontend,"February 1, 2024 8:00 AM",,',
  ].join('\n');
  const part = await buildZipArchive([
    f(
      `${root}.md`,
      [
        '# Engineering Wiki',
        '',
        'Welcome to the wiki.',
        '',
        '<aside>',
        '💡 Read the onboarding guide first.',
        '</aside>',
        '',
        'The decision log is below.',
        '',
        `[Onboarding](${enc(root)}/${enc(`Onboarding ${ID.onboarding}`)}.md)`,
        '',
        `[Projects](${enc(root)}/${enc(`Projects ${ID.projects}`)}.csv)`,
        '',
        `See [Runbook](https://www.notion.so/Runbook-${ID.runbook}?pvs=21), [Gone](https://www.notion.so/Gone-ffffffffffffffffffffffffffffffff) and [external](https://example.com).`,
      ].join('\n'),
    ),
    f(
      `${root}/Onboarding ${ID.onboarding}.md`,
      [
        '# Onboarding',
        '',
        'Day one.',
        '',
        `![Screenshot 2024-01-05 at 10.00.00.png](${enc(`Onboarding ${ID.onboarding}`)}/Screenshot_2024-01-05_at_10.00.00.png)`,
        '',
        `Read the [handbook](${enc(`Onboarding ${ID.onboarding}`)}/handbook.pdf) and [Laptop setup](${enc(`Onboarding ${ID.onboarding}`)}/${enc(`Laptop setup ${ID.laptop}`)}.md).`,
      ].join('\n'),
    ),
    f(`${root}/Onboarding ${ID.onboarding}/Screenshot_2024-01-05_at_10.00.00.png`, PNG),
    f(`${root}/Onboarding ${ID.onboarding}/handbook.pdf`, '%PDF-1.7 handbook'),
    f(`${root}/Onboarding ${ID.onboarding}/Laptop setup ${ID.laptop}.md`, '# Laptop setup\n\nInstall the tools.'),
    f(`${root}/Runbook ${ID.runbook}.md`, '# Runbook\n\nWhen the pager goes off.'),
    f(`${root}/Projects ${ID.projects}.csv`, csv.split('\n').slice(0, 2).join('\n')),
    f(`${root}/Projects ${ID.projects}_all.csv`, csv),
    f(
      `${root}/Projects ${ID.projects}/Apollo ${ID.apollo}.md`,
      ['# Apollo', '', 'Status: In progress', 'Owner: Ada Lovelace', 'Tags: backend, q3', 'Created time: January 5, 2024 3:10 PM', '', 'Apollo is the launch system.'].join('\n'),
    ),
    f(`${root}/Projects ${ID.projects}/Hermes ${ID.hermes}.md`, '# Hermes\n\nStatus: Done\n\nMessaging.'),
  ]);
  return buildZipArchive([{ name: 'Export-0b1c2d3e-Part-1.zip', data: part }]);
}

describe('Notion import (Markdown & CSV)', () => {
  it('recognises the export and reads ids and titles from names', async () => {
    const { tree } = sourceTreeFromZip(await notionMarkdownExport());
    expect(detectImportSource(tree)?.id).toBe('notion');
    expect(notionIdOf(`Apollo ${ID.apollo}.md`)).toBe(ID.apollo);
    expect(notionTitleOf(`Projects ${ID.projects}_all.csv`)).toBe('Projects');
    expect(notionTitleOf('Plain name.md')).toBe('Plain name');
  });

  it('keeps the page tree, with databases as pages over their rows', async () => {
    const { tree } = sourceTreeFromZip(await notionMarkdownExport());
    const plan = planImport(await readExport(tree), { workspace: 'eng' });
    expect(plan.pages.map((p) => [p.path, p.title])).toEqual([
      ['wiki/eng/engineering-wiki.md', 'Engineering Wiki'],
      ['wiki/eng/engineering-wiki/onboarding.md', 'Onboarding'],
      ['wiki/eng/engineering-wiki/onboarding/laptop-setup.md', 'Laptop setup'],
      ['wiki/eng/engineering-wiki/projects.md', 'Projects'],
      ['wiki/eng/engineering-wiki/projects/apollo.md', 'Apollo'],
      ['wiki/eng/engineering-wiki/projects/hermes.md', 'Hermes'],
      ['wiki/eng/engineering-wiki/runbook.md', 'Runbook'],
    ]);
  });

  it('rewrites relative links, notion.so links and database links; keeps callouts', async () => {
    const { tree } = sourceTreeFromZip(await notionMarkdownExport());
    const plan = planImport(await readExport(tree), { workspace: 'eng' });
    const page = (title: string) => plan.pages.find((p) => p.title === title)!;
    const home = page('Engineering Wiki').body;
    expect(home).toContain('> [!tip]\n> Read the onboarding guide first.\n\nThe decision log is below.\n');
    expect(page('Engineering Wiki').pageType).toBe('note'); // not a decision
    expect(home).toContain('[[wiki/eng/engineering-wiki/onboarding.md|Onboarding]]');
    expect(home).toContain('[[wiki/eng/engineering-wiki/projects.md|Projects]]');
    expect(home).toContain('See [[wiki/eng/engineering-wiki/runbook.md|Runbook]], [Gone](https://www.notion.so/Gone-ffffffffffffffffffffffffffffffff) and [external](https://example.com).');

    const onboarding = page('Onboarding');
    expect(onboarding.body).toContain('![Screenshot 2024-01-05 at 10.00.00.png](distral-import:asset:');
    expect(onboarding.body).toContain('handbook *(Attachment not imported: handbook.pdf)*');
    expect(onboarding.body).toContain('[[wiki/eng/engineering-wiki/onboarding/laptop-setup.md|Laptop setup]]');
    expect(onboarding.assetKeys).toHaveLength(1);
  });

  it('keeps what comes after a callout out of it, with or without a blank line', async () => {
    const zip = await buildZipArchive([
      {
        name: `Notes ${ID.runbook}.md`,
        data: Buffer.from('# Notes\n\n<aside>\n⚠️ **Careful**\n\nTwo lines.\n\n</aside>\nRight after.\n\n<aside>\n🎉 We shipped\n</aside>\n\n<aside>\n💡 Second\n</aside>\n\nLast.\n'),
      },
    ]);
    const { tree } = sourceTreeFromZip(zip);
    const [notes] = planImport(await readExport(tree), { workspace: 'eng' }).pages;
    expect(notes!.body).toBe(
      ['> [!warning]\n> **Careful**\n>\n> Two lines.', 'Right after.', '> [!note]\n> 🎉 We shipped', '> [!tip]\n> Second', 'Last.'].join('\n\n'),
    );
  });

  it('turns database rows into properties, tags and dates, and the database into a table', async () => {
    const { tree } = sourceTreeFromZip(await notionMarkdownExport());
    const plan = planImport(await readExport(tree), { workspace: 'eng' });
    const apollo = plan.pages.find((p) => p.title === 'Apollo')!;
    expect(apollo.body).toBe('Apollo is the launch system.');
    expect(apollo.properties).toEqual({ Status: 'In progress', Owner: 'Ada Lovelace', Related: 'Runbook' });
    expect(apollo.tags).toEqual(['imported', 'backend', 'q3']);
    expect(apollo.createdAt).toBe(new Date('January 5, 2024 3:10 PM').toISOString());
    expect(apollo.updatedAt).toBe(new Date('March 2, 2024 9:00 AM').toISOString());

    const projects = plan.pages.find((p) => p.title === 'Projects')!;
    expect(projects.pageType).toBe('index');
    expect(projects.body.split('\n')).toEqual([
      '| Name | Status | Owner | Tags | Created time | Last edited time | Related |',
      '| --- | --- | --- | --- | --- | --- | --- |',
      '| [[wiki/eng/engineering-wiki/projects/apollo.md]] | In progress | Ada Lovelace | backend, q3 | January 5, 2024 3:10 PM | March 2, 2024 9:00 AM | Runbook |',
      '| [[wiki/eng/engineering-wiki/projects/hermes.md]] | Done | Lin | frontend | February 1, 2024 8:00 AM |  |  |',
    ]);
  });

  it('reports the link to a page outside the export only once it can be resolved, and nothing silently', async () => {
    const { tree } = sourceTreeFromZip(await notionMarkdownExport());
    const plan = planImport(await readExport(tree), { workspace: 'eng' });
    expect(plan.report).toMatchObject({ source: 'notion', pages: 7, images: 1, filesSkipped: 0 });
    expect(plan.report.issues.map((i) => i.message)).toContain(
      '"handbook.pdf" was not imported because Distral stores images only. A note marks its place.',
    );
  });
});

describe('Notion import (HTML)', () => {
  it('reads titles, properties and bodies, and keeps images and links', async () => {
    const team = `Team Space ${ID.wiki}`;
    const child = `Meeting notes ${ID.onboarding}`;
    const zip = await buildZipArchive([
      {
        name: `${team}.html`,
        data: Buffer.from(
          `<html><head><title>Team Space</title><style>body{}</style></head><body><article class="page sans">` +
            `<header><h1 class="page-title">Team Space</h1><table class="properties"><tbody>` +
            `<tr class="property-row"><th>Owner</th><td>Ada</td></tr><tr><th>Created</th><td>January 5, 2024 3:10 PM</td></tr></tbody></table></header>` +
            `<div class="page-body"><p>Hello <strong>team</strong>.</p><figure class="image"><a href="${enc(team)}/diagram.png"><img src="${enc(team)}/diagram.png"/></a></figure>` +
            `<figure class="link-to-page"><a href="${enc(team)}/${enc(child)}.html">Meeting notes</a></figure></div></article></body></html>`,
        ),
      },
      { name: `${team}/diagram.png`, data: PNG },
      {
        name: `${team}/${child}.html`,
        data: Buffer.from(`<html><body><article><header><h1 class="page-title">Meeting notes</h1></header><div class="page-body"><ul><li>Ship it</li></ul></div></article></body></html>`),
      },
    ]);
    const { tree } = sourceTreeFromZip(zip);
    const plan = planImport(await readExport(tree, 'auto'), { workspace: 'ops' });
    expect(plan.pages.map((p) => p.path)).toEqual(['wiki/ops/team-space.md', 'wiki/ops/team-space/meeting-notes.md']);
    const home = plan.pages[0]!;
    expect(home.title).toBe('Team Space');
    expect(home.body).toContain('Hello **team**.');
    expect(home.body).toContain('distral-import:asset:');
    expect(home.body).toContain('[[wiki/ops/team-space/meeting-notes.md|Meeting notes]]');
    expect(home.properties).toEqual({ Owner: 'Ada' });
    expect(home.createdAt).toBe(new Date('January 5, 2024 3:10 PM').toISOString());
    expect(plan.pages[1]!.body).toBe('- Ship it');
  });
});

describe('parseCsv', () => {
  it('handles quotes, escaped quotes, line breaks in fields and a byte-order mark', () => {
    expect(parseCsv('\uFEFFa,b,c\r\n"x, y","say ""hi""","line\nbreak"\n1,,3\n')).toEqual([
      ['a', 'b', 'c'],
      ['x, y', 'say "hi"', 'line\nbreak'],
      ['1', '', '3'],
    ]);
  });
});

describe('Notion import without ids in file names', () => {
  it('still builds the tree and the database from the layout', async () => {
    const zip = await buildZipArchive([
      { name: 'Wiki.md', data: Buffer.from('# Wiki\n\n[Tasks](Wiki/Tasks.csv)') },
      { name: 'Wiki/Tasks.csv', data: Buffer.from('Name,Status\nFix bug,Open\n') },
      { name: 'Wiki/Tasks_all.csv', data: Buffer.from('Name,Status\nFix bug,Open\n') },
      { name: 'Wiki/Tasks/Fix bug.md', data: Buffer.from('# Fix bug\n\nStatus: Open\n\nDetails.') },
    ]);
    const { tree } = sourceTreeFromZip(zip);
    expect(detectImportSource(tree)?.id).toBe('notion');
    const plan = planImport(await readExport(tree), { workspace: 'eng' });
    expect(plan.pages.map((p) => p.path)).toEqual(['wiki/eng/wiki.md', 'wiki/eng/wiki/tasks.md', 'wiki/eng/wiki/tasks/fix-bug.md']);
    expect(plan.pages[0]!.body).toBe('[[wiki/eng/wiki/tasks.md|Tasks]]');
    expect(plan.pages[2]!.properties).toEqual({ Status: 'Open' });
  });
});
