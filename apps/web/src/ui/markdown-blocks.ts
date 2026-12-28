export type DocBlockKind =
  | 'heading'
  | 'paragraph'
  | 'checklist'
  | 'list'
  | 'table'
  | 'blockquote'
  | 'code'
  | 'mermaid'
  | 'human_lock'
  | 'image'
  | 'divider'
  | 'callout'
  | 'toggle';

/** GitHub alert kinds, the same five the reader draws as callouts. */
export const CALLOUT_BLOCK_KINDS = ['note', 'tip', 'important', 'warning', 'caution'] as const;
export type CalloutBlockKind = (typeof CALLOUT_BLOCK_KINDS)[number];

/** Deepest nesting the editor offers: levels 0 to 3, so four levels in all. */
export const MAX_LIST_INDENT = 3;

export type HeadingLevel = 1 | 2 | 3 | 4 | 5 | 6;

/** Column alignment from a GFM table's separator row (`:---`, `:---:`, `---:`); null is the default. */
export type TableAlign = 'left' | 'center' | 'right' | null;

export interface ChecklistItem {
  checked: boolean;
  text: string;
  /** Nesting depth, 0 for top level. Written as two spaces per level. */
  indent: number;
}

export interface ListItem {
  text: string;
  /** Nesting depth, 0 for top level. */
  indent: number;
  /** Numbered (true) or bulleted (false), for a nested item that differs from the list it is in. */
  ordered?: boolean;
}

/** Whether an item shows a number. Top-level items always follow their list. */
export function isOrderedItem(item: { indent: number; ordered?: boolean }, listOrdered: boolean): boolean {
  return clampIndent(item.indent) === 0 ? listOrdered : (item.ordered ?? listOrdered);
}

/**
 * What stood between a block and the one before it, so a page keeps its own spacing. Blank lines
 * carry meaning in Markdown (`Title` right above `---` is a heading, a list right under an item is
 * nested), so they are written back as they were while the two blocks are still neighbours.
 */
export interface BlockGap {
  text: string;
  /** Source and kind of the block before, and the kind this block was read as. */
  after: string;
  afterKind: DocBlockKind;
  kind: DocBlockKind;
}

export type DocBlock =
  | {
      id: string;
      kind: 'heading';
      level: HeadingLevel;
      text: string;
      rawSource?: string;
      gap?: BlockGap;
      dirty?: boolean;
    }
  | {
      id: string;
      kind: 'paragraph';
      text: string;
      rawSource?: string;
      gap?: BlockGap;
      dirty?: boolean;
    }
  | {
      id: string;
      kind: 'checklist';
      items: ChecklistItem[];
      rawSource?: string;
      gap?: BlockGap;
      dirty?: boolean;
    }
  | {
      id: string;
      kind: 'list';
      ordered: boolean;
      /** First number of a numbered list, when it isn't 1. */
      start?: number;
      items: ListItem[];
      rawSource?: string;
      gap?: BlockGap;
      dirty?: boolean;
    }
  | {
      id: string;
      kind: 'table';
      headers: string[];
      rows: string[][];
      /** One entry per column; missing entries mean default alignment. */
      align?: TableAlign[];
      rawSource?: string;
      gap?: BlockGap;
      dirty?: boolean;
    }
  | {
      id: string;
      kind: 'blockquote';
      text: string;
      rawSource?: string;
      gap?: BlockGap;
      dirty?: boolean;
    }
  | {
      id: string;
      kind: 'code';
      language: string;
      code: string;
      /** The fence the block was written with (```` ``` ````, `~~~`, or longer), kept on save. */
      fence?: string;
      rawSource?: string;
      gap?: BlockGap;
      dirty?: boolean;
    }
  | {
      id: string;
      kind: 'mermaid';
      chart: string;
      fence?: string;
      rawSource?: string;
      gap?: BlockGap;
      dirty?: boolean;
    }
  | {
      id: string;
      kind: 'human_lock';
      text: string;
      /** Preserves whether the block used `distral:lock` or legacy `human:lock` on round-trip. */
      lockTag?: 'distral:lock' | 'human:lock';
      rawSource?: string;
      gap?: BlockGap;
      dirty?: boolean;
    }
  | {
      id: string;
      kind: 'image';
      alt: string;
      src: string;
      /** Optional Markdown image title (`![alt](src "title")`), shown on hover. */
      title?: string;
      /**
       * Display width in pixels. Markdown has no image size, so a sized image is written as
       * an HTML `<img>` line, which GitHub and most Markdown readers also show at that size.
       */
      width?: number;
      rawSource?: string;
      gap?: BlockGap;
      dirty?: boolean;
    }
  | {
      id: string;
      kind: 'divider';
      rawSource?: string;
      gap?: BlockGap;
      dirty?: boolean;
    }
  | {
      id: string;
      kind: 'callout';
      /** Which alert: `> [!NOTE]`, `> [!TIP]` and so on. */
      callout: CalloutBlockKind;
      /** Text after the marker on its line (Obsidian-style title); empty uses the kind's name. */
      title: string;
      text: string;
      rawSource?: string;
      gap?: BlockGap;
      dirty?: boolean;
    }
  | {
      id: string;
      kind: 'toggle';
      /** The always-visible line (`<summary>`), as plain text. */
      summary: string;
      /** Markdown shown when the toggle is open. */
      text: string;
      rawSource?: string;
      gap?: BlockGap;
      dirty?: boolean;
    };

let nextBlockSeq = 1;
export function genBlockId(): string {
  nextBlockSeq += 1;
  return `blk_${nextBlockSeq}`;
}

/**
 * A new, empty block of a kind. Blocks start blank, with hints shown as placeholders in the
 * editor, so nothing is saved that the writer didn't type. Diagrams are the exception: an
 * empty Mermaid source can't be drawn, so they start from a small chart to edit.
 */
export function createDefaultBlock(kind: DocBlockKind): DocBlock {
  const id = genBlockId();
  switch (kind) {
    case 'heading':
      return { id, kind: 'heading', level: 2, text: '', dirty: true };
    case 'paragraph':
      return { id, kind: 'paragraph', text: '', dirty: true };
    case 'checklist':
      return { id, kind: 'checklist', items: [{ checked: false, text: '', indent: 0 }], dirty: true };
    case 'list':
      return { id, kind: 'list', ordered: false, items: [{ text: '', indent: 0 }], dirty: true };
    case 'table':
      return {
        id,
        kind: 'table',
        headers: ['', '', ''],
        rows: [
          ['', '', ''],
          ['', '', ''],
        ],
        dirty: true,
      };
    case 'blockquote':
      return { id, kind: 'blockquote', text: '', dirty: true };
    case 'code':
      return { id, kind: 'code', language: '', code: '', dirty: true };
    case 'mermaid':
      return {
        id,
        kind: 'mermaid',
        chart: 'flowchart LR\n  A["Client"] --> B["Service"]',
        dirty: true,
      };
    case 'human_lock':
      return { id, kind: 'human_lock', text: '', lockTag: 'distral:lock', dirty: true };
    case 'image':
      return { id, kind: 'image', alt: '', src: '', dirty: true };
    case 'divider':
      return { id, kind: 'divider', dirty: true };
    case 'callout':
      return { id, kind: 'callout', callout: 'note', title: '', text: '', dirty: true };
    case 'toggle':
      return { id, kind: 'toggle', summary: '', text: '', dirty: true };
  }
}

const CALLOUT_LINE = /^\[!(note|tip|important|warning|caution)\][ \t]*(.*)$/i;

/** Reads `[!NOTE] Title` from a quote's first line. */
export function matchCalloutLine(line: string): { callout: CalloutBlockKind; title: string } | null {
  const m = line.match(CALLOUT_LINE);
  if (!m) return null;
  return { callout: m[1]!.toLowerCase() as CalloutBlockKind, title: m[2]!.trim() };
}

function escapeSummary(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\r?\n/g, ' ');
}

const SUMMARY_ENTITIES: Record<string, string> = { lt: '<', gt: '>', quot: '"', '#39': "'", amp: '&' };

/**
 * A `<summary>`'s text as the editor shows it: tags removed until none are left (so a
 * nested `<scr<b>ipt>` can't reassemble one), then entities decoded in a single pass. The
 * result is only ever shown as plain text and escaped again when written back.
 */
function unescapeSummary(html: string): string {
  let text = html;
  for (let prev = ''; prev !== text; ) {
    prev = text;
    text = text.replace(/<[^>]*>/g, '');
  }
  return text.replace(/&(lt|gt|quot|#39|amp);/g, (_, name: string) => SUMMARY_ENTITIES[name] ?? '');
}

const DETAILS_OPEN = /^\s*<details(\s[^>]*)?>\s*(.*)$/i;
const DETAILS_CLOSE = /<\/details>\s*$/i;

/**
 * Splits a GFM table row into cell texts. A `|` after an odd number of backslashes is part of the
 * cell (as in `marked`); one backslash of that escape is removed, so `escapeTableCell` and this
 * round-trip a cell's text.
 */
export function splitTableRow(line: string): string[] {
  let text = line.trim();
  if (text.startsWith('|')) text = text.slice(1);
  if (text.endsWith('|') && !isEscapedPipe(text, text.length - 1)) text = text.slice(0, -1);
  const cells: string[] = [];
  let cell = '';
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!;
    if (ch === '|') {
      if (isEscapedPipe(text, i)) {
        cell = cell.slice(0, -1) + '|';
      } else {
        cells.push(cell.trim());
        cell = '';
      }
      continue;
    }
    cell += ch;
  }
  cells.push(cell.trim());
  return cells;
}

/** True when the `|` at `index` follows an odd number of backslashes. */
function isEscapedPipe(text: string, index: number): boolean {
  let backslashes = 0;
  for (let j = index - 1; j >= 0 && text[j] === '\\'; j -= 1) backslashes += 1;
  return backslashes % 2 === 1;
}

/**
 * A cell's text, ready for a GFM table row: every `|` that would end the cell gets a backslash.
 * Backslashes are counted, not doubled: a cell's other backslashes are Markdown escapes that
 * must keep their meaning, and a `|` already after an odd number of them is already escaped.
 */
export function escapeTableCell(text: string): string {
  let out = '';
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!;
    if (ch === '|' && !isEscapedPipe(text, i)) out += '\\';
    else if (ch === '\n' || ch === '\r') {
      out += ' ';
      continue;
    }
    out += ch;
  }
  return out;
}

function isTableSeparator(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes('|')) return false;
  const cells = splitTableRow(trimmed);
  return cells.length > 0 && cells.every((c) => /^:?-+:?$/.test(c));
}

/** Reads each column's alignment from a separator row. */
export function parseTableAlign(separator: string, columns: number): TableAlign[] {
  const cells = splitTableRow(separator);
  return Array.from({ length: columns }, (_, i) => {
    const c = cells[i] ?? '';
    const left = c.startsWith(':');
    const right = c.endsWith(':');
    if (left && right) return 'center';
    if (right) return 'right';
    if (left) return 'left';
    return null;
  });
}

function separatorCell(align: TableAlign | undefined): string {
  switch (align) {
    case 'left':
      return ':---';
    case 'center':
      return ':---:';
    case 'right':
      return '---:';
    default:
      return '---';
  }
}

/** The next alignment when the column's alignment button is pressed: default, left, center, right. */
export function nextTableAlign(align: TableAlign | undefined): TableAlign {
  switch (align ?? null) {
    case null:
      return 'left';
    case 'left':
      return 'center';
    case 'center':
      return 'right';
    default:
      return null;
  }
}

/**
 * An opening code fence: three or more backticks or tildes, and for backticks no backtick after.
 * Any indentation is accepted, as before, so fences nested in list items still read as code.
 */
const FENCE_OPEN = /^(\s*)(`{3,}|~{3,})(.*)$/;

export function matchFenceOpen(line: string): { fence: string; info: string } | null {
  const m = line.match(FENCE_OPEN);
  if (!m) return null;
  const fence = m[2]!;
  const info = m[3]!;
  if (fence[0] === '`' && info.includes('`')) return null;
  return { fence, info: info.trim() };
}

/** True when `line` closes a block opened with `fence`: same character, at least as long, nothing after. */
export function isFenceClose(line: string, fence: string): boolean {
  const m = line.match(/^\s*(`{3,}|~{3,})\s*$/);
  return Boolean(m && m[1]![0] === fence[0] && m[1]!.length >= fence.length);
}

/**
 * The fence to write a code block with: the one it was read with when that still works,
 * otherwise one longer than the longest line in the code that would close it early.
 */
export function fenceFor(code: string, preferred = '```'): string {
  let longest = 0;
  for (const line of code.split(/\r?\n/)) {
    const m = line.match(/^\s*(`{3,}|~{3,})\s*$/);
    if (m && m[1]![0] === preferred[0]) longest = Math.max(longest, m[1]!.length);
  }
  if (longest < preferred.length) return preferred;
  return preferred[0]!.repeat(Math.max(3, longest + 1));
}

/**
 * A standalone Markdown image line: `![alt](src "title")`. Alt and title may contain
 * backslash escapes; src may be empty, or wrapped in `<...>` when it has spaces.
 */
const IMAGE_LINE_REGEX =
  /^\s*!\[((?:\\.|[^\]\\])*)\]\(\s*(<[^>\n]*>|[^)\s]*)(?:\s+"((?:\\.|[^"\\])*)")?\s*\)\s*$/;

function unescapeMarkdown(text: string): string {
  return text.replace(/\\([\\\[\]"()<>])/g, '$1');
}

function escapeImageAlt(alt: string): string {
  return alt.replace(/[\\\[\]]/g, (ch) => `\\${ch}`).replace(/\r?\n/g, ' ');
}

function escapeImageTitle(title: string): string {
  return title.replace(/[\\"]/g, (ch) => `\\${ch}`).replace(/\r?\n/g, ' ');
}

function formatImageSrc(src: string): string {
  return /[\s()<>]/.test(src) ? `<${src.replace(/[<>]/g, encodeURIComponent)}>` : src;
}

/** Widths the image size menu offers, in pixels. Full width is no width at all. */
export const IMAGE_WIDTHS = [240, 400, 640] as const;

const HTML_IMAGE_LINE_REGEX = /^\s*<img((?:\s+[a-zA-Z-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*\/?>\s*$/;
const HTML_ATTR_REGEX = /([a-zA-Z-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;

function decodeHtmlAttr(value: string): string {
  return value.replace(/&(amp|quot|lt|gt|#39|apos);/g, (_, name: string) =>
    ({ amp: '&', quot: '"', lt: '<', gt: '>', '#39': "'", apos: "'" })[name] ?? _,
  );
}

function encodeHtmlAttr(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/**
 * A standalone `<img>` line the editor can own: only src, alt, title and a pixel width,
 * so nothing it doesn't show (a height, a class, a style) is lost when it is rewritten.
 * Anything else stays as written in a paragraph.
 */
export function parseHtmlImageLine(line: string): { src: string; alt: string; title?: string; width?: number } | null {
  const match = HTML_IMAGE_LINE_REGEX.exec(line);
  if (!match) return null;
  const attrs = new Map<string, string>();
  for (const m of (match[1] ?? '').matchAll(HTML_ATTR_REGEX)) {
    const name = (m[1] ?? '').toLowerCase();
    if (attrs.has(name)) return null;
    attrs.set(name, decodeHtmlAttr(m[2] ?? m[3] ?? ''));
  }
  for (const name of attrs.keys()) if (!['src', 'alt', 'title', 'width'].includes(name)) return null;
  const src = attrs.get('src');
  if (!src) return null;
  const widthText = attrs.get('width');
  if (widthText !== undefined && !/^[1-9]\d{0,4}$/.test(widthText)) return null;
  return {
    src,
    alt: attrs.get('alt') ?? '',
    ...(attrs.has('title') ? { title: attrs.get('title') } : {}),
    ...(widthText !== undefined ? { width: Number(widthText) } : {}),
  };
}

/** Serializes an image block, keeping its title and any alt text typed before an image was chosen. */
export function serializeImageMarkdown(block: { alt: string; src: string; title?: string; width?: number }): string {
  const src = block.src.trim();
  const title = block.title?.trim() ?? '';
  if (!src && !block.alt.trim() && !title) return '';
  if (src && block.width && block.width > 0) {
    const titleAttr = title ? ` title="${encodeHtmlAttr(title)}"` : '';
    return `<img src="${encodeHtmlAttr(src)}" alt="${encodeHtmlAttr(block.alt.replace(/\r?\n/g, ' '))}"${titleAttr} width="${Math.round(block.width)}">`;
  }
  const titlePart = title ? ` "${escapeImageTitle(title)}"` : '';
  return `![${escapeImageAlt(block.alt)}](${formatImageSrc(src)}${titlePart})`;
}

/** Columns of leading whitespace, with tabs to the next multiple of four as in CommonMark. */
function leadingColumns(line: string): number {
  let col = 0;
  for (const ch of line) {
    if (ch === ' ') col += 1;
    else if (ch === '\t') col += 4 - (col % 4);
    else break;
  }
  return col;
}

/**
 * Turns the leading columns of consecutive list lines into nesting levels. A line indented
 * past the one before starts a deeper level; a line back at an earlier column returns to it.
 */
function createIndentTracker(): (line: string) => number {
  const stack: number[] = [];
  return (line: string) => {
    const col = leadingColumns(line);
    while (stack.length > 0 && col < stack[stack.length - 1]!) stack.pop();
    if (stack.length === 0 || col > stack[stack.length - 1]!) stack.push(col);
    return Math.min(stack.length - 1, MAX_LIST_INDENT);
  };
}

/** Clamps a nesting level to what the editor supports. */
export function clampIndent(indent: number | undefined): number {
  if (!Number.isFinite(indent)) return 0;
  return Math.max(0, Math.min(MAX_LIST_INDENT, Math.trunc(indent as number)));
}

const BULLET_GLYPHS = ['•', '◦', '▪', '▫'];

/**
 * What the editor shows before each list item: `1.`, `2.` (counted per level, restarting
 * under each parent) for numbered lists, and a bullet that changes with depth otherwise.
 */
export function listItemMarkers(
  items: ReadonlyArray<{ indent: number; ordered?: boolean }>,
  ordered: boolean,
  start = 1,
): string[] {
  const counters: number[] = [start - 1];
  return items.map((item) => {
    const level = clampIndent(item.indent);
    if (!isOrderedItem(item, ordered)) {
      // A bullet ends the numbering at its level, so numbers after it begin a new list.
      if (level > 0) counters.length = Math.min(counters.length, level);
      return BULLET_GLYPHS[level % BULLET_GLYPHS.length]!;
    }
    counters.length = Math.min(counters.length, level + 1);
    for (let l = 0; l < level; l += 1) counters[l] ??= 1;
    counters[level] = (counters[level] ?? 0) + 1;
    return `${counters[level]}.`;
  });
}

function serializeListItems(items: ReadonlyArray<ListItem>, ordered: boolean, start = 1): string {
  const numbered = items.map((it) => isOrderedItem(it, ordered));
  if (!numbered.some(Boolean)) {
    return items.map((it) => `${'  '.repeat(clampIndent(it.indent))}- ${it.text}`).join('\n');
  }
  // A nested numbered item has to start where its parent's text starts (`1. ` is three columns,
  // `10. ` four), or CommonMark reads it as a sibling. So depth sets the column, not two spaces.
  const markers = listItemMarkers(items, ordered, start);
  const contentCols: number[] = [];
  return items
    .map((it, idx) => {
      let level = clampIndent(it.indent);
      if (level > contentCols.length) level = contentCols.length;
      const col = level === 0 ? 0 : contentCols[level - 1]!;
      const marker = numbered[idx] ? `${markers[idx]} ` : '- ';
      contentCols.length = level;
      contentCols[level] = col + marker.length;
      return `${' '.repeat(col)}${marker}${it.text}`;
    })
    .join('\n');
}

function startsStructuralBlock(lines: string[], idx: number): boolean {
  const line = lines[idx] ?? '';
  if (!line.trim()) return true;
  if (/^\s*<!--\s*(?:distral:lock|human:lock)\s*-->/.test(line)) return true;
  if (DETAILS_OPEN.test(line)) return true;
  if (matchFenceOpen(line)) return true;
  if (IMAGE_LINE_REGEX.test(line)) return true;
  if (/^\s*(---+|\*\*\*+)\s*$/.test(line)) return true;
  if (/^\s*(#{1,6})\s+/.test(line)) return true;
  if (/^\s*[-*]\s+\[([ xX])\]\s*/.test(line)) return true;
  if (/^\s*[-*]\s+/.test(line)) return true;
  if (/^\s*\d+\.\s+/.test(line)) return true;
  if (/^\s*>/.test(line)) return true;
  if (line.includes('|') && idx + 1 < lines.length && isTableSeparator(lines[idx + 1]!)) {
    return true;
  }
  return false;
}

export function parseMarkdownBlocks(markdown: string): DocBlock[] {
  const lines = markdown.split(/\r?\n/);
  const blocks: DocBlock[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i]!;
    if (!line.trim()) {
      i += 1;
      continue;
    }

    // 1. Human / Distral Lock block
    const lockOpen = line.match(/^\s*<!--\s*(distral:lock|human:lock)\s*-->/);
    if (lockOpen) {
      const lockTag = lockOpen[1] as 'distral:lock' | 'human:lock';
      const closeRe = lockTag === 'distral:lock' ? /<!--\s*\/distral:lock\s*-->/ : /<!--\s*\/human:lock\s*-->/;
      const start = i;
      i += 1;
      const inner: string[] = [];
      while (i < lines.length && !closeRe.test(lines[i]!)) {
        inner.push(lines[i]!);
        i += 1;
      }
      if (i < lines.length) i += 1;
      const rawSource = lines.slice(start, i).join('\n');
      blocks.push({
        id: genBlockId(),
        kind: 'human_lock',
        lockTag,
        text: inner
          .join('\n')
          .replace(/^\n+/, '')
          .replace(/\n+$/, ''),
        rawSource,
      });
      continue;
    }

    // 1.5 Toggle: <details><summary>…</summary> … </details>, nested toggles kept inside
    const detailsOpen = line.match(DETAILS_OPEN);
    if (detailsOpen) {
      const start = i;
      let depth = 0;
      let end = -1;
      for (let k = i; k < lines.length; k += 1) {
        const l = lines[k]!;
        depth += (l.match(/<details[\s>]/gi) ?? []).length;
        depth -= (l.match(/<\/details>/gi) ?? []).length;
        if (depth <= 0) {
          end = k;
          break;
        }
      }
      if (end !== -1 && DETAILS_CLOSE.test(lines[end]!)) {
        let inner = lines.slice(start, end + 1).join('\n');
        inner = inner.replace(/^\s*<details(\s[^>]*)?>/i, '').replace(/<\/details>\s*$/i, '');
        const sm = inner.match(/^\s*<summary(?:\s[^>]*)?>([\s\S]*?)<\/summary>/i);
        const summary = sm ? unescapeSummary(sm[1]!).trim() : '';
        const body = (sm ? inner.slice(sm[0].length) : inner).replace(/^\s*\n/, '').replace(/\n\s*$/, '');
        blocks.push({
          id: genBlockId(),
          kind: 'toggle',
          summary,
          text: body.replace(/^\n+/, '').replace(/\n+$/, ''),
          rawSource: lines.slice(start, end + 1).join('\n'),
        });
        i = end + 1;
        continue;
      }
    }

    // 2. Code / Mermaid Fence (``` or ~~~, three or more)
    const fenceOpen = matchFenceOpen(line);
    if (fenceOpen) {
      const start = i;
      const lang = fenceOpen.info.split(/\s+/)[0] ?? '';
      i += 1;
      const bodyLines: string[] = [];
      while (i < lines.length && !isFenceClose(lines[i]!, fenceOpen.fence)) {
        bodyLines.push(lines[i]!);
        i += 1;
      }
      if (i < lines.length) i += 1;
      const rawSource = lines.slice(start, i).join('\n');
      const fence = fenceOpen.fence;
      if (lang.toLowerCase() === 'mermaid') {
        blocks.push({
          id: genBlockId(),
          kind: 'mermaid',
          chart: bodyLines.join('\n'),
          ...(fence !== '```' ? { fence } : {}),
          rawSource,
        });
      } else {
        blocks.push({
          id: genBlockId(),
          kind: 'code',
          language: fenceOpen.info,
          code: bodyLines.join('\n'),
          ...(fence !== '```' ? { fence } : {}),
          rawSource,
        });
      }
      continue;
    }

    // 3. Divider
    if (/^\s*(---+|\*\*\*+)\s*$/.test(line)) {
      blocks.push({
        id: genBlockId(),
        kind: 'divider',
        rawSource: line,
      });
      i += 1;
      continue;
    }

    // 3.5 Standalone Image
    const imageMatch = line.match(IMAGE_LINE_REGEX);
    if (imageMatch) {
      blocks.push({
        id: genBlockId(),
        kind: 'image',
        alt: unescapeMarkdown(imageMatch[1] ?? ''),
        src: (imageMatch[2] ?? '').replace(/^<(.*)>$/, '$1'),
        ...(imageMatch[3] !== undefined ? { title: unescapeMarkdown(imageMatch[3]) } : {}),
        rawSource: line,
      });
      i += 1;
      continue;
    }

    // 3.6 Standalone sized image written as HTML
    const htmlImage = parseHtmlImageLine(line);
    if (htmlImage) {
      blocks.push({ id: genBlockId(), kind: 'image', ...htmlImage, rawSource: line });
      i += 1;
      continue;
    }

    // 4. Headings H1-H6
    const headingMatch = line.match(/^\s*(#{1,6})\s+(.+?)\s*$/);
    if (headingMatch) {
      blocks.push({
        id: genBlockId(),
        kind: 'heading',
        level: headingMatch[1]!.length as HeadingLevel,
        text: headingMatch[2]!.trim(),
        rawSource: line,
      });
      i += 1;
      continue;
    }

    // 5. GFM Table
    if (line.includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1]!)) {
      const start = i;
      const headers = splitTableRow(line);
      const align = parseTableAlign(lines[i + 1]!, headers.length);
      i += 2; // skip header + separator
      const rows: string[][] = [];
      while (i < lines.length && lines[i]!.trim().includes('|')) {
        const parsedRow = splitTableRow(lines[i]!);
        rows.push(
          Array.from({ length: headers.length }, (_, col) => parsedRow[col] ?? ''),
        );
        i += 1;
      }
      blocks.push({
        id: genBlockId(),
        kind: 'table',
        headers,
        rows,
        ...(align.some((a) => a !== null) ? { align } : {}),
        rawSource: lines.slice(start, i).join('\n'),
      });
      continue;
    }

    // 6. Checklist
    if (/^\s*[-*]\s+\[([ xX])\]\s*/.test(line)) {
      const start = i;
      const items: ChecklistItem[] = [];
      const indentOf = createIndentTracker();
      while (i < lines.length) {
        const m = lines[i]!.match(/^\s*[-*]\s+\[([ xX])\]\s*(.*)$/);
        // Back out past where this list began: that item belongs to the list around it.
        if (!m || leadingColumns(lines[i]!) < leadingColumns(line)) break;
        items.push({ checked: m[1]!.toLowerCase() === 'x', text: m[2]!, indent: indentOf(lines[i]!) });
        i += 1;
      }
      blocks.push({
        id: genBlockId(),
        kind: 'checklist',
        items,
        rawSource: lines.slice(start, i).join('\n'),
      });
      continue;
    }

    // 7. Bullet or Ordered List
    const orderedFirst = /^\s*\d+\.\s+/.test(line);
    if (orderedFirst || /^\s*[-*]\s+/.test(line)) {
      const start = i;
      const firstNumber = Number.parseInt(line, 10);
      const items: ListItem[] = [];
      const indentOf = createIndentTracker();
      while (i < lines.length) {
        const rowLine = lines[i]!;
        if (/^\s*[-*]\s+\[([ xX])\]\s*/.test(rowLine)) break;
        const m = rowLine.match(/^\s*(?:(\d+)\.|[-*])\s+(.*)$/);
        const depth = leadingColumns(rowLine) - leadingColumns(line);
        if (!m || depth < 0) break;
        const ordered = m[1] !== undefined;
        // At the top a change of marker starts a new list; deeper down it is a list inside this one.
        if (depth === 0 && ordered !== orderedFirst) break;
        const indent = indentOf(rowLine);
        items.push({ text: m[2]!, indent, ...(indent > 0 && ordered !== orderedFirst ? { ordered } : {}) });
        i += 1;
      }
      blocks.push({
        id: genBlockId(),
        kind: 'list',
        ordered: orderedFirst,
        ...(orderedFirst && firstNumber !== 1 ? { start: firstNumber } : {}),
        items,
        rawSource: lines.slice(start, i).join('\n'),
      });
      continue;
    }

    // 8. Blockquote
    if (/^\s*>/.test(line)) {
      const start = i;
      const quoteLines: string[] = [];
      while (i < lines.length && /^\s*>/.test(lines[i]!)) {
        quoteLines.push(lines[i]!.replace(/^\s*>\s?/, ''));
        i += 1;
      }
      const marker = matchCalloutLine(quoteLines[0] ?? '');
      if (marker) {
        blocks.push({
          id: genBlockId(),
          kind: 'callout',
          callout: marker.callout,
          title: marker.title,
          text: quoteLines.slice(1).join('\n'),
          rawSource: lines.slice(start, i).join('\n'),
        });
        continue;
      }
      blocks.push({
        id: genBlockId(),
        kind: 'blockquote',
        text: quoteLines.join('\n'),
        rawSource: lines.slice(start, i).join('\n'),
      });
      continue;
    }

    // 9. Paragraph
    const start = i;
    const paraLines: string[] = [line];
    i += 1;
    while (i < lines.length && !startsStructuralBlock(lines, i)) {
      paraLines.push(lines[i]!);
      i += 1;
    }
    const rawSource = lines.slice(start, i).join('\n');
    blocks.push({
      id: genBlockId(),
      kind: 'paragraph',
      text: rawSource,
      rawSource,
    });
  }

  recordGaps(lines.join('\n'), blocks);
  return blocks.length > 0 ? blocks : [createDefaultBlock('paragraph')];
}

/** Notes what separated each block from the one before. Only blank lines lie between blocks. */
function recordGaps(source: string, blocks: DocBlock[]): void {
  let end = 0;
  let prev: DocBlock | null = null;
  for (const block of blocks) {
    const at = source.indexOf(block.rawSource!, end);
    if (prev) {
      block.gap = { text: source.slice(end, at), after: prev.rawSource!, afterKind: prev.kind, kind: block.kind };
    }
    end = at + block.rawSource!.length;
    prev = block;
  }
}

/** True while `block` still follows the block it was read after, and neither changed its kind. */
function keepsGap(prev: DocBlock | null, block: DocBlock): boolean {
  const gap = block.gap;
  return Boolean(
    gap && prev && prev.rawSource === gap.after && prev.kind === gap.afterKind && block.kind === gap.kind,
  );
}

/**
 * Puts an edited block back at the depth it was written at, such as a numbered list inside a
 * bullet. Code, locked sections and toggles keep their inner lines as written, so only the lines
 * the editor writes itself are moved; a paragraph's text already holds its indentation.
 */
function atOriginalDepth(block: DocBlock, chunk: string): string {
  const depth = /^[ \t]*/.exec(block.rawSource ?? '')![0];
  if (!depth || block.kind === 'paragraph') return chunk;
  const innerAsWritten =
    block.kind === 'code' || block.kind === 'mermaid' || block.kind === 'human_lock' || block.kind === 'toggle';
  const lines = chunk.split('\n');
  return lines
    .map((line, i) => (innerAsWritten && i > 0 && i < lines.length - 1 ? line : depth + line))
    .join('\n');
}

export function serializeMarkdownBlocks(blocks: DocBlock[]): string {
  let out = '';
  let prev: DocBlock | null = null;
  for (const block of blocks) {
    let chunk = serializeBlock(block, blocks.length === 1);
    if (!chunk) continue;
    const sameGap = keepsGap(prev, block);
    if (sameGap && (block.dirty || block.rawSource === undefined)) chunk = atOriginalDepth(block, chunk);
    out += (prev ? (sameGap ? block.gap!.text : '\n\n') : '') + chunk;
    prev = block;
  }
  return `${out}\n`;
}

/** One block's Markdown; empty when there is nothing to write. */
function serializeBlock(block: DocBlock, onlyBlock: boolean): string {
  if (!block.dirty && block.rawSource !== undefined) return block.rawSource;

  switch (block.kind) {
    case 'heading':
      // An empty heading is not written, like an empty paragraph.
      if (block.text.trim()) return `${'#'.repeat(block.level)} ${block.text.trim()}`;
      return '';
    case 'paragraph':
      if (block.text.trim().length > 0 || onlyBlock) {
        return block.text;
      }
      return '';
    case 'checklist':
      if (block.items.some((it) => it.text.trim() || it.checked)) {
        return (
          block.items
            .map((it) => `${'  '.repeat(clampIndent(it.indent))}- [${it.checked ? 'x' : ' '}] ${it.text}`)
            .join('\n')
        );
      }
      return '';
    case 'list':
      if (block.items.some((it) => it.text.trim())) return serializeListItems(block.items, block.ordered, block.start);
      return '';
    case 'table': {
      const headers = block.headers.length > 0 ? block.headers : ['Column'];
      const anyText = headers.some((h) => h.trim()) || block.rows.some((r) => r.some((c) => c.trim()));
      if (!anyText) return '';
      const headRow = `| ${headers.map(escapeTableCell).join(' | ')} |`;
      const sepRow = `| ${headers.map((_, idx) => separatorCell(block.align?.[idx])).join(' | ')} |`;
      const bodyRows = block.rows.map(
        (row) =>
          `| ${headers.map((_, idx) => escapeTableCell(row[idx] ?? '')).join(' | ')} |`,
      );
      return [headRow, sepRow, ...bodyRows].join('\n');
    }
    case 'blockquote':
      if (!block.text.trim()) return '';
      return (
        block.text
          .split(/\r?\n/)
          .map((l) => (l ? `> ${l}` : '>'))
          .join('\n')
      );
    case 'code': {
      if (!block.code && !block.language.trim()) return '';
      const fence = fenceFor(block.code, block.fence ?? '```');
      return `${fence}${block.language}\n${block.code}\n${fence}`;
    }
    case 'mermaid': {
      const fence = fenceFor(block.chart, block.fence ?? '```');
      return `${fence}mermaid\n${block.chart}\n${fence}`;
    }
    case 'human_lock': {
      if (!block.text.trim()) return '';
      const tag = block.lockTag ?? 'distral:lock';
      return `<!-- ${tag} -->\n${block.text}\n<!-- /${tag} -->`;
    }
    case 'image':
      return serializeImageMarkdown(block);
    case 'divider':
      return '---';
    case 'callout': {
      if (!block.title.trim() && !block.text.trim()) return '';
      const head = `> [!${block.callout.toUpperCase()}]${block.title.trim() ? ` ${block.title.trim()}` : ''}`;
      const body = block.text ? block.text.split(/\r?\n/).map((l) => (l ? `> ${l}` : '>')) : [];
      return [head, ...body].join('\n');
    }
    case 'toggle': {
      if (!block.summary.trim() && !block.text.trim()) return '';
      // Blank lines around the body let Markdown inside it render as Markdown.
      const body = block.text.trim() ? `\n\n${block.text}\n\n` : '\n';
      return `<details>\n<summary>${escapeSummary(block.summary.trim())}</summary>${body}</details>`;
    }
  }
}
