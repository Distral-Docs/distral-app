import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { AuditStore, NotificationStore, WatchStore } from '@distral/core';

describe('WatchStore', () => {
  it('auto-watches once, respects an unwatch, and moves with the page', () => {
    const db = new DatabaseSync(':memory:');
    const w = new WatchStore(db);
    w.init();
    w.autoWatch('user:a', 'wiki/x.md', 'default', 'edited');
    w.autoWatch('user:a', 'wiki/x.md', 'default', 'commented');
    expect(w.get('user:a', 'wiki/x.md')).toMatchObject({ reason: 'edited', muted: false });
    w.unwatch('user:a', 'wiki/x.md', 'default');
    w.autoWatch('user:a', 'wiki/x.md', 'default', 'edited');
    expect(w.isWatching('user:a', 'wiki/x.md')).toBe(false);
    w.watch('user:a', 'wiki/x.md', 'default');
    expect(w.get('user:a', 'wiki/x.md')).toMatchObject({ reason: 'manual', muted: false });

    w.watch('user:b', 'wiki/x.md', 'default');
    w.watch('user:b', 'wiki/y.md', 'default');
    w.followMovedPage('wiki/x.md', 'wiki/y.md', 'default');
    expect(w.watchers('wiki/y.md').sort()).toEqual(['user:a', 'user:b']);
    expect(w.watchers('wiki/x.md')).toEqual([]);
    expect(w.watchedBy('user:b').map((x) => x.page_path)).toEqual(['wiki/y.md']);
  });
});

describe('NotificationStore.addOrRefresh', () => {
  it('folds repeated unread notifications from one actor about one page', () => {
    const db = new DatabaseSync(':memory:');
    const n = new NotificationStore(db);
    n.init();
    const base = { kind: 'page_updated' as const, actor: 'bob', workspace: 'default', page_path: 'wiki/x.md' };
    expect(n.addOrRefresh('user:a', { ...base, excerpt: 'one' })).not.toBeNull();
    expect(n.addOrRefresh('user:a', { ...base, excerpt: 'two' })).toBeNull();
    expect(n.list(['user:a'], { canRead: () => true }).map((x) => x.excerpt)).toEqual(['two']);
    n.markRead(['user:a'], 'all');
    n.addOrRefresh('user:a', { ...base, excerpt: 'three' });
    expect(n.list(['user:a'], { canRead: () => true })).toHaveLength(2);
  });
});

describe('AuditStore', () => {
  it('filters by page and outcome, and tells listeners after storing', async () => {
    const db = new DatabaseSync(':memory:');
    const audit = new AuditStore(db);
    audit.init();
    const seen: string[] = [];
    audit.onRecord((r) => seen.push(r.operation));
    const entry = { actor: 'a', client: 'web', subject: 'a', workspace: 'default', pageIds: [], sources: [], summary: '' };
    audit.record({ ...entry, operation: 'update', pagePaths: ['wiki/x.md'], outcome: 'committed' });
    audit.record({ ...entry, operation: 'mcp:read_page', pagePaths: ['wiki/x.md'], outcome: 'read' });
    audit.record({ ...entry, operation: 'update', pagePaths: ['wiki/y.md'], outcome: 'committed' });
    expect(seen).toEqual([]);
    await Promise.resolve();
    expect(seen).toEqual(['update', 'mcp:read_page', 'update']);
    expect(audit.query({ pagePaths: ['wiki/x.md'] })).toHaveLength(2);
    expect(audit.query({ pagePaths: ['wiki/x.md'], outcome: 'committed' })).toHaveLength(1);
    expect(audit.query({ pagePaths: [] })).toHaveLength(0);
  });
});
