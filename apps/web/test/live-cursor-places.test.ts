import { describe, expect, it } from 'vitest';
import { blockIndexAt, blockRanges, caretInField, lineAt, offsetInBlock } from '../src/live/cursor-geometry';

/** Where someone's caret is sent from, and where it is drawn for everyone else. */
function roundTrip(markdown: string, index: number, field: string, caret: number, item?: number) {
  const ranges = blockRanges(markdown);
  const head = offsetInBlock(ranges, index, field, caret, item);
  const range = ranges[blockIndexAt(ranges, head)]!;
  const at = lineAt(range, head);
  const text = item === undefined ? range.text.replace(/\n+$/, '') : at.text;
  return { line: at.line, caret: caretInField(text, field, item === undefined ? head - range.start : at.column) };
}

describe('where a co-editor’s caret is drawn', () => {
  const md = '## Fees\n\nNo booking fee.\n\n1. Pay\n   - by card\n   - by invoice\n2. Sail\n';

  it('finds the same place in a heading and a paragraph', () => {
    expect(roundTrip(md, 0, 'Fees', 2)).toEqual({ line: 0, caret: 2 });
    expect(roundTrip(md, 1, 'No booking fee.', 10)).toEqual({ line: 0, caret: 10 });
  });

  it('finds the same place in a list item, nested ones included', () => {
    expect(roundTrip(md, 2, 'by invoice', 3, 2)).toEqual({ line: 2, caret: 3 });
    expect(roundTrip(md, 2, 'Sail', 4, 3)).toEqual({ line: 3, caret: 4 });
  });

  it('has no place in a field that shows something else', () => {
    expect(caretInField('| a | b |', 'zone', 3)).toBeNull();
    expect(caretInField('## Fees', 'Fees', 1)).toBeNull();
  });
});
