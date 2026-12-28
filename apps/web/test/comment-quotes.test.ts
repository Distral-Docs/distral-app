import { describe, expect, it } from 'vitest';
import { findQuote, QUOTE_MAX, tidyQuote } from '../src/ui/comment-quotes';

describe('comments on chosen words', () => {
  const page = 'Refunds\nGuests get a full\n   refund within 14 days.\nTrips\nA full refund needs 14 days notice.';
  const at = (quote: string, from?: number) => {
    const hit = findQuote(page, quote, from);
    return hit && page.slice(hit.start, hit.end);
  };

  it('finds the words again whatever the line breaks around them', () => {
    expect(at('full refund within')).toBe('full\n   refund within');
    expect(at('14 days. Trips')).toBe('14 days.\nTrips');
    expect(at('  notice.  ')).toBe('notice.');
  });

  it('looks under the right heading first, then everywhere', () => {
    const trips = page.indexOf('Trips');
    expect(findQuote(page, '14 days', trips)!.start).toBeGreaterThan(trips);
    expect(findQuote(page, '14 days')!.start).toBeLessThan(trips);
    // Under another heading since: still found.
    expect(at('within 14', trips)).toBe('within 14');
  });

  it('says so when the words are gone', () => {
    expect(findQuote(page, 'no refunds')).toBeNull();
    expect(findQuote(page, '   ')).toBeNull();
    expect(findQuote('', 'a')).toBeNull();
  });

  it('keeps a tidy quote, and only the start of a very long one', () => {
    expect(tidyQuote('  Guests\n\n get\ta refund ')).toBe('Guests get a refund');
    const long = tidyQuote('⛵ word '.repeat(300));
    expect([...long].length).toBeLessThanOrEqual(QUOTE_MAX);
    expect(findQuote('⛵ word '.repeat(300), long)!.start).toBe(0);
  });
});
