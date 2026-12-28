import { describe, expect, it } from 'vitest';
import {
  listItemMarkers,
  MAX_LIST_INDENT,
  parseMarkdownBlocks,
  serializeMarkdownBlocks,
  type DocBlock,
} from '../src/ui/markdown-blocks';
import {
  adjacentFocusTarget,
  appendTableRow,
  backspaceEmptyItem,
  deleteTableColumn,
  enterInItem,
  indentItem,
  mergeParagraphIntoPrevious,
  moveBlockTo,
  splitParagraph,
  tableEnterTarget,
  tableTabTarget,
} from '../src/ui/block-ops';
import {
  canRedo,
  canUndo,
  createHistory,
  historyActionForKey,
  HISTORY_LIMIT,
  recordHistory,
  redoHistory,
  TYPING_COALESCE_MS,
  undoHistory,
} from '../src/ui/editor-history';

type ListBlock = Extract<DocBlock, { kind: 'list' }>;
type ChecklistBlock = Extract<DocBlock, { kind: 'checklist' }>;
type ParagraphBlock = Extract<DocBlock, { kind: 'paragraph' }>;
type TableBlock = Extract<DocBlock, { kind: 'table' }>;

function only<T extends DocBlock['kind']>(markdown: string, kind: T): Extract<DocBlock, { kind: T }> {
  const blocks = parseMarkdownBlocks(markdown);
  expect(blocks).toHaveLength(1);
  expect(blocks[0]!.kind).toBe(kind);
  return blocks[0] as Extract<DocBlock, { kind: T }>;
}

/** Serializes after marking every block edited, so nothing comes from `rawSource`. */
function rebuilt(blocks: DocBlock[]): string {
  return serializeMarkdownBlocks(blocks.map((b) => ({ ...b, dirty: true })));
}

const para = (id: string, text: string): ParagraphBlock => ({ id, kind: 'paragraph', text, dirty: true });

describe('nested lists and checklists', () => {
  it('reads nesting depth from bullets, two spaces per level', () => {
    const block = only('- a\n  - b\n    - c\n  - d\n- e', 'list');
    expect(block.items.map((i) => [i.text, i.indent])).toEqual([
      ['a', 0],
      ['b', 1],
      ['c', 2],
      ['d', 1],
      ['e', 0],
    ]);
    expect(rebuilt([block])).toBe('- a\n  - b\n    - c\n  - d\n- e\n');
  });

  it('reads nesting from tabs and four-space indents too', () => {
    const tabs = only('- a\n\t- b\n\t\t- c', 'list');
    expect(tabs.items.map((i) => i.indent)).toEqual([0, 1, 2]);
    const fours = only('- a\n    - b\n        - c', 'list');
    expect(fours.items.map((i) => i.indent)).toEqual([0, 1, 2]);
  });

  it('caps depth at the deepest level the editor offers', () => {
    const md = ['- 0', '  - 1', '    - 2', '      - 3', '        - 4', '          - 5'].join('\n');
    const block = only(md, 'list');
    expect(Math.max(...block.items.map((i) => i.indent))).toBe(MAX_LIST_INDENT);
  });

  it('keeps nested checklists with their checked state', () => {
    const md = '- [ ] Ship\n  - [x] Write tests\n  - [ ] Tag release\n- [x] Celebrate';
    const block = only(md, 'checklist');
    expect(block.items.map((i) => [i.text, i.checked, i.indent])).toEqual([
      ['Ship', false, 0],
      ['Write tests', true, 1],
      ['Tag release', false, 1],
      ['Celebrate', true, 0],
    ]);
    expect(rebuilt([block])).toBe(`${md}\n`);
  });

  it('nests numbered items at their parent text column, so CommonMark keeps them nested', () => {
    const block: ListBlock = {
      id: 'l',
      kind: 'list',
      ordered: true,
      dirty: true,
      items: [
        { text: 'Plan', indent: 0 },
        { text: 'Scope', indent: 1 },
        { text: 'Budget', indent: 1 },
        { text: 'Build', indent: 0 },
        { text: 'Deep', indent: 1 },
      ],
    };
    const md = serializeMarkdownBlocks([block]);
    expect(md).toBe('1. Plan\n   1. Scope\n   2. Budget\n2. Build\n   1. Deep\n');
    const back = only(md, 'list');
    expect(back.items.map((i) => [i.text, i.indent])).toEqual(block.items.map((i) => [i.text, i.indent]));
  });

  it('keeps a list that mixes numbers and bullets in one block', () => {
    const md = '1. Plan\n   - Scope\n   - Budget\n2. Build\n   1. First\n   2. Second\n';
    const block = only(md, 'list');
    expect(block.ordered).toBe(true);
    expect(listItemMarkers(block.items, block.ordered)).toEqual(['1.', '◦', '◦', '2.', '1.', '2.']);
    // An edited list is written from its items, and reads back the same.
    expect(serializeMarkdownBlocks([{ ...block, dirty: true }])).toBe(md);
    // Tabs or four spaces before the bullets say the same thing.
    expect(only(md.replaceAll('   ', '    '), 'list').items).toEqual(block.items);
  });

  it('starts a new list when the marker changes at the top level', () => {
    expect(parseMarkdownBlocks('1. a\n2. b\n- c\n').map((b) => b.kind)).toEqual(['list', 'list']);
  });

  it('gives a moved item the marker of the items it joins', () => {
    const block = only('1. Plan\n   - Scope\n2. Build\n', 'list');
    const nested = indentItem([block], block.id, 2, 1)!;
    expect(serializeMarkdownBlocks(nested)).toBe('1. Plan\n   - Scope\n   - Build\n');
    const back = indentItem(nested, block.id, 2, -1)!;
    expect(serializeMarkdownBlocks(back)).toBe('1. Plan\n   - Scope\n2. Build\n');
    const added = enterInItem(nested, block.id, 1, 5)!;
    expect(serializeMarkdownBlocks(added.blocks)).toBe('1. Plan\n   - Scope\n   - \n   - Build\n');
  });

  it('numbers each level separately for display', () => {
    expect(
      listItemMarkers(
        [{ indent: 0 }, { indent: 1 }, { indent: 1 }, { indent: 0 }, { indent: 1 }],
        true,
      ),
    ).toEqual(['1.', '1.', '2.', '2.', '1.']);
    expect(listItemMarkers([{ indent: 0 }, { indent: 1 }, { indent: 2 }], false)).toEqual(['•', '◦', '▪']);
  });

  it('keeps an untouched list byte-for-byte, odd spacing and markers included', () => {
    const md = 'Intro\n\n*   first\n      *  odd   nested\n*   third\n\n1)  not a list here';
    const blocks = parseMarkdownBlocks(md);
    expect(serializeMarkdownBlocks(blocks)).toBe(`${md}\n`);
    // Editing a neighbour leaves the list's raw text alone.
    const edited = blocks.map((b) => (b.kind === 'paragraph' && b.text === 'Intro' ? { ...b, text: 'Intro!', dirty: true } : b));
    expect(serializeMarkdownBlocks(edited)).toBe(`${md.replace('Intro', 'Intro!')}\n`);
  });
});

describe('list keyboard operations', () => {
  const list = (): ListBlock => ({
    id: 'l',
    kind: 'list',
    ordered: false,
    items: [
      { text: 'one', indent: 0 },
      { text: 'two', indent: 0 },
    ],
  });

  it('Enter splits the item at the caret and focuses the new item', () => {
    const r = enterInItem([list()], 'l', 0, 1)!;
    const block = r.blocks[0] as ListBlock;
    expect(block.items.map((i) => i.text)).toEqual(['o', 'ne', 'two']);
    expect(block.dirty).toBe(true);
    expect(r.focus).toEqual({ blockId: 'l', itemIndex: 1, offset: 0 });
  });

  it('Enter on an empty nested item steps it out a level', () => {
    const start: ListBlock = { ...list(), items: [{ text: 'one', indent: 0 }, { text: '', indent: 1 }] };
    const r = enterInItem([start], 'l', 1, 0)!;
    expect((r.blocks[0] as ListBlock).items[1]!.indent).toBe(0);
  });

  it('Enter on an empty last top-level item leaves the list for a paragraph', () => {
    const start: ListBlock = { ...list(), items: [{ text: 'one', indent: 0 }, { text: '', indent: 0 }] };
    const r = enterInItem([start], 'l', 1, 0)!;
    expect(r.blocks).toHaveLength(2);
    expect((r.blocks[0] as ListBlock).items).toHaveLength(1);
    expect(r.blocks[1]!.kind).toBe('paragraph');
    expect(r.focus?.blockId).toBe(r.blocks[1]!.id);
  });

  it('Backspace on an empty item removes it and focuses the end of the one above', () => {
    const start: ListBlock = { ...list(), items: [{ text: 'one', indent: 0 }, { text: '', indent: 0 }] };
    const r = backspaceEmptyItem([start], 'l', 1)!;
    expect((r.blocks[0] as ListBlock).items.map((i) => i.text)).toEqual(['one']);
    expect(r.focus).toEqual({ blockId: 'l', itemIndex: 0, offset: 'end' });
  });

  it('Backspace on the only empty item turns the block into a paragraph', () => {
    const start: ChecklistBlock = { id: 'c', kind: 'checklist', items: [{ checked: false, text: '', indent: 0 }] };
    const r = backspaceEmptyItem([para('p', 'before'), start], 'c', 0)!;
    expect(r.blocks.map((b) => b.kind)).toEqual(['paragraph', 'paragraph']);
    expect(r.focus?.blockId).toBe(r.blocks[1]!.id);
  });

  it('Tab nests at most one level below the item above; Shift+Tab steps back', () => {
    let blocks: DocBlock[] = [list()];
    expect(indentItem(blocks, 'l', 0, 1)).toBeNull(); // first item stays at the top
    blocks = indentItem(blocks, 'l', 1, 1)!;
    expect((blocks[0] as ListBlock).items[1]!.indent).toBe(1);
    expect(indentItem(blocks, 'l', 1, 1)).toBeNull(); // can't skip a level
    blocks = indentItem(blocks, 'l', 1, -1)!;
    expect((blocks[0] as ListBlock).items[1]!.indent).toBe(0);
    expect(indentItem(blocks, 'l', 1, -1)).toBeNull();
  });

  it('Tab stops at the deepest level', () => {
    const deep: ListBlock = {
      ...list(),
      items: Array.from({ length: 6 }, (_, i) => ({ text: `i${i}`, indent: Math.min(i, MAX_LIST_INDENT) })),
    };
    expect(indentItem([deep], 'l', 5, 1)).toBeNull();
  });
});

describe('paragraph split and merge', () => {
  it('Enter splits at the caret into a new paragraph focused at its start', () => {
    const r = splitParagraph([para('a', 'Hello world')], 'a', 5)!;
    expect(r.blocks.map((b) => (b as ParagraphBlock).text)).toEqual(['Hello', ' world']);
    expect(r.focus).toEqual({ blockId: r.blocks[1]!.id, offset: 0 });
    expect(serializeMarkdownBlocks(r.blocks)).toBe('Hello\n\n world\n');
  });

  it('Enter with a selection drops the selected text', () => {
    const r = splitParagraph([para('a', 'Hello big world')], 'a', 5, 9)!;
    expect(r.blocks.map((b) => (b as ParagraphBlock).text)).toEqual(['Hello', ' world']);
  });

  it('Enter at the end makes an empty paragraph that is not written until typed in', () => {
    const r = splitParagraph([para('a', 'Done.')], 'a', 5)!;
    expect(r.blocks).toHaveLength(2);
    expect(serializeMarkdownBlocks(r.blocks)).toBe('Done.\n');
  });

  it('Backspace at the start joins with the paragraph above and puts the caret at the join', () => {
    const r = mergeParagraphIntoPrevious([para('a', 'Hello'), para('b', ' world')], 'b')!;
    expect(r.blocks).toHaveLength(1);
    expect((r.blocks[0] as ParagraphBlock).text).toBe('Hello world');
    expect(r.focus).toEqual({ blockId: 'a', offset: 5 });
  });

  it('does not merge into a block that is not a paragraph', () => {
    const heading: DocBlock = { id: 'h', kind: 'heading', level: 2, text: 'T' };
    expect(mergeParagraphIntoPrevious([heading, para('b', 'x')], 'b')).toBeNull();
    expect(mergeParagraphIntoPrevious([para('b', 'x')], 'b')).toBeNull();
  });

  it('split then merge gives the original text back, and leaves other blocks untouched', () => {
    const md = '## Keep me   \n\nFirst line of prose.\n\n| a | b |\n|---|---|\n| 1 | 2 |';
    const blocks = parseMarkdownBlocks(md);
    const target = blocks[1]!;
    const split = splitParagraph(blocks, target.id, 6)!;
    const merged = mergeParagraphIntoPrevious(split.blocks, split.blocks[2]!.id)!;
    expect(serializeMarkdownBlocks(merged.blocks)).toBe(`${md}\n`);
    expect(merged.blocks[0]).toBe(blocks[0]); // same object: rawSource kept
    expect(merged.blocks[2]).toBe(blocks[2]);
  });
});

describe('moving blocks by drag', () => {
  const blocks = [para('a', 'A'), para('b', 'B'), para('c', 'C')];
  it('drops before or after another block', () => {
    expect(moveBlockTo(blocks, 'c', 'a', 'before')!.map((b) => b.id)).toEqual(['c', 'a', 'b']);
    expect(moveBlockTo(blocks, 'a', 'c', 'after')!.map((b) => b.id)).toEqual(['b', 'c', 'a']);
  });
  it('returns null when the order would not change', () => {
    expect(moveBlockTo(blocks, 'a', 'a', 'before')).toBeNull();
    expect(moveBlockTo(blocks, 'a', 'b', 'before')).toBeNull();
    expect(moveBlockTo(blocks, 'x', 'b', 'before')).toBeNull();
  });
});

describe('tables', () => {
  const table = (): TableBlock => ({ id: 't', kind: 'table', headers: ['A', 'B'], rows: [['1', '2']] });

  it('Tab walks the cells and adds a row from the last one; Shift+Tab walks back', () => {
    expect(tableTabTarget(1, 2, { row: -1, col: 0 }, 'next')).toEqual({ row: -1, col: 1 });
    expect(tableTabTarget(1, 2, { row: -1, col: 1 }, 'next')).toEqual({ row: 0, col: 0 });
    expect(tableTabTarget(1, 2, { row: 0, col: 1 }, 'next')).toBe('append');
    expect(tableTabTarget(1, 2, { row: 0, col: 0 }, 'prev')).toEqual({ row: -1, col: 1 });
    expect(tableTabTarget(1, 2, { row: -1, col: 0 }, 'prev')).toBeNull();
  });

  it('Enter moves down a row, adding one at the bottom', () => {
    expect(tableEnterTarget(2, { row: -1, col: 1 })).toEqual({ row: 0, col: 1 });
    expect(tableEnterTarget(2, { row: 1, col: 1 })).toBe('append');
    const next = appendTableRow([table()], 't')!;
    expect((next[0] as TableBlock).rows).toEqual([['1', '2'], ['', '']]);
  });

  it('deletes a column only while two or more remain', () => {
    const next = deleteTableColumn([table()], 't', 0)!;
    const t = next[0] as TableBlock;
    expect(t.headers).toEqual(['B']);
    expect(t.rows).toEqual([['2']]);
    expect(deleteTableColumn(next, 't', 0)).toBeNull();
    expect(rebuilt(next)).toBe('| B |\n| --- |\n| 2 |\n');
  });
});

describe('arrow keys between blocks', () => {
  it('skips blocks that take no text', () => {
    const blocks: DocBlock[] = [
      para('a', 'A'),
      { id: 'd', kind: 'divider' },
      { id: 'l', kind: 'list', ordered: false, items: [{ text: 'x', indent: 0 }, { text: 'y', indent: 0 }] },
    ];
    expect(adjacentFocusTarget(blocks, 'a', 1)).toEqual({ blockId: 'l', itemIndex: 0, offset: 0 });
    expect(adjacentFocusTarget(blocks, 'l', -1)).toEqual({ blockId: 'a', offset: 'end' });
    expect(adjacentFocusTarget(blocks, 'a', -1)).toBeNull();
  });
});

describe('undo and redo history', () => {
  it('records structural steps one by one and folds typing in a field into one step', () => {
    let h = createHistory('');
    h = recordHistory(h, 'H', { coalesceKey: 'edit:p', now: 1000 });
    h = recordHistory(h, 'He', { coalesceKey: 'edit:p', now: 1200 });
    h = recordHistory(h, 'Hey', { coalesceKey: 'edit:p', now: 1400 });
    expect(h.past).toEqual(['']);
    h = recordHistory(h, 'Hey|split', { now: 1500 });
    expect(h.past).toEqual(['', 'Hey']);
    h = undoHistory(h);
    expect(h.present).toBe('Hey');
    h = undoHistory(h);
    expect(h.present).toBe('');
    expect(canUndo(h)).toBe(false);
    h = redoHistory(redoHistory(h));
    expect(h.present).toBe('Hey|split');
    expect(canRedo(h)).toBe(false);
  });

  it('starts a new typing step after a pause or in another field', () => {
    let h = createHistory('');
    h = recordHistory(h, 'a', { coalesceKey: 'edit:p', now: 0 });
    h = recordHistory(h, 'ab', { coalesceKey: 'edit:p', now: TYPING_COALESCE_MS + 1 });
    expect(h.past).toEqual(['', 'a']);
    h = recordHistory(h, 'ab+q', { coalesceKey: 'edit:q', now: TYPING_COALESCE_MS + 2 });
    expect(h.past).toEqual(['', 'a', 'ab']);
  });

  it('a new change after undo drops the redo branch', () => {
    let h = createHistory(0);
    h = recordHistory(h, 1);
    h = recordHistory(h, 2);
    h = undoHistory(h);
    h = recordHistory(h, 3);
    expect(canRedo(h)).toBe(false);
    expect(h.past).toEqual([0, 1]);
  });

  it('keeps at most the history limit', () => {
    let h = createHistory(0);
    for (let i = 1; i <= HISTORY_LIMIT + 25; i += 1) h = recordHistory(h, i);
    expect(h.past).toHaveLength(HISTORY_LIMIT);
    expect(h.past[0]).toBe(25);
  });

  it('undo after a split and a merge restores each document exactly', () => {
    const blocks = parseMarkdownBlocks('Hello world\n\n- keep');
    let h = createHistory(blocks);
    const split = splitParagraph(blocks, blocks[0]!.id, 5)!;
    h = recordHistory(h, split.blocks);
    const merged = mergeParagraphIntoPrevious(split.blocks, split.blocks[1]!.id)!;
    h = recordHistory(h, merged.blocks);
    h = undoHistory(h);
    expect(serializeMarkdownBlocks(h.present)).toBe('Hello\n\n world\n\n- keep\n');
    h = undoHistory(h);
    expect(serializeMarkdownBlocks(h.present)).toBe('Hello world\n\n- keep\n');
    expect(h.present).toBe(blocks);
  });

  it('maps the usual shortcuts', () => {
    const k = (key: string, mods: Partial<{ metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; altKey: boolean }>) =>
      historyActionForKey({ key, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, ...mods });
    expect(k('z', { metaKey: true })).toBe('undo');
    expect(k('z', { ctrlKey: true })).toBe('undo');
    expect(k('Z', { metaKey: true, shiftKey: true })).toBe('redo');
    expect(k('y', { ctrlKey: true })).toBe('redo');
    expect(k('y', { metaKey: true })).toBeNull();
    expect(k('z', {})).toBeNull();
    expect(k('z', { metaKey: true, altKey: true })).toBeNull();
  });
});
