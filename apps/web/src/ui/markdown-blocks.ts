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
  | 'divider';

export interface ChecklistItem {
  checked: boolean;
  text: string;
}

export type DocBlock =
  | {
      id: string;
      kind: 'heading';
      level: 1 | 2 | 3;
      text: string;
      rawSource?: string;
      dirty?: boolean;
    }
  | {
      id: string;
      kind: 'paragraph';
      text: string;
      rawSource?: string;
      dirty?: boolean;
    }
  | {
      id: string;
      kind: 'checklist';
      items: ChecklistItem[];
      rawSource?: string;
      dirty?: boolean;
    }
  | {
      id: string;
      kind: 'list';
      ordered: boolean;
      items: string[];
      rawSource?: string;
      dirty?: boolean;
    }
  | {
      id: string;
      kind: 'table';
      headers: string[];
      rows: string[][];
      rawSource?: string;
      dirty?: boolean;
    }
  | {
      id: string;
      kind: 'blockquote';
      text: string;
      rawSource?: string;
      dirty?: boolean;
    }
  | {
      id: string;
      kind: 'code';
      language: string;
      code: string;
      rawSource?: string;
      dirty?: boolean;
    }
  | {
      id: string;
      kind: 'mermaid';
      chart: string;
      rawSource?: string;
      dirty?: boolean;
    }
  | {
      id: string;
      kind: 'human_lock';
      text: string;
      rawSource?: string;
      dirty?: boolean;
    }
  | {
      id: string;
      kind: 'image';
      alt: string;
      src: string;
      /** Optional Markdown image title (`![alt](src "title")`), shown on hover. */
      title?: string;
      rawSource?: string;
      dirty?: boolean;
    }
  | {
      id: string;
      kind: 'divider';
      rawSource?: string;
      dirty?: boolean;
    };

let nextBlockSeq = 1;
export function genBlockId(): string {
  nextBlockSeq += 1;
  return `blk_${nextBlockSeq}`;
}

export function createDefaultBlock(kind: DocBlockKind): DocBlock {
  const id = genBlockId();
  switch (kind) {
    case 'heading':
      return { id, kind: 'heading', level: 2, text: 'Section Heading', dirty: true };
    case 'paragraph':
      return { id, kind: 'paragraph', text: '', dirty: true };
    case 'checklist':
      return {
        id,
        kind: 'checklist',
        items: [{ checked: false, text: 'Action item' }],
        dirty: true,
      };
    case 'list':
      return { id, kind: 'list', ordered: false, items: ['List item'], dirty: true };
    case 'table':
      return {
        id,
        kind: 'table',
        headers: ['Decision', 'Choice', 'Owner'],
        rows: [['Storage format', 'Canonical Markdown + Git', 'Core team']],
        dirty: true,
      };
    case 'blockquote':
      return { id, kind: 'blockquote', text: 'Key takeaway or callout.', dirty: true };
    case 'code':
      return { id, kind: 'code', language: 'ts', code: '// Code snippet', dirty: true };
    case 'mermaid':
      return {
        id,
        kind: 'mermaid',
        chart: 'flowchart LR\n  A["Client"] --> B["Service"]',
        dirty: true,
      };
    case 'human_lock':
      return {
        id,
        kind: 'human_lock',
        text: 'Protected canonical invariant — assistant proposals cannot overwrite this section.',
        dirty: true,
      };
    case 'image':
      return { id, kind: 'image', alt: '', src: '', dirty: true };
    case 'divider':
      return { id, kind: 'divider', dirty: true };
  }
}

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
  return cells.length > 0 && cells.every((c) => /^:?-{2,}:?$/.test(c));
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

/** Serializes an image block, keeping its title and any alt text typed before an image was chosen. */
export function serializeImageMarkdown(block: { alt: string; src: string; title?: string }): string {
  const src = block.src.trim();
  const title = block.title?.trim() ?? '';
  if (!src && !block.alt.trim() && !title) return '';
  const titlePart = title ? ` "${escapeImageTitle(title)}"` : '';
  return `![${escapeImageAlt(block.alt)}](${formatImageSrc(src)}${titlePart})`;
}

function startsStructuralBlock(lines: string[], idx: number): boolean {
  const line = lines[idx] ?? '';
  if (!line.trim()) return true;
  if (/^\s*<!--\s*human:lock\s*-->/.test(line)) return true;
  if (/^\s*```/.test(line)) return true;
  if (IMAGE_LINE_REGEX.test(line)) return true;
  if (/^\s*(---+|\*\*\*+)\s*$/.test(line)) return true;
  if (/^\s*(#{1,3})\s+/.test(line)) return true;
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

    // 1. Human Lock block
    if (/^\s*<!--\s*human:lock\s*-->/.test(line)) {
      const start = i;
      i += 1;
      const inner: string[] = [];
      while (i < lines.length && !/<!--\s*\/human:lock\s*-->/.test(lines[i]!)) {
        inner.push(lines[i]!);
        i += 1;
      }
      if (i < lines.length) i += 1;
      const rawSource = lines.slice(start, i).join('\n');
      blocks.push({
        id: genBlockId(),
        kind: 'human_lock',
        text: inner
          .join('\n')
          .replace(/^\n+/, '')
          .replace(/\n+$/, ''),
        rawSource,
      });
      continue;
    }

    // 2. Code / Mermaid Fence
    const fenceMatch = line.match(/^\s*```([^\r\n`]*)$/);
    if (fenceMatch) {
      const start = i;
      const lang = (fenceMatch[1] ?? '').trim();
      i += 1;
      const bodyLines: string[] = [];
      while (i < lines.length && !/^\s*```\s*$/.test(lines[i]!)) {
        bodyLines.push(lines[i]!);
        i += 1;
      }
      if (i < lines.length) i += 1;
      const rawSource = lines.slice(start, i).join('\n');
      if (lang.toLowerCase() === 'mermaid') {
        blocks.push({
          id: genBlockId(),
          kind: 'mermaid',
          chart: bodyLines.join('\n'),
          rawSource,
        });
      } else {
        blocks.push({
          id: genBlockId(),
          kind: 'code',
          language: lang,
          code: bodyLines.join('\n'),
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

    // 4. Headings H1-H3
    const headingMatch = line.match(/^\s*(#{1,3})\s+(.+?)\s*$/);
    if (headingMatch) {
      blocks.push({
        id: genBlockId(),
        kind: 'heading',
        level: headingMatch[1]!.length as 1 | 2 | 3,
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
        rawSource: lines.slice(start, i).join('\n'),
      });
      continue;
    }

    // 6. Checklist
    if (/^\s*[-*]\s+\[([ xX])\]\s*/.test(line)) {
      const start = i;
      const items: ChecklistItem[] = [];
      while (i < lines.length) {
        const m = lines[i]!.match(/^\s*[-*]\s+\[([ xX])\]\s*(.*)$/);
        if (!m) break;
        items.push({ checked: m[1]!.toLowerCase() === 'x', text: m[2]! });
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
      const items: string[] = [];
      while (i < lines.length) {
        const rowLine = lines[i]!;
        if (/^\s*[-*]\s+\[([ xX])\]\s*/.test(rowLine)) break;
        const m = orderedFirst
          ? rowLine.match(/^\s*\d+\.\s+(.*)$/)
          : rowLine.match(/^\s*[-*]\s+(.*)$/);
        if (!m) break;
        items.push(m[1]!);
        i += 1;
      }
      blocks.push({
        id: genBlockId(),
        kind: 'list',
        ordered: orderedFirst,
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

  return blocks.length > 0 ? blocks : [createDefaultBlock('paragraph')];
}

export function serializeMarkdownBlocks(blocks: DocBlock[]): string {
  const chunks: string[] = [];

  for (const block of blocks) {
    if (!block.dirty && block.rawSource !== undefined) {
      chunks.push(block.rawSource);
      continue;
    }

    switch (block.kind) {
      case 'heading':
        chunks.push(`${'#'.repeat(block.level)} ${block.text.trim() || 'Heading'}`);
        break;
      case 'paragraph':
        if (block.text.trim().length > 0 || blocks.length === 1) {
          chunks.push(block.text);
        }
        break;
      case 'checklist':
        chunks.push(
          block.items.map((it) => `- [${it.checked ? 'x' : ' '}] ${it.text}`).join('\n'),
        );
        break;
      case 'list':
        chunks.push(
          block.items
            .map((it, idx) => (block.ordered ? `${idx + 1}. ${it}` : `- ${it}`))
            .join('\n'),
        );
        break;
      case 'table': {
        const headers = block.headers.length > 0 ? block.headers : ['Column'];
        const headRow = `| ${headers.map(escapeTableCell).join(' | ')} |`;
        const sepRow = `| ${headers.map(() => '---').join(' | ')} |`;
        const bodyRows = block.rows.map(
          (row) =>
            `| ${headers.map((_, idx) => escapeTableCell(row[idx] ?? '')).join(' | ')} |`,
        );
        chunks.push([headRow, sepRow, ...bodyRows].join('\n'));
        break;
      }
      case 'blockquote':
        chunks.push(
          block.text
            .split(/\r?\n/)
            .map((l) => `> ${l}`)
            .join('\n'),
        );
        break;
      case 'code':
        chunks.push(`\`\`\`${block.language}\n${block.code}\n\`\`\``);
        break;
      case 'mermaid':
        chunks.push(`\`\`\`mermaid\n${block.chart}\n\`\`\``);
        break;
      case 'human_lock':
        chunks.push(`<!-- human:lock -->\n${block.text}\n<!-- /human:lock -->`);
        break;
      case 'image':
        chunks.push(serializeImageMarkdown(block));
        break;
      case 'divider':
        chunks.push('---');
        break;
    }
  }

  return chunks.filter((c) => c.length > 0).join('\n\n') + '\n';
}
