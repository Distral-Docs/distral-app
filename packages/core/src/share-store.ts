import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import {
  DistralError,
  NotFoundError,
  ValidationError,
  normalizeAssetPath,
  trimCharEnd,
  type AuthPrincipal,
} from '@distral/shared';
import { extractReferencedAssetPaths, mapAssetUrls } from './exporter.js';
import type { KnowledgeService } from './knowledge-service.js';
import { migrate, type Migration } from './migrations.js';

/**
 * Read-only share links: one page, readable by anyone who has the link, until it is revoked
 * or expires.
 *
 * The link carries a random 256-bit token. Only its SHA-256 is stored, so the token is shown
 * once, when the link is made, and a copy of state.db can't open any page. A fast hash is
 * right here because the token is random and long, as with personal access tokens: there is
 * no password to slow-hash.
 *
 * A link points at the page's id, not its path, so it follows the page when it moves within
 * its workspace. It stops working when the page is deleted, moves to another workspace, the
 * link is revoked, or it expires. Every failure looks the same from outside (not found).
 */

/** Schema history for page_shares. Append only; see migrations.ts. */
export const PAGE_SHARE_MIGRATIONS: readonly Migration[] = [
  {
    version: 1,
    name: 'baseline (share links)',
    up: (db) =>
      db.exec(`
      CREATE TABLE IF NOT EXISTS page_shares (
        id TEXT PRIMARY KEY,
        token_hash TEXT NOT NULL UNIQUE,
        page_id TEXT NOT NULL,
        page_path TEXT NOT NULL,
        workspace TEXT NOT NULL,
        created_by TEXT NOT NULL,
        created_at TEXT NOT NULL,
        expires_at TEXT,
        revoked_at TEXT,
        revoked_by TEXT
      );

      CREATE INDEX IF NOT EXISTS idx_page_shares_page
        ON page_shares(page_id, created_at DESC);
      `),
  },
];

export const SHARE_TOKEN_PREFIX = 'dst_share_';
/** 32 random bytes in base64url: 43 characters. */
const SHARE_TOKEN_PATTERN = /^dst_share_[A-Za-z0-9_-]{43}$/;
export const MAX_SHARE_DAYS = 365;

export type ShareStatus = 'active' | 'expired' | 'revoked';

export interface PageShare {
  id: string;
  page_id: string;
  page_path: string;
  workspace: string;
  created_by: string;
  created_at: string;
  expires_at: string | null;
  revoked_at: string | null;
  revoked_by: string | null;
  status: ShareStatus;
}

export interface SharedPage {
  share_id: string;
  title: string;
  page_type: string;
  updated_at: string;
  /** The page body, with its images pointed at the share link's own image route. */
  content_markdown: string;
  expires_at: string | null;
}

/** True when the text has the shape of a share token. Anything else is refused before a lookup. */
export function isWellFormedShareToken(token: string): boolean {
  return SHARE_TOKEN_PATTERN.test(token);
}

/**
 * Lookup key for a share token. The token is 256 random bits, so SHA-256 is enough to keep a
 * leaked database from opening pages; it is not a password hash and doesn't need to be slow.
 */
export function shareTokenLookupKey(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

function newShareToken(): string {
  return `${SHARE_TOKEN_PREFIX}${randomBytes(32).toString('base64url')}`;
}

function statusOf(row: { expires_at: string | null; revoked_at: string | null }, now: Date): ShareStatus {
  if (row.revoked_at) return 'revoked';
  if (row.expires_at && Date.parse(row.expires_at) <= now.getTime()) return 'expired';
  return 'active';
}

function rowToShare(row: Record<string, unknown>, now: Date): PageShare {
  const base = {
    id: String(row.id),
    page_id: String(row.page_id),
    page_path: String(row.page_path),
    workspace: String(row.workspace),
    created_by: String(row.created_by),
    created_at: String(row.created_at),
    expires_at: row.expires_at ? String(row.expires_at) : null,
    revoked_at: row.revoked_at ? String(row.revoked_at) : null,
    revoked_by: row.revoked_by ? String(row.revoked_by) : null,
  };
  return { ...base, status: statusOf(base, now) };
}

/** Every way a share link can fail ends here, so a guesser learns nothing. */
function linkUnavailable(): NotFoundError {
  return new NotFoundError('This share link does not exist or is no longer available.');
}

export class PageShareService {
  private readonly db: DatabaseSync;
  private readonly knowledge: KnowledgeService;
  private readonly now: () => Date;

  constructor(deps: { db: DatabaseSync; knowledge: KnowledgeService; now?: () => Date }) {
    this.db = deps.db;
    this.knowledge = deps.knowledge;
    this.now = deps.now ?? (() => new Date());
    // Keep the stored path current for listings; reads go by page id anyway. The workspace a
    // link was made in never changes, so moving the page to another workspace ends its links.
    this.knowledge.onPageMoved(({ from, to, workspace }) => {
      this.db
        .prepare('UPDATE page_shares SET page_path = ? WHERE page_path = ? AND workspace = ?')
        .run(to, from, workspace);
    });
  }

  init(): void {
    migrate(this.db, 'page_shares', PAGE_SHARE_MIGRATIONS);
  }

  /** Makes a link. Needs write access to the page's workspace, since it publishes the page. */
  async createShare(
    principal: AuthPrincipal,
    input: { page_path: string; expires_in_days?: number },
  ): Promise<{ share: PageShare; token: string }> {
    this.knowledge.policy.assertScope(principal, 'knowledge:write');
    const page = await this.knowledge.readPage(principal, {
      page_path: input.page_path,
      include_backlinks: false,
      include_recent_revisions: false,
    });
    const workspace = page.frontmatter.workspace;
    this.knowledge.policy.assertWorkspaceWrite(principal, workspace, {
      page: { path: page.page_path, workspace, frontmatter: page.frontmatter },
    });

    const days = input.expires_in_days;
    if (days !== undefined && (!Number.isInteger(days) || days < 1 || days > MAX_SHARE_DAYS)) {
      throw new ValidationError(`expires_in_days must be a whole number from 1 to ${MAX_SHARE_DAYS}`);
    }
    const now = this.now();
    const expiresAt = days ? new Date(now.getTime() + days * 86_400_000).toISOString() : null;
    const token = newShareToken();
    const id = `shr_${randomUUID()}`;
    this.db
      .prepare(
        `INSERT INTO page_shares (id, token_hash, page_id, page_path, workspace, created_by, created_at, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(id, shareTokenLookupKey(token), page.page_id, page.page_path, workspace, principal.subject, now.toISOString(), expiresAt);
    return { share: this.getById(id)!, token };
  }

  /** Links made for a page, newest first, without their tokens. */
  async listShares(principal: AuthPrincipal, pagePath: string): Promise<PageShare[]> {
    const page = await this.knowledge.readPage(principal, {
      page_path: pagePath,
      include_backlinks: false,
      include_recent_revisions: false,
    });
    const now = this.now();
    return (
      this.db
        .prepare('SELECT * FROM page_shares WHERE page_id = ? AND workspace = ? ORDER BY created_at DESC')
        .all(page.page_id, page.frontmatter.workspace) as Record<string, unknown>[]
    ).map((r) => rowToShare(r, now));
  }

  /** Ends a link at once. Needs write access to the workspace it was made in. */
  revokeShare(principal: AuthPrincipal, shareId: string): PageShare {
    this.knowledge.policy.assertScope(principal, 'knowledge:write');
    const share = this.getById(shareId);
    if (!share) throw new NotFoundError(`No share link with id "${shareId}"`);
    // Workspace access first, so a link in someone else's workspace reads as forbidden, not found.
    this.knowledge.policy.assertWorkspaceWrite(principal, share.workspace, {
      page: { path: share.page_path, workspace: share.workspace },
    });
    if (!share.revoked_at) {
      this.db
        .prepare('UPDATE page_shares SET revoked_at = ?, revoked_by = ? WHERE id = ? AND revoked_at IS NULL')
        .run(this.now().toISOString(), principal.subject, shareId);
    }
    return this.getById(shareId)!;
  }

  /** The active link a token opens, or null. Malformed, unknown, revoked and expired all give null. */
  resolveToken(token: string): PageShare | null {
    if (!isWellFormedShareToken(token)) return null;
    const row = this.db
      .prepare('SELECT * FROM page_shares WHERE token_hash = ?')
      .get(shareTokenLookupKey(token)) as Record<string, unknown> | undefined;
    if (!row) return null;
    const share = rowToShare(row, this.now());
    return share.status === 'active' ? share : null;
  }

  /** Reads a page the way its link shows it: this page alone, nothing else in the wiki. */
  async readSharedPage(token: string, imageBase: string): Promise<SharedPage> {
    const share = this.resolveToken(token);
    if (!share) throw linkUnavailable();
    const page = await this.readAsShare(share);
    const base = trimCharEnd(imageBase, '/');
    const content = mapAssetUrls(
      page.content_markdown,
      (assetPath) => `${base}/${assetPath}`,
      this.knowledge.assetOptions(),
    );
    return {
      share_id: share.id,
      title: page.frontmatter.title,
      page_type: page.frontmatter.page_type,
      updated_at: page.frontmatter.updated_at,
      content_markdown: content,
      expires_at: share.expires_at,
    };
  }

  /** An image of the shared page. Only images the page itself shows can be read through its link. */
  async readSharedAsset(token: string, assetPath: string) {
    const share = this.resolveToken(token);
    if (!share) throw linkUnavailable();
    let normalized: string;
    try {
      normalized = normalizeAssetPath(assetPath);
    } catch {
      throw linkUnavailable();
    }
    const page = await this.readAsShare(share);
    const referenced = extractReferencedAssetPaths(page.content_markdown, this.knowledge.assetOptions());
    if (!referenced.includes(normalized)) throw linkUnavailable();
    try {
      return await this.knowledge.readAsset(this.sharePrincipal(share), normalized);
    } catch (err) {
      if (err instanceof DistralError) throw linkUnavailable();
      throw err;
    }
  }

  private getById(id: string): PageShare | null {
    const row = this.db.prepare('SELECT * FROM page_shares WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    return row ? rowToShare(row, this.now()) : null;
  }

  /** Read-only rights limited to the link's own workspace: a page moved out of it stops showing. */
  private sharePrincipal(share: PageShare): AuthPrincipal {
    return {
      subject: `share-link:${share.id}`,
      clientId: 'distral-share-link',
      scopes: ['knowledge:read'],
      workspaces: [share.workspace],
      authType: 'oauth',
      actorType: 'human',
    };
  }

  private async readAsShare(share: PageShare) {
    try {
      const page = await this.knowledge.readPage(this.sharePrincipal(share), {
        page_id: share.page_id,
        include_backlinks: false,
        include_recent_revisions: false,
      });
      if (page.page_id !== share.page_id || page.frontmatter.workspace !== share.workspace) throw linkUnavailable();
      return page;
    } catch (err) {
      if (err instanceof DistralError) throw linkUnavailable();
      throw err;
    }
  }
}
