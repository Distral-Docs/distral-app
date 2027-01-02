import YAML from 'yaml';
import {
  ApiNavigationSchema,
  NotFoundError,
  PageFrontmatterSchema,
  extractOpenApiRefs,
  inferZoneFromPath,
  normalizeAssetPath,
  normalizeSpecFilePath,
  normalizeWikiPath,
  trimCharEnd,
  type ApiNavigation,
  type AuthPrincipal,
  type OpenApiRef,
  type PageFrontmatter,
  type PageZone,
} from '@distral/shared';
import { mapAssetUrls } from './exporter.js';
import type { KnowledgeService } from './knowledge-service.js';
import { renderSpecOperation, type RenderedOperation } from './openapi-renderer.js';

/** What anyone may know about a public page: nothing here names its authors, sources or history. */
export interface PublicPageSummary {
  page_path: string;
  title: string;
  workspace: string;
  zone: PageZone;
  section: string;
  api_version?: string;
  method?: string;
  api_path?: string;
  raw_url: string;
}

export interface PublicNavGroup {
  title: string;
  pages: PublicPageSummary[];
}

export interface PublicPagePayload extends PublicPageSummary {
  updated_at: string;
  revision: string;
  content_markdown: string;
  openapi_operation?: RenderedOperation;
}

/** What the public pages say, as of one set of revisions. */
interface PublishedContent {
  key: string;
  /** Images the pages show: nothing else under `assets/` is served. */
  assets: Set<string>;
  /** API operations the pages show: no other part of an OpenAPI file is served. */
  operations: Set<string>;
}

const NOT_FOUND = 'This page does not exist or is not public.';

/** Reads images for `PublicDocsService`, which has already checked that a public page shows them. */
const PUBLIC_READER: AuthPrincipal = {
  subject: 'public-docs',
  clientId: 'public-docs',
  scopes: ['knowledge:read'],
  workspaces: ['*'],
  authType: 'pat',
  actorType: 'agent',
};

function operationKey(ref: OpenApiRef): string | null {
  try {
    return JSON.stringify([
      normalizeSpecFilePath(ref.spec_source),
      ref.operation_id ?? null,
      ref.operation_id ? null : (ref.method?.toUpperCase() ?? null),
      ref.operation_id ? null : (ref.path ?? null),
    ]);
  } catch {
    return null;
  }
}

/** The operation a page documents in its own fields, if it names one. */
function operationOf(fm: PageFrontmatter): OpenApiRef | null {
  const dev = fm.dev_docs;
  if (!dev?.spec_source || !(dev.operation_id || (dev.method && dev.path))) return null;
  return { spec_source: dev.spec_source, operation_id: dev.operation_id, method: dev.method, path: dev.path };
}

/**
 * The public docs: pages with `visibility: public` and `status: active`, read without sign-in.
 *
 * Every answer starts from that list. An image or an API operation is served only while one of
 * those pages shows it, and a page that isn't on the list looks the same as one that doesn't exist.
 */
export class PublicDocsService {
  private published: PublishedContent | null = null;

  constructor(
    private readonly knowledge: KnowledgeService,
    private readonly baseUrl = '',
  ) {}

  private isPublic(fm: PageFrontmatter): boolean {
    return fm.visibility === 'public' && fm.status === 'active';
  }

  private summaryOf(pagePath: string, fm: PageFrontmatter): PublicPageSummary {
    const zone = inferZoneFromPath(pagePath);
    return {
      page_path: pagePath,
      title: fm.title,
      workspace: fm.workspace,
      zone,
      section: fm.dev_docs?.section ?? (zone === 'docs' ? 'Documentation' : fm.workspace),
      ...(fm.dev_docs?.version ? { api_version: fm.dev_docs.version } : {}),
      ...(fm.dev_docs?.method ? { method: fm.dev_docs.method } : {}),
      ...(fm.dev_docs?.path ? { api_path: fm.dev_docs.path } : {}),
      raw_url: `/public/raw/${pagePath.split('/').map(encodeURIComponent).join('/')}`,
    };
  }

  private rows(workspace?: string): Array<{ path: string; revision: string; fm: PageFrontmatter }> {
    const out = [];
    const open = this.knowledge.policy.openToAnyone();
    for (const row of this.knowledge.index.listPublicPages()) {
      if (workspace && row.workspace !== workspace) continue;
      const parsed = PageFrontmatterSchema.safeParse(JSON.parse(row.frontmatter_json));
      if (!parsed.success || !this.isPublic(parsed.data)) continue;
      if (open({ path: row.path, workspace: row.workspace, frontmatter: parsed.data })) out.push({ path: row.path, revision: row.revision, fm: parsed.data });
    }
    return out;
  }

  listPublicPages(workspace?: string): PublicPageSummary[] {
    return this.rows(workspace).map((r) => this.summaryOf(r.path, r.fm));
  }

  /** What the public pages show, read again only after one of them changed. */
  private async publishedContent(): Promise<PublishedContent> {
    const rows = this.rows();
    const key = rows.map((r) => `${r.path}@${r.revision}`).join('\n');
    if (this.published?.key === key) return this.published;
    const assets = new Set<string>();
    const operations = new Set<string>();
    for (const row of rows) {
      const stored = await this.knowledge.store.readPageContent(row.path).catch(() => null);
      if (!stored || !this.isPublic(stored.frontmatter)) continue;
      mapAssetUrls(stored.body, (asset) => (assets.add(asset), null), this.knowledge.assetOptions());
      const own = operationOf(stored.frontmatter);
      for (const ref of [...(own ? [own] : []), ...extractOpenApiRefs(stored.body)]) {
        const op = operationKey(ref);
        if (op) operations.add(op);
      }
    }
    this.published = { key, assets, operations };
    return this.published;
  }

  private async loadNavigation(): Promise<ApiNavigation | null> {
    try {
      const raw = await this.knowledge.store.readRawRepoFile('_schema/api-navigation.yaml');
      const parsed = ApiNavigationSchema.safeParse(YAML.parse(raw));
      return parsed.success ? parsed.data : null;
    } catch {
      return null;
    }
  }

  async getNavigation(workspace?: string): Promise<{
    title: string;
    description: string | null;
    groups: PublicNavGroup[];
    llms_txt_url: string;
  }> {
    const nav = await this.loadNavigation();
    const left = new Map(this.listPublicPages(workspace).map((p) => [p.page_path, p]));
    const groups: PublicNavGroup[] = [];

    for (const group of nav?.groups ?? []) {
      const pages: PublicPageSummary[] = [];
      for (const ref of group.pages) {
        let pagePath: string;
        try {
          pagePath = normalizeWikiPath(ref);
        } catch {
          continue;
        }
        const page = left.get(pagePath);
        if (page && left.delete(pagePath)) pages.push({ ...page, section: group.title });
      }
      if (pages.length > 0) groups.push({ title: group.title, pages });
    }
    // Pages the navigation file doesn't place follow under their own section.
    const bySection = new Map<string, PublicPageSummary[]>();
    for (const page of left.values()) bySection.set(page.section, [...(bySection.get(page.section) ?? []), page]);
    for (const [title, pages] of bySection) groups.push({ title, pages });

    return {
      title: nav?.title ?? 'Documentation',
      description: nav?.description ?? null,
      groups,
      llms_txt_url: workspace ? `/public/${encodeURIComponent(workspace)}/llms.txt` : '/llms.txt',
    };
  }

  /** A page's Markdown with its images pointed at the public address. */
  private publicMarkdown(body: string, prefix = ''): string {
    const base = `${prefix}/public/api`;
    return mapAssetUrls(body, (asset) => `${base}/${asset}`, this.knowledge.assetOptions());
  }

  async readPublicPage(
    rawPath: string,
    workspace?: string,
    /** Images get whole addresses, for Markdown read outside the web app. */
    absolute = false,
  ): Promise<PublicPagePayload> {
    let stored;
    try {
      stored = await this.knowledge.store.readPageFile(normalizeWikiPath(rawPath));
    } catch {
      throw new NotFoundError(NOT_FOUND);
    }
    const fm = stored.frontmatter;
    if (!this.isPublic(fm) || (workspace && fm.workspace !== workspace)) throw new NotFoundError(NOT_FOUND);
    const open = this.knowledge.policy.openToAnyone();
    if (!open({ path: stored.pagePath, workspace: fm.workspace, frontmatter: fm })) throw new NotFoundError(NOT_FOUND);

    const ref = operationOf(fm);
    const operation = ref
      ? // The page still reads without its API block when the file is missing or wrong.
        await this.renderOperation(ref).catch(() => undefined)
      : undefined;
    return {
      ...this.summaryOf(stored.pagePath, fm),
      updated_at: fm.updated_at,
      revision: stored.revision,
      content_markdown: this.publicMarkdown(stored.body, absolute ? trimCharEnd(this.baseUrl, '/') : ''),
      ...(operation ? { openapi_operation: operation } : {}),
    };
  }

  async searchPublic(query: string, workspace?: string, limit = 15) {
    const open = new Set(this.rows(workspace).map((r) => r.path));
    const hits = await this.knowledge.index.search({
      query,
      limit,
      allowedWorkspaces: workspace ? [workspace] : ['*'],
      workspace,
      visibility: 'public',
      activeOnly: true,
      includeRaw: false,
      readable: (row) => open.has(row.path),
    });
    return hits.map((hit) => ({
      page_path: hit.page_path,
      title: hit.title,
      workspace: hit.workspace,
      heading: hit.heading_path,
      snippet: hit.snippet,
    }));
  }

  async readPublicAsset(assetPath: string): ReturnType<KnowledgeService['readAsset']> {
    let normalized: string;
    try {
      normalized = normalizeAssetPath(assetPath);
    } catch {
      throw new NotFoundError('Image not found.');
    }
    if (!(await this.publishedContent()).assets.has(normalized)) throw new NotFoundError('Image not found.');
    return this.knowledge.readAsset(PUBLIC_READER, normalized);
  }

  private async renderOperation(ref: OpenApiRef): Promise<RenderedOperation> {
    return renderSpecOperation(await this.knowledge.store.readSpecFile(ref.spec_source), ref);
  }

  /** One API operation, only when a public page shows that operation. */
  async readPublicOperation(ref: OpenApiRef): Promise<RenderedOperation> {
    const key = operationKey(ref);
    if (!key || !(await this.publishedContent()).operations.has(key)) {
      throw new NotFoundError('This API operation does not exist or is not public.');
    }
    return this.renderOperation(ref);
  }

  private inLlmsText(workspace?: string): Set<string> {
    return new Set(this.rows(workspace).filter((r) => r.fm.dev_docs?.llms_include !== false).map((r) => r.path));
  }

  /** /llms.txt: a list of the public pages for AI tools, each linked as Markdown. */
  async buildLlmsTxt(workspace?: string): Promise<string> {
    const nav = await this.getNavigation(workspace);
    const listed = this.inLlmsText(workspace);
    const origin = trimCharEnd(this.baseUrl, '/');
    const lines = [`# ${nav.title}`];
    if (nav.description) lines.push('', `> ${nav.description}`);
    for (const group of nav.groups) {
      const pages = group.pages.filter((p) => listed.has(p.page_path));
      if (pages.length === 0) continue;
      lines.push('', `## ${group.title}`, '');
      for (const p of pages) {
        const note = p.method && p.api_path ? `: ${p.method} ${p.api_path}` : '';
        lines.push(`- [${p.title}](${origin}${p.raw_url})${note}`);
      }
    }
    return `${lines.join('\n')}\n`;
  }

  /** /llms-full.txt: every listed page in one file. */
  async buildLlmsFullTxt(workspace?: string): Promise<string> {
    const origin = trimCharEnd(this.baseUrl, '/');
    const parts: string[] = [];
    for (const pagePath of this.inLlmsText(workspace)) {
      const stored = await this.knowledge.store.readPageContent(pagePath).catch(() => null);
      if (!stored || !this.isPublic(stored.frontmatter)) continue;
      const { raw_url } = this.summaryOf(pagePath, stored.frontmatter);
      const body = this.publicMarkdown(stored.body, origin).trim();
      const heading = body.startsWith('# ') ? '' : `# ${stored.frontmatter.title}\n\n`;
      parts.push(`Source: ${origin}${raw_url}\n\n${heading}${body}`);
    }
    return `${parts.join('\n\n---\n\n')}\n`;
  }
}
