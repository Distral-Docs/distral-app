/**
 * Pure block operations behind the Visual editor's keyboard and drag behavior. They take
 * the current blocks and return new ones, never mutating, so the canvas can record each
 * result for undo and tests can check them without a DOM.
 *
 * Every block an operation changes is marked `dirty`, so it is written fresh from its
 * fields. Blocks it doesn't touch keep their `rawSource` and stay byte-for-byte in Git.
 */
import {
  clampIndent,
  createDefaultBlock,
  genBlockId,
  isOrderedItem,
  type DocBlockKind,
  type ChecklistItem,
  type DocBlock,
  type ListItem,
  type TableAlign,
} from './markdown-blocks';

/** Where the canvas should put the caret after an operation. */
export interface FocusTarget {
  blockId: string;
  /** Caret offset in the block's text, or `end`. */
  offset?: number | 'end';
  /** For lists and checklists, which item; for tables, which cell. */
  itemIndex?: number;
  cell?: { row: number; col: number };
}

export interface BlockOpResult {
  blocks: DocBlock[];
  focus: FocusTarget | null;
}

function indexOf(blocks: DocBlock[], id: string): number {
  return blocks.findIndex((b) => b.id === id);
}

/**
 * Enter inside a paragraph: the text before the caret stays, the text after it (minus any
 * selected text) moves into a new paragraph below, and the caret goes to its start.
 */
export function splitParagraph(
  blocks: DocBlock[],
  id: string,
  selStart: number,
  selEnd: number = selStart,
): BlockOpResult | null {
  const idx = indexOf(blocks, id);
  const block = blocks[idx];
  if (!block || block.kind !== 'paragraph') return null;
  const start = Math.max(0, Math.min(selStart, selEnd, block.text.length));
  const end = Math.min(block.text.length, Math.max(selStart, selEnd));
  const created = createDefaultBlock('paragraph');
  if (created.kind !== 'paragraph') return null;
  created.text = block.text.slice(end);
  const next = [...blocks];
  next.splice(idx, 1, { ...block, text: block.text.slice(0, start), dirty: true }, created);
  return { blocks: next, focus: { blockId: created.id, offset: 0 } };
}

/**
 * Backspace at the very start of a paragraph that follows another paragraph: the two join
 * and the caret lands where they meet. Returns null when the block before isn't a paragraph.
 */
export function mergeParagraphIntoPrevious(blocks: DocBlock[], id: string): BlockOpResult | null {
  const idx = indexOf(blocks, id);
  const block = blocks[idx];
  const prev = blocks[idx - 1];
  if (!block || block.kind !== 'paragraph' || !prev || prev.kind !== 'paragraph') return null;
  const joinAt = prev.text.length;
  const next = [...blocks];
  next.splice(idx - 1, 2, { ...prev, text: prev.text + block.text, dirty: true });
  return { blocks: next, focus: { blockId: prev.id, offset: joinAt } };
}

/** Removes a block and puts the caret at the end of the one before it, if any. */
export function removeBlockFocusPrevious(blocks: DocBlock[], id: string): BlockOpResult {
  const idx = indexOf(blocks, id);
  const next = blocks.filter((b) => b.id !== id);
  const prev = idx > 0 ? next[idx - 1] : undefined;
  return { blocks: next, focus: prev ? { blockId: prev.id, offset: 'end' } : null };
}

/** Moves a dragged block before or after another one. Returns null when nothing changes. */
export function moveBlockTo(
  blocks: DocBlock[],
  draggedId: string,
  targetId: string,
  position: 'before' | 'after',
): DocBlock[] | null {
  if (draggedId === targetId) return null;
  const from = indexOf(blocks, draggedId);
  if (from === -1 || indexOf(blocks, targetId) === -1) return null;
  const rest = blocks.filter((b) => b.id !== draggedId);
  const targetIdx = indexOf(rest, targetId);
  const insertAt = position === 'before' ? targetIdx : targetIdx + 1;
  const next = [...rest];
  next.splice(insertAt, 0, blocks[from]!);
  return next.every((b, i) => b.id === blocks[i]!.id) ? null : next;
}

// ---------------------------------------------------------------------------
// Lists and checklists
// ---------------------------------------------------------------------------

type ItemBlock = Extract<DocBlock, { kind: 'list' } | { kind: 'checklist' }>;
type AnyItem = ListItem | ChecklistItem;

function withItems(block: ItemBlock, items: AnyItem[]): DocBlock {
  return block.kind === 'list'
    ? { ...block, items: items as ListItem[], dirty: true }
    : { ...block, items: items as ChecklistItem[], dirty: true };
}

function emptyItemLike(block: ItemBlock, item: AnyItem, text = ''): AnyItem {
  const indent = clampIndent(item.indent);
  if (block.kind === 'checklist') return { checked: false, text, indent };
  const { ordered } = item as ListItem;
  return { text, indent, ...(ordered === undefined ? {} : { ordered }) };
}

/** An item moved to another depth takes the marker of the items it joins there, or keeps its own. */
function itemAtDepth(block: ItemBlock, itemIndex: number, indent: number): AnyItem {
  const item = block.items[itemIndex]!;
  if (block.kind === 'checklist') return { ...item, indent };
  const own = isOrderedItem(item, block.ordered);
  const { ordered: _was, ...rest } = item as ListItem;
  let ordered = own;
  for (let i = itemIndex - 1; i >= 0; i -= 1) {
    const other = block.items[i]!;
    if (clampIndent(other.indent) < indent) break;
    if (clampIndent(other.indent) === indent) {
      ordered = isOrderedItem(other, block.ordered);
      break;
    }
  }
  return { ...rest, indent, ...(indent > 0 && ordered !== block.ordered ? { ordered } : {}) };
}

/**
 * Enter in a list or checklist item. The text after the caret moves to a new item below at
 * the same depth. On an empty nested item, Enter steps it out a level instead, and on an
 * empty top-level last item it leaves the list for a new paragraph, as in most editors.
 */
export function enterInItem(
  blocks: DocBlock[],
  id: string,
  itemIndex: number,
  caret: number,
): BlockOpResult | null {
  const idx = indexOf(blocks, id);
  const block = blocks[idx];
  if (!block || (block.kind !== 'list' && block.kind !== 'checklist')) return null;
  const item = block.items[itemIndex];
  if (!item) return null;
  const indent = clampIndent(item.indent);
  const next = [...blocks];

  if (item.text === '') {
    if (indent > 0) {
      next[idx] = withItems(
        block,
        block.items.map((it, i) => (i === itemIndex ? itemAtDepth(block, i, indent - 1) : it)),
      );
      return { blocks: next, focus: { blockId: id, itemIndex, offset: 0 } };
    }
    if (itemIndex === block.items.length - 1) {
      const para = createDefaultBlock('paragraph');
      if (block.items.length > 1) next.splice(idx, 1, withItems(block, block.items.slice(0, -1)), para);
      else next.splice(idx, 1, para);
      return { blocks: next, focus: { blockId: para.id, offset: 0 } };
    }
  }

  const at = Math.max(0, Math.min(caret, item.text.length));
  const items: AnyItem[] = [...block.items];
  items.splice(itemIndex, 1, { ...item, text: item.text.slice(0, at) });
  items.splice(itemIndex + 1, 0, emptyItemLike(block, item, item.text.slice(at)));
  next[idx] = withItems(block, items);
  return { blocks: next, focus: { blockId: id, itemIndex: itemIndex + 1, offset: 0 } };
}

/**
 * Backspace on an empty item: it goes, and the caret moves to the end of the item above.
 * When it was the only item, the block becomes an empty paragraph.
 */
export function backspaceEmptyItem(
  blocks: DocBlock[],
  id: string,
  itemIndex: number,
): BlockOpResult | null {
  const idx = indexOf(blocks, id);
  const block = blocks[idx];
  if (!block || (block.kind !== 'list' && block.kind !== 'checklist')) return null;
  const item = block.items[itemIndex];
  if (!item || item.text !== '') return null;
  const next = [...blocks];
  if (block.items.length === 1) {
    const para = createDefaultBlock('paragraph');
    next.splice(idx, 1, para);
    return { blocks: next, focus: { blockId: para.id, offset: 0 } };
  }
  next[idx] = withItems(
    block,
    block.items.filter((_, i) => i !== itemIndex),
  );
  if (itemIndex === 0) return { blocks: next, focus: { blockId: id, itemIndex: 0, offset: 0 } };
  return { blocks: next, focus: { blockId: id, itemIndex: itemIndex - 1, offset: 'end' } };
}

/**
 * Tab and Shift+Tab on an item. An item can sit at most one level deeper than the one above
 * it (the first item stays at the top), and never deeper than `MAX_LIST_INDENT`.
 */
export function indentItem(
  blocks: DocBlock[],
  id: string,
  itemIndex: number,
  delta: 1 | -1,
): DocBlock[] | null {
  const idx = indexOf(blocks, id);
  const block = blocks[idx];
  if (!block || (block.kind !== 'list' && block.kind !== 'checklist')) return null;
  const item = block.items[itemIndex];
  if (!item) return null;
  const current = clampIndent(item.indent);
  const ceiling = itemIndex === 0 ? 0 : clampIndent(block.items[itemIndex - 1]!.indent) + 1;
  const target = clampIndent(Math.min(current + delta, ceiling));
  if (target === current) return null;
  const next = [...blocks];
  next[idx] = withItems(
    block,
    block.items.map((it, i) => (i === itemIndex ? itemAtDepth(block, i, target) : it)),
  );
  return next;
}

// ---------------------------------------------------------------------------
// Tables
// ---------------------------------------------------------------------------

/** A table cell: row -1 is the header row. */
export interface CellPos {
  row: number;
  col: number;
}

/**
 * Where Tab (`next`) or Shift+Tab (`prev`) goes from a cell. Returns `append` at the very
 * last cell, so Tab there adds a row, and null before the first header cell.
 */
export function tableTabTarget(
  rowCount: number,
  colCount: number,
  from: CellPos,
  dir: 'next' | 'prev',
): CellPos | 'append' | null {
  if (colCount <= 0) return null;
  if (dir === 'next') {
    if (from.col < colCount - 1) return { row: from.row, col: from.col + 1 };
    if (from.row < rowCount - 1) return { row: from.row + 1, col: 0 };
    return 'append';
  }
  if (from.col > 0) return { row: from.row, col: from.col - 1 };
  if (from.row > -1) return { row: from.row - 1, col: colCount - 1 };
  return null;
}

/** Enter in a cell moves down a row in the same column, or adds a row from the last one. */
export function tableEnterTarget(rowCount: number, from: CellPos): CellPos | 'append' {
  if (from.row < rowCount - 1) return { row: from.row + 1, col: from.col };
  return 'append';
}

/** Adds an empty row at the end of a table. */
export function appendTableRow(blocks: DocBlock[], id: string): DocBlock[] | null {
  const idx = indexOf(blocks, id);
  const block = blocks[idx];
  if (!block || block.kind !== 'table') return null;
  const next = [...blocks];
  next[idx] = { ...block, rows: [...block.rows, block.headers.map(() => '')], dirty: true };
  return next;
}

/** Removes a column, keeping at least one. Its alignment goes with it. */
export function deleteTableColumn(blocks: DocBlock[], id: string, col: number): DocBlock[] | null {
  const idx = indexOf(blocks, id);
  const block = blocks[idx];
  if (!block || block.kind !== 'table' || block.headers.length < 2) return null;
  if (col < 0 || col >= block.headers.length) return null;
  const next = [...blocks];
  next[idx] = {
    ...block,
    headers: block.headers.filter((_, i) => i !== col),
    rows: block.rows.map((r) => r.filter((_, i) => i !== col)),
    ...(block.align ? { align: block.align.filter((_, i) => i !== col) } : {}),
    dirty: true,
  };
  return next;
}

/** Adds an empty column at the end of a table, with default alignment. */
export function appendTableColumn(blocks: DocBlock[], id: string): DocBlock[] | null {
  const idx = indexOf(blocks, id);
  const block = blocks[idx];
  if (!block || block.kind !== 'table') return null;
  const next = [...blocks];
  next[idx] = {
    ...block,
    headers: [...block.headers, ''],
    rows: block.rows.map((r) => [...r, '']),
    ...(block.align ? { align: [...block.align, null] } : {}),
    dirty: true,
  };
  return next;
}

/** Sets one column's alignment. */
export function setTableColumnAlign(
  blocks: DocBlock[],
  id: string,
  col: number,
  align: TableAlign,
): DocBlock[] | null {
  const idx = indexOf(blocks, id);
  const block = blocks[idx];
  if (!block || block.kind !== 'table' || col < 0 || col >= block.headers.length) return null;
  const current = block.headers.map((_, i) => block.align?.[i] ?? null);
  if (current[col] === align) return null;
  current[col] = align;
  const next = [...blocks];
  next[idx] = { ...block, align: current, dirty: true };
  return next;
}

// ---------------------------------------------------------------------------
// Leaving and clearing blocks
// ---------------------------------------------------------------------------

/** Adds an empty paragraph right after a block and puts the caret in it (⌘/Ctrl+Enter). */
export function exitBlockBelow(blocks: DocBlock[], id: string): BlockOpResult | null {
  const idx = indexOf(blocks, id);
  if (idx === -1) return null;
  const para = createDefaultBlock('paragraph');
  const next = [...blocks];
  next.splice(idx + 1, 0, para);
  return { blocks: next, focus: { blockId: para.id, offset: 0 } };
}

/**
 * Enter in a quote or locked section. Inside the text it makes a new line, as Shift+Enter
 * does; pressed again on the empty line at the end, it drops that line and leaves the block
 * for a new paragraph below. Returns null when Enter should just add a line.
 */
export function enterAtEndOfQuote(
  blocks: DocBlock[],
  id: string,
  caret: number,
): BlockOpResult | null {
  const idx = indexOf(blocks, id);
  const block = blocks[idx];
  if (!block || (block.kind !== 'blockquote' && block.kind !== 'human_lock' && block.kind !== 'callout' && block.kind !== 'toggle')) {
    return null;
  }
  if (caret !== block.text.length || !block.text.endsWith('\n')) return null;
  const para = createDefaultBlock('paragraph');
  const next = [...blocks];
  next.splice(idx, 1, { ...block, text: block.text.replace(/\r?\n$/, ''), dirty: true }, para);
  return { blocks: next, focus: { blockId: para.id, offset: 0 } };
}

/**
 * Backspace at the start of an empty heading, quote, locked section or code block turns it
 * into an empty paragraph in the same place, as in most block editors; a second Backspace
 * then removes it.
 */
export function clearBlockToParagraph(blocks: DocBlock[], id: string): BlockOpResult | null {
  const idx = indexOf(blocks, id);
  const block = blocks[idx];
  if (!block) return null;
  const empty =
    (block.kind === 'heading' ||
      block.kind === 'blockquote' ||
      block.kind === 'human_lock' ||
      block.kind === 'callout' ||
      block.kind === 'toggle') &&
    block.text === '' &&
    (block.kind !== 'callout' || block.title === '') &&
    (block.kind !== 'toggle' || block.summary === '')
      ? true
      : block.kind === 'code' && block.code === '';
  if (!empty) return null;
  const para = createDefaultBlock('paragraph');
  const next = [...blocks];
  next.splice(idx, 1, para);
  return { blocks: next, focus: { blockId: para.id, offset: 0 } };
}

/** Block kinds whose text the arrow keys can move into. */
export function isNavigableBlock(block: DocBlock): boolean {
  return (
    block.kind === 'heading' ||
    block.kind === 'paragraph' ||
    block.kind === 'blockquote' ||
    block.kind === 'callout' ||
    block.kind === 'toggle' ||
    block.kind === 'human_lock' ||
    block.kind === 'code' ||
    block.kind === 'list' ||
    block.kind === 'checklist' ||
    block.kind === 'table'
  );
}

/**
 * Where ArrowUp on the first line (`-1`) or ArrowDown on the last line (`1`) goes: the end
 * of the nearest block above, or the start of the nearest block below, skipping dividers,
 * images and diagrams. Null at the top or bottom of the page.
 */
export function adjacentFocusTarget(
  blocks: DocBlock[],
  id: string,
  dir: -1 | 1,
): FocusTarget | null {
  let i = indexOf(blocks, id) + dir;
  while (i >= 0 && i < blocks.length) {
    const b = blocks[i]!;
    if (isNavigableBlock(b)) {
      if (b.kind === 'list' || b.kind === 'checklist') {
        return {
          blockId: b.id,
          itemIndex: dir === -1 ? Math.max(0, b.items.length - 1) : 0,
          offset: dir === -1 ? 'end' : 0,
        };
      }
      if (b.kind === 'table') {
        return {
          blockId: b.id,
          cell: dir === -1 ? { row: b.rows.length - 1, col: 0 } : { row: -1, col: 0 },
          offset: dir === -1 ? 'end' : 0,
        };
      }
      return { blockId: b.id, offset: dir === -1 ? 'end' : 0 };
    }
    i += dir;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Duplicate and Turn into
// ---------------------------------------------------------------------------

/**
 * Copies a block just below itself. The copy keeps the original's Markdown as written, so
 * duplicating never reformats anything.
 */
export function duplicateBlock(blocks: DocBlock[], id: string): BlockOpResult | null {
  const idx = indexOf(blocks, id);
  const block = blocks[idx];
  if (!block) return null;
  const copy = structuredClone(block) as DocBlock;
  copy.id = genBlockId();
  const next = [...blocks];
  next.splice(idx + 1, 0, copy);
  return { blocks: next, focus: { blockId: copy.id, offset: 'end' } };
}

/** What `Turn into` offers. Headings carry their level. */
export type TurnIntoTarget =
  | { kind: 'paragraph' }
  | { kind: 'heading'; level: 1 | 2 | 3 }
  | { kind: 'list'; ordered: boolean }
  | { kind: 'checklist' }
  | { kind: 'blockquote' }
  | { kind: 'callout' }
  | { kind: 'toggle' }
  | { kind: 'code' };

/** Block kinds whose text can move to another kind. */
export const TURN_INTO_SOURCES: ReadonlySet<DocBlockKind> = new Set<DocBlockKind>([
  'paragraph',
  'heading',
  'list',
  'checklist',
  'blockquote',
  'callout',
  'toggle',
  'code',
]);

/** The block's text as lines, ready to become another kind. */
function textLinesOf(block: DocBlock): string[] {
  switch (block.kind) {
    case 'paragraph':
    case 'blockquote':
    case 'human_lock':
      return block.text.split(/\r?\n/);
    case 'heading':
      return [block.text];
    case 'callout':
      return [block.title, ...block.text.split(/\r?\n/)].filter((l, i) => i > 0 || l !== '');
    case 'toggle':
      return [block.summary, ...block.text.split(/\r?\n/)].filter((l, i) => i > 0 || l !== '');
    case 'code':
      return block.code.split(/\r?\n/);
    case 'list':
    case 'checklist':
      return block.items.map((it) => it.text);
    default:
      return [];
  }
}

function sameTarget(block: DocBlock, target: TurnIntoTarget): boolean {
  if (block.kind !== target.kind) return false;
  if (block.kind === 'heading' && target.kind === 'heading') return block.level === target.level;
  if (block.kind === 'list' && target.kind === 'list') return block.ordered === target.ordered;
  return true;
}

/**
 * Turns a text block into another kind, keeping its words: lines become list items and the
 * other way round, a heading takes the first line and the rest follows as a paragraph, and a
 * list toggles between bulleted and numbered while keeping its nesting and ticks.
 */
export function turnBlockInto(blocks: DocBlock[], id: string, target: TurnIntoTarget): BlockOpResult | null {
  const idx = indexOf(blocks, id);
  const block = blocks[idx];
  if (!block || !TURN_INTO_SOURCES.has(block.kind) || sameTarget(block, target)) return null;
  const lines = textLinesOf(block);
  const joined = lines.join('\n').replace(/\n+$/, '');
  const replacement: DocBlock[] = [];
  const keepItems = block.kind === 'list' || block.kind === 'checklist' ? block.items : null;

  switch (target.kind) {
    case 'paragraph':
      replacement.push({ id: block.id, kind: 'paragraph', text: joined, dirty: true });
      break;
    case 'heading': {
      const [first = '', ...rest] = lines;
      replacement.push({ id: block.id, kind: 'heading', level: target.level, text: first.trim(), dirty: true });
      const tail = rest.join('\n').trim();
      if (tail) replacement.push({ id: genBlockId(), kind: 'paragraph', text: tail, dirty: true });
      break;
    }
    case 'list': {
      const items = keepItems
        ? keepItems.map((it) => ({ text: it.text, indent: it.indent }))
        : lines.filter((l) => l.trim() !== '').map((l) => ({ text: l.trim(), indent: 0 }));
      replacement.push({
        id: block.id,
        kind: 'list',
        ordered: target.ordered,
        items: items.length > 0 ? items : [{ text: '', indent: 0 }],
        dirty: true,
      });
      break;
    }
    case 'checklist': {
      const items = keepItems
        ? keepItems.map((it) => ({ checked: 'checked' in it ? Boolean((it as ChecklistItem).checked) : false, text: it.text, indent: it.indent }))
        : lines.filter((l) => l.trim() !== '').map((l) => ({ checked: false, text: l.trim(), indent: 0 }));
      replacement.push({
        id: block.id,
        kind: 'checklist',
        items: items.length > 0 ? items : [{ checked: false, text: '', indent: 0 }],
        dirty: true,
      });
      break;
    }
    case 'blockquote':
      replacement.push({ id: block.id, kind: 'blockquote', text: joined, dirty: true });
      break;
    case 'callout':
      replacement.push({
        id: block.id,
        kind: 'callout',
        callout: block.kind === 'callout' ? block.callout : 'note',
        title: '',
        text: joined,
        dirty: true,
      });
      break;
    case 'toggle': {
      const [first = '', ...rest] = lines;
      replacement.push({ id: block.id, kind: 'toggle', summary: first.trim(), text: rest.join('\n').trim(), dirty: true });
      break;
    }
    case 'code':
      replacement.push({ id: block.id, kind: 'code', language: '', code: joined, dirty: true });
      break;
  }

  const next = [...blocks];
  next.splice(idx, 1, ...replacement);
  const first = replacement[0]!;
  const focus: FocusTarget =
    first.kind === 'list' || first.kind === 'checklist'
      ? { blockId: first.id, itemIndex: 0, offset: 'end' }
      : { blockId: first.id, offset: 'end' };
  return { blocks: next, focus };
}

/** Moves a block one place up or down (⌘/Ctrl+Shift+Arrow). Returns null at either end. */
export function moveBlockBy(blocks: DocBlock[], id: string, delta: -1 | 1): DocBlock[] | null {
  const idx = indexOf(blocks, id);
  const target = idx + delta;
  if (idx === -1 || target < 0 || target >= blocks.length) return null;
  const next = [...blocks];
  const [item] = next.splice(idx, 1);
  next.splice(target, 0, item!);
  return next;
}

// ---------------------------------------------------------------------------
// Paste
// ---------------------------------------------------------------------------

/**
 * Pastes blocks into a paragraph at the caret, as Notion does: the text before the caret joins
 * the first pasted paragraph, the text after it joins the last, and the blocks in between go
 * in as they are. An empty paragraph is simply replaced. The caret ends after the pasted text.
 */
export function insertPastedBlocks(
  blocks: DocBlock[],
  id: string,
  selStart: number,
  selEnd: number,
  pasted: DocBlock[],
): BlockOpResult | null {
  const idx = indexOf(blocks, id);
  const block = blocks[idx];
  if (!block || block.kind !== 'paragraph' || pasted.length === 0) return null;
  const start = Math.max(0, Math.min(selStart, selEnd, block.text.length));
  const end = Math.min(block.text.length, Math.max(selStart, selEnd));
  const before = block.text.slice(0, start);
  const after = block.text.slice(end);
  const items = pasted.map((b) => ({ ...b }));

  const first = items[0]!;
  if (before.trim()) {
    if (first.kind === 'paragraph') items[0] = { ...first, id: block.id, text: before + first.text, dirty: true };
    else items.unshift({ id: block.id, kind: 'paragraph', text: before.replace(/\s+$/, ''), dirty: true });
  }
  const lastIdx = items.length - 1;
  const last = items[lastIdx]!;
  let focus: FocusTarget;
  if (last.kind === 'paragraph') {
    focus = { blockId: last.id, offset: last.text.length };
    if (after) items[lastIdx] = { ...last, text: last.text + after, dirty: true };
  } else {
    focus =
      last.kind === 'list' || last.kind === 'checklist'
        ? { blockId: last.id, itemIndex: Math.max(0, last.items.length - 1), offset: 'end' }
        : { blockId: last.id, offset: 'end' };
    if (after.trim()) {
      const tail = createDefaultBlock('paragraph');
      if (tail.kind === 'paragraph') tail.text = after.replace(/^\s+/, '');
      items.push(tail);
    }
  }
  const next = [...blocks];
  next.splice(idx, 1, ...items);
  return { blocks: next, focus };
}

/** Lines pasted into a list or checklist item. */
export interface PastedItem {
  text: string;
  indent?: number;
  checked?: boolean;
}

/**
 * Pastes several lines into a list or checklist item: the first line goes in at the caret, and
 * each further line becomes an item below, at the pasted depth relative to the item.
 */
export function pasteIntoItems(
  blocks: DocBlock[],
  id: string,
  itemIndex: number,
  selStart: number,
  selEnd: number,
  lines: PastedItem[],
): BlockOpResult | null {
  const idx = indexOf(blocks, id);
  const block = blocks[idx];
  if (!block || (block.kind !== 'list' && block.kind !== 'checklist') || lines.length === 0) return null;
  const item = block.items[itemIndex];
  if (!item) return null;
  const start = Math.max(0, Math.min(selStart, selEnd, item.text.length));
  const end = Math.min(item.text.length, Math.max(selStart, selEnd));
  const before = item.text.slice(0, start);
  const after = item.text.slice(end);
  const base = clampIndent(item.indent);
  const baseRel = lines[0]!.indent ?? 0;
  const made: AnyItem[] = lines.map((line, k) => {
    const indent = k === 0 ? base : clampIndent(base + (line.indent ?? 0) - baseRel);
    const text = (k === 0 ? before : '') + line.text + (k === lines.length - 1 ? after : '');
    if (block.kind === 'list') {
      const { ordered } = item as ListItem;
      return { text, indent, ...(indent > 0 && ordered !== undefined ? { ordered } : {}) };
    }
    const checked = k === 0 ? (item as ChecklistItem).checked || Boolean(line.checked) : Boolean(line.checked);
    return { checked, text, indent };
  });
  // Keep each item within one level of the one above it.
  for (let k = 1; k < made.length; k += 1) made[k]!.indent = Math.min(made[k]!.indent, made[k - 1]!.indent + 1);
  const items: AnyItem[] = [...block.items];
  items.splice(itemIndex, 1, ...made);
  const next = [...blocks];
  next[idx] = withItems(block, items);
  const lastIndex = itemIndex + made.length - 1;
  const caret = made[made.length - 1]!.text.length - after.length;
  return { blocks: next, focus: { blockId: id, itemIndex: lastIndex, offset: caret } };
}

/**
 * Pastes a grid (from a spreadsheet or a table) into a table starting at a cell, adding rows
 * and columns as needed. Row -1 is the header row.
 */
export function pasteTableGrid(blocks: DocBlock[], id: string, at: CellPos, grid: string[][]): BlockOpResult | null {
  const idx = indexOf(blocks, id);
  const block = blocks[idx];
  if (!block || block.kind !== 'table' || grid.length === 0) return null;
  let headers = [...block.headers];
  let rows = block.rows.map((r) => [...r]);
  let align = block.align ? [...block.align] : undefined;
  const width = Math.max(...grid.map((r) => r.length));
  const needCols = at.col + width;
  while (headers.length < needCols) {
    headers.push('');
    rows = rows.map((r) => [...r, '']);
    if (align) align = [...align, null];
  }
  const lastRow = at.row + grid.length - 1;
  while (rows.length - 1 < lastRow) rows.push(headers.map(() => ''));
  grid.forEach((cells, r) => {
    const rowIdx = at.row + r;
    cells.forEach((cell, c) => {
      const col = at.col + c;
      if (rowIdx === -1) headers[col] = cell;
      else rows[rowIdx]![col] = cell;
    });
  });
  headers = headers.map((h) => h ?? '');
  const next = [...blocks];
  next[idx] = { ...block, headers, rows, ...(align ? { align } : {}), dirty: true };
  return {
    blocks: next,
    focus: { blockId: id, cell: { row: lastRow, col: at.col + (grid[grid.length - 1]!.length - 1) }, offset: 'end' },
  };
}

// ---------------------------------------------------------------------------
// Splitting formatted fields (the text before and after the caret, as Markdown)
// ---------------------------------------------------------------------------

/** Enter in a formatted paragraph: `before` stays, `after` moves to a new paragraph below. */
export function splitParagraphTexts(blocks: DocBlock[], id: string, before: string, after: string): BlockOpResult | null {
  const idx = indexOf(blocks, id);
  const block = blocks[idx];
  if (!block || block.kind !== 'paragraph') return null;
  const created = createDefaultBlock('paragraph');
  if (created.kind !== 'paragraph') return null;
  created.text = after;
  const next = [...blocks];
  next.splice(idx, 1, { ...block, text: before, dirty: true }, created);
  return { blocks: next, focus: { blockId: created.id, offset: 0 } };
}

/**
 * Enter in a formatted list or to-do item. An empty item steps out a level or leaves the list,
 * as `enterInItem` does; otherwise `before` stays and `after` starts a new item below.
 */
export function splitItemTexts(
  blocks: DocBlock[],
  id: string,
  itemIndex: number,
  before: string,
  after: string,
): BlockOpResult | null {
  const idx = indexOf(blocks, id);
  const block = blocks[idx];
  if (!block || (block.kind !== 'list' && block.kind !== 'checklist')) return null;
  const item = block.items[itemIndex];
  if (!item) return null;
  if (item.text === '') return enterInItem(blocks, id, itemIndex, 0);
  const items: AnyItem[] = [...block.items];
  items.splice(itemIndex, 1, { ...item, text: before });
  items.splice(itemIndex + 1, 0, emptyItemLike(block, item, after));
  const next = [...blocks];
  next[idx] = withItems(block, items);
  return { blocks: next, focus: { blockId: id, itemIndex: itemIndex + 1, offset: 0 } };
}

/* ------------------------------------------------------------------ */
/* Tables: insert, move and delete rows and columns at any position.  */
/* ------------------------------------------------------------------ */

function withTable(
  blocks: DocBlock[],
  id: string,
  edit: (t: Extract<DocBlock, { kind: 'table' }>) => Extract<DocBlock, { kind: 'table' }> | null,
): DocBlock[] | null {
  const idx = indexOf(blocks, id);
  const block = blocks[idx];
  if (!block || block.kind !== 'table') return null;
  const edited = edit(block);
  if (!edited) return null;
  const next = [...blocks];
  next[idx] = { ...edited, dirty: true };
  return next;
}

function moveItem<T>(list: readonly T[], from: number, to: number): T[] {
  const next = [...list];
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item as T);
  return next;
}

/** Inserts an empty body row at `at` (0 = first body row). */
export function insertTableRow(blocks: DocBlock[], id: string, at: number): DocBlock[] | null {
  return withTable(blocks, id, (t) => {
    if (at < 0 || at > t.rows.length) return null;
    const rows = [...t.rows];
    rows.splice(at, 0, t.headers.map(() => ''));
    return { ...t, rows };
  });
}

/** Removes a body row, keeping at least one. */
export function deleteTableRow(blocks: DocBlock[], id: string, row: number): DocBlock[] | null {
  return withTable(blocks, id, (t) => {
    if (t.rows.length < 2 || row < 0 || row >= t.rows.length) return null;
    return { ...t, rows: t.rows.filter((_, i) => i !== row) };
  });
}

/** Moves a body row up or down by one. */
export function moveTableRow(blocks: DocBlock[], id: string, row: number, delta: -1 | 1): DocBlock[] | null {
  return withTable(blocks, id, (t) => {
    const to = row + delta;
    if (row < 0 || row >= t.rows.length || to < 0 || to >= t.rows.length) return null;
    return { ...t, rows: moveItem(t.rows, row, to) };
  });
}

/** Inserts an empty column at `at`, with default alignment. */
export function insertTableColumn(blocks: DocBlock[], id: string, at: number): DocBlock[] | null {
  return withTable(blocks, id, (t) => {
    if (at < 0 || at > t.headers.length) return null;
    const insert = <T,>(list: readonly T[], value: T): T[] => {
      const next = [...list];
      next.splice(at, 0, value);
      return next;
    };
    return {
      ...t,
      headers: insert(t.headers, ''),
      rows: t.rows.map((r) => insert(r, '')),
      ...(t.align ? { align: insert(t.align, null as TableAlign) } : {}),
    };
  });
}

/** Moves a column left or right by one, with its cells and alignment. */
export function moveTableColumn(blocks: DocBlock[], id: string, col: number, delta: -1 | 1): DocBlock[] | null {
  return withTable(blocks, id, (t) => {
    const to = col + delta;
    if (col < 0 || col >= t.headers.length || to < 0 || to >= t.headers.length) return null;
    return {
      ...t,
      headers: moveItem(t.headers, col, to),
      rows: t.rows.map((r) => moveItem(r, col, to)),
      ...(t.align ? { align: moveItem(t.align, col, to) } : {}),
    };
  });
}

/* ------------------------------------------------------------------ */
/* Code blocks: indentation that works like a code editor.            */
/* ------------------------------------------------------------------ */

export interface TextEdit {
  text: string;
  selectionStart: number;
  selectionEnd: number;
}

/**
 * The indent unit a code block already uses: a tab if any line starts with one, else the
 * step its space indents share (2 or 4; deeper runs like 8 count as 4), else two spaces.
 */
export function detectIndentUnit(code: string): string {
  const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b));
  let step = 0;
  for (const line of code.split('\n')) {
    if (line.startsWith('\t')) return '\t';
    const spaces = /^( +)\S/.exec(line)?.[1]?.length ?? 0;
    if (spaces > 0) step = gcd(step, spaces);
  }
  if (step === 0 || step === 1) return '  ';
  if (step % 4 === 0) return '    ';
  if (step % 2 === 0) return '  ';
  return step <= 8 ? ' '.repeat(step) : '  ';
}

/**
 * Tab and Shift+Tab in a code block. With no selection, Tab inserts one indent unit at the
 * caret. With a selection, or with Shift, every line the selection touches is indented or
 * outdented, and the selection grows or shrinks with it.
 */
export function indentCodeLines(
  text: string,
  selectionStart: number,
  selectionEnd: number,
  unit: string,
  outdent: boolean,
): TextEdit {
  const start = Math.min(selectionStart, selectionEnd);
  const end = Math.max(selectionStart, selectionEnd);
  if (!outdent && start === end) {
    return {
      text: text.slice(0, start) + unit + text.slice(end),
      selectionStart: start + unit.length,
      selectionEnd: start + unit.length,
    };
  }
  const lineStart = text.lastIndexOf('\n', start - 1) + 1;
  // A selection that ends right at the start of a line doesn't take that line along.
  const lastLineEnd = end > start && text[end - 1] === '\n' ? end - 1 : end;
  const blockEndIdx = text.indexOf('\n', lastLineEnd);
  const blockEnd = blockEndIdx === -1 ? text.length : blockEndIdx;
  const lines = text.slice(lineStart, blockEnd).split('\n');
  let newStart = start;
  let newEnd = end;
  let offset = lineStart;
  const out = lines.map((line, i) => {
    const lineBegin = offset;
    offset += line.length + 1;
    if (!outdent) {
      if (line.length === 0 && lines.length > 1) return line;
      if (start > lineBegin) newStart += unit.length;
      if (end > lineBegin || i === 0) newEnd += unit.length;
      return unit + line;
    }
    let remove = 0;
    if (line.startsWith('\t')) remove = 1;
    else {
      const width = unit === '\t' ? 4 : unit.length;
      while (remove < width && line[remove] === ' ') remove += 1;
    }
    if (remove === 0) return line;
    const caretIn = (pos: number) => (pos > lineBegin ? Math.min(remove, pos - lineBegin) : 0);
    newStart -= lineBegin <= start ? caretIn(start) : 0;
    newEnd -= lineBegin <= end ? caretIn(end) : 0;
    return line.slice(remove);
  });
  if (outdent && start === end) newEnd = newStart;
  return {
    text: text.slice(0, lineStart) + out.join('\n') + text.slice(blockEnd),
    selectionStart: Math.max(lineStart, newStart),
    selectionEnd: Math.max(lineStart, newEnd),
  };
}

/** Enter in a code block: a new line that keeps the current line's indentation. */
export function newlineKeepingIndent(text: string, selectionStart: number, selectionEnd: number): TextEdit {
  const start = Math.min(selectionStart, selectionEnd);
  const end = Math.max(selectionStart, selectionEnd);
  const lineStart = text.lastIndexOf('\n', start - 1) + 1;
  const indent = /^[ \t]*/.exec(text.slice(lineStart, start))?.[0] ?? '';
  const insert = `\n${indent}`;
  return {
    text: text.slice(0, start) + insert + text.slice(end),
    selectionStart: start + insert.length,
    selectionEnd: start + insert.length,
  };
}
