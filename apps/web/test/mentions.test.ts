import { describe, expect, it } from 'vitest';
import {
  activeMentionQuery,
  describeNotification,
  parsePageUpdate,
  filterMentionTargets,
  insertMention,
  splitMentions,
} from '../src/ui/mentions';
import type { MentionTarget } from '../src/api';

const targets: MentionTarget[] = [
  { kind: 'agent', handle: 'claude-code', name: 'Claude Code' },
  { kind: 'person', handle: 'bob', name: 'Bob Ito' },
  { kind: 'person', handle: 'maya', name: 'Maya Chen' },
  { kind: 'person', handle: 'chen.w', name: 'Wei Chen' },
];

describe('typing a mention', () => {
  it('finds the @query before the caret, but not inside an email or after a space', () => {
    expect(activeMentionQuery('Hi @ma', 6)).toEqual({ start: 3, query: 'ma' });
    expect(activeMentionQuery('@', 1)).toEqual({ start: 0, query: '' });
    expect(activeMentionQuery('mail maya@exa', 13)).toBeNull();
    expect(activeMentionQuery('Hi @maya done', 13)).toBeNull();
    expect(activeMentionQuery('no at sign', 5)).toBeNull();
  });
  it('ranks handle matches, then names, people before agents', () => {
    expect(filterMentionTargets(targets, 'c').map((t) => t.handle)).toEqual(['chen.w', 'claude-code', 'maya']);
    expect(filterMentionTargets(targets, '').map((t) => t.handle)).toEqual(['bob', 'maya', 'chen.w', 'claude-code']);
    expect(filterMentionTargets(targets, 'zzz')).toEqual([]);
  });
  it('inserts the handle with a trailing space and moves the caret', () => {
    expect(insertMention('Hi @ma thanks', 3, 6, 'maya')).toEqual({ text: 'Hi @maya  thanks', caret: 9 });
  });
});

describe('showing mentions', () => {
  it('highlights only known handles', () => {
    expect(splitMentions('Ask @bob and @nobody, or maya@example.com.', new Set(['bob', 'maya']))).toEqual([
      { text: 'Ask ', mention: false },
      { text: '@bob', mention: true },
      { text: ' and @nobody, or maya@example.com.', mention: false },
    ]);
    expect(splitMentions('@maya.', new Set(['maya']))).toEqual([
      { text: '@maya', mention: true },
      { text: '.', mention: false },
    ]);
  });
  it('says who, what and where in one line, and keeps only a note someone wrote', () => {
    const base = { actor_name: 'Bob Ito', actor_type: 'human' as const, actor_client_name: null };
    const update = (excerpt: string) => describeNotification({ ...base, kind: 'page_updated', excerpt }, 'Harbour map');
    expect(update('edited: Update wiki/log/a/harbour-map.md')).toBe('Bob Ito edited Harbour map');
    expect(update('moved: Move wiki/a.md -> wiki/b.md')).toBe('Bob Ito moved Harbour map');
    expect(describeNotification({ ...base, kind: 'mention', excerpt: '@maya look' }, 'Harbour map')).toBe('Bob Ito mentioned you on Harbour map');
    expect(describeNotification({ ...base, kind: 'proposal_created', excerpt: '' }, 'Harbour map')).toBe('Bob Ito suggested a change to Harbour map');
    expect(parsePageUpdate('edited: Update wiki/log/a/harbour-map.md').note).toBe('');
    expect(parsePageUpdate('edited: Update the pier numbers')).toEqual({ verb: 'edited', note: 'Update the pier numbers' });
    expect(parsePageUpdate('edited')).toEqual({ verb: 'edited', note: '' });
  });

  it('words each kind of notification', () => {
    const base = { actor_name: 'Bob Ito', actor_type: 'human' as const, actor_client_name: null, excerpt: '' };
    expect(describeNotification({ ...base, kind: 'mention' })).toBe('Bob Ito mentioned you');
    expect(describeNotification({ ...base, kind: 'reply', actor_type: 'agent', actor_client_name: 'Claude Code' })).toBe(
      "Claude Code replied in a thread you're in",
    );
    expect(describeNotification({ ...base, kind: 'thread_resolved' })).toBe('Bob Ito resolved your thread');
    expect(describeNotification({ ...base, kind: 'page_updated' })).toBe('Bob Ito changed a page you watch');
    expect(describeNotification({ ...base, kind: 'page_comment' })).toBe('Bob Ito commented on a page you watch');
    expect(describeNotification({ ...base, kind: 'review_requested' })).toBe('Bob Ito asked you to review a change');
    expect(describeNotification({ ...base, kind: 'proposal_resolved' })).toBe('Bob Ito reviewed a change');
  });
});
