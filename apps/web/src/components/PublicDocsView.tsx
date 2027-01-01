import { useEffect, useState } from 'react';
import { Moon, Search, Sun, FileText } from 'lucide-react';
import { useTheme } from '../ui/platform';
import { withBase } from '../ui/base-path';
import { BrandMark } from './BrandMark';
import { MarkdownRenderer } from './MarkdownRenderer';
import { OpenApiReferenceBlock, type RenderedOpenApiOperation } from './OpenApiReferenceBlock';

interface PublicNavItem {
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
}

interface PublicNavigationResponse {
  title: string;
  description: string | null;
  groups: Array<{ title: string; pages: PublicNavItem[] }>;
  llms_txt_url: string;
  llms_full_url: string;
  mcp_url: string;
}

interface PublicPageResponse {
  page_path: string;
  page_id: string;
  title: string;
  workspace: string;
  zone: 'wiki' | 'docs';
  page_type: string;
  tags: string[];
  updated_at: string;
  revision: string;
  verification_status: string;
  content_markdown: string;
  dev_docs?: {
    spec_source?: string;
    operation_id?: string;
    method?: string;
    path?: string;
    version?: string;
  };
  openapi_operation?: RenderedOpenApiOperation;
  raw_url: string;
}

interface PublicSearchHit {
  path: string;
  title: string;
  snippet?: string;
}

export function isPublicDocsPath(pathname: string, basePath = ''): boolean {
  const clean = basePath && pathname.startsWith(basePath) ? pathname.slice(basePath.length) || '/' : pathname;
  return clean === '/public' || clean.startsWith('/public/');
}

function parsePublicLocation(pathname: string): { workspace?: string; pagePath?: string } {
  const clean = pathname.replace(/\/+$/, '');
  const prefix = '/public/';
  const at = clean.indexOf(prefix);
  if (at === -1) return {};
  const rest = decodeURIComponent(clean.slice(at + prefix.length));
  if (!rest) return {};
  if (rest.startsWith('docs/') || rest.startsWith('wiki/')) {
    return { pagePath: rest.endsWith('.md') ? rest : `${rest}.md` };
  }
  const parts = rest.split('/');
  if (parts.length === 1) return { workspace: parts[0] };
  return { workspace: parts[0], pagePath: parts.slice(1).join('/') };
}

/**
 * Unauthenticated public documentation portal rendered at `/public` and `/public/*`.
 * Displays only active public pages served by `/public/api/*`.
 */
export function PublicDocsView() {
  const { theme, toggleTheme } = useTheme();
  const initial = parsePublicLocation(window.location.pathname);
  const [nav, setNav] = useState<PublicNavigationResponse | null>(null);
  const [activePath, setActivePath] = useState<string | null>(initial.pagePath ?? null);
  const [page, setPage] = useState<PublicPageResponse | null>(null);
  const [loadingPage, setLoadingPage] = useState(false);
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<PublicSearchHit[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    const wsParam = initial.workspace ? `?workspace=${encodeURIComponent(initial.workspace)}` : '';
    fetch(withBase(`/public/api/navigation${wsParam}`))
      .then(async (res) => {
        if (!res.ok) throw new Error('Could not load documentation navigation.');
        return (await res.json()) as PublicNavigationResponse;
      })
      .then((data) => {
        if (!alive) return;
        setNav(data);
        document.title = data.title;
        if (!activePath) {
          const first = data.groups[0]?.pages[0];
          if (first) setActivePath(first.page_path);
        }
      })
      .catch((err) => {
        if (alive) setError(err instanceof Error ? err.message : 'Failed to load docs.');
      });
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    if (!activePath) return;
    let alive = true;
    setLoadingPage(true);
    setError(null);
    const qs = new URLSearchParams({ path: activePath });
    if (initial.workspace) qs.set('workspace', initial.workspace);
    fetch(withBase(`/public/api/page?${qs.toString()}`))
      .then(async (res) => {
        if (!res.ok) throw new Error(res.status === 404 ? 'Public page not found.' : 'Failed to load page.');
        return (await res.json()) as PublicPageResponse;
      })
      .then((data) => {
        if (!alive) return;
        setPage(data);
        document.title = `${data.title} · ${nav?.title ?? 'Documentation'}`;
      })
      .catch((err) => {
        if (alive) setError(err instanceof Error ? err.message : 'Failed to load page.');
      })
      .finally(() => {
        if (alive) setLoadingPage(false);
      });
    return () => {
      alive = false;
    };
  }, [activePath]);

  useEffect(() => {
    const q = query.trim();
    if (!q) {
      setHits([]);
      return;
    }
    const timer = window.setTimeout(() => {
      const qs = new URLSearchParams({ q, limit: '10' });
      if (initial.workspace) qs.set('workspace', initial.workspace);
      fetch(withBase(`/public/api/search?${qs.toString()}`))
        .then((res) => (res.ok ? res.json() : { results: [] }))
        .then((data) => setHits(Array.isArray(data?.results) ? data.results : []))
        .catch(() => setHits([]));
    }, 200);
    return () => window.clearTimeout(timer);
  }, [query]);

  function openPage(pagePath: string) {
    setActivePath(pagePath);
    setQuery('');
    setHits([]);
    window.history.pushState(null, '', withBase(`/public/${pagePath}`));
  }

  return (
    <div className="min-h-screen bg-[var(--bg-canvas)] text-[var(--ink-primary)] flex flex-col">
      <header className="h-[52px] border-b border-[var(--border-subtle)] px-4 sm:px-6 flex items-center justify-between gap-3 shrink-0 bg-[var(--bg-sidebar)]">
        <div className="flex items-center gap-2 min-w-0">
          <BrandMark className="w-5 h-5 shrink-0" />
          <span className="font-semibold text-sm truncate">{nav?.title ?? 'Documentation'}</span>
        </div>
        <div className="flex items-center gap-2">
          {nav && (
            <>
              <a
                href={withBase(nav.llms_txt_url)}
                className="hidden sm:inline text-xs text-[var(--ink-muted)] hover:text-[var(--ink-primary)] px-2 py-1"
              >
                llms.txt
              </a>
              <a
                href={withBase(nav.mcp_url)}
                className="hidden sm:inline text-xs font-mono text-[var(--ink-muted)] hover:text-[var(--ink-primary)] px-2 py-1"
              >
                MCP
              </a>
            </>
          )}
          <button
            type="button"
            onClick={toggleTheme}
            aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
            className="p-1.5 rounded-sm text-[var(--ink-muted)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
          >
            {theme === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
          </button>
        </div>
      </header>

      <div className="flex-1 flex flex-col md:flex-row min-h-0">
        <aside className="w-full md:w-64 shrink-0 border-b md:border-b-0 md:border-r border-[var(--border-subtle)] bg-[var(--bg-sidebar)] p-4 space-y-4">
          <div className="relative">
            <Search className="w-3.5 h-3.5 absolute left-2.5 top-2.5 text-[var(--ink-muted)]" />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search docs…"
              className="w-full pl-8 pr-2.5 py-1.5 text-xs rounded-sm border border-[var(--border-subtle)] bg-[var(--bg-card)] text-[var(--ink-primary)]"
            />
            {hits.length > 0 && (
              <div className="absolute left-0 right-0 mt-1 rounded-md border border-[var(--border-default)] bg-[var(--bg-card)] shadow-lg z-20 max-h-64 overflow-y-auto">
                {hits.map((h) => (
                  <button
                    key={h.path}
                    type="button"
                    onClick={() => openPage(h.path)}
                    className="w-full text-left px-3 py-2 text-xs hover:bg-[var(--bg-hover)] border-b last:border-b-0 border-[var(--border-subtle)] cursor-pointer"
                  >
                    <div className="font-medium text-[var(--ink-primary)] truncate">{h.title}</div>
                    {h.snippet && <div className="text-2xs text-[var(--ink-muted)] truncate">{h.snippet}</div>}
                  </button>
                ))}
              </div>
            )}
          </div>

          <nav aria-label="Public documentation navigation" className="space-y-4">
            {nav?.groups.map((group) => (
              <div key={group.title} className="space-y-1">
                <div className="text-2xs font-semibold uppercase tracking-wider text-[var(--ink-muted)] px-2">
                  {group.title}
                </div>
                {group.pages.map((p) => (
                  <button
                    key={p.page_path}
                    type="button"
                    onClick={() => openPage(p.page_path)}
                    className={`w-full text-left px-2 py-1.5 rounded-sm text-xs flex items-center justify-between gap-2 cursor-pointer ${
                      activePath === p.page_path
                        ? 'bg-[var(--bg-active)] text-[var(--ink-primary)] font-medium'
                        : 'text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]'
                    }`}
                  >
                    <span className="truncate">{p.title}</span>
                    {p.method && (
                      <span className="text-2xs font-mono text-[var(--ink-muted)] shrink-0">{p.method}</span>
                    )}
                  </button>
                ))}
              </div>
            ))}
            {nav && nav.groups.length === 0 && (
              <p className="text-xs text-[var(--ink-muted)] px-2">No public pages published yet.</p>
            )}
          </nav>
        </aside>

        <main className="flex-1 min-w-0 max-w-[880px] mx-auto px-6 sm:px-10 py-10">
          {error && (
            <div role="alert" className="text-sm text-[var(--status-red)]">
              {error}
            </div>
          )}
          {!error && loadingPage && (
            <p role="status" className="text-sm text-[var(--ink-muted)]">
              Loading page…
            </p>
          )}
          {!error && !loadingPage && page && (
            <article>
              <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                <span className="text-2xs font-mono uppercase tracking-wide text-[var(--ink-muted)]">
                  {page.workspace} · {page.verification_status}
                </span>
                <a
                  href={withBase(page.raw_url)}
                  className="inline-flex items-center gap-1 text-2xs text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
                >
                  <FileText className="w-3 h-3" />
                  <span>Markdown</span>
                </a>
              </div>
              <h1 className="doc-headline text-display font-semibold tracking-[-0.03em] leading-[1.18] text-[var(--ink-primary)]">
                {page.title}
              </h1>
              {page.openapi_operation && (
                <OpenApiReferenceBlock operation={page.openapi_operation} />
              )}
              <div className="mt-6">
                <MarkdownRenderer
                  markdown={page.content_markdown}
                  pageTitle={page.title}
                  theme={theme}
                  isPublic
                  onWikilinkClick={openPage}
                />
              </div>
            </article>
          )}
        </main>
      </div>
    </div>
  );
}
