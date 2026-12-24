import { describe, expect, it } from 'vitest';
import { reconcileBlocks } from '../src/live/block-reconcile';
import { mapOffset } from '../src/live/caret';
import { blockIndexAt, blockRanges, offsetInBlock } from '../src/live/cursor-geometry';
import { parseMarkdownBlocks, serializeMarkdownBlocks } from '../src/ui/markdown-blocks';

const keyOf = (b: Parameters<typeof serializeMarkdownBlocks>[0][number]) => serializeMarkdownBlocks([b]);

describe('reconcileBlocks', () => {
  it('keeps ids of untouched and edited-in-place blocks when someone else types', () => {
    const before = parseMarkdownBlocks('Intro.\n\n## Sessions\n\nCookies last seven days.\n\n## Tokens\n\nScoped.\n');
    const after = parseMarkdownBlocks('Intro, longer now.\n\n## Sessions\n\nCookies last seven days.\n\n## Tokens\n\nScoped.\n');
    const merged = reconcileBlocks(before, after, keyOf);
    expect(merged.map((b) => b.id)).toEqual(before.map((b) => b.id));
    expect(serializeMarkdownBlocks(merged)).toBe(serializeMarkdownBlocks(after));
  });

  it('gives inserted blocks their own ids and keeps the rest', () => {
    const before = parseMarkdownBlocks('One.\n\nTwo.\n\nThree.\n');
    const after = parseMarkdownBlocks('One.\n\n## New\n\nTwo.\n\nThree.\n');
    const merged = reconcileBlocks(before, after, keyOf);
    expect(merged[0]!.id).toBe(before[0]!.id);
    expect(merged[2]!.id).toBe(before[1]!.id);
    expect(merged[3]!.id).toBe(before[2]!.id);
    expect(new Set(merged.map((b) => b.id)).size).toBe(merged.length);
  });

  it('handles deletions and never reuses an id twice', () => {
    const before = parseMarkdownBlocks('A.\n\nB.\n\nC.\n');
    const after = parseMarkdownBlocks('A.\n\nC.\n');
    const merged = reconcileBlocks(before, after, keyOf);
    expect(merged.map((b) => b.id)).toEqual([before[0]!.id, before[2]!.id]);
  });
});

describe('mapOffset', () => {
  it('keeps the caret where it was in the text', () => {
    // Someone typed before the caret: it moves along.
    expect(mapOffset('hello world', 'oh hello world', 6)).toBe(9);
    // After the caret: it stays.
    expect(mapOffset('hello world', 'hello world!', 6)).toBe(6);
    // Inside a span someone replaced: just after their text.
    expect(mapOffset('hello world', 'hello there', 8)).toBe(11);
    // Nothing changed.
    expect(mapOffset('same', 'same', 2)).toBe(2);
  });
});

describe('cursor geometry', () => {
  const md = 'Intro.\n\n## Sessions\n\nCookies last seven days.\n';
  it('maps offsets to blocks and carets in blocks to offsets', () => {
    const ranges = blockRanges(md);
    expect(ranges).toHaveLength(3);
    const at = md.indexOf('seven');
    expect(blockIndexAt(ranges, at)).toBe(2);
    expect(offsetInBlock(ranges, 2, 'Cookies last seven days.', 13)).toBe(at);
    // A heading field holds its text without the #s.
    expect(offsetInBlock(ranges, 1, 'Sessions', 0)).toBe(md.indexOf('Sessions'));
    // A field that isn't the block's text points at the block's start.
    expect(offsetInBlock(ranges, 2, 'something else', 3)).toBe(md.indexOf('Cookies'));
  });
});
