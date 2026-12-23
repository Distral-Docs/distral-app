import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import type { AuthPrincipal } from '@distral/shared';
import {
  AuditStore,
  CommentService,
  GitKnowledgeStore,
  KnowledgeService,
  PAGE_COMMENT_MIGRATIONS,
  SqliteSearchIndex,
  migrate,
  schemaVersion,
} from '@distral/core';

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()!();
});

function person(subject: string, extra: Partial<AuthPrincipal> = {}): AuthPrincipal {
  return {
    subject,
    clientId: 'distral-web-ui',
    scopes: ['knowledge:read', 'knowledge:write'],
    workspaces: ['*'],
    authType: 'oauth',
    actorType: 'human',
    ...extra,
  };
}

const alice = person('alice');
const bob = person('bob');
const admin = person('root', { scopes: ['knowledge:read', 'knowledge:write', 'admin'] });
const agent = person('alice', { clientId: 'claude-code', authType: 'pat', actorType: 'agent' });
const viewer = person('vera', { scopes: ['knowledge:read'] });

const PAGE = 'wiki/team/auth-spec.md';

async function setup() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'distral-threads-'));
  cleanups.push(() => fs.rm(dir, { recursive: true, force: true }));
  const index = new SqliteSearchIndex(path.join(dir, 'index.db'));
  cleanups.push(() => index.close());
  const knowledge = new KnowledgeService({
    store: new GitKnowledgeStore(path.join(dir, 'repo')),
    index,
    audit: new AuditStore(index.db),
  });
  await knowledge.init();
  const comments = new CommentService({ db: index.db, knowledge });
  comments.init();
  await knowledge.createPage(alice, {
    page_path: PAGE,
    title: 'Auth Spec',
    page_type: 'spec',
    content_markdown: '# Auth Spec\n\n## Tokens\nTokens expire after 7 days.\n',
    actor: 'alice',
    client: 'web',
    authorization_basis: { mode: 'user_directed', user_intent_summary: 'Create spec' },
  });
  return { knowledge, comments, db: index.db };
}

describe('comment threads', () => {
  it('nests replies under their thread, oldest first, and a reply to a reply joins the thread', async () => {
    const { comments } = await setup();
    const root = await comments.createComment(alice, { page_path: PAGE, body: 'Is 7 days right?' });
    const r1 = await comments.createComment(bob, { parent_id: root.id, body: 'Security asked for 1 day.' });
    const r2 = await comments.createComment(alice, { parent_id: r1.id, body: 'OK, I will change it.' });
    expect(r1.page_path).toBe(PAGE);
    expect(r2.parent_id).toBe(root.id);

    const threads = comments.listComments(alice, { page_path: PAGE });
    expect(threads).toHaveLength(1);
    expect(threads[0]!.id).toBe(root.id);
    expect(threads[0]!.replies.map((r) => r.body)).toEqual(['Security asked for 1 day.', 'OK, I will change it.']);
    expect(comments.getThread(bob, r2.id).replies).toHaveLength(2);
  });

  it('records whether a person or an agent wrote a comment', async () => {
    const { comments } = await setup();
    const fromAgent = await comments.createComment(agent, { page_path: PAGE, body: 'I updated the token section.' });
    const fromPerson = await comments.createComment(alice, { page_path: PAGE, body: 'Thanks.' });
    expect(fromAgent).toMatchObject({ author: 'alice', author_type: 'agent', author_client: 'claude-code' });
    expect(fromPerson).toMatchObject({ author_type: 'human', author_client: null });
  });

  it('keeps section, quote and suggestion on the thread, not on replies', async () => {
    const { comments } = await setup();
    const root = await comments.createComment(alice, { page_path: PAGE, section_heading: 'Tokens', body: 'x' });
    await expect(
      comments.createComment(bob, { parent_id: root.id, body: 'y', suggested_markdown: '- z' }),
    ).rejects.toThrow(/reply has only a body/);
    await expect(
      comments.createComment(bob, { parent_id: root.id, page_path: 'wiki/team/other.md', body: 'y' }),
    ).rejects.toThrow(/another page/);
    await expect(comments.createComment(bob, { body: 'no page' })).rejects.toThrow(/page_path is required/);
  });

  it('reopens a resolved thread on reply, and resolves only threads', async () => {
    const { comments } = await setup();
    const root = await comments.createComment(alice, { page_path: PAGE, body: 'Question' });
    const reply = await comments.createComment(bob, { parent_id: root.id, body: 'Answer' });
    await comments.resolveComment(alice, { comment_id: root.id, action: 'resolve', actor: 'alice', client: 'web' });
    expect(comments.listComments(alice, { page_path: PAGE, status: 'resolved' })).toHaveLength(1);

    await expect(
      comments.resolveComment(alice, { comment_id: reply.id, action: 'resolve', actor: 'alice', client: 'web' }),
    ).rejects.toThrow(/not one of its replies/);

    await comments.createComment(bob, { parent_id: root.id, body: 'One more thing' });
    expect(comments.getThread(alice, root.id).status).toBe('open');
  });

  it('lets only the author edit, and marks the edit', async () => {
    const { comments } = await setup();
    const root = await comments.createComment(alice, { page_path: PAGE, body: 'Typo hre', suggested_markdown: '- a' });
    expect(() => comments.editComment(bob, { comment_id: root.id, body: 'hijack' })).toThrow(/Only the person/);
    const edited = comments.editComment(alice, { comment_id: root.id, body: 'Typo here', suggested_markdown: '' });
    expect(edited.body).toBe('Typo here');
    expect(edited.suggested_markdown).toBeNull();
    expect(edited.edited_at).not.toBeNull();
    expect(() => comments.editComment(alice, { comment_id: root.id, body: '   ' })).toThrow(/cannot be empty/);
  });

  it('refuses to edit or merge again once merged', async () => {
    const { comments, knowledge } = await setup();
    const root = await comments.createComment(alice, {
      page_path: PAGE,
      section_heading: 'Tokens',
      body: 'Add revocation',
      suggested_markdown: '- Revoked tokens fail at once.',
    });
    const merged = await comments.resolveComment(alice, {
      comment_id: root.id,
      action: 'merge',
      actor: 'alice',
      client: 'web',
    });
    expect(merged.comment.status).toBe('merged');
    expect((await knowledge.readPage(alice, { page_path: PAGE })).content_markdown).toContain('Revoked tokens fail');
    expect(() => comments.editComment(alice, { comment_id: root.id, body: 'later' })).toThrow(/merged/);
    await expect(
      comments.resolveComment(alice, { comment_id: root.id, action: 'merge', actor: 'alice', client: 'web' }),
    ).rejects.toThrow(/already merged/);
  });

  it('lets the author or an admin delete, and deleting a thread deletes its replies', async () => {
    const { comments } = await setup();
    const root = await comments.createComment(alice, { page_path: PAGE, body: 'Thread' });
    const reply = await comments.createComment(bob, { parent_id: root.id, body: 'Reply' });
    expect(() => comments.deleteComment(alice, reply.id)).toThrow(/Only the person who wrote a comment, or an admin/);
    expect(comments.deleteComment(bob, reply.id)).toBe(true);
    await comments.createComment(bob, { parent_id: root.id, body: 'Reply 2' });
    expect(comments.deleteComment(admin, root.id)).toBe(true);
    expect(comments.listComments(alice, { page_path: PAGE })).toHaveLength(0);
    expect(comments.deleteComment(alice, 'cmt_missing')).toBe(false);
  });

  it('keeps viewers from commenting and replies follow a moved page', async () => {
    const { comments, knowledge } = await setup();
    const root = await comments.createComment(alice, { page_path: PAGE, body: 'Thread' });
    await expect(comments.createComment(viewer, { parent_id: root.id, body: 'hi' })).rejects.toThrow();
    await comments.createComment(bob, { parent_id: root.id, body: 'Reply' });
    const page = await knowledge.readPage(alice, { page_path: PAGE });
    await knowledge.movePage(alice, {
      page_path: PAGE,
      new_path: 'wiki/team/auth.md',
      expected_revision: page.revision,
      actor: 'alice',
      client: 'web',
      authorization_basis: { mode: 'user_directed', user_intent_summary: 'Rename' },
    });
    const moved = comments.listComments(alice, { page_path: 'wiki/team/auth.md' });
    expect(moved[0]!.replies[0]!.page_path).toBe('wiki/team/auth.md');
  });
});

describe('page_comments migrations 2 and 3', () => {
  it('upgrades a v1 table in place and keeps old comments as threads', async () => {
    const db = new DatabaseSync(':memory:');
    migrate(db, 'page_comments', PAGE_COMMENT_MIGRATIONS.slice(0, 1));
    db.prepare(
      `INSERT INTO page_comments (id, page_path, workspace, body, author, status, created_at)
       VALUES ('cmt_old', 'wiki/x.md', 'default', 'Old comment', 'alice', 'open', '2026-01-01T00:00:00Z')`,
    ).run();
    migrate(db, 'page_comments', PAGE_COMMENT_MIGRATIONS);
    expect(schemaVersion(db, 'page_comments')).toBe(3);
    const row = db.prepare('SELECT parent_id, author_type, edited_at, proposal_id FROM page_comments').get() as Record<string, unknown>;
    expect(row).toEqual({ parent_id: null, author_type: 'human', edited_at: null, proposal_id: null });
    db.close();
  });
});
