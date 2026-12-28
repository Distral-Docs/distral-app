import { describe, expect, it } from 'vitest';
import { findClashes, settleClashes } from '../src/clashes.js';

const clash = (current: string, suggested: string) => `<<<<<<< current (abc1234)\n${current}\n=======\n${suggested}\n>>>>>>> incoming`;

describe('clashes in a merged page', () => {
  it('names the section each clash is in', () => {
    const text = `# Refunds\n\n## Limits\n\n${clash('€200', '€300')}\n\n${clash('## Fees\n\nNone.', '## Fees\n\nOne euro.')}\n`;
    expect(findClashes(text)).toEqual([
      { section_heading: 'Limits', current: '€200', suggested: '€300' },
      { section_heading: 'Fees', current: '## Fees\n\nNone.', suggested: '## Fees\n\nOne euro.' },
    ]);
  });

  it('puts the chosen text in place and leaves no gap when it is empty', () => {
    const text = `One.\n\n${clash('Two.', 'Zwei.')}\n\nThree.\n`;
    expect(settleClashes(text, () => 'Deux.')).toBe('One.\n\nDeux.\n\nThree.\n');
    expect(settleClashes(text, () => '')).toBe('One.\n\nThree.\n');
  });

  it('reads a suggestion that itself holds markers as what it suggested', () => {
    const text = clash('A', `x\n${clash('B', 'C')}`);
    expect(findClashes(text)).toEqual([{ section_heading: '', current: 'A', suggested: 'x\nC' }]);
  });

  it('leaves unfinished markers as text', () => {
    const text = '<<<<<<< HEAD\nonly the start';
    expect(findClashes(text)).toEqual([]);
    expect(settleClashes(text, () => 'x')).toBe(text);
  });
});
