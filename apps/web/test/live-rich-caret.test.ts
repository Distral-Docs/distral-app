import { describe, expect, it } from 'vitest';
import { markdownOffsetAt } from '../src/components/RichTextField';
import { parseInline } from '../src/ui/inline-markdown';

/** Document position of the nth character of the field's plain text (1 is before the first). */
const posOfText = (n: number) => 1 + n;

describe('markdownOffsetAt', () => {
  it('counts plain text one to one', () => {
    const doc = parseInline('Hello world');
    expect(markdownOffsetAt(doc, posOfText(5))).toEqual({ value: 'Hello world', caret: 5 });
  });

  it('places a caret inside bold after the opening markers', () => {
    const doc = parseInline('A **bold** word');
    // Plain text "A bold word"; caret after "A bo".
    const { value, caret } = markdownOffsetAt(doc, posOfText(4));
    expect(value).toBe('A **bold** word');
    expect(value.slice(0, caret)).toBe('A **bo');
  });

  it('places a caret after formatting past its closing markers', () => {
    const doc = parseInline('A **bold** word');
    const { value, caret } = markdownOffsetAt(doc, posOfText(7));
    expect(value.slice(0, caret)).toBe('A **bold** ');
  });

  it('handles the start and the end', () => {
    const doc = parseInline('*hi*');
    expect(markdownOffsetAt(doc, 1).caret).toBe(0);
    expect(markdownOffsetAt(doc, doc.content.size - 1).caret).toBe(4);
  });
});
