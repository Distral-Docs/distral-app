import { useEffect, useState, type MouseEvent } from 'react';
import { FileText, Moon, Search, Sun } from 'lucide-react';
import { useTheme } from '../ui/platform';
import { withBase } from '../ui/base-path';
import { parsePublicDocsPath, publicDocsUrl } from '../ui/public-docs-route';
import { BrandMark } from './BrandMark';
import { MarkdownRenderer } from './MarkdownRenderer';
import { OpenApiReferenceBlock, type RenderedOpenApiOperation } from './OpenApiReferenceBlock';

interface PublicNavigation {
  title: string;
  groups: Array<{ title: string; pages: Array<{ page_path: string; title: string; method?: string }> }>;
  llms_txt_url: string;
}

interface PublicPage {
  page_path: string;
  title: string;
  content_markdown: string;
  openapi_operation?: RenderedOpenApiOperation;
  raw_url: string;
}

interface PublicSearchHit {
  page_path: string;
  title: string;
  snippet: string;
}

async function load<T>(path: string, params: Record<string, string | undefined>): Promise<T | 'missing'> {
  const query = new URLSearchParams(Object.entries(params).filter((e): e is [string, string] => Boolean(e[1])));
  const res = await fetch(withBase(`/public/api/${path}?${query.toString()}`), { credentials: 'omit' });
  if (res.status === 404) return 'missing';
  if (!res.ok) throw new Error(`The server answered ${res.status}`);
  return (await res.json()) as T;
}

/**
 * The public docs at /public: the pages an admin made public, with a menu and a search of their
 * own. No sign-in, and nothing of the app around it.
 */
export function PublicDocsView() {
  const { theme, toggleTheme } = useTheme();
  const [place, setPlace] = useState(() => parsePublicDocsPath(window.location.pathname));
  const [nav, setNav] = useState<PublicNavigation | null>(null);
  const [page, setPage] = useState<PublicPage | 'missing' | null>(null);
  const [failed, setFailed] = useState(false);
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<PublicSearchHit[] | null>(null);
  const { workspace } = place;
  const pagePath = place.pagePath ?? nav?.groups[0]?.pages[0]?.page_path;

  useEffect(() => {
    const onPopState = () => setPlace(parsePublicDocsPath(window.location.pathname));
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  useEffect(() => {
    let alive = true;
    load<PublicNavigation>('navigation', { workspace })
      .then((found) => alive && setNav(found === 'missing' ? { title: 'Documentation', groups: [], llms_txt_url: '' } : found))
      .catch(() => alive && setFailed(true));
    return () => {
      alive = false;
    };
  }, [workspace]);

  useEffect(() => {
    if (!pagePath) return;
    let alive = true;
    setPage(null);
    setFailed(false);
    load<PublicPage>('page', { path: pagePath, workspace })
      .then((found) => alive && setPage(found))
      .catch(() => alive && setFailed(true));
    return () => {
      alive = false;
    };
  }, [pagePath, workspace]);

  useEffect(() => {
    const title = page && page !== 'missing' ? page.title : null;
    document.title = [title, nav?.title ?? 'Documentation'].filter(Boolean).join(' · ');
  }, [page, nav]);

  useEffect(() => {
    const q = query.trim();
    if (!q) {
      setHits(null);
      return;
    }
    let alive = true;
    const timer = window.setTimeout(() => {
      load<{ results: PublicSearchHit[] }>('search', { q, limit: '10', workspace })
        .then((found) => alive && setHits(found === 'missing' ? [] : found.results))
        .catch(() => alive && setHits([]));
    }, 200);
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [query, workspace]);

  function openPage(path: string) {
    setQuery('');
    window.history.pushState(null, '', publicDocsUrl(path));
    setPlace({ workspace, pagePath: path });
    window.scrollTo(0, 0);
  }

  /** A real link, so it can be copied or opened in a new tab; a plain click stays in this one. */
  const linkTo = (path: string) => ({
    href: publicDocsUrl(path),
    onClick: (e: MouseEvent) => {
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      e.preventDefault();
      openPage(path);
    },
  });

  return (
    <div className="min-h-screen bg-[var(--bg-canvas)] text-[var(--ink-primary)] flex flex-col">
      <header className="h-[52px] border-b border-[var(--border-subtle)] px-4 sm:px-6 flex items-center justify-between gap-3 shrink-0 bg-[var(--bg-sidebar)]">
        <div className="flex items-center gap-2 min-w-0">
          <BrandMark className="w-5 h-5 shrink-0" />
          <span className="font-semibold text-sm truncate">{nav?.title ?? 'Documentation'}</span>
        </div>
        <div className="flex items-center gap-2">
          {nav && nav.groups.length > 0 && (
            <a
              href={withBase(nav.llms_txt_url)}
              className="hidden sm:inline text-xs text-[var(--ink-muted)] hover:text-[var(--ink-primary)] px-2 py-1"
            >
              llms.txt
            </a>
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
            <Search className="w-3.5 h-3.5 absolute left-2.5 top-2.5 text-[var(--ink-muted)]" aria-hidden="true" />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search docs"
              aria-label="Search docs"
              className="w-full pl-8 pr-2.5 py-1.5 text-xs rounded-sm border border-[var(--border-subtle)] bg-[var(--bg-card)] text-[var(--ink-primary)]"
            />
            {hits && (
              <div className="absolute left-0 right-0 mt-1 rounded-md border border-[var(--border-default)] bg-[var(--bg-card)] shadow-lg z-20 max-h-64 overflow-y-auto">
                {hits.map((h, i) => (
                  <a
                    key={`${h.page_path}:${i}`}
                    {...linkTo(h.page_path)}
                    className="block px-3 py-2 text-xs hover:bg-[var(--bg-hover)] border-b last:border-b-0 border-[var(--border-subtle)]"
                  >
                    <span className="block font-medium text-[var(--ink-primary)] truncate">{h.title}</span>
                    <span className="block text-2xs text-[var(--ink-muted)] truncate">{h.snippet}</span>
                  </a>
                ))}
                {hits.length === 0 && <p className="px-3 py-2 text-xs text-[var(--ink-muted)]">Nothing found.</p>}
              </div>
            )}
          </div>

          <nav aria-label="Documentation" className="space-y-4">
            {nav?.groups.map((group) => (
              <div key={group.title} className="space-y-1">
                <div className="text-xs text-[var(--ink-muted)] px-2">{group.title}</div>
                {group.pages.map((p) => (
                  <a
                    key={p.page_path}
                    {...linkTo(p.page_path)}
                    aria-current={pagePath === p.page_path ? 'page' : undefined}
                    className={`px-2 py-1.5 rounded-sm text-sm flex items-center justify-between gap-2 ${
                      pagePath === p.page_path
                        ? 'bg-[var(--bg-active)] text-[var(--ink-primary)] font-medium'
                        : 'text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]'
                    }`}
                  >
                    <span className="truncate">{p.title}</span>
                    {p.method && <span className="text-2xs font-mono text-[var(--ink-muted)] shrink-0">{p.method}</span>}
                  </a>
                ))}
              </div>
            ))}
          </nav>
        </aside>

        <main className="flex-1 min-w-0 max-w-[880px] mx-auto w-full px-6 sm:px-10 py-10">
          {failed ? (
            <p role="alert" className="text-sm text-[var(--ink-secondary)]">
              The documentation didn’t load. Try again in a moment.
            </p>
          ) : page === 'missing' ? (
            <p className="text-sm text-[var(--ink-secondary)]">This page doesn’t exist or isn’t public.</p>
          ) : nav && !pagePath ? (
            <p className="text-sm text-[var(--ink-secondary)]">No pages are public yet.</p>
          ) : !page ? (
            <p role="status" className="text-sm text-[var(--ink-muted)]">
              Loading…
            </p>
          ) : (
            <article>
              <div className="flex justify-end mb-3">
                <a
                  href={withBase(page.raw_url)}
                  className="inline-flex items-center gap-1 text-2xs text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
                >
                  <FileText className="w-3 h-3" aria-hidden="true" />
                  <span>Markdown</span>
                </a>
              </div>
              <h1 className="doc-headline text-display font-semibold tracking-[-0.03em] leading-[1.18] text-[var(--ink-primary)]">
                {page.title}
              </h1>
              {page.openapi_operation && <OpenApiReferenceBlock operation={page.openapi_operation} />}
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
