import { describe, expect, it } from 'vitest';
import { buildZipArchive, importers } from '@distral/core';

const { planImport, readExport, sourceTreeFromZip, detectImportSource, convertDocx, unwrapGoogleRedirect, convertGoogleDocHtml } = importers;

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 1)]);
const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"';

const p = (inner: string, style?: string, num?: [number, number]) =>
  `<w:p><w:pPr>${style ? `<w:pStyle w:val="${style}"/>` : ''}${num ? `<w:numPr><w:ilvl w:val="${num[1]}"/><w:numId w:val="${num[0]}"/></w:numPr>` : ''}</w:pPr>${inner}</w:p>`;
const r = (text: string, props = '') => `<w:r>${props ? `<w:rPr>${props}</w:rPr>` : ''}<w:t xml:space="preserve">${text}</w:t></w:r>`;

/** A .docx shaped like Google Docs' "Download → Microsoft Word" (and Takeout) writes it. */
async function docx(): Promise<Buffer> {
  const document = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document ${W}><w:body>
${p(r('Launch plan'), 'Title')}
${p(r('Goals'), 'Heading1')}
${p(r('We ship ') + r('on time', '<w:b/>') + r(' and ') + r('carefully', '<w:i/>') + r('. Run ') + r('make release', '<w:rFonts w:ascii="Courier New" w:hAnsi="Courier New"/>') + r(' &amp; relax.'))}
${p(r('First step'), 'ListParagraph', [1, 0])}
${p(r('Nested detail'), 'ListParagraph', [1, 1])}
${p(r('Second step'), 'ListParagraph', [1, 0])}
${p(r('A bullet'), 'ListParagraph', [2, 0])}
${p(`<w:hyperlink r:id="rId10">${r('the tracker')}</w:hyperlink>${r(' has details.')}`)}
${p(`<w:r><w:drawing><wp:inline><wp:docPr id="1" name="Picture 1" descr="Timeline chart"/><a:graphic><a:graphicData><pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:blipFill><a:blip r:embed="rId20"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`)}
<w:tbl><w:tr><w:tc>${p(r('Owner'))}</w:tc><w:tc>${p(r('Date'))}</w:tc></w:tr><w:tr><w:tc>${p(r('Ada'))}</w:tc><w:tc>${p(r('May | June'))}</w:tc></w:tr><w:tr><w:tc>${p(r('C:\\temp'))}</w:tc><w:tc>${p(r('a|b', '<w:rFonts w:ascii="Courier New" w:hAnsi="Courier New"/>'))}</w:tc></w:tr></w:tbl>
${p(r('Old text'), undefined)}
<w:p><w:del><w:r><w:delText>removed</w:delText></w:r></w:del><w:ins><w:r><w:t>Added later</w:t></w:r></w:ins></w:p>
<w:sectPr/></w:body></w:document>`;
  const styles = `<w:styles ${W}>
<w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/></w:style>
<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/></w:style>
<w:style w:type="paragraph" w:styleId="ListParagraph"><w:name w:val="List Paragraph"/></w:style></w:styles>`;
  const numbering = `<w:numbering ${W}>
<w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:numFmt w:val="decimal"/></w:lvl><w:lvl w:ilvl="1"><w:numFmt w:val="lowerLetter"/></w:lvl></w:abstractNum>
<w:abstractNum w:abstractNumId="1"><w:lvl w:ilvl="0"><w:numFmt w:val="bullet"/></w:lvl></w:abstractNum>
<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num><w:num w:numId="2"><w:abstractNumId w:val="1"/></w:num></w:numbering>`;
  const rels = `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId10" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://www.google.com/url?q=https://tracker.example.com/launch&amp;sa=D&amp;source=editors" TargetMode="External"/>
<Relationship Id="rId20" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image1.png"/></Relationships>`;
  const core = `<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
<dc:title>Launch plan</dc:title><dc:creator>Ada Lovelace</dc:creator><cp:lastModifiedBy>Lin Wu</cp:lastModifiedBy>
<dcterms:created xsi:type="dcterms:W3CDTF">2024-01-05T10:00:00Z</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">2024-03-02T09:30:00Z</dcterms:modified></cp:coreProperties>`;
  return buildZipArchive([
    { name: '[Content_Types].xml', data: Buffer.from('<Types/>') },
    { name: 'word/document.xml', data: Buffer.from(document) },
    { name: 'word/styles.xml', data: Buffer.from(styles) },
    { name: 'word/numbering.xml', data: Buffer.from(numbering) },
    { name: 'word/_rels/document.xml.rels', data: Buffer.from(rels) },
    { name: 'word/media/image1.png', data: PNG },
    { name: 'docProps/core.xml', data: Buffer.from(core) },
  ]);
}

describe('Word documents', () => {
  it('converts headings, lists, marks, code, links, images, tables and tracked changes', async () => {
    const doc = convertDocx(await docx(), 'Plans/Launch plan.media');
    expect(doc.markdown.split('\n\n')).toEqual([
      '# Launch plan',
      '# Goals',
      'We ship **on time** and *carefully*. Run `make release` & relax.',
      '1. First step\n   1. Nested detail\n2. Second step',
      '- A bullet',
      '[the tracker](https://tracker.example.com/launch) has details.',
      '![Timeline chart](<Plans/Launch plan.media/image1.png>)',
      '| Owner | Date |\n| --- | --- |\n| Ada | May \\| June |\n| C:\\\\temp | `a\\|b` |',
      'Old text',
      'Added later',
    ]);
    expect(doc).toMatchObject({
      title: 'Launch plan',
      author: 'Ada Lovelace',
      lastModifiedBy: 'Lin Wu',
      createdAt: '2024-01-05T10:00:00.000Z',
      updatedAt: '2024-03-02T09:30:00.000Z',
    });
    expect(doc.images.map((i) => i.path)).toEqual(['Plans/Launch plan.media/image1.png']);
    expect(doc.losses).toEqual(['It has tracked changes; the document was imported as if all changes were accepted.']);
  });

  it('imports a Google Takeout of Drive with folders as the page tree', async () => {
    const zip = await buildZipArchive([
      { name: 'Takeout/Drive/Plans/Launch plan.docx', data: await docx() },
      { name: 'Takeout/Drive/Plans/Budget.xlsx', data: Buffer.from('PK') },
      { name: 'Takeout/Drive/Shortcut.gdoc', data: Buffer.from('{"url":"x"}') },
      { name: 'Takeout/Drive/Notes.docx', data: await docx() },
      { name: 'Takeout/archive_browser.html', data: Buffer.from('<html></html>') },
    ]);
    const { tree } = sourceTreeFromZip(zip);
    expect(detectImportSource(tree)?.id).toBe('google-docs-word');
    const plan = planImport(await readExport(tree), { workspace: 'ops' });
    expect(plan.pages.map((p) => [p.path, p.title, p.sourcePath])).toEqual([
      ['wiki/ops/drive/launch-plan.md', 'Launch plan', 'Drive/Notes.docx'],
      ['wiki/ops/drive/plans/launch-plan.md', 'Launch plan', 'Drive/Plans/Launch plan.docx'],
    ]);
    const launch = plan.pages[1]!;
    expect(launch.author).toBe('Lin Wu');
    expect(launch.properties).toEqual({ source_created_by: 'Ada Lovelace' });
    expect(launch.createdAt).toBe('2024-01-05T10:00:00.000Z');
    expect(launch.assetKeys).toEqual(['Drive/Plans/Launch plan.media/image1.png']);
    expect(launch.body).toContain('![Timeline chart](distral-import:asset:');
    const messages = plan.report.issues.map((i) => `${i.sourcePath}: ${i.message}`);
    expect(messages).toContain('Drive/Shortcut.gdoc: This is a shortcut to a Google Doc, not its contents. Export Drive with Google Takeout to get the documents as .docx.');
    expect(messages).toContain('Drive/Plans/Budget.xlsx: No page uses this file, so it was not imported.');
  });
});

describe('Google Docs HTML download', () => {
  it('restores bold, italics and code from Google’s classes and unwraps redirect links', async () => {
    const html = `<html><head><meta content="text/html; charset=UTF-8" http-equiv="content-type"><style type="text/css">@import url(https://themes.googleusercontent.com/fonts/css?kit=x);.c1{font-weight:700}.c2{font-style:italic}.c3{font-family:"Courier New";font-weight:400}.c4{color:#000}.title{font-size:26pt}</style><title>Onboarding notes</title></head>
<body class="c5 doc-content"><p class="c0 title"><span class="c4">Onboarding notes</span></p><h1 class="c6"><span>Week one</span></h1>
<p class="c0"><span class="c4">Meet </span><span class="c1">everyone</span><span class="c4"> and read </span><span class="c2"><a class="c7" href="https://www.google.com/url?q=https://wiki.example.com/start&amp;sa=D&amp;ust=1">the guide</a></span><span class="c4">. Run </span><span class="c3">npm test</span><span class="c4">.</span></p>
<p class="c0"><span style="overflow: hidden; display: inline-block;"><img alt="Seating" src="images/image1.png" style="width: 300px;"></span></p></body></html>`;
    const { markdown, title } = convertGoogleDocHtml(html);
    expect(title).toBe('Onboarding notes');
    expect(markdown).toBe(
      '# Week one\n\nMeet **everyone** and read *[the guide](https://wiki.example.com/start)*. Run `npm test`.\n\n![Seating](images/image1.png)',
    );

    const zip = await buildZipArchive([
      { name: 'OnboardingNotes/OnboardingNotes.html', data: Buffer.from(html) },
      { name: 'OnboardingNotes/images/image1.png', data: PNG },
    ]);
    const { tree } = sourceTreeFromZip(zip);
    expect(detectImportSource(tree)?.id).toBe('google-docs-word');
    const plan = planImport(await readExport(tree), { workspace: 'ops' });
    expect(plan.pages.map((p) => [p.path, p.title])).toEqual([['wiki/ops/onboarding-notes.md', 'Onboarding notes']]);
    expect(plan.pages[0]!.assetKeys).toEqual(['images/image1.png']);
    expect(plan.report.issues).toEqual([]);
  });

  it('unwraps only Google redirects to web and mail links', () => {
    expect(unwrapGoogleRedirect('https://www.google.com/url?q=https://a.example/x?y%3D1&sa=D')).toBe('https://a.example/x?y=1');
    expect(unwrapGoogleRedirect('https://www.google.com/url?q=javascript:alert(1)')).toBe('https://www.google.com/url?q=javascript:alert(1)');
    expect(unwrapGoogleRedirect('https://example.com')).toBe('https://example.com');
  });
});
