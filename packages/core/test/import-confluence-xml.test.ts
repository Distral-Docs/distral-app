import { describe, expect, it } from 'vitest';
import { detectImportSource, planImport, readExport, renderPageBody, SourceTree, type ImportPlan } from '../src/importers/index.js';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

const ref = (name: string, id: string | number, cls = '') => `<property name="${name}"${cls && ` class="${cls}"`}><id name="id">${id}</id></property>`;
const obj = (cls: string, id: string | number, ...inner: string[]) => `<object class="${cls}" package="com.atlassian.confluence"><id name="id">${id}</id>${inner.join('')}</object>`;
const prop = (name: string, value: string | number) => `<property name="${name}">${value}</property>`;
let bodyId = 9000;
/** A page or comment with its body, as Confluence writes them: the body is an object of its own. */
function content(cls: string, id: number, body: string, ...inner: string[]): string {
  bodyId += 1;
  return (
    obj(cls, id, ...inner, `<collection name="bodyContents" class="java.util.Collection"><element class="BodyContent" package="x"><id name="id">${bodyId}</id></element></collection>`) +
    obj('BodyContent', bodyId, `<property name="body"><![CDATA[${body.replaceAll(']]>', ']] >')}]]></property>`, ref('content', id))
  );
}
const page = (id: number, title: string, body: string, ...extra: string[]) =>
  content('Page', id, body, prop('title', `<![CDATA[${title}]]>`), prop('contentStatus', 'current'), ref('space', 1), ...extra);

const entities = `<?xml version="1.0" encoding="UTF-8"?>
<hibernate-generic datetime="2024-02-01 10:00:00">
${obj('Space', 1, prop('key', 'ENG'), prop('name', 'Engineering'))}
${obj('ConfluenceUserImpl', 'u1', prop('name', 'Dana Park'))}
${obj('ConfluenceUserImpl', 'u2', prop('name', '557058:1b2c3d4e-0000-4444-8888-aaaabbbbcccc'))}
${page(100, 'Home', '<p>Start with <ac:link><ri:page ri:content-title="Deploy &amp; roll back" /><ac:plain-text-link-body><![CDATA[the runbook]]></ac:plain-text-link-body></ac:link>.</p>', ref('creator', 'u2'))}
${page(
  101,
  'Deploy & roll back',
  `<ul><li>Build<ul><li>Tag it</li></ul></li></ul>
<table><tbody><tr><th>Step</th><th>Page</th></tr><tr><td>a | b</td><td><ac:link><ri:page ri:content-title="Home" /></ac:link></td></tr></tbody></table>
<ac:structured-macro ac:name="code"><ac:parameter ac:name="language">sh</ac:parameter><ac:plain-text-body><![CDATA[echo "<b>hi</b>"]]></ac:plain-text-body></ac:structured-macro>
<ac:structured-macro ac:name="info"><ac:rich-text-body><p>See <ac:link><ri:page ri:content-title="Home" /><ac:plain-text-link-body><![CDATA[home]]></ac:plain-text-link-body></ac:link> and <ac:structured-macro ac:name="jira"><ac:parameter ac:name="key">ENG-99</ac:parameter></ac:structured-macro></p></ac:rich-text-body></ac:structured-macro>
<p><ac:image><ri:attachment ri:filename="flow.png" /></ac:image></p>
<p><ac:link><ri:attachment ri:filename="Spec v2.pdf" /><ac:plain-text-link-body><![CDATA[the spec]]></ac:plain-text-link-body></ac:link></p>`,
  ref('parent', 100),
  prop('position', 3),
  prop('version', 4),
  prop('creationDate', '2024-01-15 10:20:30.123'),
  prop('lastModificationDate', '2024-01-20 08:00:00.000'),
  ref('creator', 'u1'),
  ref('lastModifier', 'u1'),
)}
${content('Page', 102, '<p>SECRET OLD TEXT</p>', prop('title', 'Deploy &amp; roll back'), ref('space', 1), prop('contentStatus', 'current'), ref('originalVersion', 101))}
${content('Page', 103, '<p>SECRET DRAFT</p>', prop('title', 'Not ready'), ref('space', 1), prop('contentStatus', 'draft'))}
${content('Page', 104, '<p>SECRET DELETED</p>', prop('title', 'Gone'), ref('space', 1), prop('contentStatus', 'deleted'))}
${content('Comment', 300, '<p>Looks right.</p>', ref('containerContent', 101), ref('creator', 'u1'), prop('creationDate', '2024-01-16 09:00:00.000'))}
${obj('Label', 20, prop('name', 'runbook'))}
${obj('Labelling', 21, ref('label', 20), ref('content', 101))}
${obj('Attachment', 30, prop('title', 'Spec v2.pdf'), prop('version', 2), prop('contentStatus', 'current'), ref('containerContent', 101))}
${obj('Attachment', 31, prop('title', 'flow.png'), prop('version', 1), ref('containerContent', 101))}
${obj('Attachment', 32, prop('title', 'setup.exe'), prop('version', 1), ref('containerContent', 101))}
</hibernate-generic>`;

const files = (xml = entities) =>
  new SourceTree([
    { path: 'export/entities.xml', data: Buffer.from(xml) },
    { path: 'export/exportDescriptor.properties', data: Buffer.from('spaceKey=ENG\n') },
    { path: 'export/attachments/101/30/1', data: Buffer.from('%PDF-1.7 first') },
    { path: 'export/attachments/101/30/2', data: Buffer.from('%PDF-1.7 second') },
    { path: 'export/attachments/101/31/1', data: PNG },
    { path: 'export/attachments/101/32/1', data: Buffer.from('MZ\0\0') },
  ]);

async function plan(tree = files()): Promise<ImportPlan> {
  return planImport(await readExport(tree), { workspace: 'eng' });
}

describe('Confluence XML export', () => {
  it('is recognised by its files', () => {
    expect(detectImportSource(files())?.id).toBe('confluence-xml');
  });

  it('brings the current pages only, in their tree, with labels, dates and people', async () => {
    const { pages, report } = await plan();
    expect(pages.map((p) => p.path)).toEqual(['wiki/eng/home.md', 'wiki/eng/home/deploy-roll-back.md']);
    expect(JSON.stringify(pages)).not.toContain('SECRET');
    const deploy = pages[1]!;
    expect(deploy).toMatchObject({
      title: 'Deploy & roll back',
      author: 'Dana Park',
      createdAt: '2024-01-15T10:20:30.000Z',
      updatedAt: '2024-01-20T08:00:00.000Z',
      properties: { confluence_page_id: '101', confluence_version: 4, confluence_space: 'ENG' },
    });
    expect(deploy.tags).toEqual(['imported', 'runbook']);
    expect(pages[0]!.author).toBeUndefined();
    const said = report.issues.map((i) => i.message).join('\n');
    expect(said).toContain('1 unpublished draft was left out.');
    expect(said).toContain('1 deleted page was left out.');
  });

  it('keeps links, nested lists, tables, code, callouts and Jira keys', async () => {
    const { pages } = await plan();
    expect(pages[0]!.body).toBe('Start with [[wiki/eng/home/deploy-roll-back.md|the runbook]].');
    const { body } = pages[1]!;
    expect(body).toMatch(/- Build\n {2,4}- Tag it/);
    expect(body).toContain('| a \\| b | [[wiki/eng/home.md]] |');
    expect(body).toContain('```sh\necho "<b>hi</b>"\n```');
    expect(body).toContain('See [[wiki/eng/home.md|home]] and ENG-99');
    expect(body).toContain('- **Dana Park** on 2024-01-16: Looks right.');
  });

  it('brings the newest copy of each file, under its real name', async () => {
    const tree = files();
    const { assets, pages, report } = await plan(tree);
    expect(assets.map((a) => [a.key, a.filename, a.mimeType])).toEqual([
      ['attachments/101/30/2', 'Spec v2.pdf', 'application/pdf'],
      ['attachments/101/31/1', 'flow.png', 'image/png'],
    ]);
    const body = renderPageBody(pages[1]!, new Map(assets.map((a) => [a.key, `/api/${a.filename}`])));
    expect(body).toContain('![flow.png](/api/flow.png)');
    expect(body).toContain('[the spec](/api/Spec v2.pdf)');
    expect(body).toContain('*(Attachment not imported: setup.exe)*');
    expect(report.filesSkipped).toBe(0);
  });

  it('says so when entities.xml is missing, as it is when it was too large to read', async () => {
    const { pages, report } = await plan(new SourceTree([{ path: 'exportDescriptor.properties', data: Buffer.from('spaceKey=ENG') }]));
    expect(pages).toEqual([]);
    expect(report.issues[0]!.message).toContain('entities.xml is missing or too large');
  });
});
