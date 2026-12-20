import { describe, expect, it } from 'vitest';
import { Marked } from 'marked';
import { extractHeadings } from '../src/components/MarkdownRenderer';
import { diagramSvgPurifyConfig, htmlToPlainText, trimChar } from '../src/ui/html-text';
import { escapeTableCell, parseMarkdownBlocks, serializeMarkdownBlocks, splitTableRow } from '../src/ui/markdown-blocks';

const N = 200_000;

describe('heading text from sanitized HTML', () => {
  it('drops tags and decodes entities once', () => {
    expect(htmlToPlainText('Hello <em>world</em> &amp; <code>a&lt;b</code>')).toBe('Hello world & a<b');
    expect(htmlToPlainText('&amp;lt;script&amp;gt;')).toBe('&lt;script&gt;');
    expect(htmlToPlainText('Tom &quot;T&quot; O&#39;Brien &#x263A; &nbsp;')).toBe('Tom "T" O\'Brien \u263a \u00a0');
    expect(htmlToPlainText('a &bogus; &#xD800; &#; & b')).toBe('a &bogus; &#xD800; &#; & b');
  });

  it('never lets markup through, however the tags are nested or cut off', () => {
    expect(htmlToPlainText('<scr<script>ipt>alert(1)</script>')).toBe('ipt>alert(1)');
    expect(htmlToPlainText('safe <img src=x onerror=alert(1)')).toBe('safe ');
    expect(htmlToPlainText('<<<>>>')).toBe('>>');
    let seed = 7;
    const pieces = ['<', '>', 'a', ' ', '/', 'script', '!--', '-->', '"'];
    for (let k = 0; k < 20_000; k += 1) {
      let s = '';
      const n = (seed = (seed * 1103515245 + 12345) & 0x7fffffff) % 12;
      for (let i = 0; i < n; i += 1) s += pieces[(seed = (seed * 1103515245 + 12345) & 0x7fffffff) % pieces.length];
      // No `&` in the input, so any `<` in the output would have come from markup.
      expect(htmlToPlainText(s), JSON.stringify(s)).not.toContain('<');
    }
  });

  it('stays fast on long or hostile input', () => {
    const started = performance.now();
    htmlToPlainText('<'.repeat(N));
    htmlToPlainText('&'.repeat(N));
    htmlToPlainText('&#'.repeat(N / 2));
    htmlToPlainText('<a>'.repeat(N / 3));
    trimChar(`${'-'.repeat(N)}a${'-'.repeat(N)}`, '-');
    expect(performance.now() - started).toBeLessThan(2000);
  });

  it('trims like /^c+|c+$/g', () => {
    for (const s of ['', '-', '--a--', 'a', '-a-b-', 'ab--']) expect(trimChar(s, '-')).toBe(s.replace(/^-+|-+$/g, ''));
  });

  it('decodes HTML entities and tags in outline headings', () => {
    const md = '## Auth &amp; Token Lifecycle\n\n### Request <code>Pipeline</code>\n';
    expect(extractHeadings(md)).toEqual([
      { id: 'auth-token-lifecycle', level: 2, text: 'Auth & Token Lifecycle' },
      { id: 'request-pipeline', level: 3, text: 'Request Pipeline' },
    ]);
  });
});

describe('diagram SVG sanitizing', () => {
  it('keeps what Mermaid draws and refuses active content', () => {
    const config = diagramSvgPurifyConfig();
    expect(config.USE_PROFILES).toEqual({ svg: true, svgFilters: true, html: true });
    expect(config.ADD_TAGS).toContain('foreignObject');
    expect(config.HTML_INTEGRATION_POINTS).toEqual({ foreignobject: true });
    expect(config.FORBID_TAGS).toEqual(expect.arrayContaining(['script', 'iframe', 'object', 'embed']));
    // A fresh object each time, so a caller can't change the shared settings.
    expect(diagramSvgPurifyConfig()).not.toBe(config);
  });
});

describe('table cells', () => {
  const md = new Marked({ gfm: true });
  /** The cells marked reads from a one-row table with this header. */
  function markedCells(row: string): string[] {
    const html = md.parse(`${row}\n| --- | --- |`) as string;
    return [...html.matchAll(/<th>([\s\S]*?)<\/th>/g)].map((m) => htmlToPlainText(m[1]!));
  }

  it('escape only the pipes that would end the cell, and leave other backslashes alone', () => {
    expect(escapeTableCell('a|b')).toBe('a\\|b');
    expect(escapeTableCell('a\\|b')).toBe('a\\|b');
    expect(escapeTableCell('a\\\\|b')).toBe('a\\\\\\|b');
    expect(escapeTableCell('C:\\path \\*not italic\\*')).toBe('C:\\path \\*not italic\\*');
    expect(escapeTableCell('two\nlines')).toBe('two lines');
  });

  it('split rows on unescaped pipes only, and round-trip cell text', () => {
    expect(splitTableRow('| a | b |')).toEqual(['a', 'b']);
    expect(splitTableRow('| a \\| b | c |')).toEqual(['a | b', 'c']);
    expect(splitTableRow('| a \\\\| b |')).toEqual(['a \\\\', 'b']);
    expect(splitTableRow('a | b \\|')).toEqual(['a', 'b |']);
    for (const text of ['a|b', 'x || y', 'a\\\\|b', 'C:\\dir\\', 'plain', '|', '\\|']) {
      const [cell] = splitTableRow(`| ${escapeTableCell(text)} | z |`);
      // `\|` and `|` mean the same thing in a cell; the rest comes back exactly.
      expect(escapeTableCell(cell!), text).toBe(escapeTableCell(text));
      expect(cell, text).toBe(text.replace(/(^|[^\\])((?:\\\\)*)\\\|/g, '$1$2|'));
    }
  });

  it('show the same text in marked as the cell holds', () => {
    for (const text of ['a|b', 'x || y', 'a\\\\|b', 'C:\\dir', 'pipe at end |']) {
      const cells = markedCells(`| ${escapeTableCell(text)} | z |`);
      expect(cells, text).toHaveLength(2);
      expect(cells[1]).toBe('z');
      expect(cells[0], text).toBe(htmlToPlainText(md.parseInline(text) as string));
    }
  });

  it('survive a block-editor round trip with pipes in cells', () => {
    const blocks = parseMarkdownBlocks('| Name | Note |\n| --- | --- |\n| a \\| b | c |');
    const table = blocks.find((b) => b.kind === 'table') as { kind: 'table'; headers: string[]; rows: string[][]; dirty: boolean };
    expect(table.rows[0]).toEqual(['a | b', 'c']);
    table.rows[0]![1] = 'd | e';
    table.dirty = true;
    const out = serializeMarkdownBlocks(blocks);
    expect(out).toContain('| a \\| b | d \\| e |');
    const again = parseMarkdownBlocks(out).find((b) => b.kind === 'table') as { rows: string[][] };
    expect(again.rows[0]).toEqual(['a | b', 'd | e']);
  });

  it('stay fast on long runs of pipes and backslashes', () => {
    const started = performance.now();
    splitTableRow(`|${'\\'.repeat(N)}|${'|'.repeat(N)}`);
    escapeTableCell(`${'\\'.repeat(N)}${'|'.repeat(N)}`);
    escapeTableCell('\\|'.repeat(N / 2));
    expect(performance.now() - started).toBeLessThan(2000);
  });
});
