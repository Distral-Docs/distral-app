import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { NotificationStore, notificationExcerpt, userRecipient } from '@distral/core';

const all = () => true;

describe('NotificationStore', () => {
  it('stores one notification per recipient, lists newest first, and counts unread per reader', () => {
    const db = new DatabaseSync(':memory:');
    const store = new NotificationStore(db);
    store.init();
    const seen: string[] = [];
    store.onAdded((r) => seen.push(r));
    store.add([userRecipient('a'), userRecipient('a'), userRecipient('b')], {
      kind: 'mention',
      actor: 'c',
      workspace: 'eng',
      excerpt: 'hello   world',
    });
    store.add([userRecipient('a')], { kind: 'reply', actor: 'c', workspace: 'legal' });
    expect(seen).toEqual(['user:a', 'user:b', 'user:a']);

    const a = store.list([userRecipient('a')], { canRead: all });
    expect(a.map((n) => n.kind)).toEqual(['reply', 'mention']);
    expect(a[1]!.excerpt).toBe('hello world');
    expect(store.unreadCount([userRecipient('a')], all)).toBe(2);
    // Lost access to legal: that notification no longer shows or counts.
    const engOnly = (ws: string) => ws === 'eng';
    expect(store.list([userRecipient('a')], { canRead: engOnly })).toHaveLength(1);
    expect(store.unreadCount([userRecipient('a')], engOnly)).toBe(1);

    // Only one's own can be marked read.
    expect(store.markRead([userRecipient('b')], [a[0]!.id])).toBe(0);
    expect(store.markRead([userRecipient('a')], [a[0]!.id])).toBe(1);
    expect(store.list([userRecipient('a')], { canRead: all, unreadOnly: true })).toHaveLength(1);
    expect(store.markRead([userRecipient('a')], 'all')).toBe(1);
    expect(store.unreadCount([userRecipient('a')], all)).toBe(0);
  });

  it('follows moved pages, forgets deleted comments and shortens long excerpts', () => {
    const db = new DatabaseSync(':memory:');
    const store = new NotificationStore(db);
    store.init();
    store.add(['user:a'], { kind: 'mention', actor: 'c', workspace: 'eng', page_path: 'wiki/eng/a.md', comment_id: 'cmt_1', thread_id: 'cmt_1' });
    store.followMovedPage('wiki/eng/a.md', 'wiki/ops/a.md', 'ops');
    expect(store.list(['user:a'], { canRead: all })[0]).toMatchObject({ page_path: 'wiki/ops/a.md', workspace: 'ops' });
    store.forgetComment('cmt_1');
    expect(store.list(['user:a'], { canRead: all })).toHaveLength(0);
    expect(notificationExcerpt('x'.repeat(400))).toHaveLength(280);
  });
});
