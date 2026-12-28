import { parseMarkdownBlocks, serializeMarkdownBlocks } from '../ui/markdown-blocks';

/** [start, end) of each block's Markdown in the text the canvas emits. */
export function blockRanges(markdown: string): Array<{ start: number; end: number; text: string }> {
  const blocks = parseMarkdownBlocks(markdown);
  const out: Array<{ start: number; end: number; text: string }> = [];
  for (let i = 0; i < blocks.length; i++) {
    const end = serializeMarkdownBlocks(blocks.slice(0, i + 1)).length;
    const own = serializeMarkdownBlocks([blocks[i]!]);
    out.push({ start: Math.max(0, end - own.length), end, text: own });
  }
  return out;
}

/** Which block an offset falls in (the following block for an offset between two). */
export function blockIndexAt(ranges: Array<{ start: number; end: number }>, offset: number): number {
  for (let i = 0; i < ranges.length; i++) {
    if (offset <= ranges[i]!.end) return i;
  }
  return ranges.length - 1;
}

/**
 * The Markdown offset of a caret inside block `index`, given the focused field's text and caret.
 * Exact when the field holds the block's text as written (paragraphs, headings after their #s) or
 * one item of a list (`item`, one line each); otherwise the block's start, which is enough to show
 * which block someone is in.
 */
export function offsetInBlock(
  ranges: Array<{ start: number; end: number; text: string }>,
  index: number,
  fieldValue: string,
  caret: number,
  item?: number,
): number {
  const range = ranges[index];
  if (!range) return 0;
  const text = range.text.replace(/\n+$/, '');
  if (item !== undefined) {
    const lines = text.split('\n');
    const line = lines[item];
    if (line === undefined || !line.endsWith(fieldValue)) return range.start;
    const before = lines.slice(0, item).reduce((n, l) => n + l.length + 1, 0);
    return range.start + before + line.length - fieldValue.length + Math.min(Math.max(caret, 0), fieldValue.length);
  }
  if (fieldValue && text.endsWith(fieldValue)) {
    return range.start + text.length - fieldValue.length + Math.min(Math.max(caret, 0), fieldValue.length);
  }
  return range.start;
}

/** An offset in a block's Markdown as a line of it and a place on that line. */
export function lineAt(range: { start: number; text: string }, offset: number): { line: number; column: number; text: string } {
  const lines = range.text.replace(/\n+$/, '').split('\n');
  let left = Math.max(0, offset - range.start);
  let line = 0;
  while (line < lines.length - 1 && left > lines[line]!.length) {
    left -= lines[line]!.length + 1;
    line += 1;
  }
  return { line, column: Math.min(left, lines[line]!.length), text: lines[line]! };
}

/** Where an offset in a block falls in a field that shows the end of `text`, or null when it is before it. */
export function caretInField(text: string, fieldValue: string, column: number): number | null {
  if (!text.endsWith(fieldValue)) return null;
  const at = column - (text.length - fieldValue.length);
  return at < 0 ? null : at;
}

const MIRRORED = [
  'boxSizing',
  'width',
  'height',
  'overflowX',
  'overflowY',
  'borderTopWidth',
  'borderRightWidth',
  'borderBottomWidth',
  'borderLeftWidth',
  'paddingTop',
  'paddingRight',
  'paddingBottom',
  'paddingLeft',
  'fontStyle',
  'fontVariant',
  'fontWeight',
  'fontStretch',
  'fontSize',
  'lineHeight',
  'fontFamily',
  'textAlign',
  'textTransform',
  'textIndent',
  'letterSpacing',
  'wordSpacing',
  'tabSize',
  'whiteSpace',
  'wordBreak',
  'overflowWrap',
] as const;

/** Pixel position of a text offset inside a textarea, relative to its top-left, scroll included. */
export function caretCoordinates(el: HTMLTextAreaElement | HTMLInputElement, offset: number): { top: number; left: number; height: number } {
  const div = document.createElement('div');
  const style = getComputedStyle(el);
  for (const prop of MIRRORED) (div.style as unknown as Record<string, string>)[prop] = style[prop as keyof CSSStyleDeclaration] as string;
  div.style.position = 'absolute';
  div.style.visibility = 'hidden';
  div.style.top = '0';
  div.style.left = '-9999px';
  div.style.whiteSpace = 'pre-wrap';
  div.style.overflowWrap = 'break-word';
  div.textContent = el.value.slice(0, offset);
  const marker = document.createElement('span');
  marker.textContent = el.value.slice(offset) || '.';
  div.appendChild(marker);
  document.body.appendChild(div);
  const top = marker.offsetTop + parseFloat(style.borderTopWidth || '0') - el.scrollTop;
  const left = marker.offsetLeft + parseFloat(style.borderLeftWidth || '0') - el.scrollLeft;
  const lineHeight = parseFloat(style.lineHeight) || parseFloat(style.fontSize) * 1.4;
  document.body.removeChild(div);
  return { top, left, height: lineHeight };
}
