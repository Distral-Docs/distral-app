import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { DEFAULT_EMAIL_PREFS, EmailStore, emailCategoryOf } from '@distral/core';

const store = () => {
  const s = new EmailStore(new DatabaseSync(':memory:'));
  s.init();
  return s;
};
const t0 = new Date('2026-12-23T10:00:00Z');
const later = (min: number) => new Date(t0.getTime() + min * 60_000);

describe('EmailStore', () => {
  it('keeps per-person preferences with defaults', () => {
    const s = store();
    expect(s.prefs('user:a')).toEqual(DEFAULT_EMAIL_PREFS);
    expect(s.setPrefs('user:a', { watching: 'off' })).toEqual({ ...DEFAULT_EMAIL_PREFS, watching: 'off' });
    expect(s.setPrefs('user:a', { direct: 'digest' })).toEqual({ direct: 'digest', reviews: 'instant', watching: 'off' });
    expect(s.prefs('user:b')).toEqual(DEFAULT_EMAIL_PREFS);
  });

  it('puts each notification in the right category', () => {
    expect(emailCategoryOf('mention')).toBe('direct');
    expect(emailCategoryOf('reply')).toBe('direct');
    expect(emailCategoryOf('review_requested')).toBe('reviews');
    expect(emailCategoryOf('page_updated')).toBe('watching');
  });

  it('queues once, hands back what is due, and marks it sent', () => {
    const s = store();
    s.enqueue('n1', 'user:a', 'direct', later(2));
    s.enqueue('n1', 'user:a', 'direct', later(2));
    s.enqueue('n2', 'user:a', 'watching', later(60));
    expect(s.due(later(1))).toHaveLength(0);
    expect(s.due(later(2)).map((q) => q.notification_id)).toEqual(['n1']);
    s.bringForward(['n2'], later(2));
    expect(s.due(later(2))).toHaveLength(2);
    s.markSent(['n1', 'n2']);
    expect(s.due(later(120))).toHaveLength(0);
  });

  it('cancels what is waiting when a category is turned off', () => {
    const s = store();
    s.enqueue('n1', 'user:a', 'watching', later(5));
    s.enqueue('n2', 'user:a', 'direct', later(5));
    s.setPrefs('user:a', { watching: 'off' });
    expect(s.due(later(10)).map((q) => q.notification_id)).toEqual(['n2']);
  });

  it('retries a failure later and stops after the last try', () => {
    const s = store();
    s.enqueue('n1', 'user:a', 'direct', t0);
    for (let i = 1; i <= 3; i++) {
      s.markFailed(['n1'], 'relay down', later(i * 5), 3);
      const due = s.due(later(100));
      if (i < 3) expect(due[0]).toMatchObject({ attempts: i });
      else expect(due).toHaveLength(0);
    }
  });
});
