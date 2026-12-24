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
 * Exact when the field holds the block's text as written (paragraphs, headings after their #s);
 * otherwise the block's start, which is enough to show which block someone is in.
 */
export function offsetInBlock(
  ranges: Array<{ start: number; end: number; text: string }>,
  index: number,
  fieldValue: string,
  caret: number,
): number {
  const range = ranges[index];
  if (!range) return 0;
  const text = range.text.replace(/\n+$/, '');
  if (fieldValue && text.endsWith(fieldValue)) {
    return range.start + text.length - fieldValue.length + Math.min(Math.max(caret, 0), fieldValue.length);
  }
  return range.start;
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
export function caretCoordinates(el: HTMLTextAreaElement, offset: number): { top: number; left: number; height: number } {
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
