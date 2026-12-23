import { describe, expect, it } from 'vitest';
import { convertHtmlToMarkdown, htmlToCanonicalMarkdown } from '../src/html-to-markdown.js';

describe('HTML import keeps content', () => {
  it('keeps links and code inside bold and italic text', () => {
    expect(
      htmlToCanonicalMarkdown(
        '<p><strong>See <a href="https://x.test/a">the runbook</a> </strong>and <em><code>foo_bar</code></em>.</p>',
      ),
    ).toBe('**See [the runbook](https://x.test/a)** and *`foo_bar`*.');
    expect(htmlToCanonicalMarkdown('<p><b><strong>Once</strong></b></p>')).toBe('**Once**');
  });

  it('keeps web images and leaves a counted note for the ones it cannot bring along', () => {
    const { markdown, losses } = convertHtmlToMarkdown(`
      <p><img src="https://x.test/a b.png" alt="Remote"></p>
      <p>Flow: <img src="Export%20files/arch.png" alt="Architecture"></p>
      <figure><a href="d.png"><img src="d.png"></a><figcaption>Topology</figcaption></figure>
      <p><img src="data:image/png;base64,AAAA"></p>
      <iframe src="https://video.test/1" title="Demo"></iframe><video src="clip.mp4"></video>`);
    expect(markdown).toBe(
      [
        '![Remote](https://x.test/a%20b.png)',
        'Flow: *Image not imported: Architecture (arch.png)*',
        '*Image not imported: d.png*',
        'Topology',
        '*Image not imported: untitled*',
        '[Demo](https://video.test/1)',
        '*Embed not imported: clip.mp4*',
      ].join('\n\n'),
    );
    expect(losses).toEqual({ images: 3, embeds: 1 });
  });

  it('keeps Notion callouts and page headers', () => {
    expect(
      htmlToCanonicalMarkdown(
        '<article><header><h1>Runbook</h1><p>Owner: SRE</p></header><aside>💡<p>Never delete prod</p></aside></article>',
      ),
    ).toBe('# Runbook\n\nOwner: SRE\n\n> 💡\n>\n> Never delete prod');
  });

  it('keeps paragraphs, code and nested lists apart inside a list item', () => {
    expect(
      htmlToCanonicalMarkdown(
        '<ol><li><p>one</p><p>two</p><pre>a\n  b</pre></li><li>three<ul><li>four</li></ul></li></ol>',
      ),
    ).toBe('1. one\n\n   two\n\n   ```\n   a\n     b\n   ```\n2. three\n   - four');
    expect(htmlToCanonicalMarkdown('<table><tr><td><p>a</p><p>b</p></td></tr></table>')).toContain('| a b |');
  });

  it('reads Confluence storage format: code macros, images and links', () => {
    expect(
      htmlToCanonicalMarkdown(`
        <ac:structured-macro ac:name="code"><ac:parameter ac:name="language">sql</ac:parameter><ac:plain-text-body><![CDATA[SELECT a <b> c;]]></ac:plain-text-body></ac:structured-macro>
        <p>Read <ac:link><ri:page ri:content-title="Runbook" /></ac:link> <ac:image><ri:attachment ri:filename="net.png" /></ac:image></p>
        <ac:structured-macro ac:name="info"><ac:rich-text-body><p>Careful</p></ac:rich-text-body></ac:structured-macro>`),
    ).toBe('```sql\nSELECT a <b> c;\n```\n\nRead Runbook *Image not imported: net.png*\n\nCareful');
  });

  it('never writes a link that ends early or runs script', () => {
    expect(
      htmlToCanonicalMarkdown('<p><a href="https://x.test/a (b).pdf">f</a> <a href="javascript:alert(1)">j</a></p>'),
    ).toBe('[f](https://x.test/a%20%28b%29.pdf) j');
  });
});
