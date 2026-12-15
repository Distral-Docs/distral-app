import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import {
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
];

export type CommentStatus = 'open' | 'resolved' | 'merged';

export interface PageComment {
  id: string;
  page_path: string;
  workspace: string;
  section_heading: string | null;
  quote_text: string | null;
  body: string;
  suggested_markdown: string | null;
  author: string;
  status: CommentStatus;
  created_at: string;
  resolved_at: string | null;
  resolved_by: string | null;
  merged_revision: string | null;
}

export interface CreateCommentInput {
  page_path: string;
  section_heading?: string;
  quote_text?: string;
  body: string;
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
    page_path: String(row.page_path),
    workspace: String(row.workspace),
    section_heading: row.section_heading ? String(row.section_heading) : null,
    quote_text: row.quote_text ? String(row.quote_text) : null,
    body: String(row.body),
    suggested_markdown: row.suggested_markdown ? String(row.suggested_markdown) : null,
    author: String(row.author),
    status: String(row.status) as CommentStatus,
    created_at: String(row.created_at),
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

export class CommentService {
  private readonly db: DatabaseSync;
  private readonly knowledge: KnowledgeService;

  constructor(deps: { db: DatabaseSync; knowledge: KnowledgeService }) {
    this.db = deps.db;
    this.knowledge = deps.knowledge;
    // Comments follow their page when it moves.
    this.knowledge.onPageMoved(({ from, to, workspace }) => {
      this.db
        .prepare('UPDATE page_comments SET page_path = ?, workspace = ? WHERE page_path = ?')
        .run(to, workspace, from);
    });
  }

  init(): void {
    migrate(this.db, 'page_comments', PAGE_COMMENT_MIGRATIONS);
  }

  listComments(
    principal: AuthPrincipal,
    input: { page_path: string; status?: CommentStatus },
  ): PageComment[] {
    this.knowledge.policy.assertScope(principal, 'knowledge:read');
    const normalizedPath = normalizeWikiPath(input.page_path);
    const ws = inferWorkspaceFromPath(normalizedPath, 'default');
    this.knowledge.policy.assertWorkspaceAccess(principal, ws);

    const rows = input.status
      ? (this.db
          .prepare(
            `SELECT * FROM page_comments WHERE page_path = ? AND status = ? ORDER BY created_at DESC`,
          )
          .all(normalizedPath, input.status) as Record<string, unknown>[])
      : (this.db
          .prepare(`SELECT * FROM page_comments WHERE page_path = ? ORDER BY created_at DESC`)
          .all(normalizedPath) as Record<string, unknown>[]);

    return rows.map(rowToComment);
  }

  async createComment(
    principal: AuthPrincipal,
    input: CreateCommentInput,
  ): Promise<PageComment> {
    this.knowledge.policy.assertScope(principal, 'knowledge:write');
    if (!input.body.trim()) {
      throw new ValidationError('Comment body cannot be empty.');
    }
    const page = await this.knowledge.readPage(principal, { page_path: input.page_path });
    this.knowledge.policy.assertWorkspaceWrite(principal, page.frontmatter.workspace);
    const comment: PageComment = {
      id: `cmt_${randomUUID().slice(0, 12)}`,
      page_path: page.page_path,
      workspace: page.frontmatter.workspace,
      section_heading: input.section_heading?.trim() || null,
      quote_text: input.quote_text?.trim() || null,
      body: input.body.trim(),
      suggested_markdown: input.suggested_markdown?.trim() || null,
      author: principal.subject,
      status: 'open',
      created_at: new Date().toISOString(),
      resolved_at: null,
      resolved_by: null,
      merged_revision: null,
    };

    this.db
      .prepare(
        `INSERT INTO page_comments (
          id, page_path, workspace, section_heading, quote_text, body,
          suggested_markdown, author, status, created_at, resolved_at, resolved_by, merged_revision
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        comment.id,
        comment.page_path,
        comment.workspace,
        comment.section_heading,
        comment.quote_text,
        comment.body,
        comment.suggested_markdown,
        comment.author,
        comment.status,
        comment.created_at,
        comment.resolved_at,
        comment.resolved_by,
        comment.merged_revision,
      );

    return comment;
  }

  async resolveComment(
    principal: AuthPrincipal,
    input: ResolveCommentInput,
  ): Promise<{ comment: PageComment; committed_revision?: string }> {
    this.knowledge.policy.assertScope(principal, 'knowledge:write');
    const row = this.db
      .prepare(`SELECT * FROM page_comments WHERE id = ?`)
      .get(input.comment_id) as Record<string, unknown> | undefined;

    if (!row) {
      throw new NotFoundError(`Comment "${input.comment_id}" not found`);
    }

    const existing = rowToComment(row);
    this.knowledge.policy.assertWorkspaceWrite(principal, existing.workspace);
    const now = new Date().toISOString();

    if (input.action === 'reopen') {
      this.db
        .prepare(
          `UPDATE page_comments
           SET status = 'open', resolved_at = NULL, resolved_by = NULL
           WHERE id = ?`,
        )
        .run(existing.id);
      const updated = rowToComment(
        this.db.prepare(`SELECT * FROM page_comments WHERE id = ?`).get(existing.id) as Record<
          string,
          unknown
        >,
      );
      return { comment: updated };
    }

    if (input.action === 'resolve') {
      this.db
        .prepare(
          `UPDATE page_comments
           SET status = 'resolved', resolved_at = ?, resolved_by = ?
           WHERE id = ?`,
        )
        .run(now, input.actor, existing.id);
      const updated = rowToComment(
        this.db.prepare(`SELECT * FROM page_comments WHERE id = ?`).get(existing.id) as Record<
          string,
          unknown
        >,
      );
      return { comment: updated };
    }

    // action === 'merge'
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

    const updatedComment = rowToComment(
      this.db.prepare(`SELECT * FROM page_comments WHERE id = ?`).get(existing.id) as Record<
        string,
        unknown
      >,
    );

    return { comment: updatedComment, committed_revision: updatedPage.revision };
  }

  deleteComment(principal: AuthPrincipal, commentId: string): boolean {
    this.knowledge.policy.assertScope(principal, 'knowledge:write');
    const row = this.db
      .prepare(`SELECT * FROM page_comments WHERE id = ?`)
      .get(commentId) as Record<string, unknown> | undefined;
    if (!row) return false;
    const existing = rowToComment(row);
    this.knowledge.policy.assertWorkspaceWrite(principal, existing.workspace);
    this.db.prepare(`DELETE FROM page_comments WHERE id = ?`).run(commentId);
    return true;
  }
}
