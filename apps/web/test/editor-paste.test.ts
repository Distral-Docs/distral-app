import { describe, expect, it } from 'vitest';
import { parseHtml } from '../../../packages/core/src/html-to-markdown';
import {
  escapeInline,
  htmlHasStructure,
  parseTsv,
  pastedUrl,
  pasteTreeToBlocks,
  type PasteNode,
} from '../src/ui/paste-html';
import { serializeMarkdownBlocks, type DocBlock } from '../src/ui/markdown-blocks';
import { insertPastedBlocks, pasteIntoItems, pasteTableGrid } from '../src/ui/block-ops';

/** The browser builds the tree with DOMParser; tests use the server's HTML reader, which gives the same shape. */
const tree = (html: string) => parseHtml(html) as unknown as PasteNode;
const md = (html: string) => serializeMarkdownBlocks(pasteTreeToBlocks(tree(html)).blocks);

describe('paste from Google Docs', () => {
  const gdocs =
    '<meta charset="utf-8"><b style="font-weight:normal;" id="docs-internal-guid-1a2b"><h2 dir="ltr"><span style="font-size:16pt;font-weight:400">Launch plan</span></h2>' +
    '<p dir="ltr"><span style="font-weight:700">Owner:</span><span style="font-weight:400"> Priya, </span><span style="font-style:italic">draft</span><span> and </span><span style="text-decoration:line-through">old</span><span> </span><a href="https://example.com/brief"><span style="text-decoration:underline">brief</span></a></p>' +
    '<ul><li dir="ltr" aria-level="1"><p dir="ltr"><span>Ship the gateway</span></p></li><li dir="ltr" aria-level="2"><p dir="ltr"><span>Tag release</span></p></li></ul>' +
    '<p dir="ltr"><span style="font-family:\'Roboto Mono\',monospace">npm run build</span></p></b>';

  it('keeps headings, bold, italic, strikethrough, links, nested lists and code', () => {
    expect(md(gdocs)).toBe(
      '## Launch plan\n\n**Owner:** Priya, *draft* and ~~old~~ [brief](https://example.com/brief)\n\n- Ship the gateway\n  - Tag release\n\n`npm run build`\n',
    );
  });

  it('does not make everything bold because of the wrapper Google adds', () => {
    expect(md('<b style="font-weight:normal" id="docs-internal-guid-9"><span>plain words</span></b>')).toBe('plain words\n');
  });
});

describe('paste from Notion', () => {
  it('keeps to-dos with their ticks, and headings', () => {
    const html =
      '<h1>Sprint</h1><ul class="to-do-list"><li><div class="checkbox checkbox-on"></div> <span class="to-do-children-checked">Write spec</span></li>' +
      '<li><div class="checkbox checkbox-off"></div> <span class="to-do-children-unchecked">Review</span></li></ul>';
    expect(md(html)).toBe('# Sprint\n\n- [x] Write spec\n- [ ] Review\n');
  });

  it('turns a callout aside into a callout block', () => {
    expect(md('<aside><span>💡</span><p>Remember the cache</p></aside>')).toBe('> [!NOTE]\n> 💡\n>\n> Remember the cache\n');
  });
});

describe('paste from GitHub and web pages', () => {
  it('keeps task lists, code languages and alerts', () => {
    const html =
      '<ul class="contains-task-list"><li class="task-list-item"><input type="checkbox" checked disabled> done</li><li class="task-list-item"><input type="checkbox" disabled> todo</li></ul>' +
      '<div class="highlight highlight-source-ts"><pre>const a = 1;\nconst b = 2;</pre></div>' +
      '<div class="markdown-alert markdown-alert-warning"><p class="markdown-alert-title">Warning</p><p>Back up first.</p></div>';
    expect(md(html)).toBe('- [x] done\n- [ ] todo\n\n```ts\nconst a = 1;\nconst b = 2;\n```\n\n> [!WARNING]\n> Back up first.\n');
  });

  it('reads a language from language- classes and keeps Mermaid as a diagram', () => {
    const blocks = pasteTreeToBlocks(tree('<pre><code class="language-mermaid">flowchart LR\n  A --> B</code></pre>')).blocks;
    expect(blocks[0]).toMatchObject({ kind: 'mermaid', chart: 'flowchart LR\n  A --> B' });
  });

  it('drops page chrome and scripts, and keeps web pictures', () => {
    const html =
      '<script>alert(1)</script><style>p{}</style><article><h3>Title</h3><p>Body <img src="https://cdn.example.com/a.png" alt="chart"></p></article>';
    expect(md(html)).toBe('### Title\n\nBody ![chart](https://cdn.example.com/a.png)\n');
  });

  it('counts pictures that only live on the clipboard', () => {
    const r = pasteTreeToBlocks(tree('<p>a</p><img src="data:image/png;base64,AAAA"><img src="file:///C:/x.png">'));
    expect(r.skippedImages).toBe(2);
    expect(serializeMarkdownBlocks(r.blocks)).toBe('a\n');
  });

  it('makes a lone web picture its own image block', () => {
    const blocks = pasteTreeToBlocks(tree('<p>a</p><img src="https://x.test/p.png" alt="P">')).blocks;
    expect(blocks.map((b) => b.kind)).toEqual(['paragraph', 'image']);
  });

  it('never keeps a script link', () => {
    expect(md('<p><a href="javascript:alert(1)">click</a></p>')).toBe('click\n');
  });

  it('escapes text that would otherwise read as Markdown or HTML', () => {
    expect(md('<p>2 * 3 = 6, see [1] and &lt;b&gt;</p><p># not a heading</p><p>1. not a list</p>')).toBe(
      '2 \\* 3 = 6, see \\[1\\] and &lt;b>\n\n\\# not a heading\n\n1\\. not a list\n',
    );
    expect(escapeInline('snake_case and _emph_')).toBe('snake_case and \\_emph\\_');
  });
});

describe('paste from Word and Confluence', () => {
  it('reads Word list paragraphs as a list', () => {
    const html =
      '<p class=MsoListParagraphCxSpFirst style="mso-list:l0 level1 lfo1"><span style="mso-list:Ignore">1.</span>First</p>' +
      '<p class=MsoListParagraphCxSpLast style="mso-list:l0 level2 lfo1"><span style="mso-list:Ignore">a.</span>Nested</p>' +
      '<p class=MsoNormal>After<o:p></o:p></p>';
    expect(md(html)).toBe('1. First\n   1. Nested\n\nAfter\n');
  });

  it('reads Confluence info panels as callouts and keeps table alignment', () => {
    const html =
      '<div class="confluence-information-macro confluence-information-macro-warning"><div class="confluence-information-macro-body"><p>Freeze on Friday</p></div></div>' +
      '<table><tr><th>Team</th><th style="text-align:right">Size</th></tr><tr><td>Core</td><td style="text-align:right">5</td></tr></table>';
    expect(md(html)).toBe('> [!WARNING]\n> Freeze on Friday\n\n| Team | Size |\n| --- | ---: |\n| Core | 5 |\n');
  });

  it('keeps code copied from a code editor as a code block', () => {
    const html =
      '<div style="color:#000;font-family:Menlo, Monaco, monospace;white-space:pre;"><div><span>if (x) {</span></div><div><span>  run();</span></div><div><span>}</span></div></div>';
    expect(md(html)).toBe('```\nif (x) {\n  run();\n}\n```\n');
  });
});

describe('spreadsheets', () => {
  it('drops bold that only marks the header row', () => {
    expect(md('<table><tr><td><b>Step</b></td><td><b>Min</b></td></tr><tr><td><b>Build</b></td><td>2</td></tr></table>')).toBe(
      '| Step | Min |\n| --- | --- |\n| **Build** | 2 |\n',
    );
  });

  it('reads tab-separated rows', () => {
    expect(parseTsv('Name\tCount\nA\t1\n')).toEqual([
      ['Name', 'Count'],
      ['A', '1'],
    ]);
    expect(parseTsv('no tabs here')).toBeNull();
  });

  it('reads an Excel table with pipes kept as text', () => {
    expect(md('<table><tr><td>a|b</td><td>2</td></tr><tr><td>c</td><td>3</td></tr></table>')).toBe(
      '| a\\|b | 2 |\n| --- | --- |\n| c | 3 |\n',
    );
  });
});

describe('when HTML is worth keeping', () => {
  it('ignores bare text that some sites put on the clipboard', () => {
    expect(htmlHasStructure(tree('<meta charset="utf-8"><span>hello</span>'))).toBe(false);
    expect(htmlHasStructure(tree('<b id="docs-internal-guid-1"><span>hello</span></b>'))).toBe(false);
    expect(htmlHasStructure(tree('<span style="font-weight:700">hello</span>'))).toBe(true);
    expect(htmlHasStructure(tree('<ul><li>x</li></ul>'))).toBe(true);
  });

  it('finds a single pasted web address', () => {
    expect(pastedUrl(' https://example.com/a?b=1 ')).toBe('https://example.com/a?b=1');
    expect(pastedUrl('see https://example.com')).toBeNull();
    expect(pastedUrl('javascript:alert(1)')).toBeNull();
  });
});

describe('putting pasted blocks into the page', () => {
  const para = (id: string, text: string): DocBlock => ({ id, kind: 'paragraph', text });
  const pasted = pasteTreeToBlocks(tree('<p>one</p><ul><li>a</li><li>b</li></ul><p>two</p>')).blocks;

  it('joins the text around the caret with the first and last pasted paragraphs', () => {
    const r = insertPastedBlocks([para('p', 'Start  end')], 'p', 6, 6, pasted)!;
    expect(serializeMarkdownBlocks(r.blocks)).toBe('Start one\n\n- a\n- b\n\ntwo end\n');
    expect(r.blocks[0]!.id).toBe('p');
    expect(r.focus).toEqual({ blockId: r.blocks[2]!.id, offset: 3 });
  });

  it('replaces an empty paragraph', () => {
    const r = insertPastedBlocks([para('p', '')], 'p', 0, 0, pasted)!;
    expect(serializeMarkdownBlocks(r.blocks)).toBe('one\n\n- a\n- b\n\ntwo\n');
  });

  it('keeps text after the caret in its own paragraph when the paste ends with a list', () => {
    const list = pasteTreeToBlocks(tree('<ul><li>a</li></ul>')).blocks;
    const r = insertPastedBlocks([para('p', 'x|y')], 'p', 1, 2, list)!;
    expect(serializeMarkdownBlocks(r.blocks)).toBe('x\n\n- a\n\ny\n');
    expect(r.focus).toMatchObject({ itemIndex: 0 });
  });

  it('pastes lines into a list as items, keeping relative depth', () => {
    const blocks: DocBlock[] = [{ id: 'l', kind: 'list', ordered: false, items: [{ text: 'ab', indent: 0 }] }];
    const r = pasteIntoItems(blocks, 'l', 0, 1, 1, [{ text: 'X' }, { text: 'Y', indent: 1 }, { text: 'Z', indent: 3 }])!;
    expect(serializeMarkdownBlocks(r.blocks)).toBe('- aX\n  - Y\n    - Zb\n');
    expect(r.focus).toEqual({ blockId: 'l', itemIndex: 2, offset: 1 });
  });

  it('keeps ticks when pasting to-dos into a to-do list', () => {
    const blocks: DocBlock[] = [{ id: 'c', kind: 'checklist', items: [{ checked: false, text: '', indent: 0 }] }];
    const r = pasteIntoItems(blocks, 'c', 0, 0, 0, [{ text: 'a', checked: true }, { text: 'b' }])!;
    expect(serializeMarkdownBlocks(r.blocks)).toBe('- [x] a\n- [ ] b\n');
  });

  it('fills a table from a cell, growing it as needed', () => {
    const blocks: DocBlock[] = [{ id: 't', kind: 'table', headers: ['A', 'B'], rows: [['1', '2']], align: [null, 'right'] }];
    const r = pasteTableGrid(blocks, 't', { row: 0, col: 1 }, [
      ['x', 'y'],
      ['z', 'w'],
    ])!;
    expect(serializeMarkdownBlocks(r.blocks)).toBe('| A | B |  |\n| --- | ---: | --- |\n| 1 | x | y |\n|  | z | w |\n');
    expect(r.focus).toEqual({ blockId: 't', cell: { row: 1, col: 2 }, offset: 'end' });
  });
});
