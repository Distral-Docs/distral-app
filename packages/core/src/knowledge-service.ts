import {
  ConflictError,
  DistralError,
  HumanLockViolationError,
  OntologyViolationError,
  PolicyError,
  ValidationError,
  derivePageIdFromPath,
  inferWorkspaceFromPath,
  normalizeWikiPath,
  serializeCanonicalMarkdown,
  validateHumanLocksPreserved,
  type AuthPrincipal,
  type AuthorizationBasis,
  type PageFrontmatter,
  type PageStatus,
  type PageType,
  type PropertyValue,
  type SourceRef,
  type TypedRelation,
  type SupersededDecision,
} from '@distral/shared';
import type { AuditRecord, AuditStore } from './audit-store.js';
import type { GitKnowledgeStore, RemoteSyncResult, RevisionDetail, RevisionSummary } from './git-store.js';
import { describeOntology, validateAgainstOntology, type OntologyIssue } from './ontology.js';
import { PolicyEngine } from './policy.js';
import type { LinkRecord, SearchHit, SearchIndex } from './search-index.js';

export interface SearchKnowledgeInput {
  query: string;
  limit?: number;
  workspace?: string;
  tags?: string[];
  page_type?: PageType;
  include_raw?: boolean;
}

export interface ReadPageInput {
  page_path?: string;
  page_id?: string;
  include_backlinks?: boolean;
  include_recent_revisions?: boolean;
}

export interface ListPagesInput {
  root_path?: string;
  workspace?: string;
  max_depth?: number;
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
  /** Typed properties, checked against _schema/ontology.yaml. */
  properties?: Record<string, PropertyValue>;
  /** Typed relations to other pages, checked against _schema/ontology.yaml. */
  relations?: TypedRelation[];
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
  /** Replaces the page's typed properties when given. */
  properties?: Record<string, PropertyValue>;
  /** Replaces the page's typed relations when given. */
  relations?: TypedRelation[];
  superseded_decisions?: SupersededDecision[];
  actor: string;
  client: string;
  authorization_basis: AuthorizationBasis;
  change_summary?: string;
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
    input
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60) || 'capture'
  );
}

export class KnowledgeService {
  readonly store: GitKnowledgeStore;
  readonly index: SearchIndex;
  readonly audit: AuditStore;
  readonly policy: PolicyEngine;

  constructor(deps: {
    store: GitKnowledgeStore;
    index: SearchIndex;
    audit: AuditStore;
  }) {
    this.store = deps.store;
    this.index = deps.index;
    this.audit = deps.audit;
    this.policy = new PolicyEngine(deps.store);
  }

  async init(): Promise<void> {
    await this.store.init();
    this.index.init();
    this.audit.init();
    const existing = this.index.listIndexedPages(['*']);
    if (existing.length === 0) {
      await this.index.rebuildFromStore(this.store);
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

  async searchKnowledge(
    principal: AuthPrincipal,
    input: SearchKnowledgeInput,
  ): Promise<{ hits: SearchHit[]; total: number }> {
    this.policy.assertScope(principal, 'knowledge:read');
    if (input.workspace) {
      this.policy.assertWorkspaceAccess(principal, input.workspace);
    }

    const hits = await this.index.search({
      query: input.query,
      limit: input.limit,
      allowedWorkspaces: principal.workspaces,
      workspace: input.workspace,
      tags: input.tags,
      pageType: input.page_type,
      includeRaw: input.include_raw,
    });

    return {
      hits,
      total: hits.length,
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
  }> {
    this.policy.assertScope(principal, 'knowledge:read');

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

    const page = await this.store.readPageFile(targetPath);
    const workspace =
      page.frontmatter.workspace || inferWorkspaceFromPath(page.pagePath, 'default');
    this.policy.assertWorkspaceAccess(principal, workspace);

    const includeBacklinks = input.include_backlinks !== false;
    const backlinks = includeBacklinks
      ? this.index.getBacklinks(page.pagePath, page.frontmatter.id).filter((bl) => {
          if (principal.workspaces.includes('*')) return true;
          const ws = inferWorkspaceFromPath(bl.source_path, 'default');
          return principal.workspaces.includes(ws);
        })
      : [];

    const outgoing_links = this.index.getOutgoingLinks(page.pagePath);
    const recent_revisions = input.include_recent_revisions
      ? await this.store.listRevisions({ pagePath: page.pagePath, limit: 10 })
      : undefined;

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
    };
  }

  async listPages(
    principal: AuthPrincipal,
    input: ListPagesInput = {},
  ): Promise<{ root_path: string; pages: PageTreeNode[]; total_pages: number }> {
    this.policy.assertScope(principal, 'knowledge:read');
    if (input.workspace) {
      this.policy.assertWorkspaceAccess(principal, input.workspace);
    }

    const rootPrefix = input.root_path
      ? input.root_path.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
      : 'wiki';
    if (rootPrefix !== 'wiki' && !rootPrefix.startsWith('wiki/')) {
      throw new ValidationError(`root_path "${input.root_path}" must be under wiki/`);
    }

    const indexed = this.index.listIndexedPages(principal.workspaces).filter((p) => {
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
    };
  }

  /**
   * What a writer needs to know before writing: page types, typed properties,
   * relations, workspaces and tags. Agents read this instead of guessing.
   */
  async getSchema(principal: AuthPrincipal) {
    this.policy.assertScope(principal, 'knowledge:read');
    const [policy, taxonomy, ontology] = await Promise.all([
      this.policy.loadWorkspacePolicy(),
      this.policy.loadTaxonomy(),
      this.policy.loadOntology(),
    ]);
    const workspaces = taxonomy.workspaces.filter(
      (w) => principal.workspaces.includes('*') || principal.workspaces.includes(w.slug),
    );
    return {
      allowed_page_types: policy.allowed_page_types,
      workspaces,
      tags: taxonomy.tags,
      naming_conventions: taxonomy.naming_conventions,
      ontology,
      ontology_summary: ontology ? describeOntology(ontology) : null,
      how_to_use:
        'Pass typed data on create_page / update_page as properties: { name: value } and relations: [{ rel, to }], ' +
        'where to is a wiki path or page id. A write that breaks the ontology fails with ONTOLOGY_VIOLATION and lists the allowed values.',
    };
  }

  /** Finds a relation target the caller may read; pages in other workspaces count as missing. */
  private relationResolver(principal: AuthPrincipal) {
    return (ref: string) => {
      const found = this.index.findPage(ref);
      if (!found) return null;
      if (!principal.workspaces.includes('*') && !principal.workspaces.includes(found.workspace)) return null;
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
  ): Promise<{ has_ontology: boolean; enforcement: 'reject' | 'warn' | null; issues: OntologyIssue[] }> {
    this.policy.assertScope(principal, 'knowledge:read');
    const ontology = await this.policy.loadOntology();
    if (!ontology) return { has_ontology: false, enforcement: null, issues: [] };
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
    return { has_ontology: true, enforcement: ontology.enforcement, issues };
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
    const visible = this.index.listIndexedPages(principal.workspaces);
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
      // Exists but outside the caller's workspaces: say nothing about it.
      return this.index.findPage(target) ? 'hidden' : null;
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

  /**
   * Checks a page against the ontology. Throws when enforcement is "reject";
   * returns the issues as warnings when it is "warn". No ontology file, no check.
   */
  private async checkOntology(
    principal: AuthPrincipal,
    frontmatter: PageFrontmatter,
    body: string,
    pagePath: string,
  ): Promise<OntologyIssue[]> {
    const ontology = await this.policy.loadOntology();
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
  }> {
    this.policy.assertScope(principal, 'knowledge:write');
    const normalizedPath = normalizeWikiPath(input.page_path);
    const policy = await this.policy.loadWorkspacePolicy();
    const workspace =
      input.workspace || inferWorkspaceFromPath(normalizedPath, policy.default_workspace);

    this.policy.assertWorkspaceAccess(principal, workspace);
    this.policy.assertMutationAuthorization(
      principal,
      policy,
      'create',
      workspace,
      input.authorization_basis,
    );

    const pageType = input.page_type ?? 'note';
    if (!policy.allowed_page_types.includes(pageType)) {
      throw new ValidationError(`Page type "${pageType}" is not enabled in workspace policy`);
    }

    const pageId = input.page_id ?? derivePageIdFromPath(normalizedPath);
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

      const existingById = this.index.findPageById(pageId);
      if (existingById) {
        throw new ValidationError(`Page ID "${pageId}" already exists at ${existingById.path}`);
      }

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
        supersedes: [],
        superseded_by: null,
        superseded_decisions: [],
        properties: input.properties ?? {},
        relations: this.normalizeRelations(input.relations ?? []),
        last_modified_by: {
          actor: input.actor,
          client: input.client,
          ...(taskRef ? { task_ref: taskRef } : {}),
        },
      };

      const ontologyWarnings = await this.checkOntology(principal, frontmatter, input.content_markdown, normalizedPath);
      const raw = serializeCanonicalMarkdown(frontmatter, input.content_markdown);
      const summary = input.change_summary || `Create ${normalizedPath} (${input.title})`;

      const committed = await this.store.commitFilesAtomic(
        [{ relPath: normalizedPath, content: raw }],
        {
          operation: 'create',
          summary,
          actor: input.actor,
          client: input.client,
          pageIds: [pageId],
          intent: intentSummary,
          sources: frontmatter.sources,
        },
      );

      const saved = await this.store.readPageFile(normalizedPath);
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

      return {
        page_id: pageId,
        page_path: normalizedPath,
        revision: committed.commitSha,
        content_hash: saved.contentHash,
        changed_files: committed.changedFiles,
        change_summary: summary,
        ...(ontologyWarnings.length > 0 ? { ontology_warnings: ontologyWarnings } : {}),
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
  }> {
    this.policy.assertScope(principal, 'knowledge:write');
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

      this.policy.assertWorkspaceAccess(principal, workspace);
      this.policy.assertMutationAuthorization(
        principal,
        policy,
        'update',
        workspace,
        input.authorization_basis,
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

      if (policy.enforce_human_locks && principal.actorType !== 'human') {
        const lockCheck = validateHumanLocksPreserved(current.body, input.content_markdown);
        if (!lockCheck.valid) {
          throw new HumanLockViolationError(
            `Update modifies or removes ${lockCheck.violatedBlocks.length} <!-- human:lock --> protected section(s). Preserve locked blocks verbatim.`,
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
      const nextFrontmatter: PageFrontmatter = {
        ...current.frontmatter,
        title: input.title ?? current.frontmatter.title,
        page_type: nextPageType,
        status: input.status ?? current.frontmatter.status,
        tags: input.tags ?? current.frontmatter.tags,
        updated_at: now,
        sources: mergedSources,
        related: input.related
          ? input.related.map((p) => normalizeWikiPath(p))
          : current.frontmatter.related,
        superseded_decisions: mergedSupersededDecisions,
        properties: input.properties ?? current.frontmatter.properties,
        relations: input.relations ? this.normalizeRelations(input.relations) : current.frontmatter.relations,
        last_modified_by: {
          actor: input.actor,
          client: input.client,
          ...(taskRef ? { task_ref: taskRef } : {}),
        },
      };

      const ontologyWarnings = await this.checkOntology(principal, nextFrontmatter, input.content_markdown, normalizedPath);
      const raw = serializeCanonicalMarkdown(nextFrontmatter, input.content_markdown);
      const summary = input.change_summary || `Update ${normalizedPath}`;

      const committed = await this.store.commitFilesAtomic(
        [{ relPath: normalizedPath, content: raw }],
        {
          operation: 'update',
          summary,
          actor: input.actor,
          client: input.client,
          pageIds: [current.frontmatter.id],
          intent: intentSummary,
          sources: mergedSources,
        },
      );

      const saved = await this.store.readPageFile(normalizedPath);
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

      return {
        page_id: saved.frontmatter.id,
        page_path: normalizedPath,
        revision: committed.commitSha,
        content_hash: saved.contentHash,
        changed_files: committed.changedFiles,
        change_summary: summary,
        ...(ontologyWarnings.length > 0 ? { ontology_warnings: ontologyWarnings } : {}),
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

      this.policy.assertWorkspaceAccess(principal, sourceWs);
      this.policy.assertWorkspaceAccess(principal, targetWs);

      const policyOp = input.action === 'supersede' ? 'supersede' : 'link';
      this.policy.assertMutationAuthorization(
        principal,
        policy,
        policyOp,
        sourceWs,
        input.authorization_basis,
      );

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
        client: input.client,
        pageIds: changedPageIds,
        intent: intentSummary,
        sources: input.sources,
      });

      for (const write of writes) {
        const saved = await this.store.readPageFile(write.relPath);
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

  async getRevision(
    principal: AuthPrincipal,
    input: GetRevisionInput,
  ): Promise<
    | { mode: 'detail'; revision: RevisionDetail; audit_records: AuditRecord[] }
    | { mode: 'list'; revisions: RevisionSummary[] }
  > {
    this.policy.assertScope(principal, 'knowledge:read');

    if (input.commit_sha) {
      const detail = await this.store.getRevision(input.commit_sha);
      if (!principal.workspaces.includes('*')) {
        const accessibleWikiFiles = detail.changedFiles.filter((f) => {
          if (!f.startsWith('wiki/')) return false;
          const ws = inferWorkspaceFromPath(f, 'default');
          return principal.workspaces.includes(ws);
        });
        if (accessibleWikiFiles.length === 0 && detail.changedFiles.some((f) => f.startsWith('wiki/'))) {
          throw new DistralError(
            'WORKSPACE_FORBIDDEN',
            'Principal does not have workspace access to this revision.',
            403,
          );
        }
      }
      const audit_records = this.audit.query({ commitSha: detail.commitSha });
      return { mode: 'detail', revision: detail, audit_records };
    }

    if (input.page_path) {
      const page = await this.store.readPageFile(input.page_path);
      const ws = page.frontmatter.workspace || inferWorkspaceFromPath(page.pagePath, 'default');
      this.policy.assertWorkspaceAccess(principal, ws);
      const revisions = await this.store.listRevisions({
        pagePath: page.pagePath,
        limit: input.limit,
      });
      return { mode: 'list', revisions };
    }

    const revisions = await this.store.listRevisions({ limit: input.limit });
    const filtered = principal.workspaces.includes('*')
      ? revisions
      : revisions.filter((rev) =>
          rev.changedFiles.some(
            (f) => f.startsWith('wiki/') && principal.workspaces.includes(inferWorkspaceFromPath(f, 'default')),
          ),
        );
    return { mode: 'list', revisions: filtered };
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

    const doc = [
      `# ${input.topic}`,
      '',
      `Captured-At: ${now.toISOString()}`,
      `Workspace: ${workspace}`,
      `Actor: ${input.actor}`,
      `Source-Client: ${input.source_client}`,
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
}
