import { describe, expect, it } from 'vitest';
import { formatVersionTimes } from '../src/ui/version-times';

describe('dates on a page’s versions', () => {
  const now = new Date(2026, 11, 28, 12, 0);
  const at = (...parts: [number, number, number, number, number]) => new Date(...parts).toISOString();

  it('gives the day, the time when a day has several versions, and the year when it isn’t this one', () => {
    expect(
      formatVersionTimes(
        [at(2025, 10, 3, 9, 0), at(2026, 11, 26, 9, 41), at(2026, 11, 26, 17, 5), at(2026, 11, 28, 8, 30)],
        now,
        'en-US',
      ).map((t) => t.replace(/\u202f/g, ' ')),
    ).toEqual(['Nov 3, 2025', 'Dec 26, 9:41 AM', 'Dec 26, 5:05 PM', 'Today']);
  });
});
