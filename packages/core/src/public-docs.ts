import YAML from 'yaml';
import {
  ApiNavigationSchema,
  DEFAULT_REVIEW_INTERVAL_DAYS,
  NotFoundError,
  PageFrontmatterSchema,
  deriveVerificationStatus,
  evaluatePageFreshness,
  inferZoneFromPath,
  normalizeAssetPath,
  normalizeSpecFilePath,
  normalizeWikiPath,
  type ApiNavigation,
  type AuthPrincipal,
  type PageFrontmatter,
  type VerificationStatus,
} from '@distral/shared';
import { extractReferencedAssetPaths } from './exporter.js';
import type { KnowledgeService } from './knowledge-service.js';
import { renderSpecOperation, type RenderedOperation } from './openapi-renderer.js';

export interface PublicNavGroup {
  title: string;
  pages: Array<{
    page_path: string;
    page_id: string;
    title: string;
    workspace: string;
    zone: 'wiki' | 'docs';
    section: string;
    api_version?: string;
    method?: string;
    api_path?: string;
    raw_url: string;
  }>;
}

export interface PublicPagePayload {
  page_path: string;
  page_id: string;
  title: string;
  workspace: string;
  zone: 'wiki' | 'docs';
  page_type: string;
  tags: string[];
  updated_at: string;
  revision: string;
  verification_status: VerificationStatus;
  content_markdown: string;
  dev_docs?: PageFrontmatter['dev_docs'];
  openapi_operation?: RenderedOperation;
  raw_url: string;
}

/** Internal read-only principal scoped strictly inside `PublicDocsService`, which filters visibility === 'public' && status === 'active'. */
const PUBLIC_INTERNAL_PRINCIPAL: AuthPrincipal = {
  subject: 'public-docs',
  clientId: 'public-docs',
  scopes: ['knowledge:read'],
  workspaces: ['*'],
  authType: 'pat',
  actorType: 'agent',
};

/**
 * Serves public documentation collections (`visibility: public` + `status: active`).
 * Hard security boundary: private pages, drafts, archived/superseded/trashed pages,
 * and `raw/` captures are never exposed via navigation, search, `/llms.txt`, raw `.md`,
 * assets, OpenAPI endpoints, or `/public/mcp`.
 */
export class PublicDocsService {
  constructor(
    private readonly knowledge: KnowledgeService,
    private readonly baseUrl = '',
  ) {}

  private isPublicActive(fm: PageFrontmatter): boolean {
    return fm.visibility === 'public' && fm.status === 'active';
  }

  private async defaultInterval(): Promise<number> {
    try {
      return (await this.knowledge.policy.loadWorkspacePolicy()).default_review_interval_days;
    } catch {
      return DEFAULT_REVIEW_INTERVAL_DAYS;
    }
  }

  async loadApiNavigation(): Promise<ApiNavigation | null> {
    try {
      const raw = await this.knowledge.store.readRawRepoFile('_schema/api-navigation.yaml');
      const parsed = ApiNavigationSchema.safeParse(YAML.parse(raw));
      return parsed.success ? parsed.data : null;
    } catch {
      return null;
    }
  }

  /** Lists all active public pages, optionally filtered to a single workspace. */
  async listPublicPages(workspace?: string): Promise<Array<{
    page_path: string;
    page_id: string;
    title: string;
    workspace: string;
    zone: 'wiki' | 'docs';
    page_type: string;
    tags: string[];
    section: string;
    updated_at: string;
    revision: string;
    llms_include: boolean;
    dev_docs?: PageFrontmatter['dev_docs'];
    raw_url: string;
    frontmatter: PageFrontmatter;
  }>> {
    const rows = this.knowledge.index.listIndexedPagesWithFrontmatter(['*']);
    const out = [];
    for (const r of rows) {
      if (workspace && r.workspace !== workspace) continue;
      const parsed = PageFrontmatterSchema.safeParse(JSON.parse(r.frontmatter_json));
      if (!parsed.success) continue;
      const fm = parsed.data;
      if (!this.isPublicActive(fm)) continue;
      const zone = fm.zone ?? inferZoneFromPath(r.path);
      const section = fm.dev_docs?.section ?? (zone === 'docs' ? 'Documentation' : fm.workspace);
      out.push({
        page_path: r.path,
        page_id: fm.id,
        title: fm.title,
        workspace: r.workspace,
        zone,
        page_type: fm.page_type,
        tags: fm.tags,
        section,
        updated_at: fm.updated_at,
        revision: r.revision,
        llms_include: fm.dev_docs?.llms_include !== false,
        dev_docs: fm.dev_docs,
        raw_url: `/public/raw/${r.path}`,
        frontmatter: fm,
      });
    }
    return out;
  }

  async getNavigation(workspace?: string): Promise<{
    title: string;
    description: string | null;
    groups: PublicNavGroup[];
    llms_txt_url: string;
    llms_full_url: string;
    mcp_url: string;
  }> {
    const [nav, pages] = await Promise.all([
      this.loadApiNavigation(),
      this.listPublicPages(workspace),
    ]);
    const byPath = new Map(pages.map((p) => [p.page_path, p]));
    const placed = new Set<string>();
    const groups: PublicNavGroup[] = [];

    if (nav && nav.groups.length > 0) {
      for (const g of nav.groups) {
        const items: PublicNavGroup['pages'] = [];
        for (const ref of g.pages) {
          let norm = ref;
          try {
            norm = normalizeWikiPath(ref);
          } catch {
            continue;
          }
          const page = byPath.get(norm);
          if (!page || placed.has(page.page_path)) continue;
          placed.add(page.page_path);
          items.push({
            page_path: page.page_path,
            page_id: page.page_id,
            title: page.title,
            workspace: page.workspace,
            zone: page.zone,
            section: g.title,
            api_version: page.dev_docs?.version,
            method: page.dev_docs?.method,
            api_path: page.dev_docs?.path,
            raw_url: page.raw_url,
          });
        }
        if (items.length > 0) groups.push({ title: g.title, pages: items });
      }
    }

    const bySection = new Map<string, PublicNavGroup['pages']>();
    for (const page of pages) {
      if (placed.has(page.page_path)) continue;
      const list = bySection.get(page.section) ?? [];
      list.push({
        page_path: page.page_path,
        page_id: page.page_id,
        title: page.title,
        workspace: page.workspace,
        zone: page.zone,
        section: page.section,
        api_version: page.dev_docs?.version,
        method: page.dev_docs?.method,
        api_path: page.dev_docs?.path,
        raw_url: page.raw_url,
      });
      bySection.set(page.section, list);
    }
    for (const [title, list] of bySection) {
      groups.push({ title, pages: list });
    }

    const prefix = workspace ? `/public/${encodeURIComponent(workspace)}` : '';
    return {
      title: nav?.title ?? (workspace ? `${workspace} Docs` : 'Documentation'),
      description: nav?.description ?? null,
      groups,
      llms_txt_url: `${prefix}/llms.txt`,
      llms_full_url: `${prefix}/llms-full.txt`,
      mcp_url: workspace ? `/public/${encodeURIComponent(workspace)}/mcp` : '/public/mcp',
    };
  }

  async readPublicPage(rawPath: string, workspace?: string): Promise<PublicPagePayload> {
    let normalized: string;
    try {
      normalized = normalizeWikiPath(rawPath);
    } catch {
      throw new NotFoundError('Public page not found');
    }
    const stored = await this.knowledge.store.readPageFile(normalized).catch(() => {
      throw new NotFoundError('Public page not found');
    });
    if (!this.isPublicActive(stored.frontmatter)) {
      throw new NotFoundError('Public page not found');
    }
    if (workspace && stored.frontmatter.workspace !== workspace) {
      throw new NotFoundError('Public page not found');
    }
    const interval = await this.defaultInterval();
    const freshness = evaluatePageFreshness(stored.frontmatter, interval);
    let openapi_operation: RenderedOperation | undefined;
    if (
      stored.frontmatter.dev_docs?.spec_source &&
      (stored.frontmatter.dev_docs.operation_id ||
        (stored.frontmatter.dev_docs.method && stored.frontmatter.dev_docs.path))
    ) {
      try {
        const spec = await this.knowledge.store.readSpecFile(stored.frontmatter.dev_docs.spec_source);
        openapi_operation = renderSpecOperation(spec.content, {
          operation_id: stored.frontmatter.dev_docs.operation_id,
          method: stored.frontmatter.dev_docs.method,
          path: stored.frontmatter.dev_docs.path,
        });
      } catch {
        // Leave prose readable if spec is missing or broken.
      }
    }
    // Rewrite internal asset URLs to public asset endpoint so images render unauthenticated.
    const rewrittenBody = stored.body.replaceAll('/api/assets/', '/public/api/assets/');
    return {
      page_path: stored.pagePath,
      page_id: stored.frontmatter.id,
      title: stored.frontmatter.title,
      workspace: stored.frontmatter.workspace,
      zone: stored.frontmatter.zone ?? inferZoneFromPath(stored.pagePath),
      page_type: stored.frontmatter.page_type,
      tags: stored.frontmatter.tags,
      updated_at: stored.frontmatter.updated_at,
      revision: stored.revision,
      verification_status: deriveVerificationStatus(freshness, false),
      content_markdown: rewrittenBody,
      ...(stored.frontmatter.dev_docs ? { dev_docs: stored.frontmatter.dev_docs } : {}),
      ...(openapi_operation ? { openapi_operation } : {}),
      raw_url: `/public/raw/${stored.pagePath}`,
    };
  }

  async searchPublic(query: string, workspace?: string, limit = 15) {
    const hits = await this.knowledge.index.search({
      query,
      limit,
      allowedWorkspaces: workspace ? [workspace] : ['*'],
      workspace,
      visibility: 'public',
      includeRaw: false,
      defaultReviewIntervalDays: await this.defaultInterval(),
    });
    return hits.filter((h) => h.status === 'active');
  }

  async readPublicAsset(assetPath: string): Promise<{
    buffer: Buffer;
    mime_type: string;
    size_bytes: number;
    asset_path: string;
  }> {
    let normalized: string;
    try {
      normalized = normalizeAssetPath(assetPath);
    } catch {
      throw new NotFoundError('Asset not found');
    }
    // Only assets referenced by at least one active public page are served publicly.
    const pages = await this.listPublicPages();
    let referenced = false;
    for (const p of pages) {
      const stored = await this.knowledge.store.readPageFile(p.page_path).catch(() => null);
      if (!stored) continue;
      const refs = extractReferencedAssetPaths(stored.body, this.knowledge.assetOptions());
      if (refs.includes(normalized)) {
        referenced = true;
        break;
      }
    }
    if (!referenced) throw new NotFoundError('Asset not found');
    return this.knowledge.readAsset(PUBLIC_INTERNAL_PRINCIPAL, normalized);
  }

  async readPublicOpenApiOperation(params: {
    spec_source: string;
    operation_id?: string;
    method?: string;
    path?: string;
  }): Promise<RenderedOperation> {
    const specNorm = normalizeSpecFilePath(params.spec_source);
    // Spec must be referenced by at least one active public page.
    const pages = await this.listPublicPages();
    const allowed = pages.some((p) => {
      if (!p.dev_docs?.spec_source) return false;
      try {
        return normalizeSpecFilePath(p.dev_docs.spec_source) === specNorm;
      } catch {
        return false;
      }
    });
    if (!allowed) throw new NotFoundError('OpenAPI specification is not published');
    const spec = await this.knowledge.store.readSpecFile(specNorm);
    return renderSpecOperation(spec.content, params);
  }

  async buildLlmsTxt(workspace?: string): Promise<string> {
    const nav = await this.getNavigation(workspace);
    const pages = (await this.listPublicPages(workspace)).filter((p) => p.llms_include);
    const allowedPaths = new Set(pages.map((p) => p.page_path));
    const lines: string[] = [`# ${nav.title}`];
    if (nav.description) lines.push('', `> ${nav.description}`);
    const origin = this.baseUrl.replace(/\/+$/, '');
    for (const group of nav.groups) {
      const groupPages = group.pages.filter((p) => allowedPaths.has(p.page_path));
      if (groupPages.length === 0) continue;
      lines.push('', `## ${group.title}`);
      for (const p of groupPages) {
        const url = `${origin}${p.raw_url}`;
        const note = p.method && p.api_path ? ` — \`${p.method} ${p.api_path}\`` : '';
        lines.push(`- [${p.title}](${url})${note}`);
      }
    }
    return `${lines.join('\n')}\n`;
  }

  async buildLlmsFullTxt(workspace?: string): Promise<string> {
    const pages = (await this.listPublicPages(workspace)).filter((p) => p.llms_include);
    const interval = await this.defaultInterval();
    const parts: string[] = [];
    for (const meta of pages) {
      const stored = await this.knowledge.store.readPageFile(meta.page_path).catch(() => null);
      if (!stored || !this.isPublicActive(stored.frontmatter)) continue;
      const status = deriveVerificationStatus(evaluatePageFreshness(stored.frontmatter, interval), false);
      parts.push(
        `---\npage_path: ${meta.page_path}\nrevision: ${stored.revision}\nverification_status: ${status}\n---\n\n${stored.body.trim()}`,
      );
    }
    return `${parts.join('\n\n')}\n`;
  }
}
