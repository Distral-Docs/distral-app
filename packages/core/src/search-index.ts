import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import {
  DEFAULT_REVIEW_INTERVAL_DAYS,
  PageFrontmatterSchema,
  FUNCTION_WORDS,
  chunkMarkdownByHeadings,
  deriveVerificationStatus,
  evaluatePageFreshness,
  extractWikilinks,
  inferWorkspaceFromPath,
  isUnspacedTerm,
  normalizeWikiPath,
  searchTerms,
  sha256,
  splitWikiTarget,
  type PageFrontmatter,
  type PageType,
  type PageVisibility,
  type PageZone,
  type VerificationStatus,
} from '@distral/shared';
import { rawCaptureWorkspace, type GitKnowledgeStore } from './git-store.js';
import { migrate, type Migration } from './migrations.js';
import { canCorrect, closestWord } from './spelling.js';

/** Schema history for search_index. Append only; see migrations.ts. */
export const SEARCH_INDEX_MIGRATIONS: readonly Migration[] = [
  {
    version: 1,
    name: 'baseline (v0.1.0)',
    up: (db) =>
      db.exec(`
      CREATE TABLE IF NOT EXISTS pages (
        path TEXT PRIMARY KEY,
        page_id TEXT NOT NULL,
        workspace TEXT NOT NULL,
        title TEXT NOT NULL,
        page_type TEXT NOT NULL,
        status TEXT NOT NULL,
        tags_json TEXT NOT NULL,
        frontmatter_json TEXT NOT NULL,
        content_hash TEXT NOT NULL,
        revision TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        is_raw INTEGER NOT NULL DEFAULT 0
      );

      CREATE INDEX IF NOT EXISTS idx_pages_id ON pages(page_id);
      CREATE INDEX IF NOT EXISTS idx_pages_workspace ON pages(workspace);

      CREATE TABLE IF NOT EXISTS chunks (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        page_path TEXT NOT NULL REFERENCES pages(path) ON DELETE CASCADE,
        heading_path TEXT NOT NULL,
        content TEXT NOT NULL,
        token_count INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_chunks_page ON chunks(page_path);

      CREATE VIRTUAL TABLE IF NOT EXISTS chunks_fts USING fts5(
        heading_path,
        content,
        content='chunks',
        content_rowid='id',
        tokenize='porter unicode61'
      );

      CREATE TRIGGER IF NOT EXISTS chunks_ai AFTER INSERT ON chunks BEGIN
        INSERT INTO chunks_fts(rowid, heading_path, content)
        VALUES (new.id, new.heading_path, new.content);
      END;

      CREATE TRIGGER IF NOT EXISTS chunks_ad AFTER DELETE ON chunks BEGIN
        INSERT INTO chunks_fts(chunks_fts, rowid, heading_path, content)
        VALUES ('delete', old.id, old.heading_path, old.content);
      END;

      CREATE TRIGGER IF NOT EXISTS chunks_au AFTER UPDATE ON chunks BEGIN
        INSERT INTO chunks_fts(chunks_fts, rowid, heading_path, content)
        VALUES ('delete', old.id, old.heading_path, old.content);
        INSERT INTO chunks_fts(rowid, heading_path, content)
        VALUES (new.id, new.heading_path, new.content);
      END;

      CREATE TABLE IF NOT EXISTS chunk_embeddings (
        chunk_id INTEGER PRIMARY KEY REFERENCES chunks(id) ON DELETE CASCADE,
        dims INTEGER NOT NULL,
        vector_blob BLOB NOT NULL
      );

      CREATE TABLE IF NOT EXISTS links (
        source_path TEXT NOT NULL REFERENCES pages(path) ON DELETE CASCADE,
        target_path TEXT NOT NULL,
        link_type TEXT NOT NULL,
        PRIMARY KEY (source_path, target_path, link_type)
      );

      CREATE INDEX IF NOT EXISTS idx_links_target ON links(target_path);
      `),
  },
];

export interface EmbeddingProvider {
  readonly modelName: string;
  embed(texts: string[]): Promise<number[][]>;
}

export interface SearchQuery {
  query: string;
  limit?: number;
  allowedWorkspaces: string[];
  workspace?: string;
  tags?: string[];
  pageType?: PageType;
  /** Only pages under `wiki/` or `docs/`. */
  zone?: PageZone;
  visibility?: PageVisibility;
  /** Only pages whose `dev_docs.version` is this. */
  apiVersion?: string;
  /** Leaves out drafts and pages that are superseded or archived. */
  activeOnly?: boolean;
  includeRaw?: boolean;
  /** Leaves out pages before the results are cut to size, so hidden ones never use up a place. */
  readable?: (row: { path: string; workspace: string; is_raw: boolean; frontmatter_json: string }) => boolean;
  defaultReviewIntervalDays?: number;
}

export interface SearchHit {
  page_path: string;
  page_id: string;
  title: string;
  workspace: string;
  page_type: string;
  status: string;
  heading_path: string;
  snippet: string;
  score: number;
  updated_at: string;
  revision: string;
  is_raw: boolean;
  verification_status: VerificationStatus;
  verified_at: string | null;
  verified_by: string | null;
  superseded_by: string | null;
}

export interface LinkRecord {
  source_path: string;
  target_path: string;
  link_type: string;
}

export interface SearchIndex {
  init(): void;
  indexWikiPage(params: {
    pagePath: string;
    frontmatter: PageFrontmatter;
    body: string;
    contentHash: string;
    revision: string;
  }): Promise<void>;
  indexRawCapture(params: {
    rawPath: string;
    title: string;
    workspace: string;
    body: string;
    contentHash: string;
    revision: string;
    updatedAt: string;
  }): Promise<void>;
  removePage(pagePath: string): void;
  rebuildFromStore(store: GitKnowledgeStore): Promise<{ indexedPages: number; indexedRaw: number }>;
  /** Brings the index up to date with the files, reading Git only for those that differ. */
  syncWithStore(store: GitKnowledgeStore): Promise<{ indexed: number; removed: number }>;
  /**
   * The query with misspelled words put right, or null when nothing needed it. A word is
   * only changed when no readable page has it and a close one does.
   */
  correctQuery(query: string, allowedWorkspaces: string[], workspace?: string): string | null;
  search(query: SearchQuery): Promise<SearchHit[]>;
  /**
   * How many wiki pages (not raw captures) contain each term, plus the total
   * page count, within the allowed workspaces. Used for absolute relevance.
   */
  pageFrequencies(terms: string[], allowedWorkspaces: string[]): { totalPages: number; df: Map<string, number> };
  getBacklinks(pagePath: string, pageId?: string): LinkRecord[];
  getOutgoingLinks(pagePath: string): LinkRecord[];
  /** Every page-to-page link (typed relations, related, supersedes, wikilinks), for the graph view. */
  listPageLinks(): LinkRecord[];
  findPageById(pageId: string): { path: string; workspace: string } | null;
  /** Workspaces that hold at least one wiki page, with page counts, within the allowed workspaces. */
  listWorkspaceCounts(allowedWorkspaces: string[]): Array<{ workspace: string; page_count: number }>;
  /** Looks a page up by path or page id. */
  findPage(ref: string): { path: string; page_id: string; workspace: string; page_type: string } | null;
  /** Everything a page says about itself, as JSON, or null when it isn't indexed. */
  frontmatterOf(pagePath: string): string | null;
  /** Pages whose text has this string in it, such as the address of an image. */
  pagesContaining(text: string): Array<{ path: string; workspace: string }>;
  listIndexedPages(allowedWorkspaces: string[]): Array<{
    path: string;
    page_id: string;
    title: string;
    workspace: string;
    page_type: string;
    status: string;
    updated_at: string;
    revision: string;
  }>;
  listIndexedPagesWithFrontmatter(allowedWorkspaces: string[]): Array<{
    path: string;
    page_id: string;
    title: string;
    workspace: string;
    page_type: string;
    status: string;
    frontmatter_json: string;
    updated_at: string;
    revision: string;
  }>;
  /** Active pages marked `visibility: public`. */
  listPublicPages(): Array<{ path: string; workspace: string; revision: string; frontmatter_json: string }>;
  listActivePagesWithCodePaths(
    allowedWorkspaces: string[],
    workspace?: string,
  ): Array<{
    path: string;
    page_id: string;
    title: string;
    workspace: string;
    page_type: string;
    revision: string;
    updated_at: string;
    code_paths: string[];
  }>;
  close(): void;
}

function buildFtsMatchQuery(rawQuery: string): string | null {
  const words = searchTerms(rawQuery).words;
  const subject = words.filter((w) => !FUNCTION_WORDS.has(w));
  const unique = [...new Set(subject.length > 0 ? subject : words)].slice(0, 12);
  if (unique.length === 0) {
    return null;
  }
  return unique.map((tok) => `"${tok}"*`).join(' OR ');
}

/**
 * A page that was replaced usually matches a question as well as its replacement does. When both
 * were found, the replacement takes the better place, so nobody reads the old answer first.
 */
function replacementsFirst<T extends { row: { page_path: string; page_id: string; status: string; frontmatter_json: string } }>(
  ranked: T[],
): T[] {
  const result = [...ranked];
  const old = ranked.filter((r) => r.row.status === 'superseded');
  // Replacements can have been replaced themselves, so go on until the whole chain is in order.
  // Pages that name each other in a circle have no order; the bound ends that.
  for (let moved = true, passes = 0; moved && passes <= old.length; passes += 1) {
    moved = false;
    for (const page of old) {
      const by = (JSON.parse(page.row.frontmatter_json) as { superseded_by?: string | null }).superseded_by;
      const from = result.indexOf(page);
      const to = result.findIndex((r) => r.row.page_path === by || r.row.page_id === by);
      if (to <= from) continue;
      result.splice(from, 1);
      result.splice(to, 0, page);
      moved = true;
    }
  }
  return result;
}

function encodeFloat32Vector(vec: number[]): Uint8Array {
  const f32 = Float32Array.from(vec);
  return new Uint8Array(f32.buffer, f32.byteOffset, f32.byteLength);
}

function decodeFloat32Vector(buf: Uint8Array): Float32Array {
  const copy = new Uint8Array(buf.byteLength);
  copy.set(buf);
  return new Float32Array(copy.buffer);
}

function cosineSimilarity(a: number[], b: Float32Array): number {
  if (a.length !== b.length || a.length === 0) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    const va = a[i]!;
    const vb = b[i]!;
    dot += va * vb;
    normA += va * va;
    normB += vb * vb;
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom === 0 ? 0 : dot / denom;
}

function makeSnippet(text: string, query: string): string {
  // Line breaks stay, so a reader can still tell list items and headings apart.
  const collapsed = text.replace(/[^\S\n]+/g, ' ').replace(/ ?\n[ \n]*/g, '\n').trim();
  if (collapsed.length <= 240) return collapsed;
  const { words, fragments } = searchTerms(query);
  const terms = [...words.filter((t) => t.length >= 2), ...fragments];
  const lower = collapsed.toLowerCase();
  let matchIdx = -1;
  for (const term of terms) {
    const idx = lower.indexOf(term);
    if (idx !== -1) {
      matchIdx = idx;
      break;
    }
  }
  if (matchIdx === -1) {
    return `${collapsed.slice(0, 237)}...`;
  }
  const start = Math.max(0, matchIdx - 80);
  const end = Math.min(collapsed.length, start + 240);
  const prefix = start > 0 ? '...' : '';
  const suffix = end < collapsed.length ? '...' : '';
  return `${prefix}${collapsed.slice(start, end)}${suffix}`;
}

export class SqliteSearchIndex implements SearchIndex {
  readonly db: DatabaseSync;
  private readonly embedder?: EmbeddingProvider;

  constructor(dbPath: string, embedder?: EmbeddingProvider) {
    if (dbPath !== ':memory:') {
      fs.mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    this.embedder = embedder;
  }

  /** Words in each workspace's pages and how many pages have them, built when a search needs it. */
  private readonly words = new Map<string, Map<string, number>>();

  init(): void {
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;
    `);
    migrate(this.db, 'search_index', SEARCH_INDEX_MIGRATIONS);
  }

  async indexWikiPage(params: {
    pagePath: string;
    frontmatter: PageFrontmatter;
    body: string;
    contentHash: string;
    revision: string;
  }): Promise<void> {
    const normalizedPath = normalizeWikiPath(params.pagePath);
    const workspace =
      params.frontmatter.workspace || inferWorkspaceFromPath(normalizedPath, 'default');
    const chunks = chunkMarkdownByHeadings(
      `${params.frontmatter.title}\n\n${params.body}`,
      params.frontmatter.title,
    );

    const embeddings = this.embedder
      ? await this.embedder.embed(chunks.map((c) => `${c.headingPath}\n${c.content}`))
      : null;

    const links = new Set<string>();
    const linkRows: Array<{ target: string; type: string }> = [];

    for (const rel of params.frontmatter.related) {
      const key = `related:${rel}`;
      if (!links.has(key)) {
        links.add(key);
        linkRows.push({ target: rel, type: 'related' });
      }
    }
    for (const sup of params.frontmatter.supersedes) {
      const key = `supersedes:${sup}`;
      if (!links.has(key)) {
        links.add(key);
        linkRows.push({ target: sup, type: 'supersedes' });
      }
    }
    if (params.frontmatter.superseded_by) {
      linkRows.push({ target: params.frontmatter.superseded_by, type: 'superseded_by' });
    }
    // Typed relations are stored as links named "rel:<relation>", so read_page lists
    // them in outgoing_links and on the target page's backlinks.
    for (const edge of params.frontmatter.relations ?? []) {
      const key = `rel:${edge.rel}:${edge.to}`;
      if (!links.has(key)) {
        links.add(key);
        linkRows.push({ target: edge.to, type: `rel:${edge.rel}` });
      }
    }
    for (const wl of extractWikilinks(params.body)) {
      const key = `wikilink:${wl}`;
      if (!links.has(key)) {
        links.add(key);
        linkRows.push({ target: wl, type: 'wikilink' });
      }
    }
    for (const src of params.frontmatter.sources) {
      const key = `source:${src.type}:${src.ref}`;
      if (!links.has(key)) {
        links.add(key);
        linkRows.push({ target: `${src.type}:${src.ref}`, type: 'source' });
      }
    }

    this.runInTransaction(() => {
      this.db.prepare('DELETE FROM chunks WHERE page_path = ?').run(normalizedPath);
      this.db.prepare('DELETE FROM links WHERE source_path = ?').run(normalizedPath);

      this.db
        .prepare(
          `INSERT INTO pages (path, page_id, workspace, title, page_type, status, tags_json, frontmatter_json, content_hash, revision, updated_at, is_raw)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)
           ON CONFLICT(path) DO UPDATE SET
             page_id = excluded.page_id,
             workspace = excluded.workspace,
             title = excluded.title,
             page_type = excluded.page_type,
             status = excluded.status,
             tags_json = excluded.tags_json,
             frontmatter_json = excluded.frontmatter_json,
             content_hash = excluded.content_hash,
             revision = excluded.revision,
             updated_at = excluded.updated_at,
             is_raw = 0`,
        )
        .run(
          normalizedPath,
          params.frontmatter.id,
          workspace,
          params.frontmatter.title,
          params.frontmatter.page_type,
          params.frontmatter.status,
          JSON.stringify(params.frontmatter.tags),
          JSON.stringify(params.frontmatter),
          params.contentHash,
          params.revision,
          params.frontmatter.updated_at,
        );

      const insertChunk = this.db.prepare(
        'INSERT INTO chunks (page_path, heading_path, content, token_count) VALUES (?, ?, ?, ?)',
      );
      const insertVec = this.db.prepare(
        'INSERT INTO chunk_embeddings (chunk_id, dims, vector_blob) VALUES (?, ?, ?)',
      );

      for (let i = 0; i < chunks.length; i++) {
        const c = chunks[i]!;
        const res = insertChunk.run(normalizedPath, c.headingPath, c.content, c.tokenCount);
        const chunkId = Number(res.lastInsertRowid);
        const vec = embeddings?.[i];
        if (vec && vec.length > 0) {
          insertVec.run(chunkId, vec.length, encodeFloat32Vector(vec));
        }
      }

      const insertLink = this.db.prepare(
        'INSERT OR IGNORE INTO links (source_path, target_path, link_type) VALUES (?, ?, ?)',
      );
      for (const row of linkRows) {
        insertLink.run(normalizedPath, row.target, row.type);
      }
    });
  }

  async indexRawCapture(params: {
    rawPath: string;
    title: string;
    workspace: string;
    body: string;
    contentHash: string;
    revision: string;
    updatedAt: string;
  }): Promise<void> {
    const chunks = chunkMarkdownByHeadings(params.body, params.title);
    const embeddings = this.embedder
      ? await this.embedder.embed(chunks.map((c) => `${c.headingPath}\n${c.content}`))
      : null;

    this.runInTransaction(() => {
      this.db.prepare('DELETE FROM chunks WHERE page_path = ?').run(params.rawPath);
      this.db.prepare('DELETE FROM links WHERE source_path = ?').run(params.rawPath);

      this.db
        .prepare(
          `INSERT INTO pages (path, page_id, workspace, title, page_type, status, tags_json, frontmatter_json, content_hash, revision, updated_at, is_raw)
           VALUES (?, ?, ?, ?, 'note', 'active', '["raw"]', '{}', ?, ?, ?, 1)
           ON CONFLICT(path) DO UPDATE SET
             workspace = excluded.workspace,
             title = excluded.title,
             content_hash = excluded.content_hash,
             revision = excluded.revision,
             updated_at = excluded.updated_at,
             is_raw = 1`,
        )
        .run(
          params.rawPath,
          `raw:${params.rawPath}`,
          params.workspace,
          params.title,
          params.contentHash,
          params.revision,
          params.updatedAt,
        );

      const insertChunk = this.db.prepare(
        'INSERT INTO chunks (page_path, heading_path, content, token_count) VALUES (?, ?, ?, ?)',
      );
      const insertVec = this.db.prepare(
        'INSERT INTO chunk_embeddings (chunk_id, dims, vector_blob) VALUES (?, ?, ?)',
      );
      for (let i = 0; i < chunks.length; i++) {
        const c = chunks[i]!;
        const res = insertChunk.run(params.rawPath, c.headingPath, c.content, c.tokenCount);
        const chunkId = Number(res.lastInsertRowid);
        const vec = embeddings?.[i];
        if (vec && vec.length > 0) {
          insertVec.run(chunkId, vec.length, encodeFloat32Vector(vec));
        }
      }
    });
  }

  removePage(pagePath: string): void {
    this.runInTransaction(() => {
      this.db.prepare('DELETE FROM chunks WHERE page_path = ?').run(pagePath);
      this.db.prepare('DELETE FROM links WHERE source_path = ?').run(pagePath);
      this.db.prepare('DELETE FROM pages WHERE path = ?').run(pagePath);
    });
  }

  async rebuildFromStore(store: GitKnowledgeStore): Promise<{ indexedPages: number; indexedRaw: number }> {
    this.runInTransaction(() => {
      this.db.exec('DELETE FROM links; DELETE FROM chunks; DELETE FROM pages;');
    });

    const wikiFiles = await store.listPageFiles();
    const rawFiles = await store.listRawFiles();
    const revisions = await store.listFileRevisions();
    for (const wikiFile of wikiFiles) await this.indexPageFile(store, wikiFile, revisions.get(wikiFile));
    for (const rawFile of rawFiles) await this.indexRawFile(store, rawFile);
    return { indexedPages: wikiFiles.length, indexedRaw: rawFiles.length };
  }

  async syncWithStore(store: GitKnowledgeStore): Promise<{ indexed: number; removed: number }> {
    const rows = this.db.prepare('SELECT path, content_hash FROM pages').all() as unknown as Array<{
      path: string;
      content_hash: string;
    }>;
    const known = new Map(rows.map((r) => [r.path, r.content_hash]));
    const wikiFiles = await store.listPageFiles();
    let indexed = 0;
    for (const file of [...wikiFiles, ...(await store.listRawFiles())]) {
      const before = known.get(file);
      known.delete(file);
      try {
        if (before === sha256(await store.readRawRepoFile(file))) continue;
        if (file.startsWith('raw/')) await this.indexRawFile(store, file);
        else await this.indexPageFile(store, file);
        indexed += 1;
      } catch {
        // One file that isn't a valid page (edited by hand, say) must not stop the server from
        // starting. Opening the page still reports what is wrong with it.
      }
    }
    for (const gone of known.keys()) this.removePage(gone);
    return { indexed, removed: known.size };
  }

  private async indexPageFile(store: GitKnowledgeStore, wikiFile: string, revision?: string): Promise<void> {
    const page = await store.readPageContent(wikiFile);
    await this.indexWikiPage({
      pagePath: page.pagePath,
      frontmatter: page.frontmatter,
      body: page.body,
      contentHash: page.contentHash,
      revision: revision ?? (await store.getFileRevision(page.pagePath)),
    });
  }

  private async indexRawFile(store: GitKnowledgeStore, rawFile: string): Promise<void> {
    const raw = await store.readRawCaptureFile(rawFile);
    await this.indexRawCapture({
      rawPath: raw.rawPath,
      title: raw.title,
      workspace: rawCaptureWorkspace(raw.raw),
      body: raw.raw,
      contentHash: raw.contentHash,
      revision: raw.revision,
      updatedAt: raw.updatedAt,
    });
  }

  async search(query: SearchQuery): Promise<SearchHit[]> {
    const limit = Math.min(Math.max(query.limit ?? 8, 1), 25);
    const includeRaw = query.includeRaw === true ? 1 : 0;

    const whereClauses: string[] = [];
    const filterParams: Array<string | number> = [];

    if (!includeRaw) {
      whereClauses.push('p.is_raw = 0');
    }
    if (!query.allowedWorkspaces.includes('*')) {
      if (query.allowedWorkspaces.length === 0) {
        return [];
      }
      const placeholders = query.allowedWorkspaces.map(() => '?').join(',');
      whereClauses.push(`p.workspace IN (${placeholders})`);
      filterParams.push(...query.allowedWorkspaces);
    }
    if (query.workspace) {
      whereClauses.push('p.workspace = ?');
      filterParams.push(query.workspace);
    }
    if (query.pageType) {
      whereClauses.push('p.page_type = ?');
      filterParams.push(query.pageType);
    }
    if (query.activeOnly) whereClauses.push("p.status = 'active'");
    if (query.zone) {
      whereClauses.push("p.path LIKE ? || '/%'");
      filterParams.push(query.zone);
    }
    if (query.visibility) {
      whereClauses.push("COALESCE(json_extract(p.frontmatter_json, '$.visibility'), 'private') = ?");
      filterParams.push(query.visibility);
    }
    if (query.apiVersion) {
      whereClauses.push("json_extract(p.frontmatter_json, '$.dev_docs.version') = ?");
      filterParams.push(query.apiVersion);
    }

    const filterSql = whereClauses.length > 0 ? whereClauses.join(' AND ') : '1=1';

    const ftsMatch = buildFtsMatchQuery(query.query);
    const readable = (row: { page_path: string; workspace: string; is_raw: number; frontmatter_json: string }) =>
      !query.readable ||
      query.readable({ path: row.page_path, workspace: row.workspace, is_raw: row.is_raw === 1, frontmatter_json: row.frontmatter_json });
    // Hidden pages are dropped after the query, so it can't stop at a fixed number of rows.
    const candidateLimit = query.readable ? -1 : 60;
    type CandidateRow = {
      chunk_id: number;
      page_path: string;
      page_id: string;
      title: string;
      workspace: string;
      page_type: string;
      status: string;
      tags_json: string;
      frontmatter_json: string;
      heading_path: string;
      content: string;
      updated_at: string;
      revision: string;
      is_raw: number;
    };

    const bm25Ranks = new Map<string, { rank: number; row: CandidateRow }>();
    if (ftsMatch) {
      const sql = `
        SELECT
          c.id AS chunk_id,
          p.path AS page_path,
          p.page_id AS page_id,
          p.title AS title,
          p.workspace AS workspace,
          p.page_type AS page_type,
          p.status AS status,
          p.tags_json AS tags_json,
          p.frontmatter_json AS frontmatter_json,
          c.heading_path AS heading_path,
          c.content AS content,
          p.updated_at AS updated_at,
          p.revision AS revision,
          p.is_raw AS is_raw,
          bm25(chunks_fts, 2.0, 1.0) AS bm25_score
        FROM chunks_fts
        JOIN chunks c ON c.id = chunks_fts.rowid
        JOIN pages p ON p.path = c.page_path
        WHERE chunks_fts MATCH ? AND ${filterSql}
        ORDER BY bm25_score ASC
        LIMIT ${candidateLimit}
      `;
      const rows = this.db.prepare(sql).all(ftsMatch, ...filterParams) as unknown as CandidateRow[];
      let rank = 1;
      for (const row of rows) {
        if (!readable(row)) continue;
        if (query.tags && query.tags.length > 0) {
          const pageTags = JSON.parse(row.tags_json) as string[];
          if (!query.tags.every((t) => pageTags.includes(t))) {
            continue;
          }
        }
        if (!bm25Ranks.has(row.page_path)) {
          bm25Ranks.set(row.page_path, { rank: rank++, row });
        }
      }
    }

    // The full-text index only splits text at spaces, so it can't find a word inside
    // Japanese, Chinese or Thai text. Those are matched by the pairs of characters they contain.
    const fragmentRanks = new Map<string, { rank: number; row: CandidateRow }>();
    const fragments = [...new Set(searchTerms(query.query).fragments)].slice(0, 40);
    if (fragments.length > 0) {
      const needed = Math.min(Math.ceil(fragments.length / 2), 3);
      const hits = fragments
        .map(() => "(instr(lower(c.heading_path || ' ' || c.content), ?) > 0)")
        .join(' + ');
      const rows = this.db
        .prepare(
          `
        SELECT * FROM (
          SELECT
            c.id AS chunk_id,
            p.path AS page_path,
            p.page_id AS page_id,
            p.title AS title,
            p.workspace AS workspace,
            p.page_type AS page_type,
            p.status AS status,
            p.tags_json AS tags_json,
            p.frontmatter_json AS frontmatter_json,
            c.heading_path AS heading_path,
            c.content AS content,
            p.updated_at AS updated_at,
            p.revision AS revision,
            p.is_raw AS is_raw,
            ${hits} AS hits
          FROM chunks c
          JOIN pages p ON p.path = c.page_path
          WHERE ${filterSql}
        )
        WHERE hits >= ?
        ORDER BY hits DESC, length(content) ASC
        LIMIT ${candidateLimit}
      `,
        )
        .all(...fragments, ...filterParams, needed) as unknown as CandidateRow[];
      let rank = 1;
      for (const row of rows) {
        if (!readable(row)) continue;
        if (query.tags && query.tags.length > 0) {
          const pageTags = JSON.parse(row.tags_json) as string[];
          if (!query.tags.every((t) => pageTags.includes(t))) {
            continue;
          }
        }
        if (!fragmentRanks.has(row.page_path)) {
          fragmentRanks.set(row.page_path, { rank: rank++, row });
        }
      }
    }

    const vecRanks = new Map<string, { rank: number; row: CandidateRow }>();
    if (this.embedder && query.query.trim()) {
      const [queryVec] = await this.embedder.embed([query.query]);
      if (queryVec && queryVec.length > 0) {
        const sql = `
          SELECT
            c.id AS chunk_id,
            p.path AS page_path,
            p.page_id AS page_id,
            p.title AS title,
            p.workspace AS workspace,
            p.page_type AS page_type,
            p.status AS status,
            p.tags_json AS tags_json,
            p.frontmatter_json AS frontmatter_json,
            c.heading_path AS heading_path,
            c.content AS content,
            p.updated_at AS updated_at,
            p.revision AS revision,
            p.is_raw AS is_raw,
            ce.vector_blob AS vector_blob
          FROM chunk_embeddings ce
          JOIN chunks c ON c.id = ce.chunk_id
          JOIN pages p ON p.path = c.page_path
          WHERE ${filterSql}
        `;
        const rows = this.db.prepare(sql).all(...filterParams) as unknown as Array<
          CandidateRow & { vector_blob: Uint8Array }
        >;
        const scored: Array<{ sim: number; row: CandidateRow }> = [];
        for (const row of rows) {
          if (!readable(row)) continue;
          if (query.tags && query.tags.length > 0) {
            const pageTags = JSON.parse(row.tags_json) as string[];
            if (!query.tags.every((t) => pageTags.includes(t))) {
              continue;
            }
          }
          const sim = cosineSimilarity(queryVec, decodeFloat32Vector(row.vector_blob));
          if (sim > 0) {
            scored.push({ sim, row });
          }
        }
        scored.sort((a, b) => b.sim - a.sim);
        let rank = 1;
        for (const item of scored) {
          if (!vecRanks.has(item.row.page_path)) {
            vecRanks.set(item.row.page_path, { rank: rank++, row: item.row });
          }
        }
      }
    }

    const combined = new Map<string, { score: number; row: CandidateRow }>();
    const RRF_K = 60;
    for (const [pagePath, entry] of bm25Ranks.entries()) {
      combined.set(pagePath, {
        score: 1 / (RRF_K + entry.rank),
        row: entry.row,
      });
    }
    for (const [pagePath, entry] of [...fragmentRanks, ...vecRanks]) {
      const prev = combined.get(pagePath);
      const vecScore = 1 / (RRF_K + entry.rank);
      if (prev) {
        prev.score += vecScore;
      } else {
        combined.set(pagePath, {
          score: vecScore,
          row: entry.row,
        });
      }
    }

    const ranked = replacementsFirst([...combined.values()].sort((a, b) => b.score - a.score)).slice(0, limit);
    const defaultInterval = query.defaultReviewIntervalDays ?? DEFAULT_REVIEW_INTERVAL_DAYS;
    return ranked.map(({ score, row }) => {
      if (row.is_raw === 1) {
        return {
          page_path: row.page_path,
          page_id: row.page_id,
          title: row.title,
          workspace: row.workspace,
          page_type: row.page_type,
          status: row.status,
          heading_path: row.heading_path,
          snippet: makeSnippet(row.content, query.query),
          score: Number(score.toFixed(6)),
          updated_at: row.updated_at,
          revision: row.revision,
          is_raw: true,
          verification_status: 'unverified' as const,
          verified_at: null,
          verified_by: null,
          superseded_by: null,
        };
      }

      let fm: {
        status: string;
        updated_at: string;
        verified_at?: string;
        verified_by?: string;
        review_interval_days?: number;
        superseded_by?: string | null;
      } = { status: row.status, updated_at: row.updated_at, superseded_by: null };
      try {
        const parsed = PageFrontmatterSchema.safeParse(JSON.parse(row.frontmatter_json));
        if (parsed.success) {
          fm = parsed.data;
        }
      } catch {
        // Fallback to indexed scalar status/updated_at
      }
      const freshness = evaluatePageFreshness(fm, defaultInterval);

      return {
        page_path: row.page_path,
        page_id: row.page_id,
        title: row.title,
        workspace: row.workspace,
        page_type: row.page_type,
        status: row.status,
        heading_path: row.heading_path,
        snippet: makeSnippet(row.content, query.query),
        score: Number(score.toFixed(6)),
        updated_at: row.updated_at,
        revision: row.revision,
        is_raw: false,
        verification_status: deriveVerificationStatus(freshness, false),
        verified_at: freshness.verified_at,
        verified_by: freshness.verified_by,
        superseded_by: fm.superseded_by ?? null,
      };
    });
  }

  correctQuery(query: string, allowedWorkspaces: string[], workspace?: string): string | null {
    const scope = workspace ? [workspace] : allowedWorkspaces.includes('*') ? this.workspacesWithPages() : allowedWorkspaces;
    if (scope.length === 0) return null;
    const found = this.db.prepare(
      `SELECT 1 FROM chunks_fts
       JOIN chunks c ON c.id = chunks_fts.rowid
       JOIN pages p ON p.path = c.page_path
       WHERE chunks_fts MATCH ? AND p.workspace IN (${scope.map(() => '?').join(',')}) LIMIT 1`,
    );
    const fixes = new Map<string, string>();
    for (const word of new Set(searchTerms(query).words)) {
      if (FUNCTION_WORDS.has(word) || !canCorrect(word) || found.get(`"${word}"*`, ...scope)) continue;
      // Only from pages this reader can open, so a suggestion never gives away a word from another workspace.
      const known = new Map<string, number>();
      for (const ws of scope) {
        for (const [w, n] of this.wordsIn(ws)) known.set(w, (known.get(w) ?? 0) + n);
      }
      const fix = closestWord(word, known);
      if (fix) fixes.set(word, fix);
    }
    if (fixes.size === 0) return null;
    return query.normalize('NFC').replace(/[\p{L}\p{M}\p{N}_]+/gu, (run) => fixes.get(run.toLowerCase()) ?? run);
  }

  private workspacesWithPages(): string[] {
    const rows = this.db.prepare('SELECT DISTINCT workspace FROM pages WHERE is_raw = 0').all() as unknown as Array<{ workspace: string }>;
    return rows.map((r) => r.workspace);
  }

  private wordsIn(workspace: string): Map<string, number> {
    const cached = this.words.get(workspace);
    if (cached) return cached;
    const rows = this.db
      .prepare(
        `SELECT c.page_path AS path, c.heading_path || ' ' || c.content AS text
         FROM chunks c JOIN pages p ON p.path = c.page_path
         WHERE p.is_raw = 0 AND p.workspace = ? ORDER BY c.page_path`,
      )
      .iterate(workspace) as unknown as Iterable<{ path: string; text: string }>;
    const counts = new Map<string, number>();
    let path = '';
    let onPage = new Set<string>();
    for (const row of rows) {
      if (row.path !== path) onPage = new Set();
      path = row.path;
      for (const word of searchTerms(row.text).words) {
        if (onPage.has(word) || !canCorrect(word) || FUNCTION_WORDS.has(word)) continue;
        onPage.add(word);
        counts.set(word, (counts.get(word) ?? 0) + 1);
      }
    }
    this.words.set(workspace, counts);
    return counts;
  }

  pageFrequencies(terms: string[], allowedWorkspaces: string[]): { totalPages: number; df: Map<string, number> } {
    const all = allowedWorkspaces.includes('*');
    if (!all && allowedWorkspaces.length === 0) return { totalPages: 0, df: new Map() };
    const wsSql = all ? '' : ` AND p.workspace IN (${allowedWorkspaces.map(() => '?').join(',')})`;
    const wsParams = all ? [] : allowedWorkspaces;
    const total = this.db
      .prepare(`SELECT COUNT(*) AS n FROM pages p WHERE p.is_raw = 0${wsSql}`)
      .get(...wsParams) as unknown as { n: number };
    const stmt = this.db.prepare(
      `SELECT COUNT(DISTINCT c.page_path) AS n
       FROM chunks_fts
       JOIN chunks c ON c.id = chunks_fts.rowid
       JOIN pages p ON p.path = c.page_path
       WHERE chunks_fts MATCH ? AND p.is_raw = 0${wsSql}`,
    );
    const fragmentStmt = this.db.prepare(
      `SELECT COUNT(DISTINCT c.page_path) AS n
       FROM chunks c
       JOIN pages p ON p.path = c.page_path
       WHERE instr(lower(c.heading_path || ' ' || c.content), ?) > 0 AND p.is_raw = 0${wsSql}`,
    );
    const df = new Map<string, number>();
    for (const term of new Set(terms)) {
      if (isUnspacedTerm(term)) {
        df.set(term, (fragmentStmt.get(term, ...wsParams) as unknown as { n: number }).n);
        continue;
      }
      const clean = term.replace(/[^\p{L}\p{M}\p{N}_]/gu, '');
      if (!clean) continue;
      const row = stmt.get(`"${clean}"`, ...wsParams) as unknown as { n: number };
      df.set(term, row.n);
    }
    return { totalPages: total.n, df };
  }

  getBacklinks(pagePath: string, pageId?: string): LinkRecord[] {
    const normalized = normalizeWikiPath(pagePath);
    // Only a wiki page can be linked without its top folder: `[[eng/auth]]` is wiki/eng/auth.md.
    const full = normalized.replace(/\.md$/, '');
    const short = normalized.startsWith('wiki/') ? [full.slice('wiki/'.length), normalized.slice('wiki/'.length)] : [];
    const candidates = [normalized, full, ...short];
    if (pageId) candidates.push(pageId);
    const placeholders = candidates.map(() => '?').join(',');
    const rows = this.db
      .prepare(
        `SELECT source_path, target_path, link_type FROM links
         WHERE target_path IN (${placeholders})
            OR (link_type = 'wikilink' AND instr(target_path, '#') > 1
                AND rtrim(substr(target_path, 1, instr(target_path, '#') - 1)) IN (${placeholders}))
         ORDER BY source_path ASC`,
      )
      .all(...candidates, ...candidates) as unknown as LinkRecord[];
    return rows;
  }

  getOutgoingLinks(pagePath: string): LinkRecord[] {
    const normalized = normalizeWikiPath(pagePath);
    return this.db
      .prepare(
        'SELECT source_path, target_path, link_type FROM links WHERE source_path = ? ORDER BY link_type, target_path',
      )
      .all(normalized) as unknown as LinkRecord[];
  }

  listPageLinks(): LinkRecord[] {
    return this.db
      .prepare(
        `SELECT l.source_path, l.target_path, l.link_type FROM links l
         JOIN pages p ON p.path = l.source_path
         WHERE p.is_raw = 0 AND l.link_type NOT IN ('source', 'superseded_by')
         ORDER BY l.source_path, l.link_type, l.target_path`,
      )
      .all() as unknown as LinkRecord[];
  }

  findPage(ref: string): { path: string; page_id: string; workspace: string; page_type: string } | null {
    const byId = this.db
      .prepare('SELECT path, page_id, workspace, page_type FROM pages WHERE page_id = ? AND is_raw = 0 LIMIT 1')
      .get(ref) as { path: string; page_id: string; workspace: string; page_type: string } | undefined;
    if (byId) return byId;
    let path: string;
    try {
      path = normalizeWikiPath(ref);
    } catch {
      return null;
    }
    const byPath = this.db
      .prepare('SELECT path, page_id, workspace, page_type FROM pages WHERE path = ? AND is_raw = 0 LIMIT 1')
      .get(path) as { path: string; page_id: string; workspace: string; page_type: string } | undefined;
    return byPath ?? null;
  }

  frontmatterOf(pagePath: string): string | null {
    const row = this.db.prepare('SELECT frontmatter_json AS json FROM pages WHERE path = ? AND is_raw = 0').get(pagePath) as
      | { json: string }
      | undefined;
    return row?.json ?? null;
  }

  pagesContaining(text: string): Array<{ path: string; workspace: string }> {
    return this.db
      .prepare(
        `SELECT DISTINCT p.path AS path, p.workspace AS workspace FROM chunks c JOIN pages p ON p.path = c.page_path
         WHERE p.is_raw = 0 AND instr(c.content, ?) > 0`,
      )
      .all(text) as unknown as Array<{ path: string; workspace: string }>;
  }

  listWorkspaceCounts(allowedWorkspaces: string[]): Array<{ workspace: string; page_count: number }> {
    const all = allowedWorkspaces.includes('*');
    if (!all && allowedWorkspaces.length === 0) return [];
    const wsSql = all ? '' : ` AND workspace IN (${allowedWorkspaces.map(() => '?').join(',')})`;
    return this.db
      .prepare(
        `SELECT workspace, COUNT(*) AS page_count FROM pages WHERE is_raw = 0${wsSql} GROUP BY workspace ORDER BY workspace`,
      )
      .all(...(all ? [] : allowedWorkspaces)) as unknown as Array<{ workspace: string; page_count: number }>;
  }

  findPageById(pageId: string): { path: string; workspace: string } | null {
    const row = this.db
      .prepare('SELECT path, workspace FROM pages WHERE page_id = ? AND is_raw = 0 LIMIT 1')
      .get(pageId) as { path: string; workspace: string } | undefined;
    return row ?? null;
  }

  listIndexedPages(allowedWorkspaces: string[]): Array<{
    path: string;
    page_id: string;
    title: string;
    workspace: string;
    page_type: string;
    status: string;
    updated_at: string;
    revision: string;
  }> {
    if (allowedWorkspaces.includes('*')) {
      return this.db
        .prepare(
          'SELECT path, page_id, title, workspace, page_type, status, updated_at, revision FROM pages WHERE is_raw = 0 ORDER BY path ASC',
        )
        .all() as unknown as Array<{
        path: string;
        page_id: string;
        title: string;
        workspace: string;
        page_type: string;
        status: string;
        updated_at: string;
        revision: string;
      }>;
    }
    if (allowedWorkspaces.length === 0) return [];
    const placeholders = allowedWorkspaces.map(() => '?').join(',');
    return this.db
      .prepare(
        `SELECT path, page_id, title, workspace, page_type, status, updated_at, revision FROM pages WHERE is_raw = 0 AND workspace IN (${placeholders}) ORDER BY path ASC`,
      )
      .all(...allowedWorkspaces) as unknown as Array<{
      path: string;
      page_id: string;
      title: string;
      workspace: string;
      page_type: string;
      status: string;
      updated_at: string;
      revision: string;
    }>;
  }

  listPublicPages(): Array<{ path: string; workspace: string; revision: string; frontmatter_json: string }> {
    return this.db
      .prepare(
        `SELECT path, workspace, revision, frontmatter_json FROM pages
         WHERE is_raw = 0 AND status = 'active' AND json_extract(frontmatter_json, '$.visibility') = 'public'
         ORDER BY path`,
      )
      .all() as unknown as Array<{ path: string; workspace: string; revision: string; frontmatter_json: string }>;
  }

  listIndexedPagesWithFrontmatter(allowedWorkspaces: string[]): Array<{
    path: string;
    page_id: string;
    title: string;
    workspace: string;
    page_type: string;
    status: string;
    frontmatter_json: string;
    updated_at: string;
    revision: string;
  }> {
    type Row = {
      path: string;
      page_id: string;
      title: string;
      workspace: string;
      page_type: string;
      status: string;
      frontmatter_json: string;
      updated_at: string;
      revision: string;
    };
    if (allowedWorkspaces.includes('*')) {
      return this.db
        .prepare(
          'SELECT path, page_id, title, workspace, page_type, status, frontmatter_json, updated_at, revision FROM pages WHERE is_raw = 0 ORDER BY path ASC',
        )
        .all() as unknown as Row[];
    }
    if (allowedWorkspaces.length === 0) return [];
    const placeholders = allowedWorkspaces.map(() => '?').join(',');
    return this.db
      .prepare(
        `SELECT path, page_id, title, workspace, page_type, status, frontmatter_json, updated_at, revision FROM pages WHERE is_raw = 0 AND workspace IN (${placeholders}) ORDER BY path ASC`,
      )
      .all(...allowedWorkspaces) as unknown as Row[];
  }

  /**
   * Lists active, non-raw canonical pages that declare at least one `code_paths` glob pattern.
   */
  listActivePagesWithCodePaths(
    allowedWorkspaces: string[],
    workspace?: string,
  ): Array<{
    path: string;
    page_id: string;
    title: string;
    workspace: string;
    page_type: string;
    revision: string;
    updated_at: string;
    code_paths: string[];
  }> {
    const scoped = workspace
      ? allowedWorkspaces.includes('*') || allowedWorkspaces.includes(workspace)
        ? [workspace]
        : []
      : allowedWorkspaces;
    const rows = this.listIndexedPagesWithFrontmatter(scoped);
    const out: Array<{
      path: string;
      page_id: string;
      title: string;
      workspace: string;
      page_type: string;
      revision: string;
      updated_at: string;
      code_paths: string[];
    }> = [];
    for (const row of rows) {
      if (row.status !== 'active') continue;
      let codePaths: string[] = [];
      try {
        const parsed = PageFrontmatterSchema.safeParse(JSON.parse(row.frontmatter_json));
        if (parsed.success && !parsed.data.superseded_by && parsed.data.code_paths.length > 0) {
          codePaths = parsed.data.code_paths;
        }
      } catch {
        continue;
      }
      if (codePaths.length === 0) continue;
      out.push({
        path: row.path,
        page_id: row.page_id,
        title: row.title,
        workspace: row.workspace,
        page_type: row.page_type,
        revision: row.revision,
        updated_at: row.updated_at,
        code_paths: codePaths,
      });
    }
    return out;
  }

  close(): void {
    this.db.close();
  }

  private runInTransaction(fn: () => void): void {
    this.words.clear();
    this.db.exec('BEGIN IMMEDIATE');
    try {
      fn();
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }
}
