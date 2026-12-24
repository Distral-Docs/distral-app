import { describe, expect, it } from 'vitest';
import { EditorState, TextSelection } from 'prosemirror-state';
import { parseInline, serializeInline } from '../src/ui/inline-markdown';
import { replaceChangedRange } from '../src/components/RichTextField';

function stateWithCaret(md: string, caretAfter: string) {
  const doc = parseInline(md);
  const state = EditorState.create({ doc });
  const text = doc.textContent;
  const pos = 1 + text.indexOf(caretAfter) + caretAfter.length;
  return state.apply(state.tr.setSelection(TextSelection.create(doc, pos)));
}

const caretText = (state: EditorState) => state.doc.textBetween(1, state.selection.from);

describe('rich field keeps the caret when its text changes from outside', () => {
  it('keeps the caret in place when text is added after it', () => {
    const state = stateWithCaret('Ship the **release** today', 'Ship the');
    const tr = replaceChangedRange(state, parseInline('Ship the **release** today, then rest'))!;
    const next = state.apply(tr);
    expect(caretText(next)).toBe('Ship the');
    expect(serializeInline(next.doc)).toBe('Ship the **release** today, then rest');
  });

  it('moves the caret along when text is added before it', () => {
    const state = stateWithCaret('Ship the release today', 'release');
    const next = state.apply(replaceChangedRange(state, parseInline('Please ship the release today'))!);
    expect(caretText(next)).toBe('Please ship the release');
  });

  it('handles a repeated letter typed next to the same letter', () => {
    const state = stateWithCaret('aaa', 'aa');
    const next = state.apply(replaceChangedRange(state, parseInline('aaaa'))!);
    expect(next.doc.textContent).toBe('aaaa');
    expect(next.selection.from).toBeGreaterThanOrEqual(3);
  });

  it('returns nothing when the text is the same', () => {
    const state = stateWithCaret('Same *text*', 'Same');
    expect(replaceChangedRange(state, parseInline('Same *text*'))).toBeNull();
  });

  it('applies a change of formatting only', () => {
    const state = stateWithCaret('make this bold', 'make');
    const next = state.apply(replaceChangedRange(state, parseInline('make **this** bold'))!);
    expect(serializeInline(next.doc)).toBe('make **this** bold');
    expect(caretText(next)).toBe('make');
  });
});
