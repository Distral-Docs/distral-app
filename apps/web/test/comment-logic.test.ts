import { describe, expect, it } from 'vitest';
import type { CommentThread, PageComment } from '../src/api';
import {
  applyCommentChange,
  canDeleteComment,
  canEditComment,
  commentAuthorLabel,
  formatCommentTime,
  initials,
  removeComment,
} from '../src/ui/comment-logic';

function comment(over: Partial<PageComment> = {}): PageComment {
  return {
    id: 'cmt_1',
    parent_id: null,
    page_path: 'wiki/a.md',
    workspace: 'default',
    section_heading: null,
    quote_text: null,
    body: 'Hello',
    suggested_markdown: null,
    author: 'alice',
    author_name: 'Alice Ng',
    author_type: 'human',
    author_client_name: null,
    status: 'open',
    created_at: '2026-12-23T10:00:00Z',
    edited_at: null,
    resolved_at: null,
    resolved_by: null,
    merged_revision: null,
    ...over,
  };
}
const thread = (over: Partial<CommentThread> = {}): CommentThread => ({ ...comment(), replies: [], ...over });

describe('comment permissions in the panel', () => {
  const alice = { subject: 'alice', isAdmin: false, canWrite: true };
  const bob = { subject: 'bob', isAdmin: false, canWrite: true };
  const admin = { subject: 'root', isAdmin: true, canWrite: true };
  it('lets only the author edit, and not after a merge', () => {
    expect(canEditComment(comment(), comment(), alice)).toBe(true);
    expect(canEditComment(comment(), comment(), bob)).toBe(false);
    expect(canEditComment(comment(), comment({ status: 'merged' }), alice)).toBe(false);
    expect(canEditComment(comment(), comment(), { ...alice, canWrite: false })).toBe(false);
  });
  it('lets the author or an admin delete', () => {
    expect(canDeleteComment(comment(), alice)).toBe(true);
    expect(canDeleteComment(comment(), bob)).toBe(false);
    expect(canDeleteComment(comment(), admin)).toBe(true);
  });
});

describe('comment display', () => {
  it('names agents by their app, for the person they work for', () => {
    expect(commentAuthorLabel(comment())).toEqual({ name: 'Alice Ng', agent: null });
    expect(
      commentAuthorLabel(comment({ author_type: 'agent', author_client_name: 'Claude Code' })),
    ).toEqual({ name: 'Claude Code', agent: 'Alice Ng' });
  });
  it('makes initials from names and emails', () => {
    expect(initials('Alice Ng')).toBe('AN');
    expect(initials('bob@example.com')).toBe('B');
    expect(initials('mary-jane watson')).toBe('MW');
    expect(initials('')).toBe('?');
  });
  it('shows short relative times, then a date', () => {
    const now = new Date('2026-12-23T12:00:00Z');
    expect(formatCommentTime('2026-12-23T11:59:40Z', now)).toBe('just now');
    expect(formatCommentTime('2026-12-23T11:55:00Z', now)).toBe('5m');
    expect(formatCommentTime('2026-12-23T09:00:00Z', now)).toBe('3h');
    expect(formatCommentTime('2026-12-21T12:00:00Z', now)).toBe('2d');
    expect(formatCommentTime('2026-11-01T12:00:00Z', now)).not.toMatch(/d$/);
  });
});

describe('updating the thread list', () => {
  it('adds new threads first and replies last, and reopens a resolved thread on reply', () => {
    let threads = [thread({ status: 'resolved' })];
    threads = applyCommentChange(threads, comment({ id: 'cmt_2' }));
    expect(threads.map((t) => t.id)).toEqual(['cmt_2', 'cmt_1']);
    threads = applyCommentChange(threads, comment({ id: 'r1', parent_id: 'cmt_1', body: 'reply' }));
    expect(threads[1]!.replies.map((r) => r.id)).toEqual(['r1']);
    expect(threads[1]!.status).toBe('open');
    threads = applyCommentChange(threads, comment({ id: 'r1', parent_id: 'cmt_1', body: 'edited' }));
    expect(threads[1]!.replies[0]!.body).toBe('edited');
  });
  it('keeps replies when the thread itself changes, and removes replies or whole threads', () => {
    let threads = [thread({ replies: [comment({ id: 'r1', parent_id: 'cmt_1' })] })];
    threads = applyCommentChange(threads, comment({ status: 'resolved' }));
    expect(threads[0]!.replies).toHaveLength(1);
    expect(threads[0]!.status).toBe('resolved');
    expect(removeComment(threads, 'r1')[0]!.replies).toHaveLength(0);
    expect(removeComment(threads, 'cmt_1')).toHaveLength(0);
  });
});
