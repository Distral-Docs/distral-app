import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import {
  AuthorizationError,
  NotFoundError,
  ValidationError,
  inferWorkspaceFromPath,
  normalizeWikiPath,
  type AuthPrincipal,
} from '@distral/shared';
import type { KnowledgeService } from './knowledge-service.js';
import { migrate, type Migration } from './migrations.js';

/** Schema history for page_comments. Append only; see migrations.ts. */
export const PAGE_COMMENT_MIGRATIONS: readonly Migration[] = [
  {
    version: 1,
    name: 'baseline (v0.1.0)',
    up: (db) =>
      db.exec(`
      CREATE TABLE IF NOT EXISTS page_comments (
        id TEXT PRIMARY KEY,
        page_path TEXT NOT NULL,
        workspace TEXT NOT NULL,
        section_heading TEXT,
        quote_text TEXT,
        body TEXT NOT NULL,
        suggested_markdown TEXT,
        author TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'open',
        created_at TEXT NOT NULL,
        resolved_at TEXT,
        resolved_by TEXT,
        merged_revision TEXT
      );

      CREATE INDEX IF NOT EXISTS idx_page_comments_path
        ON page_comments(page_path, created_at DESC);
      `),
  },
  {
    version: 2,
    name: 'comment threads: replies, edits and agent authors',
    up: (db) =>
      db.exec(`
      ALTER TABLE page_comments ADD COLUMN parent_id TEXT;
      ALTER TABLE page_comments ADD COLUMN edited_at TEXT;
      ALTER TABLE page_comments ADD COLUMN author_type TEXT NOT NULL DEFAULT 'human';
      ALTER TABLE page_comments ADD COLUMN author_client TEXT;
      CREATE INDEX IF NOT EXISTS idx_page_comments_parent
        ON page_comments(parent_id, created_at);
      `),
  },
  {
    version: 3,
    name: 'comment threads on proposed changes',
    up: (db) =>
      db.exec(`
      ALTER TABLE page_comments ADD COLUMN proposal_id TEXT;
      CREATE INDEX IF NOT EXISTS idx_page_comments_proposal
        ON page_comments(proposal_id, created_at);
      `),
  },
];

/** Longest comment body accepted, in characters. */
export const COMMENT_BODY_MAX = 5000;

export type CommentStatus = 'open' | 'resolved' | 'merged';

export interface PageComment {
  id: string;
  /** The thread this comment replies to; null for the comment that starts a thread. */
  parent_id: string | null;
  /** Set when the thread discusses a proposed change rather than the page itself. */
  proposal_id: string | null;
  page_path: string;
  workspace: string;
  section_heading: string | null;
  quote_text: string | null;
  body: string;
  suggested_markdown: string | null;
  author: string;
  /** Whether a person or an agent (an access token or connected AI app) wrote it. */
  author_type: 'human' | 'agent';
  /** The client the comment came from (the agent's app), when an agent wrote it. */
  author_client: string | null;
  /** On a reply, always the thread's status is what counts; see CommentThread. */
  status: CommentStatus;
  created_at: string;
  edited_at: string | null;
  resolved_at: string | null;
  resolved_by: string | null;
  merged_revision: string | null;
}

/** A thread: the comment that starts it, with its replies oldest first. */
export interface CommentThread extends PageComment {
  replies: PageComment[];
}

export interface CreateCommentInput {
  /** Required for a new thread; a reply takes its page from the thread. */
  page_path?: string;
  /** Reply to this thread. A reply to a reply joins the same thread. */
  parent_id?: string;
  /**
   * Start the thread on a proposed change to the page. The caller checks that the proposal
   * exists and targets this page.
   */
  proposal_id?: string;
  /** With proposal_id, for a proposal that creates a page: the workspace it would go in. */
  workspace?: string;
  section_heading?: string;
  quote_text?: string;
  body: string;
  suggested_markdown?: string;
}

export interface EditCommentInput {
  comment_id: string;
  body?: string;
  /** Empty string removes the suggestion. Only the comment that starts a thread has one. */
  suggested_markdown?: string;
}

export interface ResolveCommentInput {
  comment_id: string;
  action: 'resolve' | 'reopen' | 'merge';
  expected_revision?: string;
  actor: string;
  client: string;
}

function rowToComment(row: Record<string, unknown>): PageComment {
  return {
    id: String(row.id),
    parent_id: row.parent_id ? String(row.parent_id) : null,
    proposal_id: row.proposal_id ? String(row.proposal_id) : null,
    page_path: String(row.page_path),
    workspace: String(row.workspace),
    section_heading: row.section_heading ? String(row.section_heading) : null,
    quote_text: row.quote_text ? String(row.quote_text) : null,
    body: String(row.body),
    suggested_markdown: row.suggested_markdown ? String(row.suggested_markdown) : null,
    author: String(row.author),
    author_type: row.author_type === 'agent' ? 'agent' : 'human',
    author_client: row.author_client ? String(row.author_client) : null,
    status: String(row.status) as CommentStatus,
    created_at: String(row.created_at),
    edited_at: row.edited_at ? String(row.edited_at) : null,
    resolved_at: row.resolved_at ? String(row.resolved_at) : null,
    resolved_by: row.resolved_by ? String(row.resolved_by) : null,
    merged_revision: row.merged_revision ? String(row.merged_revision) : null,
  };
}

/**
 * Integrates an approved comment's Markdown addition either at the end of the named heading
 * section (before the next heading of equal or higher level) or at the end of the page.
 */
function integrateAdditionIntoMarkdown(
  currentBody: string,
  addition: string,
  sectionHeading: string | null,
): string {
  const cleanAddition = addition.trim();
  if (!sectionHeading?.trim()) {
    return `${currentBody.trimEnd()}\n\n${cleanAddition}\n`;
  }

  const lines = currentBody.split(/\r?\n/);
  const targetNorm = sectionHeading.trim().toLowerCase();
  let inFence = false;
  let headingIdx = -1;
  let headingLevel = 0;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (/^\s*```/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const m = line.match(/^(#{1,6})\s+(.+?)\s*$/);
    if (!m) continue;
    if (m[2]!.trim().toLowerCase() === targetNorm) {
      headingIdx = i;
      headingLevel = m[1]!.length;
      break;
    }
  }

  if (headingIdx === -1) {
    return `${currentBody.trimEnd()}\n\n${cleanAddition}\n`;
  }

  let insertAt = lines.length;
  inFence = false;
  for (let i = headingIdx + 1; i < lines.length; i++) {
    const line = lines[i]!;
    if (/^\s*```/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const m = line.match(/^(#{1,6})\s+(.+?)\s*$/);
    if (m && m[1]!.length <= headingLevel) {
      insertAt = i;
      break;
    }
  }

  const before = lines.slice(0, insertAt).join('\n').trimEnd();
  const after = lines.slice(insertAt).join('\n').replace(/^\n+/, '');
  if (!after) {
    return `${before}\n\n${cleanAddition}\n`;
  }
  return `${before}\n\n${cleanAddition}\n\n${after}\n`;
}

const SELECT_BY_ID = 'SELECT * FROM page_comments WHERE id = ?';

/** What happened to a comment, for notifications and activity. Sent after the change is stored. */
export type CommentEvent =
  | { type: 'created'; comment: PageComment; thread: CommentThread; principal: AuthPrincipal }
  | { type: 'edited'; comment: PageComment; previous_body: string; thread: CommentThread; principal: AuthPrincipal }
  | {
      type: 'resolved' | 'reopened' | 'merged';
      comment: PageComment;
      thread: CommentThread;
      principal: AuthPrincipal;
    }
  | { type: 'deleted'; comment: PageComment; principal: AuthPrincipal };

export class CommentService {
  private readonly db: DatabaseSync;
  private readonly knowledge: KnowledgeService;
  private readonly listeners: Array<(event: CommentEvent) => void> = [];

  constructor(deps: { db: DatabaseSync; knowledge: KnowledgeService }) {
    this.db = deps.db;
    this.knowledge = deps.knowledge;
    // Comments, replies included, follow their page when it moves.
    this.knowledge.onPageMoved(({ from, to, workspace }) => {
      this.db
        .prepare('UPDATE page_comments SET page_path = ?, workspace = ? WHERE page_path = ?')
        .run(to, workspace, from);
    });
  }

  init(): void {
    migrate(this.db, 'page_comments', PAGE_COMMENT_MIGRATIONS);
  }

  /** Listens for comment changes. A listener that throws never undoes the change. */
  onEvent(listener: (event: CommentEvent) => void): void {
    this.listeners.push(listener);
  }

  private emit(event: CommentEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch {
        // Notifications are best effort; the comment is already saved.
      }
    }
  }

  private threadOf(comment: PageComment): CommentThread {
    const root = comment.parent_id ? this.mustFind(comment.parent_id) : comment;
    return { ...root, replies: this.repliesOf(root.id) };
  }

  private find(id: string): PageComment | null {
    const row = this.db.prepare(SELECT_BY_ID).get(id) as Record<string, unknown> | undefined;
    return row ? rowToComment(row) : null;
  }

  private mustFind(id: string): PageComment {
    const found = this.find(id);
    if (!found) throw new NotFoundError(`Comment "${id}" not found`);
    return found;
  }

  private repliesOf(threadId: string): PageComment[] {
    return (
      this.db
        .prepare('SELECT * FROM page_comments WHERE parent_id = ? ORDER BY created_at ASC, rowid ASC')
        .all(threadId) as Record<string, unknown>[]
    ).map(rowToComment);
  }

  private assertBody(body: string): string {
    const trimmed = body.trim();
    if (!trimmed) throw new ValidationError('Comment body cannot be empty.');
    if (trimmed.length > COMMENT_BODY_MAX) {
      throw new ValidationError(`Comment body is longer than ${COMMENT_BODY_MAX} characters.`);
    }
    return trimmed;
  }

  /**
   * The threads on a page, newest first, each with its replies oldest first. A status filter
   * applies to threads; a thread's replies always come with it.
   */
  listComments(
    principal: AuthPrincipal,
    input: {
      page_path: string;
      status?: CommentStatus;
      /** Only threads on this proposed change. Without it, proposal threads are left out. */
      proposal_id?: string;
    },
  ): CommentThread[] {
    this.knowledge.policy.assertScope(principal, 'knowledge:read');
    const normalizedPath = normalizeWikiPath(input.page_path);
    const ws = inferWorkspaceFromPath(normalizedPath, 'default');
    this.knowledge.policy.assertPageRead(principal, { path: normalizedPath, workspace: ws });

    const rows = this.db
      .prepare(`SELECT * FROM page_comments WHERE page_path = ? ORDER BY created_at DESC, rowid DESC`)
      .all(normalizedPath) as Record<string, unknown>[];
    const all = rows.map(rowToComment);
    // Comments from before threads existed have no parent and so each start their own thread.
    const roots = all.filter((c) => !c.parent_id);
    const repliesByThread = new Map<string, PageComment[]>();
    for (const c of all) {
      if (!c.parent_id) continue;
      const list = repliesByThread.get(c.parent_id) ?? [];
      list.unshift(c); // rows come newest first; replies read oldest first
      repliesByThread.set(c.parent_id, list);
    }
    return roots
      .filter((t) => (input.proposal_id ? t.proposal_id === input.proposal_id : !t.proposal_id))
      .filter((t) => !input.status || t.status === input.status)
      .map((t) => ({ ...t, replies: repliesByThread.get(t.id) ?? [] }));
  }

  /** One thread, by the id of any comment in it. */
  getThread(principal: AuthPrincipal, commentId: string): CommentThread {
    this.knowledge.policy.assertScope(principal, 'knowledge:read');
    const found = this.mustFind(commentId);
    const root = found.parent_id ? this.mustFind(found.parent_id) : found;
    this.knowledge.policy.assertPageRead(principal, { path: root.page_path, workspace: root.workspace });
    return { ...root, replies: this.repliesOf(root.id) };
  }

  async createComment(
    principal: AuthPrincipal,
    input: CreateCommentInput,
  ): Promise<PageComment> {
    this.knowledge.policy.assertScope(principal, 'knowledge:write');
    const body = this.assertBody(input.body);
    const now = new Date().toISOString();
    const author = {
      author: principal.subject,
      author_type: (principal.actorType === 'agent' ? 'agent' : 'human') as PageComment['author_type'],
      author_client: principal.actorType === 'agent' ? principal.clientId : null,
    };

    let comment: PageComment;
    if (input.parent_id) {
      const target = this.mustFind(input.parent_id);
      const thread = target.parent_id ? this.mustFind(target.parent_id) : target;
      this.assertMayComment(principal, thread);
      if (input.page_path && normalizeWikiPath(input.page_path) !== thread.page_path) {
        throw new ValidationError('That thread is on another page.');
      }
      if (input.suggested_markdown?.trim() || input.section_heading?.trim() || input.quote_text?.trim()) {
        throw new ValidationError(
          'A reply has only a body. Section, quoted text and suggested text belong to the comment that starts the thread.',
        );
      }
      comment = {
        id: `cmt_${randomUUID().slice(0, 12)}`,
        parent_id: thread.id,
        proposal_id: thread.proposal_id,
        page_path: thread.page_path,
        workspace: thread.workspace,
        section_heading: null,
        quote_text: null,
        body,
        suggested_markdown: null,
        ...author,
        status: 'open',
        created_at: now,
        edited_at: null,
        resolved_at: null,
        resolved_by: null,
        merged_revision: null,
      };
      // Replying to a resolved thread opens it again; a merged thread stays merged.
      if (thread.status === 'resolved') {
        this.db
          .prepare(`UPDATE page_comments SET status = 'open', resolved_at = NULL, resolved_by = NULL WHERE id = ?`)
          .run(thread.id);
      }
    } else {
      if (!input.page_path) throw new ValidationError('page_path is required to start a thread.');
      let page: { page_path: string; frontmatter: { workspace: string } };
      try {
        page = await this.knowledge.readPage(principal, { page_path: input.page_path });
      } catch (err) {
        // A proposal to create a page has no page yet; its thread lives at the proposed path.
        if (!(err instanceof NotFoundError) || !input.proposal_id || !input.workspace) throw err;
        page = { page_path: normalizeWikiPath(input.page_path), frontmatter: { workspace: input.workspace } };
      }
      this.assertMayComment(principal, { page_path: page.page_path, workspace: page.frontmatter.workspace });
      comment = {
        id: `cmt_${randomUUID().slice(0, 12)}`,
        parent_id: null,
        proposal_id: input.proposal_id?.trim() || null,
        page_path: page.page_path,
        workspace: page.frontmatter.workspace,
        section_heading: input.section_heading?.trim() || null,
        quote_text: input.quote_text?.trim() || null,
        body,
        suggested_markdown: input.suggested_markdown?.trim() || null,
        ...author,
        status: 'open',
        created_at: now,
        edited_at: null,
        resolved_at: null,
        resolved_by: null,
        merged_revision: null,
      };
    }

    this.db
      .prepare(
        `INSERT INTO page_comments (
          id, parent_id, proposal_id, page_path, workspace, section_heading, quote_text, body,
          suggested_markdown, author, author_type, author_client, status, created_at,
          edited_at, resolved_at, resolved_by, merged_revision
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        comment.id,
        comment.parent_id,
        comment.proposal_id,
        comment.page_path,
        comment.workspace,
        comment.section_heading,
        comment.quote_text,
        comment.body,
        comment.suggested_markdown,
        comment.author,
        comment.author_type,
        comment.author_client,
        comment.status,
        comment.created_at,
        comment.edited_at,
        comment.resolved_at,
        comment.resolved_by,
        comment.merged_revision,
      );

    this.emit({ type: 'created', comment, thread: this.threadOf(comment), principal });
    return comment;
  }

  /** Commenting needs write access to the space, and that the page is open to them; a page rule against changing it is no bar. */
  private assertMayComment(principal: AuthPrincipal, on: { page_path: string; workspace: string }): void {
    this.knowledge.policy.assertPageRead(principal, { path: on.page_path, workspace: on.workspace });
    this.knowledge.policy.assertWorkspaceWrite(principal, on.workspace, { page: 'each page' });
  }

  /**
   * People own what they and their agents wrote. An agent owns only what it wrote itself, not the
   * comments of the person whose token it uses.
   */
  private wroteComment(principal: AuthPrincipal, comment: PageComment): boolean {
    if (comment.author !== principal.subject) return false;
    if (principal.actorType !== 'agent') return true;
    return comment.author_type === 'agent' && comment.author_client === principal.clientId;
  }

  /** Changes the text of a comment. Only its author may, and not once it has been merged. */
  editComment(principal: AuthPrincipal, input: EditCommentInput): PageComment {
    this.knowledge.policy.assertScope(principal, 'knowledge:write');
    const existing = this.mustFind(input.comment_id);
    this.assertMayComment(principal, existing);
    if (!this.wroteComment(principal, existing)) {
      throw new AuthorizationError('INSUFFICIENT_SCOPE', 'Only the person who wrote a comment can edit it.');
    }
    if (existing.status === 'merged') {
      throw new ValidationError('This comment was merged into the page, so it can no longer be edited.');
    }
    if (input.body === undefined && input.suggested_markdown === undefined) {
      throw new ValidationError('Nothing to change: send body or suggested_markdown.');
    }
    if (input.suggested_markdown !== undefined && existing.parent_id) {
      throw new ValidationError('A reply cannot carry suggested text.');
    }
    const body = input.body === undefined ? existing.body : this.assertBody(input.body);
    const suggested =
      input.suggested_markdown === undefined ? existing.suggested_markdown : input.suggested_markdown.trim() || null;
    this.db
      .prepare('UPDATE page_comments SET body = ?, suggested_markdown = ?, edited_at = ? WHERE id = ?')
      .run(body, suggested, new Date().toISOString(), existing.id);
    const edited = this.mustFind(existing.id);
    this.emit({ type: 'edited', comment: edited, previous_body: existing.body, thread: this.threadOf(edited), principal });
    return edited;
  }

  async resolveComment(
    principal: AuthPrincipal,
    input: ResolveCommentInput,
  ): Promise<{ comment: PageComment; committed_revision?: string }> {
    this.knowledge.policy.assertScope(principal, 'knowledge:write');
    const existing = this.mustFind(input.comment_id);
    this.assertMayComment(principal, existing);
    if (existing.parent_id) {
      throw new ValidationError('Resolve, reopen or merge the thread, not one of its replies.');
    }
    const now = new Date().toISOString();

    if (input.action === 'reopen') {
      this.db
        .prepare(
          `UPDATE page_comments
           SET status = 'open', resolved_at = NULL, resolved_by = NULL
           WHERE id = ?`,
        )
        .run(existing.id);
      const reopened = this.mustFind(existing.id);
      this.emit({ type: 'reopened', comment: reopened, thread: this.threadOf(reopened), principal });
      return { comment: reopened };
    }

    if (input.action === 'resolve') {
      this.db
        .prepare(
          `UPDATE page_comments
           SET status = 'resolved', resolved_at = ?, resolved_by = ?
           WHERE id = ?`,
        )
        .run(now, input.actor, existing.id);
      const resolved = this.mustFind(existing.id);
      this.emit({ type: 'resolved', comment: resolved, thread: this.threadOf(resolved), principal });
      return { comment: resolved };
    }

    // action === 'merge'
    if (existing.status === 'merged') {
      throw new ValidationError('This thread was already merged into the page.');
    }
    const current = await this.knowledge.readPage(principal, { page_path: existing.page_path });
    const addition = existing.suggested_markdown || existing.body;
    const nextMarkdown = integrateAdditionIntoMarkdown(
      current.content_markdown,
      addition,
      existing.section_heading,
    );

    const updatedPage = await this.knowledge.updatePage(principal, {
      page_path: existing.page_path,
      expected_revision: input.expected_revision ?? current.revision,
      content_markdown: nextMarkdown,
      actor: input.actor,
      client: input.client,
      change_summary: `Merged margin comment ${existing.id}${
        existing.section_heading ? ` into "${existing.section_heading}"` : ''
      }`,
      authorization_basis: {
        mode: 'user_directed',
        user_intent_summary: `Merged review comment by ${existing.author} into canonical page`,
      },
    });

    this.db
      .prepare(
        `UPDATE page_comments
         SET status = 'merged', resolved_at = ?, resolved_by = ?, merged_revision = ?
         WHERE id = ?`,
      )
      .run(now, input.actor, updatedPage.revision, existing.id);

    const merged = this.mustFind(existing.id);
    this.emit({ type: 'merged', comment: merged, thread: this.threadOf(merged), principal });
    return { comment: merged, committed_revision: updatedPage.revision };
  }

  /**
   * Deletes a comment. Its author may, and so may an admin. Deleting the comment that starts a
   * thread deletes its replies too.
   */
  deleteComment(principal: AuthPrincipal, commentId: string): boolean {
    this.knowledge.policy.assertScope(principal, 'knowledge:write');
    const existing = this.find(commentId);
    if (!existing) return false;
    this.assertMayComment(principal, existing);
    if (!this.wroteComment(principal, existing) && !principal.scopes.includes('admin')) {
      throw new AuthorizationError(
        'INSUFFICIENT_SCOPE',
        'Only the person who wrote a comment, or an admin, can delete it.',
      );
    }
    this.db.prepare(`DELETE FROM page_comments WHERE id = ? OR parent_id = ?`).run(commentId, commentId);
    this.emit({ type: 'deleted', comment: existing, principal });
    return true;
  }
}
