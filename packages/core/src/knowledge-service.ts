import { createHash, randomBytes } from 'node:crypto';
import YAML from 'yaml';
import {
  ATTACHMENT_MIME_TYPES,
  AuthorizationError,
  ConflictError,
  DistralError,
  HumanLockViolationError,
  NotFoundError,
  OntologyViolationError,
  PageFrontmatterSchema,
  PageIdSchema,
  PolicyError,
  ValidationError,
  WorkspacePolicySchema,
  derivePageIdFromPath,
  deriveVerificationStatus,
  evaluatePageFreshness,
  extractSearchTermsFromFiles,
  inferWorkspaceFromAssetPath,
  inferWorkspaceFromPath,
  matchCodePathPattern,
  normalizeAssetPath,
  normalizeCodePaths,
  assertNewPagePath,
  extractHumanLocks,
  normalizeWikiPath,
  serializeCanonicalMarkdown,
  splitWikiTarget,
  extractWikilinks,
  parseCanonicalMarkdown,
  rewriteWikilinks,
  trimChar,
  validateHumanLocksPreserved,
  workspaceForNewPage,
  type AuthPrincipal,
  type AuthorizationBasis,
  type AutoSyncMode,
  type DevDocsMetadata,
  type FreshnessEvaluation,
  type Ontology,
  type PageFrontmatter,
  type PageStatus,
  type PageType,
  type PageVisibility,
  type PageZone,
  type PropertyValue,
  type SourceRef,
  type TypedRelation,
  type SupersededDecision,
  type VerificationStatus,
  trimCharEnd,
} from '@distral/shared';
import type { AuditRecord, AuditStore } from './audit-store.js';
import path from 'node:path';
import { AssetStaging } from './asset-staging.js';
import {
  absolutizeAssetUrls,
  buildMarkdownBundle,
  buildZipArchive,
  extractReferencedAssetPaths,
  MAX_EXPORT_BYTES,
  rewriteAssetUrlsForExport,
  type AssetUrlOptions,
  type ExportablePageRecord,
} from './exporter.js';
import {
  rawCaptureWorkspace,
  TRASH_ROOT,
  type FileChange,
  type GitKnowledgeStore,
  type RemoteSyncResult,
  type RevisionDetail,
  type RevisionSummary,
  type StoredPage,
  type StoredRawFile,
} from './git-store.js';
import { newTrashId, rewritePageReferences } from './page-references.js';
import { checkUncapturedSourcesWarning } from './source-warnings.js';
import {
  describeOntology,
  extensionTemplates,
  mergeOntologyContributions,
  validateAgainstOntology,
  type OntologyIssue,
} from './ontology.js';
import { findDocProblems, type DocProblems } from './doc-hygiene.js';
import type { ActiveExtension } from './extension-registry.js';
import { runOntologyQuery, type OntologyQueryInput, type OntologyQueryResult } from './ontology-query.js';
import { SnapshotPages, resolveSnapshot, type SnapshotRecord } from './snapshots.js';
import {
  STRUCTURED_PAGE_TEMPLATES,
  validateMermaidDiagrams,
  type DiagramIssue,
} from './diagram-validator.js';
import { PolicyEngine, pageFactsFromJson } from './policy.js';

function isDocsSpecsPath(rawPath: string): boolean {
  // Collapse "." and "//" the way the path normaliser does, so they can't hide the folder.
  const cleaned = path.posix.normalize(rawPath.trim().replace(/\\/g, '/')).replace(/^\/+/, '').toLowerCase();
  return (
    cleaned === 'docs/specs' ||
    cleaned.startsWith('docs/specs/') ||
    cleaned.includes('/docs/specs/') ||
    /^docs\/[^/]+\/specs(\/|$)/.test(cleaned)
  );
}

/** A commit as someone who can see only `visible` of its files may see it. */
function hideOtherWorkspaces<T extends RevisionSummary>(rev: T, visible: string[]): T {
  if (visible.length === rev.changedFiles.length) return rev;
  // The message and trailers name every page the commit touched.
  return {
    ...rev,
    subject: 'Change across several workspaces',
    trailers: {},
    ...('body' in rev ? { body: '' } : {}),
    changedFiles: visible,
  };
}

function assertDocsSpecsAllowed(principal: AuthPrincipal, ...paths: string[]): void {
  if (principal.actorType === 'human') return;
  const blocked = paths.find(isDocsSpecsPath);
  if (blocked === undefined) return;
  throw new PolicyError(
    'POLICY_VIOLATION',
    'Direct writes to /docs/specs/ are restricted for non-human agents. Write to wiki/ or submit a change proposal instead.',
    { page_path: blocked },
  );
}

/**
 * Refuses diagrams that can't be drawn. Those `before` already had are let through, so a page that got
 * one from Git or an import can still be edited.
 */
function assertValidDiagrams(markdown: string, before = ''): void {
  const keyed = (text: string) => {
    const lines = text.split(/\r\n?|\n/);
    return validateMermaidDiagrams(text).map((issue) => ({ issue, key: `${issue.code}\n${lines[issue.line - 1]?.trim() ?? ''}` }));
  };
  const known = before ? keyed(before).map((k) => k.key) : [];
  const issues = keyed(markdown).flatMap(({ issue, key }) => {
    const at = known.indexOf(key);
    if (at < 0) return [issue];
    known.splice(at, 1);
    return [];
  });
  if (issues.length > 0) {
    throw new ValidationError(
      `Mermaid/C4 diagram validation failed: ${issues.map((i) => `line ${i.line}: ${i.message}`).join('; ')}`,
      { diagram_issues: issues },
    );
  }
}
import type { LinkRecord, SearchHit, SearchIndex } from './search-index.js';

export interface SearchKnowledgeInput {
  query: string;
  limit?: number;
  workspace?: string;
  tags?: string[];
  page_type?: PageType;
  zone?: PageZone;
  visibility?: PageVisibility;
  api_version?: string;
  include_raw?: boolean;
  /** Search the pages of a snapshot instead of the current ones. */
  snapshot_id?: string;
}

export interface ReadPageInput {
  page_path?: string;
  page_id?: string;
  include_backlinks?: boolean;
  include_recent_revisions?: boolean;
  /** How many versions `include_recent_revisions` returns at most (default 10, up to 50). */
  recent_revisions_limit?: number;
  /** Read the page as it was in this snapshot. */
  snapshot_id?: string;
}

export interface ListPagesInput {
  root_path?: string;
  workspace?: string;
  zone?: PageZone;
  visibility?: PageVisibility;
  api_version?: string;
  max_depth?: number;
  /** List the pages of a snapshot instead of the current ones. */
  snapshot_id?: string;
}

export interface PageTreeNode {
  name: string;
  path: string;
  type: 'dir' | 'file';
  page_id?: string;
  title?: string;
  workspace?: string;
  page_type?: string;
  status?: string;
  updated_at?: string;
  revision?: string;
  children?: PageTreeNode[];
}

export interface CreatePageInput {
  page_path: string;
  page_id?: string;
  title: string;
  workspace?: string;
  page_type?: PageType;
  status?: PageStatus;
  tags?: string[];
  content_markdown: string;
  sources?: SourceRef[];
  related?: string[];
  /** Optional repo-qualified or relative file globs mapped to this page. */
  code_paths?: string[];
  /** Typed properties, checked against _schema/ontology.yaml. */
  properties?: Record<string, PropertyValue>;
  /** Typed relations to other pages, checked against _schema/ontology.yaml. */
  relations?: TypedRelation[];
  review_interval_days?: number;
  /** `public` publishes the page. Only an admin may. */
  visibility?: PageVisibility;
  dev_docs?: DevDocsMetadata;
  actor: string;
  client: string;
  authorization_basis: AuthorizationBasis;
  change_summary?: string;
}

export interface UpdatePageInput {
  page_path: string;
  expected_revision?: string;
  expected_content_hash?: string;
  title?: string;
  page_type?: PageType;
  status?: PageStatus;
  tags?: string[];
  content_markdown: string;
  sources?: SourceRef[];
  append_sources?: boolean;
  related?: string[];
  /** Replaces the page's tracked code_paths globs when given. */
  code_paths?: string[];
  /** Replaces the page's typed properties when given. */
  properties?: Record<string, PropertyValue>;
  /** Replaces the page's typed relations when given. */
  relations?: TypedRelation[];
  review_interval_days?: number | null;
  /** `public` publishes the page. Only an admin may, or change a page that is public. */
  visibility?: PageVisibility;
  /** Replaces the page's developer-docs fields; null removes them. */
  dev_docs?: DevDocsMetadata | null;
  superseded_decisions?: SupersededDecision[];
  actor: string;
  client: string;
  authorization_basis: AuthorizationBasis;
  change_summary?: string;
}

export interface PageVersion {
  page_path: string;
  revision: string;
  frontmatter: PageFrontmatter;
  content_markdown: string;
  current_revision: string;
}

export interface VerifyPageInput {
  page_path: string;
  review_interval_days?: number;
  expected_revision?: string;
  expected_content_hash?: string;
  actor: string;
  client: string;
  authorization_basis: AuthorizationBasis;
  note?: string;
}

/**
 * A public page is on the open internet, so only an admin puts one there or changes what it says.
 * Everyone else, and every AI client connected without the admin scope, proposes the change; it is
 * published when an admin approves it. Anyone who may edit a page may take it offline.
 */
function assertMayPublish(principal: AuthPrincipal, next: PageFrontmatter): void {
  if (next.visibility !== 'public' || principal.scopes.includes('admin')) return;
  throw new AuthorizationError(
    'PUBLISH_NEEDS_ADMIN',
    'This page is public, so only an owner or admin can change it. Propose the change, and it is published when one of them approves it.',
  );
}

export const MAX_ASSET_BYTES = 3 * 1024 * 1024;
/** Largest attached document, such as a PDF. Each one is kept in Git. */
export const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;

/** The type of a document by its name, when its content fits that type. */
export function detectAttachment(filename: string, data: Buffer): { mime: string; ext: string } | null {
  const ext = path.posix.extname(filename.trim().toLowerCase());
  const mime = ATTACHMENT_MIME_TYPES[ext];
  if (!mime) return null;
  const fits =
    ext === '.pdf'
      ? data.subarray(0, 1024).includes('%PDF-')
      : ['.zip', '.docx', '.xlsx', '.pptx'].includes(ext)
        ? data.subarray(0, 2).toString('latin1') === 'PK'
        : !data.subarray(0, 8192).includes(0);
  return fits ? { mime, ext: ext.slice(1) } : null;
}

export function detectImageFormat(buffer: Buffer): { mime: string; ext: string } | null {
  if (buffer.length < 12) return null;
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return { mime: 'image/png', ext: 'png' };
  }
  // JPEG: FF D8 FF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return { mime: 'image/jpeg', ext: 'jpg' };
  }
  // GIF: GIF87a / GIF89a
  const header6 = buffer.subarray(0, 6).toString('ascii');
  if (header6 === 'GIF87a' || header6 === 'GIF89a') {
    return { mime: 'image/gif', ext: 'gif' };
  }
  // WebP: RIFF....WEBP
  if (
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return { mime: 'image/webp', ext: 'webp' };
  }
  return null;
}

export interface LinkPagesInput {
  action: 'link' | 'unlink' | 'supersede';
  source_path: string;
  target_path: string;
  expected_revision?: string;
  expected_content_hash?: string;
  target_expected_revision?: string;
  target_expected_content_hash?: string;
  decision_summary?: string;
  rationale?: string;
  sources?: SourceRef[];
  actor: string;
  client: string;
  authorization_basis: AuthorizationBasis;
}

export interface MovePageInput {
  page_path: string;
  /** Where the page goes. Leave out to keep the path and only rename the title. */
  new_path?: string;
  /** New title. Wikilink labels that repeated the old title follow it. */
  title?: string;
  expected_revision?: string;
  expected_content_hash?: string;
  actor: string;
  client: string;
  authorization_basis: AuthorizationBasis;
  change_summary?: string;
}

export interface DeletePageInput {
  page_path: string;
  expected_revision?: string;
  expected_content_hash?: string;
  actor: string;
  client: string;
  authorization_basis: AuthorizationBasis;
  change_summary?: string;
}

export interface RestorePageInput {
  /** trash/<trash id>/wiki/....md, as list_trash returns it. */
  trash_path: string;
  /** Restore somewhere else, e.g. when a new page now has the old path. */
  restore_to?: string;
  actor: string;
  client: string;
  authorization_basis: AuthorizationBasis;
}

export interface TrashItem {
  trash_path: string;
  original_path: string;
  page_id: string;
  title: string;
  workspace: string;
  deleted_at: string | null;
  deleted_by: string | null;
  revision: string;
}

export type PageMovedListener = (event: { from: string; to: string; workspace: string }) => void;

export interface GetRevisionInput {
  commit_sha?: string;
  page_path?: string;
  limit?: number;
}

export interface CaptureRawSourceInput {
  topic: string;
  workspace?: string;
  raw_content: string;
  source_client: string;
  actor: string;
  sources?: SourceRef[];
  authorization_basis: AuthorizationBasis;
}

function slugify(input: string): string {
  return (
    trimChar(input.toLowerCase().replace(/[^a-z0-9]+/g, '-'), '-').slice(0, 60) || 'capture'
  );
}

export class KnowledgeService {
  readonly store: GitKnowledgeStore;
  readonly index: SearchIndex;
  readonly audit: AuditStore;
  readonly policy: PolicyEngine;
  readonly staging: AssetStaging;
  /** Public address of this server (e.g. https://wiki.example.com), used to make export links absolute. */
  readonly publicBaseUrl?: string;
  private activeExtensions: (workspace?: string) => readonly ActiveExtension[] = () => [];
  private readonly pageMovedListeners: PageMovedListener[] = [];
  private readonly snapshotPages: SnapshotPages;

  constructor(deps: {
    store: GitKnowledgeStore;
    index: SearchIndex;
    audit: AuditStore;
    /** Where uploaded images wait until a page save commits them. Defaults to a folder beside the repo. */
    assetStagingDir?: string;
    publicBaseUrl?: string;
    /** Whether this server may use page rules (the `advanced_permissions` feature). */
    pageRules?: boolean;
  }) {
    this.store = deps.store;
    this.snapshotPages = new SnapshotPages(deps.store);
    this.index = deps.index;
    this.audit = deps.audit;
    this.policy = new PolicyEngine(deps.store, { pageRules: deps.pageRules });
    this.policy.setPageFacts((pagePath) => pageFactsFromJson(this.index.frontmatterOf(pagePath)));
    this.policy.setWorkspacePages((ws) => this.index.listIndexedPages([ws]));
    this.staging = new AssetStaging(
      deps.assetStagingDir ?? path.join(path.dirname(deps.store.repoDir), 'asset-staging'),
    );
    this.publicBaseUrl = (deps.publicBaseUrl && trimCharEnd(deps.publicBaseUrl, '/')) || undefined;
  }

  private assetUrlOptions(): AssetUrlOptions | undefined {
    return this.publicBaseUrl ? { origins: [this.publicBaseUrl] } : undefined;
  }

  /** Which image URLs count as this server's own, for code that reads or rewrites page images. */
  assetOptions(): AssetUrlOptions | undefined {
    return this.assetUrlOptions();
  }

  /**
   * Finds images that a page's Markdown uses which were uploaded but not yet committed,
   * so the page save can commit them in the same Git commit.
   */
  private async collectStagedAssetWrites(
    principal: AuthPrincipal,
    markdown: string,
  ): Promise<Array<{ relPath: string; content: Buffer }>> {
    const writes: Array<{ relPath: string; content: Buffer }> = [];
    for (const assetPath of extractReferencedAssetPaths(markdown, this.assetUrlOptions())) {
      try {
        await this.store.readAssetFile(assetPath);
        continue; // already in Git
      } catch (err) {
        if (!(err instanceof NotFoundError)) throw err;
      }
      const staged = await this.staging.read(assetPath);
      if (!staged) continue;
      this.policy.assertWorkspaceAccess(principal, inferWorkspaceFromAssetPath(assetPath), 'each page');
      writes.push({ relPath: assetPath, content: staged });
    }
    return writes;
  }

  private async clearStaged(writes: Array<{ relPath: string }>): Promise<void> {
    for (const w of writes) {
      await this.staging.remove(w.relPath).catch(() => undefined);
    }
  }

  async init(): Promise<void> {
    await this.store.init();
    this.index.init();
    this.audit.init();
    await this.staging.sweep().catch(() => 0);
    const existing = this.index.listIndexedPages(['*']);
    if (existing.length === 0) {
      await this.index.rebuildFromStore(this.store);
    } else {
      // A server that was killed may have committed a page it never got to index.
      await this.index.syncWithStore(this.store);
    }
  }

  async rebuildIndex(): Promise<{ indexedPages: number; indexedRaw: number }> {
    return this.index.rebuildFromStore(this.store);
  }

  async syncRemote(options?: {
    remoteName?: string;
    remoteUrl?: string;
    branch?: string;
  }): Promise<RemoteSyncResult> {
    const res = await this.store.syncRemote(options);
    if (res.status === 'pulled') {
      await this.index.rebuildFromStore(this.store);
    }
    return res;
  }

  /** The snapshot a read goes to, if any. A pinned credential always reads its own and no other. */
  private async requestedSnapshot(principal: AuthPrincipal, requestedId?: string): Promise<SnapshotRecord | null> {
    const pinned = principal.pinnedSnapshotId;
    if (pinned && requestedId && requestedId !== pinned) {
      throw new AuthorizationError(
        'SNAPSHOT_PIN_REQUIRED',
        `This credential is pinned to snapshot "${pinned}" and can't read "${requestedId}".`,
        { pinned_snapshot_id: pinned, requested_snapshot_id: requestedId },
      );
    }
    const id = pinned ?? requestedId;
    return id ? resolveSnapshot(this.store, id) : null;
  }

  /**
   * Whether someone may read a page of a snapshot. As with old versions, the page's workspace then
   * and the one it is in now both have to be readable, so moving a page out of reach also covers
   * the copies in older snapshots.
   */
  private canReadSnapshotPage(principal: AuthPrincipal, page: StoredPage): boolean {
    const workspace = page.frontmatter.workspace || inferWorkspaceFromPath(page.pagePath, 'default');
    const readable = this.policy.readableBy(principal);
    const now = this.index.findPageById(page.frontmatter.id);
    return readable({ path: page.pagePath, workspace, frontmatter: page.frontmatter }) && (!now || readable(now));
  }

  private async searchSnapshot(
    principal: AuthPrincipal,
    input: SearchKnowledgeInput,
    snapshot: SnapshotRecord,
    defaultInterval: number,
  ): Promise<{ hits: SearchHit[]; total: number; snapshot_id: string }> {
    const terms = input.query.toLowerCase().split(/\s+/).filter(Boolean);
    const hits: SearchHit[] = [];
    for (const page of (await this.snapshotPages.get(snapshot.commit_sha)).values()) {
      const fm = page.frontmatter;
      const workspace = fm.workspace || inferWorkspaceFromPath(page.pagePath, 'default');
      if (!this.canReadSnapshotPage(principal, page)) continue;
      if (input.workspace && workspace !== input.workspace) continue;
      if (input.page_type && fm.page_type !== input.page_type) continue;
      if (input.zone && !page.pagePath.startsWith(`${input.zone}/`)) continue;
      if (input.visibility && (fm.visibility ?? 'private') !== input.visibility) continue;
      if (input.api_version && fm.dev_docs?.version !== input.api_version) continue;
      if (input.tags?.some((tag) => !fm.tags.includes(tag))) continue;
      const title = fm.title.toLowerCase();
      const body = page.body.toLowerCase();
      if (!terms.every((term) => title.includes(term) || body.includes(term))) continue;
      const first = terms.map((term) => body.indexOf(term)).filter((at) => at >= 0);
      const from = first.length > 0 ? Math.max(0, Math.min(...first) - 60) : 0;
      const freshness = evaluatePageFreshness(fm, defaultInterval);
      hits.push({
        page_path: page.pagePath,
        page_id: fm.id,
        title: fm.title,
        workspace,
        page_type: fm.page_type,
        status: fm.status,
        heading_path: '',
        snippet: page.body.slice(from, from + 240).trim(),
        score: terms.filter((term) => title.includes(term)).length + 1,
        updated_at: fm.updated_at,
        revision: snapshot.commit_sha,
        is_raw: false,
        verification_status: deriveVerificationStatus(freshness, false),
        verified_at: freshness.verified_at,
        verified_by: freshness.verified_by,
        superseded_by: fm.superseded_by ?? null,
      });
    }
    hits.sort((a, b) => b.score - a.score || (a.page_path < b.page_path ? -1 : 1));
    return { hits: hits.slice(0, input.limit ?? 15), total: hits.length, snapshot_id: snapshot.id };
  }

  async searchKnowledge(
    principal: AuthPrincipal,
    input: SearchKnowledgeInput,
  ): Promise<{ hits: SearchHit[]; total: number; corrected_query?: string; snapshot_id?: string }> {
    this.policy.assertScope(principal, 'knowledge:read');
    if (input.workspace) {
      this.policy.assertWorkspaceAccess(principal, input.workspace, 'each page');
    }

    const policy = await this.policy.loadWorkspacePolicy();
    const snapshot = await this.requestedSnapshot(principal, input.snapshot_id);
    if (snapshot) return this.searchSnapshot(principal, input, snapshot, policy.default_review_interval_days);

    const corrected =
      input.workspace && !this.policy.opensWholeWorkspace(principal, input.workspace)
        ? null // a suggestion could give away a word from a hidden page
        : this.index.correctQuery(input.query, this.wholeWorkspaces(principal), input.workspace);
    const hits = await this.index.search({
      query: corrected ?? input.query,
      limit: input.limit,
      allowedWorkspaces: principal.workspaces,
      workspace: input.workspace,
      tags: input.tags,
      pageType: input.page_type,
      zone: input.zone,
      visibility: input.visibility,
      apiVersion: input.api_version,
      includeRaw: input.include_raw,
      readable: this.policy.indexFilter(principal),
      defaultReviewIntervalDays: policy.default_review_interval_days,
    });

    return {
      hits,
      total: hits.length,
      // Said out loud, so nobody takes these for matches of what was typed.
      ...(corrected && hits.length > 0 ? { corrected_query: corrected } : {}),
    };
  }

  async readPage(
    principal: AuthPrincipal,
    input: ReadPageInput,
  ): Promise<{
    page_path: string;
    page_id: string;
    frontmatter: PageFrontmatter;
    content_markdown: string;
    revision: string;
    content_hash: string;
    backlinks: LinkRecord[];
    outgoing_links: LinkRecord[];
    recent_revisions?: RevisionSummary[];
    /** Freshness computed with the workspace policy's default interval, so every client shows the same stamp. */
    freshness: FreshnessEvaluation;
    verification_status: VerificationStatus;
    verified_at: string | null;
    verified_by: string | null;
    superseded_by: string | null;
    /** Set when the page was read from a snapshot: links and history are then left out. */
    snapshot_id?: string;
  }> {
    this.policy.assertScope(principal, 'knowledge:read');

    const snapshot = await this.requestedSnapshot(principal, input.snapshot_id);
    if (snapshot) return this.readSnapshotPage(principal, input, snapshot);

    let targetPath = input.page_path;
    if (!targetPath && input.page_id) {
      const found = this.index.findPageById(input.page_id);
      if (!found) {
        throw new ValidationError(`No page found with page_id "${input.page_id}"`);
      }
      targetPath = found.path;
    }
    if (!targetPath) {
      throw new ValidationError('Either page_path or page_id is required');
    }

    targetPath = normalizeWikiPath(targetPath);
    // `docs/x` used to be short for `wiki/docs/x`, so a wiki with a Docs space still holds such links.
    if (targetPath.startsWith('docs/') && !(await this.store.pageExists(targetPath))) {
      const inWiki = `wiki/${targetPath}`;
      if (await this.store.pageExists(inWiki)) targetPath = inWiki;
    }
    const page = await this.store.readPageFile(targetPath);
    const workspace =
      page.frontmatter.workspace || inferWorkspaceFromPath(page.pagePath, 'default');
    this.policy.assertPageRead(principal, { path: page.pagePath, workspace, frontmatter: page.frontmatter });

    const readable = this.policy.readableBy(principal);
    const includeBacklinks = input.include_backlinks !== false;
    const backlinks = includeBacklinks
      ? this.index
          .getBacklinks(page.pagePath, page.frontmatter.id)
          .filter((bl) => readable({ path: bl.source_path, workspace: inferWorkspaceFromPath(bl.source_path, 'default') }))
      : [];

    const outgoing_links = this.index.getOutgoingLinks(page.pagePath);
    const recent_revisions = input.include_recent_revisions
      ? await this.visibleRevisions(
          principal,
          await this.store.listRevisions({ pagePath: page.pagePath, limit: input.recent_revisions_limit ?? 10 }),
        )
      : undefined;
    const policy = await this.policy.loadWorkspacePolicy();
    const freshness = evaluatePageFreshness(page.frontmatter, policy.default_review_interval_days);

    return {
      page_path: page.pagePath,
      page_id: page.frontmatter.id,
      frontmatter: page.frontmatter,
      content_markdown: page.body,
      revision: page.revision,
      content_hash: page.contentHash,
      backlinks,
      outgoing_links,
      ...(recent_revisions ? { recent_revisions } : {}),
      freshness,
      verification_status: deriveVerificationStatus(freshness, false),
      verified_at: freshness.verified_at,
      verified_by: freshness.verified_by,
      superseded_by: page.frontmatter.superseded_by ?? null,
    };
  }

  private async readSnapshotPage(principal: AuthPrincipal, input: ReadPageInput, snapshot: SnapshotRecord) {
    if (!input.page_path && !input.page_id) {
      throw new ValidationError('Either page_path or page_id is required');
    }
    const pages = await this.snapshotPages.get(snapshot.commit_sha);
    const page = input.page_path
      ? (pages.get(normalizeWikiPath(input.page_path)) ?? pages.get(`wiki/${normalizeWikiPath(input.page_path)}`))
      : [...pages.values()].find((p) => p.frontmatter.id === input.page_id);
    if (!page) {
      throw new NotFoundError(`Page "${input.page_path ?? input.page_id}" is not in snapshot "${snapshot.id}"`);
    }
    const workspace = page.frontmatter.workspace || inferWorkspaceFromPath(page.pagePath, 'default');
    this.policy.assertWorkspaceAccess(principal, workspace);
    if (!this.canReadSnapshotPage(principal, page)) {
      throw new AuthorizationError('WORKSPACE_FORBIDDEN', 'This page is now in a workspace you cannot read');
    }
    const policy = await this.policy.loadWorkspacePolicy();
    const freshness = evaluatePageFreshness(page.frontmatter, policy.default_review_interval_days);
    return {
      page_path: page.pagePath,
      page_id: page.frontmatter.id,
      frontmatter: page.frontmatter,
      content_markdown: page.body,
      revision: page.revision,
      content_hash: page.contentHash,
      // The link index and the history describe the wiki as it is now, not the snapshot.
      backlinks: [],
      outgoing_links: [],
      freshness,
      verification_status: deriveVerificationStatus(freshness, false),
      verified_at: freshness.verified_at,
      verified_by: freshness.verified_by,
      superseded_by: page.frontmatter.superseded_by ?? null,
      snapshot_id: snapshot.id,
    };
  }

  async listPages(
    principal: AuthPrincipal,
    input: ListPagesInput = {},
  ): Promise<{ root_path: string; pages: PageTreeNode[]; total_pages: number; snapshot_id?: string }> {
    this.policy.assertScope(principal, 'knowledge:read');
    if (input.workspace) {
      this.policy.assertWorkspaceAccess(principal, input.workspace, 'each page');
    }

    const rootPrefix = input.root_path
      ? trimChar(input.root_path.replace(/\\/g, '/'), '/')
      : (input.zone ?? 'wiki');
    if (!/^(wiki|docs)(\/|$)/.test(rootPrefix)) {
      throw new ValidationError(`root_path "${input.root_path}" must be under wiki/ or docs/`);
    }

    const snapshot = await this.requestedSnapshot(principal, input.snapshot_id);
    const available = snapshot
      ? [...(await this.snapshotPages.get(snapshot.commit_sha)).values()]
          .filter((page) => this.canReadSnapshotPage(principal, page))
          .map((page) => ({
            path: page.pagePath,
            page_id: page.frontmatter.id,
            title: page.frontmatter.title,
            workspace: page.frontmatter.workspace || inferWorkspaceFromPath(page.pagePath, 'default'),
            page_type: page.frontmatter.page_type,
            status: page.frontmatter.status,
            updated_at: page.frontmatter.updated_at,
            revision: page.revision,
            frontmatter_json: JSON.stringify(page.frontmatter),
          }))
      : this.visiblePagesWithFrontmatter(principal);
    const indexed = available.filter((p) => {
      if (input.visibility || input.api_version) {
        const fm = JSON.parse(p.frontmatter_json) as Partial<PageFrontmatter>;
        if (input.visibility && (fm.visibility ?? 'private') !== input.visibility) return false;
        if (input.api_version && fm.dev_docs?.version !== input.api_version) return false;
      }
      if (input.zone && !p.path.startsWith(`${input.zone}/`)) return false;
      if (input.workspace && p.workspace !== input.workspace) return false;
      return p.path === rootPrefix || p.path.startsWith(`${rootPrefix}/`);
    });

    const maxDepth = Math.min(Math.max(input.max_depth ?? 5, 1), 10);
    const rootChildren: PageTreeNode[] = [];
    const dirMap = new Map<string, PageTreeNode>();

    for (const item of indexed) {
      const rel = item.path.slice(rootPrefix.length).replace(/^\/+/, '');
      if (!rel) continue;
      const parts = rel.split('/');
      if (parts.length > maxDepth) {
        continue;
      }

      let currentChildren = rootChildren;
      let accPath = rootPrefix;
      for (let i = 0; i < parts.length; i++) {
        const part = parts[i]!;
        accPath = `${accPath}/${part}`;
        const isLeaf = i === parts.length - 1;
        if (isLeaf) {
          currentChildren.push({
            name: part,
            path: item.path,
            type: 'file',
            page_id: item.page_id,
            title: item.title,
            workspace: item.workspace,
            page_type: item.page_type,
            status: item.status,
            updated_at: item.updated_at,
            revision: item.revision,
          });
        } else {
          let dirNode = dirMap.get(accPath);
          if (!dirNode) {
            dirNode = {
              name: part,
              path: accPath,
              type: 'dir',
              children: [],
            };
            dirMap.set(accPath, dirNode);
            currentChildren.push(dirNode);
          }
          currentChildren = dirNode.children!;
        }
      }
    }

    return {
      root_path: rootPrefix,
      pages: rootChildren,
      total_pages: indexed.length,
      ...(snapshot ? { snapshot_id: snapshot.id } : {}),
    };
  }

  /**
   * What a writer needs to know before writing: page types, typed properties,
   * relations, workspaces and tags. Agents read this instead of guessing.
   */
  async getSchema(principal: AuthPrincipal) {
    this.policy.assertScope(principal, 'knowledge:read');
    const [policy, taxonomy, ownOntology] = await Promise.all([
      this.policy.loadWorkspacePolicy(),
      this.policy.loadTaxonomy(),
      this.policy.loadOntology(),
    ]);
    const canSee = (slug: string) =>
      principal.workspaces.includes('*') || principal.workspaces.includes(slug);
    // A workspace is the folder under wiki/. List the declared ones and any folder
    // already holding pages, so agents see where pages really live.
    const counts = new Map<string, number>();
    for (const page of this.visiblePages(principal)) counts.set(page.workspace, (counts.get(page.workspace) ?? 0) + 1);
    const declared = taxonomy.workspaces.filter((w) => canSee(w.slug));
    const declaredSlugs = new Set(declared.map((w) => w.slug));
    const workspaces: Array<{
      slug: string;
      name: string;
      description?: string;
      declared: boolean;
      page_count: number;
    }> = [
      ...declared.map((w) => ({ ...w, declared: true, page_count: counts.get(w.slug) ?? 0 })),
      ...[...counts.entries()]
        .filter(([slug]) => !declaredSlugs.has(slug) && canSee(slug))
        .map(([slug, page_count]) => ({
          slug,
          name: slug,
          description: 'In use but not declared in _schema/taxonomy.yaml.',
          declared: false,
          page_count,
        })),
    ];
    const extensions = this.activeExtensions().filter((ext) => ext.workspaces.some((w) => w === '*' || canSee(w)));
    const ontology = mergeOntologyContributions(ownOntology, extensions);
    return {
      allowed_page_types: policy.allowed_page_types,
      workspaces,
      tags: taxonomy.tags,
      naming_conventions: taxonomy.naming_conventions,
      ontology,
      ontology_summary: ontology ? describeOntology(ontology) : null,
      templates: STRUCTURED_PAGE_TEMPLATES,
      extension_templates: extensionTemplates(extensions),
      how_to_use:
        'Pass typed data on create_page / update_page as properties: { name: value } and relations: [{ rel, to }], ' +
        'where to is a wiki path or page id. A write that breaks the ontology fails with ONTOLOGY_VIOLATION and lists the allowed values. ' +
        'The workspace is the folder under wiki/ (wiki/<workspace>/<topic>.md); prefer an existing workspace from this list.',
    };
  }

  /** Gives the service the extensions that are switched on, whose templates and ontology it adds. */
  useExtensions(active: (workspace?: string) => readonly ActiveExtension[]): void {
    this.activeExtensions = active;
  }

  /** The ontology that applies to a page: the wiki's own, and what extensions add in its space. */
  private async loadOntology(pagePath: string | undefined) {
    const own = await this.policy.loadOntology();
    let workspace: string | undefined;
    try {
      if (pagePath) workspace = inferWorkspaceFromPath(pagePath, (await this.policy.loadWorkspacePolicy()).default_workspace);
    } catch {
      // A path still being typed in the editor belongs to no space yet.
    }
    return mergeOntologyContributions(own, this.activeExtensions(workspace));
  }

  /** Pages by type, status, tags and typed properties, or by following relations from one page. */
  async queryOntology(principal: AuthPrincipal, input: OntologyQueryInput): Promise<OntologyQueryResult> {
    this.policy.assertScope(principal, 'knowledge:read');
    if (input.workspace) this.policy.assertWorkspaceAccess(principal, input.workspace, 'each page');
    const policy = await this.policy.loadWorkspacePolicy();
    return runOntologyQuery({
      pages: this.visiblePagesWithFrontmatter(principal),
      input,
      reviewIntervalDays: policy.default_review_interval_days,
    });
  }

  /** Pages with nearly the same title and links that lead nowhere, among the pages the caller can read. */
  findDocProblems(principal: AuthPrincipal, input: { workspace?: string } = {}): DocProblems {
    this.policy.assertScope(principal, 'knowledge:read');
    if (input.workspace) this.policy.assertWorkspaceAccess(principal, input.workspace, 'each page');
    return findDocProblems({
      pages: this.visiblePagesWithFrontmatter(principal),
      linksFrom: (path) => this.index.getOutgoingLinks(path),
      workspace: input.workspace,
    });
  }

  /** Finds a relation target the caller may read; pages in other workspaces count as missing. */
  private relationResolver(principal: AuthPrincipal) {
    return (ref: string) => {
      const found = this.index.findPage(ref);
      if (!found) return null;
      if (!this.policy.canReadPage(principal, found)) return null;
      return { path: found.path, page_type: found.page_type as PageType };
    };
  }

  /**
   * Checks a draft against the ontology without writing anything, so editors
   * can show problems while the person types. Same rules as create/update.
   */
  async validatePage(
    principal: AuthPrincipal,
    input: {
      page_path?: string;
      page_type: PageType;
      properties?: Record<string, PropertyValue>;
      relations?: TypedRelation[];
      content_markdown?: string;
    },
  ): Promise<{
    has_ontology: boolean;
    enforcement: 'reject' | 'warn' | null;
    issues: OntologyIssue[];
    diagram_issues: DiagramIssue[];
  }> {
    this.policy.assertScope(principal, 'knowledge:read');
    const diagramIssues = validateMermaidDiagrams(input.content_markdown ?? '');
    const ontology = await this.loadOntology(input.page_path);
    if (!ontology) {
      return { has_ontology: false, enforcement: null, issues: [], diagram_issues: diagramIssues };
    }
    let pagePath = '';
    if (input.page_path) {
      try {
        pagePath = normalizeWikiPath(input.page_path);
      } catch {
        pagePath = '';
      }
    }
    const issues = validateAgainstOntology({
      ontology,
      frontmatter: {
        page_type: input.page_type,
        properties: input.properties ?? {},
        relations: this.normalizeRelations(input.relations ?? []),
      },
      body: input.content_markdown ?? '',
      pagePath,
      pageId: pagePath ? derivePageIdFromPath(pagePath) : '',
      resolveTarget: this.relationResolver(principal),
    });
    return {
      has_ontology: true,
      enforcement: ontology.enforcement,
      issues,
      diagram_issues: diagramIssues,
    };
  }

  /**
   * Pages the caller can read and the links between them: typed relations,
   * related, supersedes and wikilinks. Links to pages the caller cannot read are
   * left out entirely; links to pages that don't exist are listed as unresolved.
   */
  async getGraph(principal: AuthPrincipal): Promise<{
    nodes: Array<{
      path: string;
      page_id: string;
      title: string;
      workspace: string;
      page_type: string;
      status: string;
      updated_at: string;
    }>;
    edges: Array<{ source: string; target: string; kind: 'relation' | 'related' | 'supersedes' | 'wikilink'; rel?: string }>;
    unresolved: Array<{ source: string; target: string; kind: string }>;
  }> {
    this.policy.assertScope(principal, 'knowledge:read');
    const visible = this.visiblePages(principal);
    const byPath = new Map(visible.map((n) => [n.path, n]));
    const byId = new Map(visible.map((n) => [n.page_id, n.path]));
    const resolve = (target: string): string | null | 'hidden' => {
      const viaId = byId.get(target);
      if (viaId) return viaId;
      let normalized: string;
      try {
        normalized = normalizeWikiPath(target);
      } catch {
        return null;
      }
      if (byPath.has(normalized)) return normalized;
      // Exists but the caller can't open it: say nothing about it.
      if (this.index.findPage(target)) return 'hidden';
      const { page, heading } = splitWikiTarget(target);
      return heading && page ? resolve(page.trimEnd()) : null;
    };
    const edges: Array<{ source: string; target: string; kind: 'relation' | 'related' | 'supersedes' | 'wikilink'; rel?: string }> = [];
    const unresolved: Array<{ source: string; target: string; kind: string }> = [];
    const seen = new Set<string>();
    for (const link of this.index.listPageLinks()) {
      if (!byPath.has(link.source_path)) continue;
      const kind = link.link_type.startsWith('rel:')
        ? ('relation' as const)
        : link.link_type === 'related' || link.link_type === 'supersedes' || link.link_type === 'wikilink'
          ? link.link_type
          : null;
      if (!kind) continue;
      const target = resolve(link.target_path);
      if (target === 'hidden') continue;
      if (!target) {
        unresolved.push({ source: link.source_path, target: link.target_path, kind: link.link_type });
        continue;
      }
      if (target === link.source_path) continue;
      const rel = kind === 'relation' ? link.link_type.slice(4) : undefined;
      const key = `${link.source_path}\u0000${target}\u0000${kind}\u0000${rel ?? ''}`;
      if (seen.has(key)) continue;
      seen.add(key);
      edges.push({ source: link.source_path, target, kind, ...(rel ? { rel } : {}) });
    }
    return { nodes: visible, edges, unresolved };
  }

  /** Relation targets are stored as wiki paths unless given as page ids. */
  private normalizeRelations(relations: TypedRelation[]): TypedRelation[] {
    const seen = new Set<string>();
    const out: TypedRelation[] = [];
    for (const edge of relations) {
      let to = edge.to.trim();
      if (!to.startsWith('dst_')) {
        try {
          to = normalizeWikiPath(to);
        } catch {
          // Left as given; the ontology check reports it as a missing target.
        }
      }
      const key = `${edge.rel}\u0000${to}`;
      if (!seen.has(key)) {
        seen.add(key);
        out.push({ rel: edge.rel, to });
      }
    }
    return out;
  }

  /** Refuses typed data that `create_page` or `update_page` would refuse, before anybody reviews it. */
  async assertFitsOntology(
    principal: AuthPrincipal,
    page: { page_path: string; page_type: PageType; properties: Record<string, PropertyValue>; relations: TypedRelation[]; body: string },
  ): Promise<void> {
    const { page_path, body, ...typed } = page;
    const frontmatter = { ...typed, id: derivePageIdFromPath(page_path), relations: this.normalizeRelations(page.relations) };
    await this.checkOntology(principal, frontmatter, body, page_path);
  }

  /**
   * Checks a page against the ontology. Throws when enforcement is "reject";
   * returns the issues as warnings when it is "warn". No ontology file, no check.
   */
  private async checkOntology(
    principal: AuthPrincipal,
    frontmatter: Pick<PageFrontmatter, 'id' | 'page_type' | 'properties' | 'relations'>,
    body: string,
    pagePath: string,
  ): Promise<OntologyIssue[]> {
    const ontology = await this.loadOntology(pagePath);
    if (!ontology) {
      if (frontmatter.relations.length > 0 || Object.keys(frontmatter.properties).length > 0) {
        return [
          {
            field: 'relations',
            code: 'NO_ONTOLOGY',
            message: 'This wiki has no _schema/ontology.yaml, so properties and relations are stored without checks',
          },
        ];
      }
      return [];
    }
    const issues = validateAgainstOntology({
      ontology,
      frontmatter,
      body,
      pagePath,
      pageId: frontmatter.id,
      resolveTarget: this.relationResolver(principal),
    });
    if (issues.length > 0 && ontology.enforcement === 'reject') {
      throw new OntologyViolationError(
        `Page does not fit the wiki's ontology (_schema/ontology.yaml): ${issues.map((i) => i.message).join('; ')}`,
        { page_path: pagePath, issues },
      );
    }
    return issues;
  }

  /** Looks up the properties that hold a page, for a page type at a path. Reads each space's ontology once. */
  private pageRefProperties(): (pageType: PageType, pagePath: string) => Promise<string[]> {
    const loaded = new Map<string, Promise<Ontology | null>>();
    return async (pageType, pagePath) => {
      const space = pagePath.split('/').slice(0, -1).slice(0, 2).join('/');
      const ontology = loaded.get(space) ?? this.loadOntology(pagePath);
      loaded.set(space, ontology);
      const properties = (await ontology)?.types[pageType]?.properties ?? {};
      return Object.entries(properties).flatMap(([name, def]) => (def.type === 'page_ref' ? name : []));
    };
  }

  private async pageIdTaken(pageId: string): Promise<boolean> {
    if (this.index.findPageById(pageId)) return true;
    return (await this.store.listTrashedPageIds()).has(pageId);
  }

  /**
   * An id for a page about to be created at a path. Usually the path spelled as
   * an id, but a page keeps its id for good (share links and references use it),
   * so when a moved or trashed page already has that one, the new page gets a
   * suffix instead. Call it while holding the write lock.
   */
  async newPageId(pagePath: string): Promise<string> {
    const derived = derivePageIdFromPath(pagePath);
    if (PageIdSchema.safeParse(derived).success && !(await this.pageIdTaken(derived))) return derived;
    const stem = PageIdSchema.safeParse(`${derived.slice(0, 77)}_000000`).success ? derived.slice(0, 77) : 'dst_page';
    for (;;) {
      const id = `${stem}_${randomBytes(3).toString('hex')}`;
      if (!(await this.pageIdTaken(id))) return id;
    }
  }

  async createPage(
    principal: AuthPrincipal,
    input: CreatePageInput,
  ): Promise<{
    page_id: string;
    page_path: string;
    revision: string;
    content_hash: string;
    changed_files: string[];
    change_summary: string;
    ontology_warnings?: OntologyIssue[];
    warnings?: string[];
  }> {
    this.policy.assertScope(principal, 'knowledge:write');
    assertDocsSpecsAllowed(principal, input.page_path);
    assertValidDiagrams(input.content_markdown);
    const normalizedPath = assertNewPagePath(input.page_path);
    const policy = await this.policy.loadWorkspacePolicy();
    const workspace = workspaceForNewPage(normalizedPath, input.workspace, policy.default_workspace);

    const page = {
      path: normalizedPath,
      workspace,
      frontmatter: { status: input.status ?? 'active', tags: input.tags ?? [], properties: input.properties ?? {} },
    };
    this.policy.assertPageRead(principal, page);
    this.policy.assertMutationAuthorization(
      principal,
      policy,
      'create',
      workspace,
      input.authorization_basis,
      { page },
    );

    const pageType = input.page_type ?? 'note';
    if (!policy.allowed_page_types.includes(pageType)) {
      throw new ValidationError(`Page type "${pageType}" is not enabled in workspace policy`);
    }

    const taskRef =
      input.authorization_basis.mode === 'scoped_task_policy'
        ? input.authorization_basis.task_ref
        : undefined;
    const intentSummary =
      input.authorization_basis.mode === 'user_directed'
        ? input.authorization_basis.user_intent_summary
        : `policy:${input.authorization_basis.policy_id} task:${input.authorization_basis.task_ref}`;

    return this.store.withWriteLock(async () => {
      if (await this.store.pageExists(normalizedPath)) {
        const current = await this.store.readPageFile(normalizedPath);
        throw new ConflictError(
          `Page "${normalizedPath}" already exists. Use update_page with expected_revision.`,
          {
            page_path: current.pagePath,
            page_id: current.frontmatter.id,
            current_revision: current.revision,
            current_content_hash: current.contentHash,
            current_updated_at: current.frontmatter.updated_at,
            current_last_modified_by: current.frontmatter.last_modified_by,
          },
        );
      }

      if (input.page_id && (await this.pageIdTaken(input.page_id))) {
        const holder = this.index.findPageById(input.page_id);
        throw new ValidationError(
          holder && this.policy.canReadPage(principal, holder)
            ? `Page ID "${input.page_id}" already exists at ${holder.path}`
            : holder
              ? `Page ID "${input.page_id}" is taken`
            : `Page ID "${input.page_id}" belongs to a page in the trash`,
        );
      }
      const pageId = input.page_id ?? (await this.newPageId(normalizedPath));

      const now = new Date().toISOString();
      const frontmatter: PageFrontmatter = {
        id: pageId,
        title: input.title,
        workspace,
        page_type: pageType,
        status: input.status ?? 'active',
        tags: input.tags ?? [],
        created_at: now,
        updated_at: now,
        sources: input.sources ?? [],
        related: (input.related ?? []).map((p) => normalizeWikiPath(p)),
        code_paths: normalizeCodePaths(input.code_paths),
        supersedes: [],
        superseded_by: null,
        superseded_decisions: [],
        properties: input.properties ?? {},
        relations: this.normalizeRelations(input.relations ?? []),
        ...(input.review_interval_days !== undefined
          ? { review_interval_days: input.review_interval_days }
          : {}),
        ...(input.visibility === 'public' ? { visibility: input.visibility } : {}),
        ...(input.dev_docs ? { dev_docs: input.dev_docs } : {}),
        last_modified_by: {
          actor: input.actor,
          client: input.client,
          ...(taskRef ? { task_ref: taskRef } : {}),
        },
      };

      assertMayPublish(principal, frontmatter);

      const ontologyWarnings = await this.checkOntology(principal, frontmatter, input.content_markdown, normalizedPath);
      const raw = serializeCanonicalMarkdown(frontmatter, input.content_markdown);
      const summary = input.change_summary || `Create ${normalizedPath} (${input.title})`;

      const stagedAssets = await this.collectStagedAssetWrites(principal, input.content_markdown);
      const committed = await this.store.commitFilesAtomic(
        [{ relPath: normalizedPath, content: raw }, ...stagedAssets],
        {
          operation: 'create',
          summary,
          actor: input.actor,
          subject: principal.subject,
          client: input.client,
          pageIds: [pageId],
          intent: intentSummary,
          sources: frontmatter.sources,
        },
      );
      await this.clearStaged(stagedAssets);

      const saved = await this.store.readPageContent(normalizedPath);
      await this.index.indexWikiPage({
        pagePath: saved.pagePath,
        frontmatter: saved.frontmatter,
        body: saved.body,
        contentHash: saved.contentHash,
        revision: committed.commitSha,
      });

      this.audit.record({
        actor: input.actor,
        client: input.client,
        subject: principal.subject,
        operation: 'create',
        workspace,
        pageIds: [pageId],
        pagePaths: [normalizedPath],
        sources: frontmatter.sources,
        commitSha: committed.commitSha,
        outcome: 'committed',
        summary,
      });

      const warnings = checkUncapturedSourcesWarning(input.content_markdown, frontmatter.sources);

      return {
        page_id: pageId,
        page_path: normalizedPath,
        revision: committed.commitSha,
        content_hash: saved.contentHash,
        changed_files: committed.changedFiles,
        change_summary: summary,
        ...(ontologyWarnings.length > 0 ? { ontology_warnings: ontologyWarnings } : {}),
        ...(warnings.length > 0 ? { warnings } : {}),
      };
    });
  }

  async updatePage(
    principal: AuthPrincipal,
    input: UpdatePageInput,
  ): Promise<{
    page_id: string;
    page_path: string;
    revision: string;
    content_hash: string;
    changed_files: string[];
    change_summary: string;
    ontology_warnings?: OntologyIssue[];
    warnings?: string[];
  }> {
    this.policy.assertScope(principal, 'knowledge:write');
    assertDocsSpecsAllowed(principal, input.page_path);
    const normalizedPath = normalizeWikiPath(input.page_path);

    if (!input.expected_revision && !input.expected_content_hash) {
      throw new ValidationError(
        'Optimistic concurrency check requires expected_revision or expected_content_hash.',
      );
    }

    const policy = await this.policy.loadWorkspacePolicy();

    return this.store.withWriteLock(async () => {
      const current = await this.store.readPageFile(normalizedPath);
      const workspace =
        current.frontmatter.workspace ||
        inferWorkspaceFromPath(normalizedPath, policy.default_workspace);

      const page = { path: normalizedPath, workspace, frontmatter: current.frontmatter };
      this.policy.assertPageRead(principal, page);
      this.policy.assertMutationAuthorization(
        principal,
        policy,
        'update',
        workspace,
        input.authorization_basis,
        { page },
      );

      if (
        (input.expected_revision && input.expected_revision !== current.revision) ||
        (input.expected_content_hash && input.expected_content_hash !== current.contentHash)
      ) {
        this.audit.record({
          actor: input.actor,
          client: input.client,
          subject: principal.subject,
          operation: 'update',
          workspace,
          pageIds: [current.frontmatter.id],
          pagePaths: [normalizedPath],
          sources: input.sources ?? [],
          outcome: 'conflict',
          errorCode: 'REVISION_CONFLICT',
          summary: `Stale write rejected on ${normalizedPath}`,
        });

        throw new ConflictError(
          `Revision conflict on "${normalizedPath}": re-read the page and reconcile your update against revision ${current.revision}.`,
          {
            page_path: normalizedPath,
            page_id: current.frontmatter.id,
            expected_revision: input.expected_revision,
            current_revision: current.revision,
            expected_content_hash: input.expected_content_hash,
            current_content_hash: current.contentHash,
            current_updated_at: current.frontmatter.updated_at,
            current_last_modified_by: current.frontmatter.last_modified_by,
          },
        );
      }
      assertValidDiagrams(input.content_markdown, current.body);

      if (policy.enforce_human_locks && principal.actorType !== 'human') {
        const lockCheck = validateHumanLocksPreserved(current.body, input.content_markdown);
        if (!lockCheck.valid) {
          throw new HumanLockViolationError(
            `Update modifies or removes ${lockCheck.violatedBlocks.length} locked section(s) (<!-- distral:lock --> or <!-- human:lock -->). Preserve locked blocks verbatim.`,
            {
              page_path: normalizedPath,
              violated_block_indices: lockCheck.violatedBlocks,
            },
          );
        }
      }

      const nextPageType = input.page_type ?? current.frontmatter.page_type;
      if (!policy.allowed_page_types.includes(nextPageType)) {
        throw new ValidationError(`Page type "${nextPageType}" is not enabled in workspace policy`);
      }

      const taskRef =
        input.authorization_basis.mode === 'scoped_task_policy'
          ? input.authorization_basis.task_ref
          : undefined;
      const intentSummary =
        input.authorization_basis.mode === 'user_directed'
          ? input.authorization_basis.user_intent_summary
          : `policy:${input.authorization_basis.policy_id} task:${input.authorization_basis.task_ref}`;

      let mergedSources = current.frontmatter.sources;
      if (input.sources) {
        if (input.append_sources === false) {
          mergedSources = input.sources;
        } else {
          const seen = new Set(mergedSources.map((s) => `${s.type}:${s.ref}`));
          mergedSources = [...mergedSources];
          for (const s of input.sources) {
            const key = `${s.type}:${s.ref}`;
            if (!seen.has(key)) {
              seen.add(key);
              mergedSources.push(s);
            }
          }
        }
      }

      const mergedSupersededDecisions = [
        ...current.frontmatter.superseded_decisions,
        ...(input.superseded_decisions ?? []),
      ];

      const now = new Date().toISOString();
      // A verification vouches for the text a person read. Once the text or title
      // changes, the stamp no longer applies, so drop it and let the page be re-verified.
      const nextTitle = input.title ?? current.frontmatter.title;
      const contentChanged =
        input.content_markdown.trimEnd() !== current.body.trimEnd() ||
        nextTitle !== current.frontmatter.title;
      const { verified_at: _verifiedAt, verified_by: _verifiedBy, ...unverifiedFrontmatter } =
        current.frontmatter;
      const nextFrontmatter: PageFrontmatter = {
        ...(contentChanged ? unverifiedFrontmatter : current.frontmatter),
        title: nextTitle,
        page_type: nextPageType,
        status: input.status ?? current.frontmatter.status,
        tags: input.tags ?? current.frontmatter.tags,
        updated_at: now,
        sources: mergedSources,
        related: input.related
          ? input.related.map((p) => normalizeWikiPath(p))
          : current.frontmatter.related,
        code_paths:
          input.code_paths !== undefined
            ? normalizeCodePaths(input.code_paths)
            : current.frontmatter.code_paths,
        superseded_decisions: mergedSupersededDecisions,
        properties: input.properties ?? current.frontmatter.properties,
        relations: input.relations ? this.normalizeRelations(input.relations) : current.frontmatter.relations,
        review_interval_days:
          input.review_interval_days === null
            ? undefined
            : (input.review_interval_days ?? current.frontmatter.review_interval_days),
        visibility: input.visibility ?? current.frontmatter.visibility,
        dev_docs: input.dev_docs === null ? undefined : (input.dev_docs ?? current.frontmatter.dev_docs),
        last_modified_by: {
          actor: input.actor,
          client: input.client,
          ...(taskRef ? { task_ref: taskRef } : {}),
        },
      };

      // Changing a page's status, tags or properties can put it under another rule, which has to allow this too.
      this.policy.assertWorkspaceWrite(principal, workspace, { page: { ...page, frontmatter: nextFrontmatter } });

      assertMayPublish(principal, nextFrontmatter);
      const ontologyWarnings = await this.checkOntology(principal, nextFrontmatter, input.content_markdown, normalizedPath);
      const raw = serializeCanonicalMarkdown(nextFrontmatter, input.content_markdown);
      const summary = input.change_summary || `Update ${normalizedPath}`;

      const stagedAssets = await this.collectStagedAssetWrites(principal, input.content_markdown);
      const committed = await this.store.commitFilesAtomic(
        [{ relPath: normalizedPath, content: raw }, ...stagedAssets],
        {
          operation: 'update',
          summary,
          actor: input.actor,
          subject: principal.subject,
          client: input.client,
          pageIds: [current.frontmatter.id],
          intent: intentSummary,
          sources: mergedSources,
        },
      );
      await this.clearStaged(stagedAssets);

      const saved = await this.store.readPageContent(normalizedPath);
      await this.index.indexWikiPage({
        pagePath: saved.pagePath,
        frontmatter: saved.frontmatter,
        body: saved.body,
        contentHash: saved.contentHash,
        revision: committed.commitSha,
      });

      this.audit.record({
        actor: input.actor,
        client: input.client,
        subject: principal.subject,
        operation: 'update',
        workspace,
        pageIds: [saved.frontmatter.id],
        pagePaths: [normalizedPath],
        sources: input.sources ?? [],
        commitSha: committed.commitSha,
        outcome: 'committed',
        summary,
      });

      const warnings = checkUncapturedSourcesWarning(input.content_markdown, mergedSources);

      return {
        page_id: saved.frontmatter.id,
        page_path: normalizedPath,
        revision: committed.commitSha,
        content_hash: saved.contentHash,
        changed_files: committed.changedFiles,
        change_summary: summary,
        ...(ontologyWarnings.length > 0 ? { ontology_warnings: ontologyWarnings } : {}),
        ...(warnings.length > 0 ? { warnings } : {}),
      };
    });
  }

  async linkPages(
    principal: AuthPrincipal,
    input: LinkPagesInput,
  ): Promise<{
    revision: string;
    changed_page_ids: string[];
    changed_files: string[];
    change_summary: string;
  }> {
    this.policy.assertScope(principal, 'knowledge:write');
    const sourcePath = normalizeWikiPath(input.source_path);
    const targetPath = normalizeWikiPath(input.target_path);

    if (sourcePath === targetPath) {
      throw new ValidationError('source_path and target_path must be distinct pages');
    }
    if (!input.expected_revision && !input.expected_content_hash) {
      throw new ValidationError(
        'Expected base revision or content hash on source_path is required.',
      );
    }
    if (
      input.action === 'supersede' &&
      !input.target_expected_revision &&
      !input.target_expected_content_hash
    ) {
      throw new ValidationError(
        'Superseding a page requires target_expected_revision or target_expected_content_hash on target_path.',
      );
    }

    const policy = await this.policy.loadWorkspacePolicy();

    return this.store.withWriteLock(async () => {
      const sourcePage = await this.store.readPageFile(sourcePath);
      const targetPage = await this.store.readPageFile(targetPath);

      const sourceWs =
        sourcePage.frontmatter.workspace ||
        inferWorkspaceFromPath(sourcePath, policy.default_workspace);
      const targetWs =
        targetPage.frontmatter.workspace ||
        inferWorkspaceFromPath(targetPath, policy.default_workspace);

      const source = { path: sourcePath, workspace: sourceWs, frontmatter: sourcePage.frontmatter };
      const target = { path: targetPath, workspace: targetWs, frontmatter: targetPage.frontmatter };
      this.policy.assertPageRead(principal, source);
      this.policy.assertPageRead(principal, target);

      const policyOp = input.action === 'supersede' ? 'supersede' : 'link';
      this.policy.assertMutationAuthorization(
        principal,
        policy,
        policyOp,
        sourceWs,
        input.authorization_basis,
        { page: source },
      );
      if (input.action === 'supersede') {
        // Superseding also rewrites the target page, so reading it is not enough.
        this.policy.assertMutationAuthorization(
          principal,
          policy,
          policyOp,
          targetWs,
          input.authorization_basis,
          { page: target },
        );
      }

      if (
        (input.expected_revision && input.expected_revision !== sourcePage.revision) ||
        (input.expected_content_hash && input.expected_content_hash !== sourcePage.contentHash)
      ) {
        throw new ConflictError(
          `Revision conflict on source page "${sourcePath}". Current revision is ${sourcePage.revision}.`,
          {
            page_path: sourcePath,
            page_id: sourcePage.frontmatter.id,
            expected_revision: input.expected_revision,
            current_revision: sourcePage.revision,
            expected_content_hash: input.expected_content_hash,
            current_content_hash: sourcePage.contentHash,
            current_updated_at: sourcePage.frontmatter.updated_at,
            current_last_modified_by: sourcePage.frontmatter.last_modified_by,
          },
        );
      }

      if (
        input.action === 'supersede' &&
        ((input.target_expected_revision && input.target_expected_revision !== targetPage.revision) ||
          (input.target_expected_content_hash &&
            input.target_expected_content_hash !== targetPage.contentHash))
      ) {
        throw new ConflictError(
          `Revision conflict on target page "${targetPath}". Current revision is ${targetPage.revision}.`,
          {
            page_path: targetPath,
            page_id: targetPage.frontmatter.id,
            expected_revision: input.target_expected_revision,
            current_revision: targetPage.revision,
            expected_content_hash: input.target_expected_content_hash,
            current_content_hash: targetPage.contentHash,
            current_updated_at: targetPage.frontmatter.updated_at,
            current_last_modified_by: targetPage.frontmatter.last_modified_by,
          },
        );
      }

      const now = new Date().toISOString();
      const taskRef =
        input.authorization_basis.mode === 'scoped_task_policy'
          ? input.authorization_basis.task_ref
          : undefined;
      const intentSummary =
        input.authorization_basis.mode === 'user_directed'
          ? input.authorization_basis.user_intent_summary
          : `policy:${input.authorization_basis.policy_id} task:${input.authorization_basis.task_ref}`;
      const actorAttribution = {
        actor: input.actor,
        client: input.client,
        ...(taskRef ? { task_ref: taskRef } : {}),
      };

      const writes: Array<{ relPath: string; content: string }> = [];
      const changedPageIds: string[] = [];
      let summary = '';

      if (input.action === 'link') {
        const nextRelated = [...new Set([...sourcePage.frontmatter.related, targetPath])];
        const nextSourceFm: PageFrontmatter = {
          ...sourcePage.frontmatter,
          related: nextRelated,
          updated_at: now,
          last_modified_by: actorAttribution,
        };
        writes.push({
          relPath: sourcePath,
          content: serializeCanonicalMarkdown(nextSourceFm, sourcePage.body),
        });
        changedPageIds.push(sourcePage.frontmatter.id);
        summary = `Link ${sourcePath} -> ${targetPath}`;
      } else if (input.action === 'unlink') {
        const nextRelated = sourcePage.frontmatter.related.filter((r) => r !== targetPath);
        const nextSourceFm: PageFrontmatter = {
          ...sourcePage.frontmatter,
          related: nextRelated,
          updated_at: now,
          last_modified_by: actorAttribution,
        };
        writes.push({
          relPath: sourcePath,
          content: serializeCanonicalMarkdown(nextSourceFm, sourcePage.body),
        });
        changedPageIds.push(sourcePage.frontmatter.id);
        summary = `Unlink ${sourcePath} -x- ${targetPath}`;
      } else {
        // supersede: sourcePath supersedes targetPath
        const dateDay = now.slice(0, 10);
        const nextSupersedes = [...new Set([...sourcePage.frontmatter.supersedes, targetPath])];
        const nextDecisions = [...sourcePage.frontmatter.superseded_decisions];
        if (input.decision_summary) {
          nextDecisions.push({
            date: dateDay,
            replaced: `${targetPage.frontmatter.title} (${targetPath})`,
            with: input.decision_summary,
            ...(input.rationale ? { rationale: input.rationale } : {}),
            ...(input.sources?.[0] ? { source: input.sources[0].ref } : {}),
          });
        }
        const nextSourceFm: PageFrontmatter = {
          ...sourcePage.frontmatter,
          supersedes: nextSupersedes,
          superseded_decisions: nextDecisions,
          updated_at: now,
          last_modified_by: actorAttribution,
        };
        const nextTargetFm: PageFrontmatter = {
          ...targetPage.frontmatter,
          status: 'superseded',
          superseded_by: sourcePath,
          updated_at: now,
          last_modified_by: actorAttribution,
        };
        writes.push(
          {
            relPath: sourcePath,
            content: serializeCanonicalMarkdown(nextSourceFm, sourcePage.body),
          },
          {
            relPath: targetPath,
            content: serializeCanonicalMarkdown(nextTargetFm, targetPage.body),
          },
        );
        changedPageIds.push(sourcePage.frontmatter.id, targetPage.frontmatter.id);
        summary = `${sourcePath} supersedes ${targetPath}`;
      }

      const committed = await this.store.commitFilesAtomic(writes, {
        operation: policyOp,
        summary,
        actor: input.actor,
        subject: principal.subject,
        client: input.client,
        pageIds: changedPageIds,
        intent: intentSummary,
        sources: input.sources,
      });

      for (const write of writes) {
        const saved = await this.store.readPageContent(write.relPath);
        await this.index.indexWikiPage({
          pagePath: saved.pagePath,
          frontmatter: saved.frontmatter,
          body: saved.body,
          contentHash: saved.contentHash,
          revision: committed.commitSha,
        });
      }

      this.audit.record({
        actor: input.actor,
        client: input.client,
        subject: principal.subject,
        operation: policyOp,
        workspace: sourceWs,
        pageIds: changedPageIds,
        pagePaths: writes.map((w) => w.relPath),
        sources: input.sources ?? [],
        commitSha: committed.commitSha,
        outcome: 'committed',
        summary,
      });

      return {
        revision: committed.commitSha,
        changed_page_ids: changedPageIds,
        changed_files: committed.changedFiles,
        change_summary: summary,
      };
    });
  }

  /** Called after a page moves, so stores keyed by page path (comments, proposals) can follow it. */
  onPageMoved(listener: PageMovedListener): void {
    this.pageMovedListeners.push(listener);
  }

  private intentOf(basis: AuthorizationBasis): string {
    return basis.mode === 'user_directed'
      ? basis.user_intent_summary
      : `policy:${basis.policy_id} task:${basis.task_ref}`;
  }

  private assertExpected(
    current: { pagePath: string; revision: string; contentHash: string; frontmatter: PageFrontmatter },
    expected: { expected_revision?: string; expected_content_hash?: string },
  ): void {
    if (!expected.expected_revision && !expected.expected_content_hash) {
      throw new ValidationError(
        'Optimistic concurrency check requires expected_revision or expected_content_hash.',
      );
    }
    if (
      (expected.expected_revision && expected.expected_revision !== current.revision) ||
      (expected.expected_content_hash && expected.expected_content_hash !== current.contentHash)
    ) {
      throw new ConflictError(
        `Revision conflict on "${current.pagePath}": re-read the page and retry against revision ${current.revision}.`,
        {
          page_path: current.pagePath,
          page_id: current.frontmatter.id,
          expected_revision: expected.expected_revision,
          current_revision: current.revision,
          expected_content_hash: expected.expected_content_hash,
          current_content_hash: current.contentHash,
          current_updated_at: current.frontmatter.updated_at,
          current_last_modified_by: current.frontmatter.last_modified_by,
        },
      );
    }
  }

  /**
   * Moves and/or renames a page. The new path, every wikilink, backlink and typed
   * relation that pointed at the old path, and the page's own title change in one
   * Git commit, so nothing is left pointing at a page that is no longer there.
   */
  async movePage(
    principal: AuthPrincipal,
    input: MovePageInput,
  ): Promise<{
    page_id: string;
    page_path: string;
    previous_path: string;
    revision: string;
    changed_files: string[];
    updated_references: Array<{ page_path: string; count: number }>;
    change_summary: string;
  }> {
    this.policy.assertScope(principal, 'knowledge:write');
    const fromPath = normalizeWikiPath(input.page_path);
    const toPath = input.new_path ? assertNewPagePath(input.new_path) : fromPath;
    const newTitle = input.title?.trim();
    if (toPath === fromPath && !newTitle) {
      throw new ValidationError('Give new_path, title, or both.');
    }
    assertDocsSpecsAllowed(principal, fromPath, toPath);
    const policy = await this.policy.loadWorkspacePolicy();

    return this.store.withWriteLock(async () => {
      const current = await this.store.readPageFile(fromPath);
      this.assertExpected(current, input);
      const fromWs =
        current.frontmatter.workspace || inferWorkspaceFromPath(fromPath, policy.default_workspace);
      const toWs =
        toPath === fromPath ? fromWs : inferWorkspaceFromPath(toPath, policy.default_workspace);
      this.policy.assertMutationAuthorization(principal, policy, 'move', fromWs, input.authorization_basis, {
        page: { path: fromPath, workspace: fromWs, frontmatter: current.frontmatter },
      });
      if (toPath !== fromPath) {
        this.policy.assertMutationAuthorization(principal, policy, 'move', toWs, input.authorization_basis, {
          page: { path: toPath, workspace: toWs, frontmatter: current.frontmatter },
        });
      }
      if (toPath !== fromPath && (await this.store.pageExists(toPath))) {
        throw await this.pathTakenError(toPath, `A page already exists at "${toPath}". Pick another path.`);
      }

      const now = new Date().toISOString();
      const attribution = {
        actor: input.actor,
        client: input.client,
        ...(input.authorization_basis.mode === 'scoped_task_policy'
          ? { task_ref: input.authorization_basis.task_ref }
          : {}),
      };
      const titles =
        newTitle && newTitle !== current.frontmatter.title
          ? { from: current.frontmatter.title, to: newTitle }
          : undefined;
      const checkLocks = policy.enforce_human_locks && principal.actorType !== 'human';

      const writes: FileChange[] = [];
      const updated: Array<{ page_path: string; count: number }> = [];
      const changedIds = [current.frontmatter.id];
      const reindex: string[] = [toPath];
      let blockedPages = 0;

      const pageRefsOf = this.pageRefProperties();
      // Every other page that points at the old path follows the move.
      if (toPath !== fromPath || titles) {
        for (const otherPath of await this.store.listPageFiles()) {
          if (otherPath === fromPath) continue;
          let other;
          try {
            other = await this.store.readPageContent(otherPath);
          } catch {
            continue; // unreadable pages are reported by validation, not here
          }
          const next = rewritePageReferences(
            other.frontmatter,
            other.body,
            fromPath,
            toPath,
            titles,
            await pageRefsOf(other.frontmatter.page_type, otherPath),
          );
          if (next.count === 0 || (toPath === fromPath && next.body === other.body)) continue;
          const otherWs =
            other.frontmatter.workspace || inferWorkspaceFromPath(otherPath, policy.default_workspace);
          try {
            this.policy.assertWorkspaceWrite(principal, otherWs, {
              page: { path: otherPath, workspace: otherWs, frontmatter: other.frontmatter },
            });
          } catch {
            blockedPages += 1;
            continue;
          }
          if (checkLocks && !validateHumanLocksPreserved(other.body, next.body).valid) {
            throw new HumanLockViolationError(
              `"${otherPath}" links to this page inside a <!-- human:lock --> block. Ask a person to move it.`,
              { page_path: otherPath },
            );
          }
          writes.push({
            relPath: otherPath,
            content: serializeCanonicalMarkdown(
              { ...next.frontmatter, updated_at: now, last_modified_by: attribution },
              next.body,
            ),
          });
          updated.push({ page_path: otherPath, count: next.count });
          changedIds.push(other.frontmatter.id);
          reindex.push(otherPath);
        }
      }
      if (blockedPages > 0) {
        throw new AuthorizationError(
          'WORKSPACE_FORBIDDEN',
          `${blockedPages} page(s) you can't edit link to this page, so moving it would break their links. Ask an admin to move it.`,
          { blocked_pages: blockedPages },
        );
      }

      // The page itself: new place, new title, and its own self-links.
      const ownRefs = await pageRefsOf(current.frontmatter.page_type, fromPath);
      const self = rewritePageReferences(current.frontmatter, current.body, fromPath, toPath, titles, ownRefs);
      const movedFrontmatter: PageFrontmatter = {
        ...self.frontmatter,
        title: newTitle || current.frontmatter.title,
        workspace: toWs,
        updated_at: now,
        last_modified_by: attribution,
      };
      writes.unshift({ relPath: toPath, content: serializeCanonicalMarkdown(movedFrontmatter, self.body) });
      if (toPath !== fromPath) writes.push({ relPath: fromPath, delete: true });

      const summary =
        input.change_summary ||
        (toPath !== fromPath && titles
          ? `Move ${fromPath} to ${toPath} and rename to "${titles.to}"`
          : toPath !== fromPath
            ? `Move ${fromPath} to ${toPath}`
            : `Rename ${fromPath} to "${newTitle}"`);
      const committed = await this.store.commitFilesAtomic(writes, {
        operation: 'move',
        summary,
        actor: input.actor,
        subject: principal.subject,
        client: input.client,
        pageIds: changedIds,
        intent: this.intentOf(input.authorization_basis),
      });

      if (toPath !== fromPath) this.index.removePage(fromPath);
      for (const p of reindex) {
        const saved = await this.store.readPageContent(p);
        await this.index.indexWikiPage({
          pagePath: saved.pagePath,
          frontmatter: saved.frontmatter,
          body: saved.body,
          contentHash: saved.contentHash,
          revision: committed.commitSha,
        });
      }
      if (toPath !== fromPath) {
        for (const listener of this.pageMovedListeners) {
          try {
            listener({ from: fromPath, to: toPath, workspace: toWs });
          } catch {
            // A listener failure must not undo a committed move.
          }
        }
      }

      this.audit.record({
        actor: input.actor,
        client: input.client,
        subject: principal.subject,
        operation: 'move',
        workspace: toWs,
        pageIds: changedIds,
        pagePaths: [toPath, ...(toPath !== fromPath ? [fromPath] : []), ...updated.map((u) => u.page_path)],
        sources: [],
        commitSha: committed.commitSha,
        outcome: 'committed',
        summary,
      });

      return {
        page_id: current.frontmatter.id,
        page_path: toPath,
        previous_path: fromPath,
        revision: committed.commitSha,
        changed_files: committed.changedFiles,
        updated_references: updated,
        change_summary: summary,
      };
    });
  }

  /**
   * Moves a page to the trash (trash/<trash id>/<path>) in one commit. Links to it
   * are left as they are, so they work again if the page is restored; the result
   * lists the pages that link to it.
   */
  async deletePage(
    principal: AuthPrincipal,
    input: DeletePageInput,
  ): Promise<{
    page_id: string;
    page_path: string;
    trash_path: string;
    revision: string;
    linked_from: string[];
    change_summary: string;
  }> {
    this.policy.assertScope(principal, 'knowledge:write');
    const pagePath = normalizeWikiPath(input.page_path);
    assertDocsSpecsAllowed(principal, pagePath);
    const policy = await this.policy.loadWorkspacePolicy();

    return this.store.withWriteLock(async () => {
      const current = await this.store.readPageFile(pagePath);
      this.assertExpected(current, input);
      const workspace =
        current.frontmatter.workspace || inferWorkspaceFromPath(pagePath, policy.default_workspace);
      this.policy.assertMutationAuthorization(principal, policy, 'delete', workspace, input.authorization_basis, {
        page: { path: pagePath, workspace, frontmatter: current.frontmatter },
      });
      if (policy.enforce_human_locks && principal.actorType !== 'human' && extractHumanLocks(current.body).length > 0) {
        throw new HumanLockViolationError(
          `"${pagePath}" has <!-- human:lock --> sections. Ask a person to delete it.`,
          { page_path: pagePath },
        );
      }

      const now = new Date();
      const trashPath = `${TRASH_ROOT}/${newTrashId(now, randomBytes(3).toString('hex'))}/${pagePath}`;
      const trashed: PageFrontmatter = {
        ...current.frontmatter,
        deleted_at: now.toISOString(),
        deleted_by: input.actor === principal.subject ? input.actor : `${principal.subject} via ${input.actor}`.slice(0, 200),
        deleted_from: pagePath,
      };
      const summary = input.change_summary || `Delete ${pagePath} (moved to trash)`;
      const committed = await this.store.commitFilesAtomic(
        [
          { relPath: trashPath, content: serializeCanonicalMarkdown(trashed, current.body) },
          { relPath: pagePath, delete: true },
        ],
        {
          operation: 'delete',
          summary,
          actor: input.actor,
          subject: principal.subject,
          client: input.client,
          pageIds: [current.frontmatter.id],
          intent: this.intentOf(input.authorization_basis),
        },
      );

      const linkedFrom = [
        ...new Set(
          this.index
            .getBacklinks(pagePath, current.frontmatter.id)
            .map((l) => l.source_path)
            .filter((p) => p !== pagePath),
        ),
      ].filter((p) => {
        const found = this.index.findPage(p);
        return found ? this.policy.canReadPage(principal, found) : false;
      });
      this.index.removePage(pagePath);

      this.audit.record({
        actor: input.actor,
        client: input.client,
        subject: principal.subject,
        operation: 'delete',
        workspace,
        pageIds: [current.frontmatter.id],
        pagePaths: [pagePath, trashPath],
        sources: [],
        commitSha: committed.commitSha,
        outcome: 'committed',
        summary,
      });

      return {
        page_id: current.frontmatter.id,
        page_path: pagePath,
        trash_path: trashPath,
        revision: committed.commitSha,
        linked_from: linkedFrom,
        change_summary: summary,
      };
    });
  }

  /** The same pages with their frontmatter, for reads that filter on it. */
  private visiblePagesWithFrontmatter(principal: AuthPrincipal): ReturnType<SearchIndex['listIndexedPagesWithFrontmatter']> {
    const readable = this.policy.indexFilter(principal);
    const rows = this.index.listIndexedPagesWithFrontmatter(principal.workspaces);
    return readable ? rows.filter((row) => readable({ ...row, is_raw: false })) : rows;
  }

  /** Pages this reader can open, by space and by page rules. Ask this, not the index, for anything shown to someone. */
  visiblePages(principal: AuthPrincipal): ReturnType<SearchIndex['listIndexedPages']> {
    const pages = this.index.listIndexedPages(principal.workspaces);
    return this.policy.opensEverything(principal) ? pages : pages.filter(this.policy.readableBy(principal));
  }

  /** The reader's spaces that hold nothing hidden from them. */
  wholeWorkspaces(principal: AuthPrincipal): string[] {
    return this.policy.wholeWorkspaces(principal, () => this.index.listWorkspaceCounts(['*']).map((w) => w.workspace));
  }

  private async pathTakenError(pagePath: string, message: string): Promise<ConflictError> {
    const occupant = await this.store.readPageFile(pagePath);
    return new ConflictError(message, {
      page_path: occupant.pagePath,
      page_id: occupant.frontmatter.id,
      current_revision: occupant.revision,
      current_content_hash: occupant.contentHash,
      current_updated_at: occupant.frontmatter.updated_at,
      current_last_modified_by: occupant.frontmatter.last_modified_by,
    });
  }

  private canRead(principal: AuthPrincipal, workspace: string): boolean {
    return principal.workspaces.includes('*') || principal.workspaces.includes(workspace);
  }

  /** Pages in the trash that the caller can read, newest first. */
  async listTrash(
    principal: AuthPrincipal,
    input: { workspace?: string } = {},
  ): Promise<{ items: TrashItem[] }> {
    this.policy.assertScope(principal, 'knowledge:read');
    const items: TrashItem[] = [];
    const readable = this.policy.readableBy(principal);
    for (const trashPath of await this.store.listTrashFiles()) {
      let page;
      try {
        page = await this.store.readTrashedPage(trashPath);
      } catch {
        continue;
      }
      const fm = page.frontmatter;
      const originalPath = trashPath.split('/').slice(2).join('/');
      const workspace = fm.workspace || inferWorkspaceFromPath(originalPath);
      // Judged by where the page was and what it said, since it isn't in the index any more.
      if (!readable({ path: fm.deleted_from ?? originalPath, workspace, frontmatter: fm })) continue;
      if (input.workspace && input.workspace !== workspace) continue;
      items.push({
        trash_path: trashPath,
        original_path: fm.deleted_from ?? originalPath,
        page_id: fm.id,
        title: fm.title,
        workspace,
        deleted_at: fm.deleted_at ?? null,
        deleted_by: fm.deleted_by ?? null,
        revision: page.revision,
      });
    }
    items.sort((a, b) => (b.trash_path.split('/')[1]! > a.trash_path.split('/')[1]! ? 1 : -1));
    return { items };
  }

  /** Puts a trashed page back, at its old path or at `restore_to`. */
  async restorePage(
    principal: AuthPrincipal,
    input: RestorePageInput,
  ): Promise<{ page_id: string; page_path: string; revision: string; change_summary: string }> {
    this.policy.assertScope(principal, 'knowledge:write');
    const policy = await this.policy.loadWorkspacePolicy();

    return this.store.withWriteLock(async () => {
      const trashed = await this.store.readTrashedPage(input.trash_path);
      const originalPath = trashed.frontmatter.deleted_from ?? trashed.pagePath.split('/').slice(2).join('/');
      const targetPath = input.restore_to ? assertNewPagePath(input.restore_to) : normalizeWikiPath(originalPath);
      assertDocsSpecsAllowed(principal, targetPath);
      const fromWs = trashed.frontmatter.workspace || inferWorkspaceFromPath(originalPath, policy.default_workspace);
      const toWs = inferWorkspaceFromPath(targetPath, policy.default_workspace);
      this.policy.assertPageRead(principal, { path: originalPath, workspace: fromWs, frontmatter: trashed.frontmatter });
      this.policy.assertMutationAuthorization(principal, policy, 'create', toWs, input.authorization_basis, {
        page: { path: targetPath, workspace: toWs, frontmatter: trashed.frontmatter },
      });

      if (await this.store.pageExists(targetPath)) {
        throw await this.pathTakenError(
          targetPath,
          `A page already exists at "${targetPath}". Restore it to another path with restore_to.`,
        );
      }
      // Only wikis from before ids were kept unique can have a new page with the trashed
      // page's id. Both pages stay, and the restored one gets an id of its own.
      const pageId = this.index.findPageById(trashed.frontmatter.id)
        ? await this.newPageId(targetPath)
        : trashed.frontmatter.id;

      const {
        deleted_at: _deletedAt,
        deleted_by: _deletedBy,
        deleted_from: _deletedFrom,
        ...rest
      } = trashed.frontmatter;
      const restored: PageFrontmatter = {
        ...rest,
        id: pageId,
        workspace: toWs,
        updated_at: new Date().toISOString(),
        last_modified_by: { actor: input.actor, client: input.client },
      };
      assertMayPublish(principal, restored);
      const summary = `Restore ${targetPath} from the trash`;
      const committed = await this.store.commitFilesAtomic(
        [
          { relPath: targetPath, content: serializeCanonicalMarkdown(restored, trashed.body) },
          { relPath: trashed.pagePath, delete: true },
        ],
        {
          operation: 'restore',
          summary,
          actor: input.actor,
          subject: principal.subject,
          client: input.client,
          pageIds: [restored.id],
          intent: this.intentOf(input.authorization_basis),
        },
      );

      const saved = await this.store.readPageContent(targetPath);
      await this.index.indexWikiPage({
        pagePath: saved.pagePath,
        frontmatter: saved.frontmatter,
        body: saved.body,
        contentHash: saved.contentHash,
        revision: committed.commitSha,
      });
      this.audit.record({
        actor: input.actor,
        client: input.client,
        subject: principal.subject,
        operation: 'restore',
        workspace: toWs,
        pageIds: [restored.id],
        pagePaths: [targetPath, trashed.pagePath],
        sources: [],
        commitSha: committed.commitSha,
        outcome: 'committed',
        summary,
      });
      if (targetPath !== normalizeWikiPath(originalPath)) {
        for (const listener of this.pageMovedListeners) {
          try {
            listener({ from: normalizeWikiPath(originalPath), to: targetPath, workspace: toWs });
          } catch {
            // ignore
          }
        }
      }
      return { page_id: restored.id, page_path: targetPath, revision: committed.commitSha, change_summary: summary };
    });
  }

  /** A page as it was at one of its versions, wherever the page was then. */
  async readPageVersion(
    principal: AuthPrincipal,
    input: { page_path: string; revision: string },
  ): Promise<PageVersion> {
    this.policy.assertScope(principal, 'knowledge:read');
    const current = await this.store.readPageFile(input.page_path);
    const version = await this.store.readPageAtRevision(input.revision, {
      pagePath: current.pagePath,
      pageId: current.frontmatter.id,
    });
    // The page may have lived in another workspace then; both have to be readable.
    for (const page of [current, version]) {
      this.policy.assertPageRead(principal, {
        path: page.pagePath,
        workspace: page.frontmatter.workspace || inferWorkspaceFromPath(page.pagePath, 'default'),
        frontmatter: page.frontmatter,
      });
    }
    const followMoves = await this.linkMovesSince(input.revision, [version.body], this.policy.readableBy(principal));
    return {
      page_path: current.pagePath,
      revision: input.revision,
      frontmatter: version.frontmatter,
      content_markdown: followMoves(version.body),
      current_revision: current.revision,
    };
  }

  /**
   * Makes an old version the newest one. It is an ordinary edit: the version it replaces stays in
   * history, the page keeps its place, status and sources, and links follow pages that have moved.
   */
  async restorePageVersion(
    principal: AuthPrincipal,
    input: {
      page_path: string;
      revision: string;
      /** The revision on screen when the person chose to restore, so a newer edit isn't undone unseen. */
      expected_revision?: string;
      actor: string;
      client: string;
      authorization_basis: AuthorizationBasis;
    },
  ): ReturnType<KnowledgeService['updatePage']> {
    const version = await this.readPageVersion(principal, input);
    const was = version.frontmatter;
    return this.updatePage(principal, {
      page_path: version.page_path,
      expected_revision: input.expected_revision ?? version.current_revision,
      title: was.title,
      page_type: was.page_type,
      tags: was.tags,
      related: was.related,
      code_paths: was.code_paths,
      properties: was.properties,
      relations: was.relations,
      review_interval_days: was.review_interval_days ?? null,
      content_markdown: version.content_markdown,
      change_summary: `Restore the version from ${was.updated_at.slice(0, 16).replace('T', ' ')} UTC`,
      actor: input.actor,
      client: input.client,
      authorization_basis: input.authorization_basis,
    });
  }

  /** Points links at where the pages they meant at `revision` are now. */
  async linkMovesSince(
    revision: string,
    texts: string[],
    follow: (page: { path: string; workspace: string }) => boolean = () => true,
  ): Promise<(markdown: string) => string> {
    const paths = new Set<string>();
    for (const target of texts.flatMap((text) => extractWikilinks(text))) {
      try {
        paths.add(normalizeWikiPath(splitWikiTarget(target).page));
      } catch {
        // Not a page address, so nothing to follow.
      }
    }
    const moves: Array<{ from: string; to: string }> = [];
    for (const from of [...paths].slice(0, 100)) {
      try {
        const then = parseCanonicalMarkdown(await this.store.readFileAtRevision(revision, from));
        const now = this.index.findPageById(then.frontmatter.id);
        if (now && now.path !== from && follow(now)) moves.push({ from, to: now.path });
      } catch {
        // The link led nowhere at that revision.
      }
    }
    // Pages that took each other's place would need every link changed at once; leave those to a person.
    if (moves.some((a) => moves.some((b) => a.to === b.from))) return (markdown) => markdown;
    return (markdown) => moves.reduce((text, { from, to }) => rewriteWikilinks(text, from, to).markdown, markdown);
  }

  async getRevision(
    principal: AuthPrincipal,
    input: GetRevisionInput,
  ): Promise<
    | { mode: 'detail'; revision: RevisionDetail; audit_records: AuditRecord[] }
    | { mode: 'list'; revisions: RevisionSummary[] }
  > {
    this.policy.assertScope(principal, 'knowledge:read');

    if (input.commit_sha) {
      const visible = await this.visibleRevisionFiles(principal, input.commit_sha);
      const detail = await this.store.getRevision(input.commit_sha, visible ?? undefined);
      const audit_records = this.audit
        .query({ commitSha: detail.commitSha })
        .filter((r) => visible === null || this.canSeeAuditRecord(principal, r, visible));
      return {
        mode: 'detail',
        revision: visible === null ? detail : hideOtherWorkspaces(detail, visible),
        audit_records,
      };
    }

    if (input.page_path) {
      const page = await this.store.readPageFile(input.page_path);
      const ws = page.frontmatter.workspace || inferWorkspaceFromPath(page.pagePath, 'default');
      this.policy.assertPageRead(principal, { path: page.pagePath, workspace: ws, frontmatter: page.frontmatter });
      const revisions = await this.store.listRevisions({
        pagePath: page.pagePath,
        limit: input.limit,
      });
      return { mode: 'list', revisions: await this.visibleRevisions(principal, revisions) };
    }

    const revisions = await this.store.listRevisions({ limit: input.limit });
    return { mode: 'list', revisions: await this.visibleRevisions(principal, revisions) };
  }

  private async visibleRevisions(principal: AuthPrincipal, revisions: RevisionSummary[]): Promise<RevisionSummary[]> {
    if (this.policy.opensEverything(principal)) return revisions;
    const out: RevisionSummary[] = [];
    for (const rev of revisions) {
      const visible = await this.filterRevisionFiles(principal, rev.commitSha, rev.changedFiles);
      if (visible.length > 0) out.push(hideOtherWorkspaces(rev, visible));
    }
    return out;
  }

  /**
   * The files of a commit this principal may see, or null when it may see all of them. Throws when
   * the commit has nothing for them, so a commit id reveals neither its files nor its message.
   */
  private async visibleRevisionFiles(principal: AuthPrincipal, commitSha: string): Promise<string[] | null> {
    if (this.policy.opensEverything(principal)) return null;
    const visible = await this.filterRevisionFiles(
      principal,
      commitSha,
      await this.store.listChangedFiles(commitSha),
    );
    if (visible.length === 0) {
      throw new DistralError(
        'WORKSPACE_FORBIDDEN',
        'Principal does not have access to this revision.',
        403,
      );
    }
    return visible;
  }

  private async filterRevisionFiles(
    principal: AuthPrincipal,
    commitSha: string,
    files: string[],
  ): Promise<string[]> {
    const visible: string[] = [];
    for (const file of files) {
      const ws = await this.workspaceOfRevisionFile(commitSha, file);
      if (ws !== null && (await this.canSeeRevisionFile(principal, commitSha, file, ws))) visible.push(file);
    }
    return visible;
  }

  /**
   * Whether a file of a commit is open to this reader. A page counts as it was in that commit and
   * as it is now, so hiding a page, or moving it somewhere hidden, hides its history too.
   */
  private async canSeeRevisionFile(
    principal: AuthPrincipal,
    commitSha: string,
    file: string,
    workspace: string,
  ): Promise<boolean> {
    if (!this.canRead(principal, workspace)) return false;
    if (this.policy.hidesNothing(principal)) return true;
    if (file.startsWith('raw/')) return this.policy.opensWholeWorkspace(principal, workspace);
    if (file.startsWith('assets/')) return this.canReadAssetOf(principal, file, workspace);
    const text = await this.store
      .readFileAtRevision(commitSha, file)
      .catch(() => this.store.readFileAtRevision(`${commitSha}^`, file))
      .catch(() => null);
    const pagePath = file.startsWith('trash/') ? file.split('/').slice(2).join('/') : file;
    let then: PageFrontmatter | undefined;
    try {
      then = text === null ? undefined : parseCanonicalMarkdown(text).frontmatter;
    } catch {
      // Not a page this server can read, so only its path is known.
    }
    if (!this.policy.canReadPage(principal, { path: pagePath, workspace, frontmatter: then })) return false;
    const now = then && this.index.findPageById(then.id);
    return !now || this.policy.canReadPage(principal, now);
  }

  /** Images are open with their space, or, where a rule hides part of it, with any page that shows them. */
  private canReadAssetOf(principal: AuthPrincipal, assetPath: string, workspace: string): boolean {
    if (this.policy.opensWholeWorkspace(principal, workspace)) return true;
    const readable = this.policy.readableBy(principal);
    return this.index.pagesContaining(assetPath).some(readable);
  }

  /** The workspace a file belonged to in a commit, or null for files that belong to none. */
  private async workspaceOfRevisionFile(commitSha: string, file: string): Promise<string | null> {
    const parts = file.split('/');
    if (parts[0] === 'assets') return parts.length >= 3 ? parts[1]! : null;
    if (parts[0] === 'wiki' && parts.length >= 3) return parts[1]!;
    if (parts[0] === 'docs' && !file.endsWith('.md')) return inferWorkspaceFromPath(`${file}.md`, 'default');
    if (parts[0] !== 'wiki' && parts[0] !== 'docs' && parts[0] !== 'raw' && parts[0] !== 'trash') return null;
    // Top-level pages, captures and trashed pages name their workspace inside the file. A file the
    // commit deleted is read from the commit before it.
    const text = await this.store
      .readFileAtRevision(commitSha, file)
      .catch(() => this.store.readFileAtRevision(`${commitSha}^`, file))
      .catch(() => null);
    if (text === null) return null;
    if (parts[0] === 'raw') return rawCaptureWorkspace(text);
    const named = text.match(/^---\r?\n[\s\S]*?^workspace:\s*["']?([^"'\r\n]+?)["']?\s*$/m)?.[1];
    return named ?? (parts[0] === 'wiki' || parts[0] === 'docs' ? 'default' : null);
  }

  /** Which audit records a reader may see, by page; undefined when their spaces alone decide. */
  auditFilter(principal: AuthPrincipal): ((record: AuditRecord) => boolean) | undefined {
    if (this.policy.hidesNothing(principal)) return undefined;
    return (record) => {
      if (this.policy.opensWholeWorkspace(principal, record.workspace)) return true;
      if (record.pagePaths.length === 0) return false;
      // Where each page is now counts as well as where it was, so a page moved somewhere hidden takes its history along.
      const now = record.pageIds.map((id) => this.index.findPageById(id)).filter((p) => p !== null);
      const then = record.pagePaths.map((path) => this.index.findPage(path) ?? { path, workspace: record.workspace });
      return (
        record.pagePaths.every((p) => /^(wiki|docs)\//.test(p)) &&
        [...now, ...then].every(this.policy.readableBy(principal))
      );
    };
  }

  private canSeeAuditRecord(principal: AuthPrincipal, record: AuditRecord, visibleFiles: string[]): boolean {
    return (
      this.canRead(principal, record.workspace) &&
      record.pagePaths.every((p) => visibleFiles.includes(p))
    );
  }

  /** Raw captures this principal may read: those captured into a workspace it can reach. */
  async listRawCaptures(principal: AuthPrincipal): Promise<string[]> {
    this.policy.assertScope(principal, 'knowledge:read');
    const files = await this.store.listRawFiles();
    if (this.policy.opensEverything(principal)) return files;
    const visible: string[] = [];
    for (const file of files) {
      const ws = rawCaptureWorkspace(await this.store.readRawRepoFile(file));
      if (this.policy.opensWholeWorkspace(principal, ws)) visible.push(file);
    }
    return visible;
  }

  async readRawCapture(principal: AuthPrincipal, rawPath: string): Promise<StoredRawFile> {
    this.policy.assertScope(principal, 'knowledge:read');
    const stored = await this.store.readRawCaptureFile(rawPath);
    this.policy.assertWorkspaceAccess(principal, rawCaptureWorkspace(stored.raw));
    return stored;
  }

  async captureRawSource(
    principal: AuthPrincipal,
    input: CaptureRawSourceInput,
  ): Promise<{
    raw_path: string;
    revision: string;
    content_hash: string;
    summary: string;
  }> {
    this.policy.assertScope(principal, 'raw:write');
    const policy = await this.policy.loadWorkspacePolicy();
    if (!policy.allow_raw_capture) {
      throw new PolicyError(
        'RAW_CAPTURE_DISABLED',
        'Raw conversation/source capture is disabled by _schema/workspace-policy.yaml (allow_raw_capture: false). Distill knowledge into canonical /wiki/ pages instead.',
      );
    }

    const workspace = input.workspace ?? policy.default_workspace;
    this.policy.assertWorkspaceAccess(principal, workspace);
    this.policy.assertMutationAuthorization(
      principal,
      policy,
      'create',
      workspace,
      input.authorization_basis,
    );

    const now = new Date();
    const yyyy = String(now.getUTCFullYear());
    const mm = String(now.getUTCMonth() + 1).padStart(2, '0');
    const dd = String(now.getUTCDate()).padStart(2, '0');
    const hhmmss = `${String(now.getUTCHours()).padStart(2, '0')}${String(now.getUTCMinutes()).padStart(2, '0')}${String(now.getUTCSeconds()).padStart(2, '0')}`;
    const rawPath = `raw/${yyyy}/${mm}/${yyyy}-${mm}-${dd}-${hhmmss}-${slugify(input.topic)}.md`;

    // One line each: a line break here could write a second `Workspace:` line, which decides who may read it.
    const line = (value: string) => value.replace(/\s+/g, ' ').trim();
    const doc = [
      `# ${line(input.topic)}`,
      '',
      `Captured-At: ${now.toISOString()}`,
      `Workspace: ${line(workspace)}`,
      `Actor: ${line(input.actor)}`,
      `Source-Client: ${line(input.source_client)}`,
      '',
      '---',
      '',
      input.raw_content.trim(),
      '',
    ].join('\n');

    return this.store.withWriteLock(async () => {
      const committed = await this.store.commitFilesAtomic(
        [{ relPath: rawPath, content: doc }],
        {
          operation: 'raw_capture',
          summary: `Explicit raw capture: ${input.topic}`,
          actor: input.actor,
          subject: principal.subject,
          client: input.source_client,
          pageIds: [`raw:${rawPath}`],
          intent:
            input.authorization_basis.mode === 'user_directed'
              ? input.authorization_basis.user_intent_summary
              : `${input.authorization_basis.policy_id}:${input.authorization_basis.task_ref}`,
          sources: input.sources,
        },
      );

      const saved = await this.store.readRawCaptureFile(rawPath);
      await this.index.indexRawCapture({
        rawPath: saved.rawPath,
        title: input.topic,
        workspace,
        body: saved.raw,
        contentHash: saved.contentHash,
        revision: committed.commitSha,
        updatedAt: saved.updatedAt,
      });

      this.audit.record({
        actor: input.actor,
        client: input.source_client,
        subject: principal.subject,
        operation: 'raw_capture',
        workspace,
        pageIds: [`raw:${rawPath}`],
        pagePaths: [rawPath],
        sources: input.sources ?? [],
        commitSha: committed.commitSha,
        outcome: 'committed',
        summary: `Explicit raw capture: ${input.topic}`,
      });

      return {
        raw_path: rawPath,
        revision: committed.commitSha,
        content_hash: saved.contentHash,
        summary: `Captured explicit raw source to ${rawPath}`,
      };
    });
  }

  /**
   * Stamps explicit human verification onto a canonical page and commits to Git.
   */
  async verifyPage(
    principal: AuthPrincipal,
    input: VerifyPageInput,
  ): Promise<{
    page_id: string;
    page_path: string;
    revision: string;
    content_hash: string;
    verified_at: string;
    verified_by: string;
    review_interval_days: number;
    freshness: FreshnessEvaluation;
  }> {
    this.policy.assertScope(principal, 'knowledge:write');
    // A verified mark says a person checked the page. An agent marking its own work would
    // make the mark meaningless, so tokens issued to agents (PATs, MCP OAuth) are refused.
    if (principal.actorType !== 'human') {
      throw new PolicyError(
        'POLICY_VIOLATION',
        'Only a person can mark a page as verified. Agents can read freshness with list_freshness or read_page.',
        { actor_type: principal.actorType ?? 'agent' },
      );
    }
    const normalizedPath = normalizeWikiPath(input.page_path);
    const policy = await this.policy.loadWorkspacePolicy();

    return this.store.withWriteLock(async () => {
      const current = await this.store.readPageFile(normalizedPath);
      const workspace =
        current.frontmatter.workspace ||
        inferWorkspaceFromPath(normalizedPath, policy.default_workspace);

      const page = { path: normalizedPath, workspace, frontmatter: current.frontmatter };
      this.policy.assertPageRead(principal, page);
      this.policy.assertMutationAuthorization(
        principal,
        policy,
        'update',
        workspace,
        input.authorization_basis,
        { page },
      );

      if (
        (input.expected_revision && input.expected_revision !== current.revision) ||
        (input.expected_content_hash && input.expected_content_hash !== current.contentHash)
      ) {
        throw new ConflictError(
          `Revision conflict on "${normalizedPath}": re-read the page and verify against revision ${current.revision}.`,
          {
            page_path: normalizedPath,
            page_id: current.frontmatter.id,
            expected_revision: input.expected_revision,
            current_revision: current.revision,
            current_content_hash: current.contentHash,
            current_updated_at: current.frontmatter.updated_at,
          },
        );
      }

      const now = new Date().toISOString();
      const reviewInterval =
        input.review_interval_days ??
        current.frontmatter.review_interval_days ??
        policy.default_review_interval_days;

      const nextFrontmatter: PageFrontmatter = {
        ...current.frontmatter,
        updated_at: current.frontmatter.updated_at,
        verified_at: now,
        verified_by: input.actor,
        review_interval_days:
          input.review_interval_days ?? current.frontmatter.review_interval_days,
        // Checking a page doesn't change its text, so it keeps the name of whoever wrote it.
      };

      const raw = serializeCanonicalMarkdown(nextFrontmatter, current.body);
      const summary = input.note?.trim() || `Verify freshness of ${normalizedPath} (SLA ${reviewInterval}d)`;
      const intentSummary =
        input.authorization_basis.mode === 'user_directed'
          ? input.authorization_basis.user_intent_summary
          : `policy:${input.authorization_basis.policy_id} task:${input.authorization_basis.task_ref}`;

      const committed = await this.store.commitFilesAtomic(
        [{ relPath: normalizedPath, content: raw }],
        {
          operation: 'verify',
          summary,
          actor: input.actor,
          subject: principal.subject,
          client: input.client,
          pageIds: [current.frontmatter.id],
          intent: intentSummary,
          sources: current.frontmatter.sources,
        },
      );

      const saved = await this.store.readPageContent(normalizedPath);
      await this.index.indexWikiPage({
        pagePath: saved.pagePath,
        frontmatter: saved.frontmatter,
        body: saved.body,
        contentHash: saved.contentHash,
        revision: committed.commitSha,
      });

      this.audit.record({
        actor: input.actor,
        client: input.client,
        subject: principal.subject,
        operation: 'verify',
        workspace,
        pageIds: [saved.frontmatter.id],
        pagePaths: [normalizedPath],
        sources: [],
        commitSha: committed.commitSha,
        outcome: 'committed',
        summary,
      });

      const freshness = evaluatePageFreshness(
        saved.frontmatter,
        policy.default_review_interval_days,
      );

      return {
        page_id: saved.frontmatter.id,
        page_path: normalizedPath,
        revision: committed.commitSha,
        content_hash: saved.contentHash,
        verified_at: now,
        verified_by: input.actor,
        review_interval_days: reviewInterval,
        freshness,
      };
    });
  }

  /**
   * Computes Freshness SLA status across accessible canonical pages.
   */
  async listFreshness(
    principal: AuthPrincipal,
    options?: { workspace?: string; now?: Date },
  ): Promise<{
    default_review_interval_days: number;
    summary: {
      total: number;
      verified: number;
      active: number;
      due_soon: number;
      stale: number;
      inactive: number;
    };
    pages: Array<{
      page_path: string;
      page_id: string;
      title: string;
      workspace: string;
      page_type: string;
      status: string;
      updated_at: string;
      revision: string;
      freshness: FreshnessEvaluation;
    }>;
  }> {
    this.policy.assertScope(principal, 'knowledge:read');
    if (options?.workspace) {
      this.policy.assertWorkspaceAccess(principal, options.workspace, 'each page');
    }

    const policy = await this.policy.loadWorkspacePolicy();
    const readable = this.policy.indexFilter(principal);
    const rows = this.index.listIndexedPagesWithFrontmatter(principal.workspaces).filter((r) => {
      if (readable && !readable({ ...r, is_raw: false })) return false;
      if (options?.workspace && r.workspace !== options.workspace) return false;
      return true;
    });

    const summary = {
      total: rows.length,
      verified: 0,
      active: 0,
      due_soon: 0,
      stale: 0,
      inactive: 0,
    };

    const now = options?.now ?? new Date();
    const pages = rows.map((row) => {
      let fm: {
        status: string;
        updated_at: string;
        verified_at?: string;
        verified_by?: string;
        review_interval_days?: number;
      } = { status: row.status, updated_at: row.updated_at };
      try {
        const parsed = PageFrontmatterSchema.safeParse(JSON.parse(row.frontmatter_json));
        if (parsed.success) {
          fm = parsed.data;
        }
      } catch {
        // Fallback to indexed scalar status/updated_at
      }

      const freshness = evaluatePageFreshness(fm, policy.default_review_interval_days, now);
      summary[freshness.state] += 1;

      return {
        page_path: row.path,
        page_id: row.page_id,
        title: row.title,
        workspace: row.workspace,
        page_type: row.page_type,
        status: row.status,
        updated_at: row.updated_at,
        revision: row.revision,
        freshness,
      };
    });

    const stateOrder: Record<FreshnessEvaluation['state'], number> = {
      stale: 0,
      due_soon: 1,
      active: 2,
      verified: 3,
      inactive: 4,
    };

    pages.sort((a, b) => {
      const rankDiff = stateOrder[a.freshness.state] - stateOrder[b.freshness.state];
      if (rankDiff !== 0) return rankDiff;
      const aRem = a.freshness.days_remaining ?? 9999;
      const bRem = b.freshness.days_remaining ?? 9999;
      if (aRem !== bRem) return aRem - bRem;
      return a.page_path.localeCompare(b.page_path);
    });

    return {
      default_review_interval_days: policy.default_review_interval_days,
      summary,
      pages,
    };
  }

  /**
   * Validates magic bytes and holds an uploaded raster image until a page that uses it is saved.
   *
   * The image is not committed to Git here: Git history is permanent, so an image from an edit
   * that is cancelled, or replaced before saving, would otherwise stay in the repository forever.
   * `createPage` / `updatePage` commit the images a page uses together with the page, and
   * uploads no page ever saves are deleted after seven days.
   */
  async uploadAsset(
    principal: AuthPrincipal,
    input: {
      workspace?: string;
      filename: string;
      data: Buffer;
      actor: string;
      client: string;
      authorization_basis: AuthorizationBasis;
    },
  ): Promise<{
    asset_path: string;
    url: string;
    mime_type: string;
    size_bytes: number;
    content_hash: string;
    staged: true;
  }> {
    this.policy.assertScope(principal, 'knowledge:write');
    const policy = await this.policy.loadWorkspacePolicy();
    const workspace = (input.workspace || policy.default_workspace).trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(workspace)) {
      throw new ValidationError(`Invalid workspace slug "${workspace}"`);
    }

    // The image shows on nobody's page until one that uses it is saved, and saving checks that page.
    this.policy.assertWorkspaceAccess(principal, workspace, 'each page');
    this.policy.assertMutationAuthorization(
      principal,
      policy,
      'create',
      workspace,
      input.authorization_basis,
      { page: 'each page' },
    );

    if (input.data.length === 0) {
      throw new ValidationError('Uploaded file is empty');
    }
    const image = detectImageFormat(input.data);
    const detected = image ?? detectAttachment(input.filename, input.data);
    if (!detected) {
      throw new ValidationError(
        `Unsupported file. Upload a PNG, JPEG, WebP or GIF image, or a ${Object.keys(ATTACHMENT_MIME_TYPES).join(', ')} file.`,
      );
    }
    const kind = image ? 'Image' : 'File';
    const maxBytes = image ? MAX_ASSET_BYTES : MAX_ATTACHMENT_BYTES;
    if (input.data.length > maxBytes) {
      throw new ValidationError(`${kind} exceeds maximum allowed size of ${Math.round(maxBytes / (1024 * 1024))} MB`);
    }

    const rawStem = input.filename.replace(/\.[^.]+$/, '');
    const stem = slugify(rawStem).slice(0, 48) || kind.toLowerCase();
    const suffix = randomBytes(4).toString('hex');
    const relPath = normalizeAssetPath(`assets/${workspace}/${stem}-${suffix}.${detected.ext}`);

    await this.staging.sweep().catch(() => 0);
    await this.staging.write(relPath, input.data);
    const contentHash = createHash('sha256').update(input.data).digest('hex');

    this.audit.record({
      actor: input.actor,
      client: input.client,
      subject: principal.subject,
      operation: 'asset_upload',
      workspace,
      pageIds: [],
      pagePaths: [relPath],
      sources: [],
      outcome: 'staged',
      summary: `Uploaded ${kind.toLowerCase()} ${relPath} (${input.data.length} bytes); it is committed when a page that uses it is saved`,
    });

    return {
      asset_path: relPath,
      url: `/api/${relPath}`,
      mime_type: detected.mime,
      size_bytes: input.data.length,
      content_hash: contentHash,
      staged: true,
    };
  }

  /**
   * Reads an image or attached file from Git (or, before its page is saved, from staging)
   * with workspace ACL checks.
   */
  async readAsset(
    principal: AuthPrincipal,
    assetPath: string,
  ): Promise<{
    asset_path: string;
    buffer: Buffer;
    mime_type: string;
    size_bytes: number;
    content_hash: string;
  }> {
    this.policy.assertScope(principal, 'knowledge:read');
    const normalized = normalizeAssetPath(assetPath);
    const workspace = inferWorkspaceFromAssetPath(normalized);
    this.policy.assertWorkspaceAccess(principal, workspace, 'each page');

    let file: { assetPath: string; buffer: Buffer; size: number; contentHash: string };
    try {
      file = await this.store.readAssetFile(normalized);
      if (!this.canReadAssetOf(principal, normalized, workspace)) {
        throw new AuthorizationError('WORKSPACE_FORBIDDEN', "This wiki's page rules don't let you open this image.");
      }
    } catch (err) {
      if (!(err instanceof NotFoundError)) throw err;
      const staged = await this.staging.read(normalized);
      if (!staged) throw err;
      file = {
        assetPath: normalized,
        buffer: staged,
        size: staged.length,
        contentHash: createHash('sha256').update(staged).digest('hex'),
      };
    }
    const ext = path.posix.extname(file.assetPath).toLowerCase();
    const mime = detectImageFormat(file.buffer)?.mime ?? ATTACHMENT_MIME_TYPES[ext] ?? 'application/octet-stream';
    return {
      asset_path: file.assetPath,
      buffer: file.buffer,
      mime_type: mime,
      size_bytes: file.size,
      content_hash: file.contentHash,
    };
  }

  /**
   * Exports a single canonical Markdown file for download.
   */
  async exportPage(
    principal: AuthPrincipal,
    pagePath: string,
  ): Promise<{ filename: string; page_path: string; raw_markdown: string; title: string }> {
    this.policy.assertScope(principal, 'knowledge:read');
    const normalized = normalizeWikiPath(pagePath);
    const stored = await this.store.readPageFile(normalized);
    const workspace = stored.frontmatter.workspace || inferWorkspaceFromPath(normalized, 'default');
    this.policy.assertPageRead(principal, { path: stored.pagePath, workspace, frontmatter: stored.frontmatter });

    const baseName = `${slugify(stored.frontmatter.title) || 'page'}.md`;
    // A downloaded file has no session or server beside it, so `/api/assets/...` would be a dead
    // link. Point images at this server's full address instead, when it is known.
    const rawMarkdown = this.publicBaseUrl
      ? absolutizeAssetUrls(stored.raw, this.publicBaseUrl, this.assetUrlOptions())
      : stored.raw;
    return {
      filename: baseName,
      page_path: stored.pagePath,
      raw_markdown: rawMarkdown,
      title: stored.frontmatter.title,
    };
  }

  /**
   * Exports all accessible pages (or one workspace) as a portable ZIP (with referenced assets)
   * or a single compiled Markdown document.
   */
  async exportBundle(
    principal: AuthPrincipal,
    options?: { workspace?: string; format?: 'zip' | 'markdown' },
  ): Promise<{
    filename: string;
    content_type: string;
    data: Buffer;
    page_count: number;
    asset_count: number;
  }> {
    this.policy.assertScope(principal, 'knowledge:read');
    if (options?.workspace) {
      this.policy.assertWorkspaceAccess(principal, options.workspace, 'each page');
    }

    const indexed = this.visiblePages(principal).filter((p) => {
      if (options?.workspace && p.workspace !== options.workspace) return false;
      return true;
    });

    const pages: ExportablePageRecord[] = [];
    let totalBytes = 0;
    const assertWithinCap = (bytes: number): void => {
      totalBytes += bytes;
      if (totalBytes > MAX_EXPORT_BYTES) {
        throw new ValidationError(
          `Export is larger than ${Math.round(MAX_EXPORT_BYTES / (1024 * 1024))} MB. Export one space at a time.`,
          { max_bytes: MAX_EXPORT_BYTES },
        );
      }
    };
    for (const row of indexed) {
      try {
        const stored = await this.store.readPageFile(row.path);
        assertWithinCap(Buffer.byteLength(stored.raw, 'utf8'));
        pages.push({
          pagePath: stored.pagePath,
          raw: stored.raw,
          frontmatter: stored.frontmatter,
          body: stored.body,
        });
      } catch (err) {
        if (err instanceof NotFoundError) continue;
        throw err;
      }
    }

    const scopeLabel = options?.workspace ? slugify(options.workspace) : 'all-spaces';
    const format = options?.format ?? 'zip';

    if (format === 'markdown') {
      const title = options?.workspace
        ? `Distral Knowledge Base — ${options.workspace}`
        : 'Distral Knowledge Base — Complete Export';
      const linkable = this.publicBaseUrl
        ? pages.map((p) => ({
            ...p,
            body: absolutizeAssetUrls(p.body, this.publicBaseUrl!, this.assetUrlOptions()),
          }))
        : pages;
      const compiled = buildMarkdownBundle(linkable, title);
      return {
        filename: `distral-${scopeLabel}-export.md`,
        content_type: 'text/markdown; charset=utf-8',
        data: Buffer.from(compiled, 'utf8'),
        page_count: pages.length,
        asset_count: 0,
      };
    }

    const entries: Array<{ name: string; data: Buffer; mtime?: Date }> = [];
    const referencedAssets = new Set<string>();

    const indexLines = [
      `# Distral Export (${options?.workspace ?? 'All Spaces'})`,
      '',
      `Exported: ${new Date().toISOString()}  `,
      `Pages: ${pages.length}`,
      '',
      '| Title | Workspace | Type | Status | Path |',
      '| --- | --- | --- | --- | --- |',
    ];

    for (const p of pages) {
      indexLines.push(
        `| [${p.frontmatter.title}](${p.pagePath}) | ${p.frontmatter.workspace} | ${p.frontmatter.page_type} | ${p.frontmatter.status} | \`${p.pagePath}\` |`,
      );
      for (const assetPath of extractReferencedAssetPaths(p.body, this.assetUrlOptions())) {
        referencedAssets.add(assetPath);
      }
      const portableMd = rewriteAssetUrlsForExport(p.raw, p.pagePath, this.assetUrlOptions());
      const mtime = Number.isNaN(Date.parse(p.frontmatter.updated_at))
        ? undefined
        : new Date(p.frontmatter.updated_at);
      entries.push({
        name: p.pagePath,
        data: Buffer.from(portableMd, 'utf8'),
        mtime,
      });
    }

    entries.unshift({
      name: 'INDEX.md',
      data: Buffer.from(`${indexLines.join('\n')}\n`, 'utf8'),
    });

    let assetCount = 0;
    for (const assetPath of [...referencedAssets].sort()) {
      const ws = inferWorkspaceFromAssetPath(assetPath);
      if (!this.canRead(principal, ws) || !this.canReadAssetOf(principal, assetPath, ws)) {
        continue;
      }
      try {
        const asset = await this.store.readAssetFile(assetPath);
        assertWithinCap(asset.size);
        entries.push({
          name: asset.assetPath,
          data: asset.buffer,
        });
        assetCount += 1;
      } catch (err) {
        if (!(err instanceof NotFoundError)) throw err;
      }
    }

    const zipBuf = await buildZipArchive(entries);
    return {
      filename: `distral-${scopeLabel}-export.zip`,
      content_type: 'application/zip',
      data: zipBuf,
      page_count: pages.length,
      asset_count: assetCount,
    };
  }

  /**
   * Returns the workspace policy's current automatic doc-sync mode.
   */
  async getAutoSyncMode(): Promise<AutoSyncMode> {
    const policy = await this.policy.loadWorkspacePolicy();
    return policy.auto_sync_mode;
  }

  /**
   * Updates `auto_sync_mode` in `_schema/workspace-policy.yaml` atomically in Git.
   */
  async updateAutoSyncMode(
    principal: AuthPrincipal,
    mode: AutoSyncMode,
    actor: string,
    client: string,
  ): Promise<AutoSyncMode> {
    this.policy.assertScope(principal, 'admin');
    return this.store.withWriteLock(async () => {
      const raw = await this.store.readRawRepoFile('_schema/workspace-policy.yaml');
      const parsed = YAML.parse(raw);
      const next = WorkspacePolicySchema.parse({
        ...(parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {}),
        auto_sync_mode: mode,
      });
      await this.store.commitFilesAtomic(
        [{ relPath: '_schema/workspace-policy.yaml', content: YAML.stringify(next) }],
        {
          operation: 'update',
          summary: `Set auto_sync_mode to ${mode}`,
          actor,
          subject: principal.subject,
          client,
          pageIds: ['_schema/workspace-policy.yaml'],
          intent: `Set workspace auto_sync_mode to ${mode}`,
          sources: [],
        },
      );
      return next.auto_sync_mode;
    });
  }

  /**
   * Returns workspace auto-sync mode plus how many active pages have `code_paths` mapped.
   */
  async getSyncStatus(
    principal: AuthPrincipal,
    workspace?: string,
  ): Promise<{ auto_sync_mode: AutoSyncMode; mapped_pages: number; total_pages: number }> {
    this.policy.assertScope(principal, 'knowledge:read');
    if (workspace) {
      this.policy.assertWorkspaceAccess(principal, workspace, 'each page');
    }
    const auto_sync_mode = await this.getAutoSyncMode();
    const readable = this.policy.readableBy(principal);
    const mapped_pages = this.index
      .listActivePagesWithCodePaths(principal.workspaces, workspace)
      .filter(readable).length;
    const total_pages = this.visiblePages(principal)
      .filter(
        (p) =>
          p.status !== 'superseded' &&
          p.status !== 'archived' &&
          (!workspace || p.workspace === workspace),
      ).length;
    return { auto_sync_mode, mapped_pages, total_pages };
  }

  /**
   * Finds active canonical pages impacted by changed code/repo files.
   * Pass 1 deterministically matches frontmatter `code_paths` globs; Pass 2 optionally
   * falls back to hybrid search on meaningful file/repo path terms.
   */
  async findAffectedPages(
    principal: AuthPrincipal,
    input: {
      files: string[];
      repo?: string;
      workspace?: string;
      limit?: number;
      include_search_fallback?: boolean | 'auto';
      include_ontology_relations?: boolean;
    },
  ): Promise<{
    auto_sync_mode: AutoSyncMode;
    repo: string | null;
    files_checked: number;
    mapped_pages_count: number;
    affected: Array<{
      page_path: string;
      page_id: string;
      title: string;
      workspace: string;
      page_type: string;
      revision: string;
      matched_by: 'code_path' | 'ontology_relation' | 'search';
      matched_patterns: string[];
      matched_files: string[];
      relation?: string;
      via_page?: string;
    }>;
  }> {
    this.policy.assertScope(principal, 'knowledge:read');
    if (input.workspace) {
      this.policy.assertWorkspaceAccess(principal, input.workspace, 'each page');
    }
    const policy = await this.policy.loadWorkspacePolicy();
    const limit = Math.min(25, Math.max(1, input.limit ?? 8));
    const files = [...new Set(input.files.map((f) => f.trim()).filter(Boolean))];

    const codePathPages = this.index
      .listActivePagesWithCodePaths(principal.workspaces, input.workspace)
      .filter(this.policy.readableBy(principal));

    const exactMatches: Array<{
      page_path: string;
      page_id: string;
      title: string;
      workspace: string;
      page_type: string;
      revision: string;
      updated_at: string;
      matched_by: 'code_path';
      matched_patterns: string[];
      matched_files: string[];
    }> = [];

    for (const page of codePathPages) {
      const matchedPatterns = new Set<string>();
      const matchedFiles = new Set<string>();
      for (const pattern of page.code_paths) {
        for (const file of files) {
          if (matchCodePathPattern(pattern, file, input.repo)) {
            matchedPatterns.add(pattern);
            matchedFiles.add(file);
          }
        }
      }
      if (matchedFiles.size > 0) {
        exactMatches.push({
          page_path: page.path,
          page_id: page.page_id,
          title: page.title,
          workspace: page.workspace,
          page_type: page.page_type,
          revision: page.revision,
          updated_at: page.updated_at,
          matched_by: 'code_path',
          matched_patterns: [...matchedPatterns],
          matched_files: [...matchedFiles],
        });
      }
    }

    exactMatches.sort(
      (a, b) =>
        b.matched_files.length - a.matched_files.length ||
        b.updated_at.localeCompare(a.updated_at),
    );

    const seen = new Set(exactMatches.map((m) => m.page_path));
    const affected: Array<{
      page_path: string;
      page_id: string;
      title: string;
      workspace: string;
      page_type: string;
      revision: string;
      matched_by: 'code_path' | 'ontology_relation' | 'search';
      matched_patterns: string[];
      matched_files: string[];
      relation?: string;
      via_page?: string;
    }> = exactMatches.map(({ updated_at: _u, ...rest }) => rest);

    // Pass 1.5: 1-hop typed ontology relation blast radius (incoming `rel:*` links).
    if (input.include_ontology_relations !== false && exactMatches.length > 0 && affected.length < limit) {
      const activeByPath = new Map(
        this.visiblePages(principal)
          .filter((p) => p.status === 'active' && (!input.workspace || p.workspace === input.workspace))
          .map((p) => [p.path, p]),
      );
      for (const origin of exactMatches) {
        if (affected.length >= limit) break;
        const backlinks = this.index.getBacklinks(origin.page_path, origin.page_id);
        for (const link of backlinks) {
          if (!link.link_type.startsWith('rel:')) continue;
          if (seen.has(link.source_path)) continue;
          const target = activeByPath.get(link.source_path);
          if (!target) continue;
          seen.add(target.path);
          affected.push({
            page_path: target.path,
            page_id: target.page_id,
            title: target.title,
            workspace: target.workspace,
            page_type: target.page_type,
            revision: target.revision,
            matched_by: 'ontology_relation',
            matched_patterns: [],
            matched_files: origin.matched_files,
            relation: link.link_type.slice(4),
            via_page: origin.page_path,
          });
          if (affected.length >= limit) break;
        }
      }
    }

    const shouldFallback =
      input.include_search_fallback === 'auto'
        ? codePathPages.length === 0
        : input.include_search_fallback !== false;
    if (shouldFallback && affected.length < limit && files.length > 0) {
      const terms = extractSearchTermsFromFiles(files, input.repo);
      if (terms.length > 0) {
        const hits = await this.index.search({
          query: terms.join(' '),
          limit,
          allowedWorkspaces: principal.workspaces,
          workspace: input.workspace,
          includeRaw: false,
          readable: this.policy.indexFilter(principal),
          defaultReviewIntervalDays: policy.default_review_interval_days,
        });
        for (const hit of hits) {
          if (seen.has(hit.page_path)) continue;
          if (hit.status !== 'active' || hit.superseded_by) continue;
          seen.add(hit.page_path);
          affected.push({
            page_path: hit.page_path,
            page_id: hit.page_id,
            title: hit.title,
            workspace: hit.workspace,
            page_type: hit.page_type,
            revision: hit.revision,
            matched_by: 'search',
            matched_patterns: [],
            matched_files: [],
          });
          if (affected.length >= limit) break;
        }
      }
    }

    return {
      auto_sync_mode: policy.auto_sync_mode,
      repo: input.repo ?? null,
      files_checked: files.length,
      mapped_pages_count: codePathPages.length,
      affected: affected.slice(0, limit),
    };
  }
}
