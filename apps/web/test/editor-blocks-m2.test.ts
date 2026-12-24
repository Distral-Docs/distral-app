import { describe, expect, it } from 'vitest';
import { parseMarkdownBlocks, serializeMarkdownBlocks, type DocBlock, type DocBlockKind } from '../src/ui/markdown-blocks';
import {
  clearBlockToParagraph,
  duplicateBlock,
  enterAtEndOfQuote,
  moveBlockBy,
  turnBlockInto,
} from '../src/ui/block-ops';
import { renderMarkdownHtml } from '../src/ui/markdown-render';

type Callout = Extract<DocBlock, { kind: 'callout' }>;
type Toggle = Extract<DocBlock, { kind: 'toggle' }>;

function only<T extends DocBlockKind>(markdown: string, kind: T): Extract<DocBlock, { kind: T }> {
  const blocks = parseMarkdownBlocks(markdown);
  expect(blocks.map((b) => b.kind)).toEqual([kind]);
  return blocks[0] as Extract<DocBlock, { kind: T }>;
}

const rebuilt = (blocks: DocBlock[]) => serializeMarkdownBlocks(blocks.map((b) => ({ ...b, dirty: true })));

describe('callout blocks', () => {
  it('reads a GitHub alert as a callout with its kind, title and text', () => {
    const c = only('> [!WARNING] Before you deploy\n> Run the migrations first.\n>\n> Then restart.', 'callout');
    expect(c).toMatchObject({ callout: 'warning', title: 'Before you deploy', text: 'Run the migrations first.\n\nThen restart.' });
  });

  it('writes the same Markdown back, and a plain quote stays a quote', () => {
    const md = '> [!TIP]\n> Use `--dry-run` first.';
    expect(rebuilt([only(md, 'callout')])).toBe(`${md}\n`);
    expect(only('> Just a quote', 'blockquote').text).toBe('Just a quote');
  });

  it('changing the kind changes only the marker', () => {
    const c = only('> [!NOTE] Heads up\n> Body', 'callout');
    expect(rebuilt([{ ...c, callout: 'caution' }])).toBe('> [!CAUTION] Heads up\n> Body\n');
  });

  it('renders as the same callout in the reader', () => {
    const html = renderMarkdownHtml(rebuilt([{ id: 'c', kind: 'callout', callout: 'important', title: '', text: 'Read me' }]));
    expect(html).toContain('doc-callout-important');
    expect(html).toContain('Read me');
  });

  it('is not written while empty', () => {
    expect(serializeMarkdownBlocks([{ id: 'p', kind: 'paragraph', text: 'x' }, { id: 'c', kind: 'callout', callout: 'note', title: '', text: '', dirty: true }])).toBe('x\n');
  });
});

describe('toggle blocks', () => {
  it('reads <details> with its summary and body', () => {
    const t = only('<details>\n<summary>How it works</summary>\n\nStep **one**.\n\n- a\n- b\n\n</details>', 'toggle');
    expect(t.summary).toBe('How it works');
    expect(t.text).toBe('Step **one**.\n\n- a\n- b');
  });

  it('writes Markdown that renders the body as Markdown inside a details element', () => {
    const md = rebuilt([{ id: 't', kind: 'toggle', summary: 'A & <B>', text: 'Some **bold** text' }]);
    expect(md).toBe('<details>\n<summary>A &amp; &lt;B&gt;</summary>\n\nSome **bold** text\n\n</details>\n');
    expect(only(md, 'toggle').summary).toBe('A & <B>');
    const html = renderMarkdownHtml(md);
    expect(html).toContain('<details>');
    expect(html).toContain('<strong>bold</strong>');
  });

  it('keeps a nested toggle inside its parent', () => {
    const md = '<details>\n<summary>Outer</summary>\n\n<details>\n<summary>Inner</summary>\n\nDeep\n\n</details>\n\n</details>\n\nAfter';
    const blocks = parseMarkdownBlocks(md);
    expect(blocks.map((b) => b.kind)).toEqual(['toggle', 'paragraph']);
    expect((blocks[0] as Toggle).text).toContain('<summary>Inner</summary>');
    expect(serializeMarkdownBlocks(blocks)).toBe(`${md}\n`);
  });

  it('leaves an unclosed <details> as text', () => {
    expect(parseMarkdownBlocks('<details>\n<summary>x</summary>\nno end').map((b) => b.kind)).toEqual(['paragraph']);
  });

  it('ends a paragraph where a toggle starts', () => {
    expect(parseMarkdownBlocks('Intro\n<details>\n<summary>s</summary>\n</details>').map((b) => b.kind)).toEqual(['paragraph', 'toggle']);
  });

  it('Enter on the empty last line of the body leaves the toggle', () => {
    const r = enterAtEndOfQuote([{ id: 't', kind: 'toggle', summary: 's', text: 'a\n' }], 't', 2)!;
    expect(r.blocks.map((b) => b.kind)).toEqual(['toggle', 'paragraph']);
  });

  it('Backspace clears an empty toggle or callout to a paragraph', () => {
    expect(clearBlockToParagraph([{ id: 't', kind: 'toggle', summary: '', text: '' }], 't')!.blocks[0]!.kind).toBe('paragraph');
    expect(clearBlockToParagraph([{ id: 't', kind: 'toggle', summary: 'x', text: '' }], 't')).toBeNull();
    expect(clearBlockToParagraph([{ id: 'c', kind: 'callout', callout: 'tip', title: '', text: '' }], 'c')!.blocks[0]!.kind).toBe('paragraph');
  });
});

describe('Turn into', () => {
  const para = (text: string): DocBlock => ({ id: 'p', kind: 'paragraph', text });

  it('turns lines of text into list items and back', () => {
    const list = turnBlockInto([para('one\ntwo\n\nthree')], 'p', { kind: 'list', ordered: false })!;
    expect(serializeMarkdownBlocks(list.blocks)).toBe('- one\n- two\n- three\n');
    expect(list.focus).toEqual({ blockId: 'p', itemIndex: 0, offset: 'end' });
    const back = turnBlockInto(list.blocks, 'p', { kind: 'paragraph' })!;
    expect(serializeMarkdownBlocks(back.blocks)).toBe('one\ntwo\nthree\n');
  });

  it('keeps nesting and ticks between list kinds', () => {
    const [tasks] = parseMarkdownBlocks('- [x] done\n  - [ ] sub');
    const numbered = turnBlockInto([tasks!], tasks!.id, { kind: 'list', ordered: true })!;
    expect(serializeMarkdownBlocks(numbered.blocks)).toBe('1. done\n   1. sub\n');
    const again = turnBlockInto(numbered.blocks, tasks!.id, { kind: 'checklist' })!;
    expect(serializeMarkdownBlocks(again.blocks)).toBe('- [ ] done\n  - [ ] sub\n');
  });

  it('a heading takes the first line; the rest follows as a paragraph', () => {
    const r = turnBlockInto([para('Title\nbody text')], 'p', { kind: 'heading', level: 2 })!;
    expect(serializeMarkdownBlocks(r.blocks)).toBe('## Title\n\nbody text\n');
  });

  it('makes callouts, toggles, quotes and code from text', () => {
    expect(serializeMarkdownBlocks(turnBlockInto([para('Mind the gap')], 'p', { kind: 'callout' })!.blocks)).toBe('> [!NOTE]\n> Mind the gap\n');
    expect(serializeMarkdownBlocks(turnBlockInto([para('FAQ\nAnswer')], 'p', { kind: 'toggle' })!.blocks)).toBe(
      '<details>\n<summary>FAQ</summary>\n\nAnswer\n\n</details>\n',
    );
    expect(serializeMarkdownBlocks(turnBlockInto([para('x')], 'p', { kind: 'blockquote' })!.blocks)).toBe('> x\n');
    expect(serializeMarkdownBlocks(turnBlockInto([para('let a = 1;')], 'p', { kind: 'code' })!.blocks)).toBe('```\nlet a = 1;\n```\n');
  });

  it('a callout keeps its kind when turned into a callout from itself is a no-op', () => {
    const c: Callout = { id: 'c', kind: 'callout', callout: 'warning', title: 'T', text: 'b' };
    expect(turnBlockInto([c], 'c', { kind: 'callout' })).toBeNull();
    expect(turnBlockInto([para('x')], 'p', { kind: 'paragraph' })).toBeNull();
  });

  it('does not touch blocks it cannot convert', () => {
    expect(turnBlockInto([{ id: 'd', kind: 'divider' }], 'd', { kind: 'paragraph' })).toBeNull();
    expect(turnBlockInto([{ id: 't', kind: 'table', headers: ['a'], rows: [] }], 't', { kind: 'paragraph' })).toBeNull();
  });
});

describe('duplicate and move', () => {
  const blocks = parseMarkdownBlocks('A\n\n| x |\n|:-:|\n| 1 |\n\nC');

  it('copies a block just below, byte for byte, with a new id', () => {
    const r = duplicateBlock(blocks, blocks[1]!.id)!;
    expect(r.blocks).toHaveLength(4);
    expect(r.blocks[2]!.id).not.toBe(blocks[1]!.id);
    expect(serializeMarkdownBlocks(r.blocks)).toBe('A\n\n| x |\n|:-:|\n| 1 |\n\n| x |\n|:-:|\n| 1 |\n\nC\n');
    expect(r.focus).toEqual({ blockId: r.blocks[2]!.id, offset: 'end' });
  });

  it('the copy is independent of the original', () => {
    const r = duplicateBlock(blocks, blocks[1]!.id)!;
    const copy = r.blocks[2] as Extract<DocBlock, { kind: 'table' }>;
    copy.rows[0]![0] = 'changed';
    expect((blocks[1] as Extract<DocBlock, { kind: 'table' }>).rows[0]![0]).toBe('1');
  });

  it('moves a block up or down one place', () => {
    expect(moveBlockBy(blocks, blocks[2]!.id, -1)!.map((b) => b.id)).toEqual([blocks[0]!.id, blocks[2]!.id, blocks[1]!.id]);
    expect(moveBlockBy(blocks, blocks[0]!.id, -1)).toBeNull();
    expect(moveBlockBy(blocks, blocks[2]!.id, 1)).toBeNull();
  });
});
