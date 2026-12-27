import { describe, expect, it } from 'vitest';
import {
  createDefaultBlock,
  fenceFor,
  nextTableAlign,
  parseMarkdownBlocks,
  serializeMarkdownBlocks,
  type DocBlock,
  type DocBlockKind,
} from '../src/ui/markdown-blocks';
import {
  appendTableColumn,
  clearBlockToParagraph,
  deleteTableColumn,
  enterAtEndOfQuote,
  exitBlockBelow,
  setTableColumnAlign,
} from '../src/ui/block-ops';
import { extractHeadings, splitSegments } from '../src/components/MarkdownRenderer';

type TableBlock = Extract<DocBlock, { kind: 'table' }>;

function rebuilt(blocks: DocBlock[]): string {
  return serializeMarkdownBlocks(blocks.map((b) => ({ ...b, dirty: true })));
}

function only<T extends DocBlockKind>(markdown: string, kind: T): Extract<DocBlock, { kind: T }> {
  const blocks = parseMarkdownBlocks(markdown);
  expect(blocks).toHaveLength(1);
  expect(blocks[0]!.kind).toBe(kind);
  return blocks[0] as Extract<DocBlock, { kind: T }>;
}

describe('new blocks start empty', () => {
  const kinds: DocBlockKind[] = ['heading', 'checklist', 'list', 'table', 'blockquote', 'code', 'human_lock', 'image', 'paragraph'];

  it.each(kinds)('a new %s block adds nothing to the page until something is typed', (kind) => {
    const intro: DocBlock = { id: 'p', kind: 'paragraph', text: 'Intro.' };
    expect(serializeMarkdownBlocks([intro, createDefaultBlock(kind)])).toBe('Intro.\n');
  });

  it('carries no sample text', () => {
    const texts = kinds.map((k) => JSON.stringify(createDefaultBlock(k)));
    for (const t of texts) {
      expect(t).not.toMatch(/Section Heading|Action item|List item|Storage format|Key takeaway|Code snippet|Protected canonical/);
    }
  });

  it('writes a table once any cell has text, keeping empty header cells', () => {
    const table = createDefaultBlock('table') as TableBlock;
    table.rows[0]![1] = 'x';
    expect(serializeMarkdownBlocks([table])).toBe('|  |  |  |\n| --- | --- | --- |\n|  | x |  |\n|  |  |  |\n');
    expect(only(serializeMarkdownBlocks([table]), 'table').rows[0]).toEqual(['', 'x', '']);
  });
});

describe('table alignment', () => {
  const md = '| Name | Count | Note |\n| :--- | ---: | :---: |\n| a | 1 | x |';

  it('is read from the separator row', () => {
    expect(only(md, 'table').align).toEqual(['left', 'right', 'center']);
    expect(only('| a | b |\n| --- | --- |\n| 1 | 2 |', 'table').align).toBeUndefined();
  });

  it('survives an edit to another cell', () => {
    const table = only(md, 'table');
    const edited = { ...table, rows: [['b', '2', 'y']], dirty: true };
    expect(serializeMarkdownBlocks([edited])).toBe(
      '| Name | Count | Note |\n| :--- | ---: | :---: |\n| b | 2 | y |\n',
    );
  });

  it('cycles default, left, center, right', () => {
    expect([null, 'left', 'center', 'right'].map((a) => nextTableAlign(a as never))).toEqual([
      'left',
      'center',
      'right',
      null,
    ]);
  });

  it('can be set per column, and follows columns that are added or removed', () => {
    const blocks: DocBlock[] = [{ id: 't', kind: 'table', headers: ['A', 'B'], rows: [['1', '2']] }];
    const aligned = setTableColumnAlign(blocks, 't', 1, 'right')!;
    expect((aligned[0] as TableBlock).align).toEqual([null, 'right']);
    expect(setTableColumnAlign(aligned, 't', 1, 'right')).toBeNull();
    const widened = appendTableColumn(aligned, 't')!;
    expect((widened[0] as TableBlock).align).toEqual([null, 'right', null]);
    expect((widened[0] as TableBlock).rows[0]).toEqual(['1', '2', '']);
    const narrowed = deleteTableColumn(widened, 't', 0)!;
    expect((narrowed[0] as TableBlock).align).toEqual(['right', null]);
    expect(serializeMarkdownBlocks(narrowed)).toBe('| B |  |\n| ---: | --- |\n| 2 |  |\n');
  });

  it('accepts single-dash separators as GFM does', () => {
    expect(only('| a | b |\n|-|:-:|\n| 1 | 2 |', 'table').align).toEqual([null, 'center']);
  });
});

describe('headings 4 to 6', () => {
  it.each([4, 5, 6])('reads and writes an H%i heading', (level) => {
    const md = `${'#'.repeat(level)} Deep section`;
    const h = only(md, 'heading');
    expect(h.level).toBe(level);
    expect(h.text).toBe('Deep section');
    expect(rebuilt([h])).toBe(`${md}\n`);
  });

  it('leaves seven hashes as text, as CommonMark does', () => {
    expect(only('####### not a heading', 'paragraph').text).toBe('####### not a heading');
  });

  it('ends a paragraph at an H4 line', () => {
    expect(parseMarkdownBlocks('prose\n#### Next').map((b) => b.kind)).toEqual(['paragraph', 'heading']);
  });
});

describe('code fences', () => {
  it('reads tilde fences and keeps them on save', () => {
    const code = only('~~~python\nprint("hi")\n~~~', 'code');
    expect(code.language).toBe('python');
    expect(code.code).toBe('print("hi")');
    expect(rebuilt([code])).toBe('~~~python\nprint("hi")\n~~~\n');
  });

  it('reads a longer fence that holds a shorter one', () => {
    const md = '````md\n```js\nlet a = 1;\n```\n````';
    const code = only(md, 'code');
    expect(code.code).toBe('```js\nlet a = 1;\n```');
    expect(rebuilt([code])).toBe(`${md}\n`);
  });

  it('does not close a backtick fence with tildes, or with a shorter fence', () => {
    expect(only('```\n~~~\n```', 'code').code).toBe('~~~');
    expect(only('````\n```\n````', 'code').code).toBe('```');
  });

  it('lengthens the fence when the code would otherwise close it early', () => {
    expect(fenceFor('plain')).toBe('```');
    expect(fenceFor('```\ninside\n```')).toBe('````');
    expect(fenceFor('```js')).toBe('```'); // an info string can't close a fence
    expect(fenceFor('~~~', '~~~')).toBe('~~~~');
    const block: DocBlock = { id: 'c', kind: 'code', language: 'md', code: '```\nx\n```', dirty: true };
    const written = serializeMarkdownBlocks([block]);
    expect(written).toBe('````md\n```\nx\n```\n````\n');
    expect(only(written, 'code').code).toBe('```\nx\n```');
  });

  it('keeps the whole info string, not just the language', () => {
    const code = only('```ts title="auth.ts"\nconst a = 1;\n```', 'code');
    expect(code.language).toBe('ts title="auth.ts"');
    expect(rebuilt([code])).toBe('```ts title="auth.ts"\nconst a = 1;\n```\n');
  });

  it('reads Mermaid in a tilde fence as a diagram', () => {
    const m = only('~~~mermaid\nflowchart LR\n  A --> B\n~~~', 'mermaid');
    expect(m.chart).toBe('flowchart LR\n  A --> B');
    expect(rebuilt([m])).toBe('~~~mermaid\nflowchart LR\n  A --> B\n~~~\n');
  });
});

describe('the reader reads fences the same way', () => {
  it('splits tilde and long fences into code and diagram segments', () => {
    const md = 'Intro\n\n~~~mermaid\nflowchart LR\n  A --> B\n~~~\n\n````md\n```js\nx\n```\n````\n\nEnd';
    const segs = splitSegments(md);
    expect(segs.map((s) => s.kind)).toEqual(['markdown', 'mermaid', 'markdown', 'code', 'markdown']);
    expect(segs[3]).toEqual({ kind: 'code', language: 'md', code: '```js\nx\n```' });
  });

  it('keeps an unclosed fence as prose', () => {
    expect(splitSegments('```js\nlet a;').map((s) => s.kind)).toEqual(['markdown']);
  });

  it('still finds locked sections (both distral:lock and legacy human:lock)', () => {
    const segs = splitSegments('a\n<!-- human:lock -->\nKeep\n<!-- /human:lock -->\nb\n<!-- distral:lock -->\nPolicy\n<!-- /distral:lock -->\nc');
    expect(segs).toEqual([
      { kind: 'markdown', text: 'a' },
      { kind: 'human_lock', text: 'Keep' },
      { kind: 'markdown', text: 'b' },
      { kind: 'human_lock', text: 'Policy' },
      { kind: 'markdown', text: 'c' },
    ]);

    // Canvas round-trip preserves both distral:lock and human:lock flavors verbatim and defaults new locks to distral:lock.
    const distralLocked = '<!-- distral:lock -->\nDo not alter.\n<!-- /distral:lock -->\n';
    expect(rebuilt(parseMarkdownBlocks(distralLocked))).toBe(distralLocked);
    const legacyLocked = '<!-- human:lock -->\nLegacy protected.\n<!-- /human:lock -->\n';
    expect(rebuilt(parseMarkdownBlocks(legacyLocked))).toBe(legacyLocked);
    const freshLock = { ...(createDefaultBlock('human_lock') as Extract<DocBlock, { kind: 'human_lock' }>), text: 'New rule' };
    expect(serializeMarkdownBlocks([freshLock])).toBe('<!-- distral:lock -->\nNew rule\n<!-- /distral:lock -->\n');
  });

  it('leaves headings inside any fence out of the outline', () => {
    const md = '## Real\n\n~~~\n## Not a heading\n~~~\n\n````\n```\n## Also not\n````\n\n### After';
    expect(extractHeadings(md).map((h) => h.text)).toEqual(['Real', 'After']);
  });
});

describe('leaving and clearing blocks', () => {
  const quote = (text: string): DocBlock => ({ id: 'q', kind: 'blockquote', text });

  it('Enter on the empty last line of a quote leaves it for a paragraph', () => {
    const r = enterAtEndOfQuote([quote('Line one\n')], 'q', 9)!;
    expect(r.blocks.map((b) => b.kind)).toEqual(['blockquote', 'paragraph']);
    expect((r.blocks[0] as Extract<DocBlock, { kind: 'blockquote' }>).text).toBe('Line one');
    expect(r.focus).toEqual({ blockId: r.blocks[1]!.id, offset: 0 });
  });

  it('Enter elsewhere in a quote just adds a line', () => {
    expect(enterAtEndOfQuote([quote('Line one')], 'q', 8)).toBeNull();
    expect(enterAtEndOfQuote([quote('a\nb')], 'q', 1)).toBeNull();
  });

  it('Backspace turns an empty heading, quote, locked section or code block into a paragraph', () => {
    const empties: DocBlock[] = [
      { id: 'h', kind: 'heading', level: 3, text: '' },
      quote(''),
      { id: 'l', kind: 'human_lock', text: '' },
      { id: 'c', kind: 'code', language: 'ts', code: '' },
    ];
    for (const b of empties) {
      const r = clearBlockToParagraph([b], b.id)!;
      expect(r.blocks.map((x) => x.kind)).toEqual(['paragraph']);
      expect(r.focus).toEqual({ blockId: r.blocks[0]!.id, offset: 0 });
    }
    expect(clearBlockToParagraph([quote('text')], 'q')).toBeNull();
  });

  it('⌘Enter adds a paragraph right after the block', () => {
    const blocks: DocBlock[] = [
      { id: 'c', kind: 'code', language: '', code: 'x' },
      { id: 'p', kind: 'paragraph', text: 'after' },
    ];
    const r = exitBlockBelow(blocks, 'c')!;
    expect(r.blocks.map((b) => b.id)).toEqual(['c', r.focus!.blockId, 'p']);
  });

  it('writes empty lines inside a quote as a bare marker', () => {
    expect(rebuilt([quote('a\n\nb')])).toBe('> a\n>\n> b\n');
  });
});

describe('editing one block leaves the rest of the page as written', () => {
  const edit = (markdown: string, index: number, change: (b: DocBlock) => DocBlock) =>
    serializeMarkdownBlocks(
      parseMarkdownBlocks(markdown).map((b, i) => (i === index ? { ...change(b), dirty: true } : b)),
    );
  const setText = (text: string) => (b: DocBlock) => ({ ...b, text }) as DocBlock;

  it('keeps headings underlined with dashes, tight lists and extra blank lines', () => {
    const md = 'Intro\n\nTitle\n---\nBody\n- a\n- b\n\n\nEnd\n';
    expect(serializeMarkdownBlocks(parseMarkdownBlocks(md))).toBe(md);
    expect(edit(md, 0, setText('Hello'))).toBe(md.replace('Intro', 'Hello'));
  });

  it('keeps a numbered list nested inside a bullet list when the numbered list is edited', () => {
    const md = '- Setup\n  1. Clone\n  2. Build\n- Ship\n';
    const blocks = parseMarkdownBlocks(md);
    expect(blocks.map((b) => b.kind)).toEqual(['list', 'list', 'list']);
    const out = edit(md, 1, (b) => ({ ...b, items: [{ text: 'Clone it', indent: 0 }, { text: 'Build', indent: 0 }] }) as DocBlock);
    expect(out).toBe('- Setup\n  1. Clone it\n  2. Build\n- Ship\n');
  });

  it('keeps code nested in a list item inside that item', () => {
    const md = '- Run\n  ```sh\n  make\n  ```\n- Done\n';
    expect(edit(md, 1, (b) => ({ ...b, code: '  make all' }) as DocBlock)).toBe(md.replace('make', 'make all'));
  });

  it('keeps the first number of a numbered list', () => {
    const out = edit('Text\n\n3. c\n4. d\n', 1, (b) => ({ ...b, items: [{ text: 'c2', indent: 0 }, { text: 'd', indent: 0 }] }) as DocBlock);
    expect(out).toBe('Text\n\n3. c2\n4. d\n');
  });

  it('puts a blank line between blocks that were not neighbours or changed kind', () => {
    const [heading, para] = parseMarkdownBlocks('# H\ntext\n');
    expect(serializeMarkdownBlocks([heading!, para!])).toBe('# H\ntext\n');
    const turned: DocBlock = { ...(heading as object), kind: 'paragraph', text: 'H', dirty: true } as DocBlock;
    expect(serializeMarkdownBlocks([turned, para!])).toBe('H\n\ntext\n');
    expect(serializeMarkdownBlocks([para!, heading!])).toBe('text\n\n# H\n');
  });
});
