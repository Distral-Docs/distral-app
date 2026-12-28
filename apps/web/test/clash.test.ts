import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ApiError } from '../src/api';
import { ClashChooser } from '../src/components/ClashChooser';
import { chosenTexts, clashReport, markChangedWords, withoutMarkers } from '../src/ui/clash';

const clashes = [
  { section_heading: 'Limits', current: 'Refunds up to €200 need no approval.', suggested: 'Refunds up to €300 need no approval.' },
  { section_heading: 'Fees', current: 'None.', suggested: '' },
];

describe('settling a clash between the page and a suggestion', () => {
  it('reads the clashes from a refused approval and nothing else', () => {
    const refused = new ApiError(409, { code: 'REVISION_CONFLICT', message: 'x', details: { current_revision: 'r1', clashes } });
    expect(clashReport(refused)).toEqual({ revision: 'r1', clashes, lockedSections: [] });
    expect(clashReport(new ApiError(409, { code: 'REVISION_CONFLICT', message: 'x', details: { current_revision: 'r1' } }))).toBeNull();
    expect(clashReport(new ApiError(403, { code: 'FORBIDDEN' }))).toBeNull();
    expect(clashReport(new Error('x'))).toBeNull();
  });

  it('has nothing to save until every clash is settled', () => {
    expect(chosenTexts(clashes, { 0: { keep: 'page' } })).toBeNull();
    expect(chosenTexts(clashes, { 0: { keep: 'own', text: '€250' }, 1: { keep: 'suggestion' } })).toEqual(['€250', '']);
  });

  it('marks only the words that differ', () => {
    expect(markChangedWords(clashes[0]!.current, clashes[0]!.suggested).filter((r) => r.changed)).toEqual([{ text: '€200', changed: true }]);
    expect(markChangedWords('same words', 'same words')).toEqual([{ text: 'same words', changed: false }]);
  });

  it('hides conflict markers in a suggestion’s diff', () => {
    expect(withoutMarkers('@@ -1 +1,5 @@\n+<<<<<<< current (abc)\n One\n+=======\n+Two\n+>>>>>>> incoming')).toBe('@@ -1 +1,5 @@\n One\n+Two');
  });

  it('shows both sides with a choice under each', () => {
    const html = renderToStaticMarkup(
      createElement(ClashChooser, {
        report: { revision: 'r1', clashes, lockedSections: ['Contacts'] },
        busy: false,
        onCancel: () => {},
        onSave: () => {},
      }),
    );
    for (const text of ['On the page now', 'Suggested', 'Keep the page', 'Use the suggestion', 'The suggestion removes this text.', '0 of 2 chosen', '“Contacts” has locked text.']) {
      expect(html).toContain(text);
    }
    expect(html).not.toMatch(/revision|conflict/i);
  });
});
