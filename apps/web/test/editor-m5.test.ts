import { describe, expect, it } from 'vitest';
import {
  parseHtmlImageLine,
  parseMarkdownBlocks,
  serializeImageMarkdown,
  serializeMarkdownBlocks,
  type DocBlock,
} from '../src/ui/markdown-blocks';
import {
  deleteTableRow,
  detectIndentUnit,
  indentCodeLines,
  insertTableColumn,
  insertTableRow,
  moveTableColumn,
  moveTableRow,
  newlineKeepingIndent,
} from '../src/ui/block-ops';
import { renderMarkdownHtml } from '../src/ui/markdown-render';

type Table = Extract<DocBlock, { kind: 'table' }>;
type Image = Extract<DocBlock, { kind: 'image' }>;

const TABLE_MD = '| Name | Owner | Due |\n| :--- | :---: | ---: |\n| Alpha | Ana | Mon |\n| Beta | Ben | Tue |';

function table(): { blocks: DocBlock[]; id: string } {
  const blocks = parseMarkdownBlocks(TABLE_MD);
  return { blocks, id: blocks[0]!.id };
}

const asTable = (blocks: DocBlock[] | null) => blocks?.[0] as Table;
const write = (blocks: DocBlock[] | null) => serializeMarkdownBlocks(blocks ?? []);

describe('table rows and columns at any position', () => {
  it('inserts a row above or below a given row', () => {
    const { blocks, id } = table();
    expect(asTable(insertTableRow(blocks, id, 0)).rows).toEqual([['', '', ''], ['Alpha', 'Ana', 'Mon'], ['Beta', 'Ben', 'Tue']]);
    expect(asTable(insertTableRow(blocks, id, 1)).rows[1]).toEqual(['', '', '']);
    expect(asTable(insertTableRow(blocks, id, 2)).rows[2]).toEqual(['', '', '']);
    expect(insertTableRow(blocks, id, 3)).toBeNull();
  });

  it('moves rows up and down and refuses to move past the ends', () => {
    const { blocks, id } = table();
    expect(asTable(moveTableRow(blocks, id, 1, -1)).rows.map((r) => r[0])).toEqual(['Beta', 'Alpha']);
    expect(asTable(moveTableRow(blocks, id, 0, 1)).rows.map((r) => r[0])).toEqual(['Beta', 'Alpha']);
    expect(moveTableRow(blocks, id, 0, -1)).toBeNull();
    expect(moveTableRow(blocks, id, 1, 1)).toBeNull();
  });

  it('deletes a row but keeps at least one', () => {
    const { blocks, id } = table();
    const one = deleteTableRow(blocks, id, 0);
    expect(asTable(one).rows).toEqual([['Beta', 'Ben', 'Tue']]);
    expect(deleteTableRow(one!, id, 0)).toBeNull();
  });

  it('inserts a column with default alignment, keeping the others aligned', () => {
    const { blocks, id } = table();
    const next = insertTableColumn(blocks, id, 1);
    expect(asTable(next).headers).toEqual(['Name', '', 'Owner', 'Due']);
    expect(asTable(next).align).toEqual(['left', null, 'center', 'right']);
    expect(write(next)).toBe(
      '| Name |  | Owner | Due |\n| :--- | --- | :---: | ---: |\n| Alpha |  | Ana | Mon |\n| Beta |  | Ben | Tue |\n',
    );
  });

  it('moves a column with its cells and alignment', () => {
    const { blocks, id } = table();
    const next = moveTableColumn(blocks, id, 2, -1);
    expect(asTable(next).headers).toEqual(['Name', 'Due', 'Owner']);
    expect(asTable(next).align).toEqual(['left', 'right', 'center']);
    expect(asTable(next).rows[0]).toEqual(['Alpha', 'Mon', 'Ana']);
    expect(moveTableColumn(blocks, id, 0, -1)).toBeNull();
  });

  it('marks only the table it changed', () => {
    const blocks = parseMarkdownBlocks(`Intro  with  spacing\n\n${TABLE_MD}`);
    const next = insertTableRow(blocks, blocks[1]!.id, 0)!;
    expect(next[0]).toBe(blocks[0]);
    expect(write(next).startsWith('Intro  with  spacing\n\n')).toBe(true);
  });
});

describe('code block indentation', () => {
  it('finds the indent the code already uses', () => {
    expect(detectIndentUnit('def f():\n    return 1')).toBe('    ');
    expect(detectIndentUnit('if (a) {\n  b();\n    c();\n}')).toBe('  ');
    expect(detectIndentUnit('func f() {\n\treturn\n}')).toBe('\t');
    expect(detectIndentUnit('one line')).toBe('  ');
    // Every line pushed in twice still outdents one step at a time.
    expect(detectIndentUnit('x\n        a\n        b')).toBe('    ');
    expect(detectIndentUnit('x\n   a\n      b')).toBe('   ');
  });

  it('Tab with no selection inserts one indent at the caret', () => {
    expect(indentCodeLines('ab', 1, 1, '  ', false)).toEqual({ text: 'a  b', selectionStart: 3, selectionEnd: 3 });
  });

  it('Tab with a selection indents every line it touches and keeps them selected', () => {
    const code = 'one\ntwo\nthree';
    const edit = indentCodeLines(code, 1, 6, '  ', false);
    expect(edit.text).toBe('  one\n  two\nthree');
    expect(edit.text.slice(edit.selectionStart, edit.selectionEnd)).toBe('ne\n  tw');
  });

  it('leaves blank lines inside a selection alone and skips a line the selection only reaches', () => {
    const code = 'a\n\nb\nc';
    const edit = indentCodeLines(code, 0, 5, '    ', false);
    expect(edit.text).toBe('    a\n\n    b\nc');
  });

  it('Shift+Tab outdents each line by one indent, tabs included', () => {
    const code = '    a\n  b\n\tc\nd';
    const edit = indentCodeLines(code, 0, code.length, '    ', true);
    expect(edit.text).toBe('a\nb\nc\nd');
  });

  it('Shift+Tab with a caret outdents its line and moves the caret back', () => {
    const edit = indentCodeLines('x\n    yz', 8, 8, '  ', true);
    expect(edit).toEqual({ text: 'x\n  yz', selectionStart: 6, selectionEnd: 6 });
  });

  it('Enter keeps the current line\'s indentation', () => {
    expect(newlineKeepingIndent('if x:\n    a = 1', 15, 15)).toEqual({
      text: 'if x:\n    a = 1\n    ',
      selectionStart: 20,
      selectionEnd: 20,
    });
    expect(newlineKeepingIndent('\tfoo', 1, 4).text).toBe('\t\n\t');
  });
});

describe('image size', () => {
  it('reads a standalone <img> line with a width as a sized image block', () => {
    const md = '<img src="/files/chart.png" alt="Q3 &quot;revenue&quot;" width="400">';
    const blocks = parseMarkdownBlocks(md);
    expect(blocks).toHaveLength(1);
    expect(blocks[0]).toMatchObject({ kind: 'image', src: '/files/chart.png', alt: 'Q3 "revenue"', width: 400 });
    expect(serializeMarkdownBlocks(blocks)).toBe(`${md}\n`);
  });

  it('keeps an untouched <img> line exactly as written', () => {
    const md = "<img  alt='Logo'   src='logo.svg' width='120' />";
    expect(serializeMarkdownBlocks(parseMarkdownBlocks(md))).toBe(`${md}\n`);
  });

  it('leaves <img> lines with attributes it would drop as they are', () => {
    expect(parseHtmlImageLine('<img src="a.png" style="float:right">')).toBeNull();
    expect(parseHtmlImageLine('<img src="a.png" width="50%">')).toBeNull();
    expect(parseHtmlImageLine('<img alt="no source">')).toBeNull();
    expect(parseMarkdownBlocks('<img src="a.png" height="20">')[0]?.kind).not.toBe('image');
  });

  it('writes a sized image as HTML and a full-width one as Markdown', () => {
    const [img] = parseMarkdownBlocks('![A "chart"](/c.png "Hover")') as Image[];
    expect(serializeImageMarkdown({ ...img!, width: 240 })).toBe(
      '<img src="/c.png" alt="A &quot;chart&quot;" title="Hover" width="240">',
    );
    expect(serializeImageMarkdown({ ...img!, width: undefined })).toBe('![A "chart"](/c.png "Hover")');
  });

  it('shows the sized image at that width in the reader, with the width surviving the round trip', () => {
    const md = serializeImageMarkdown({ src: '/c.png', alt: 'A <chart>', width: 640 });
    expect(renderMarkdownHtml(md)).toMatch(/<img[^>]*width="640"/);
    const [back] = parseMarkdownBlocks(md) as Image[];
    expect(back).toMatchObject({ src: '/c.png', alt: 'A <chart>', width: 640 });
  });
});
