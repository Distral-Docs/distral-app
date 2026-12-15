import { useCallback, useEffect, useMemo, useState } from 'react';
import { CheckCircle2, Clock, Menu, PanelRight, Pencil } from 'lucide-react';
import {
  api,
  type AuditRecord,
  type AuthMeResponse,
  type ChangeProposal,
  type PageReadResponse,
  type PageTreeNode,
} from './api';
import { ActivityInbox } from './components/ActivityInbox';
import { ContextDrawer } from './components/ContextDrawer';
import { LoginScreen } from './components/LoginScreen';
import { extractHeadings, MarkdownRenderer } from './components/MarkdownRenderer';
import { PageEditor } from './components/PageEditor';
import { SearchModal } from './components/SearchModal';
import { Sidebar } from './components/Sidebar';
import { TimeScrubBar } from './components/TimeScrubBar';
import { TokensModal } from './components/TokensModal';
import { formatPageSlug, formatSpaceName, runViewTransition } from './ui/platform';

function findFirstFilePath(nodes: PageTreeNode[]): string | null {
  for (const n of nodes) {
    if (n.type === 'file') return n.path;
    if (n.children) {
      const found = findFirstFilePath(n.children);
      if (found) return found;
    }
  }
  return null;
}

export function App() {
  const [auth, setAuth] = useState<AuthMeResponse | null>(null);
  const [tree, setTree] = useState<PageTreeNode[]>([]);
  const [activePath, setActivePath] = useState<string | null>(null);
  const [page, setPage] = useState<PageReadResponse | null>(null);
  const [proposals, setProposals] = useState<ChangeProposal[]>([]);
  const [activity, setActivity] = useState<AuditRecord[]>([]);
  const [view, setView] = useState<'reader' | 'editor' | 'activity'>('reader');
  const [editorMode, setEditorMode] = useState<'create' | 'edit'>('edit');
  const [drawerOpen, setDrawerOpen] = useState(true);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [tokensOpen, setTokensOpen] = useState(false);
  const [loadingPage, setLoadingPage] = useState(false);

  const loadWorkspace = useCallback(
    async (preferredPath?: string) => {
      const [treeRes, propRes, actRes] = await Promise.all([
        api.tree(),
        api.proposals(),
        api.activity(40),
      ]);
      setTree(treeRes.pages);
      setProposals(propRes.proposals);
      setActivity(actRes.entries);

      const target =
        preferredPath ||
        activePath ||
        (treeRes.pages.some((n) => n.path === 'wiki/index.md')
          ? 'wiki/index.md'
          : findFirstFilePath(treeRes.pages));

      if (target) {
        setActivePath(target);
        setLoadingPage(true);
        try {
          const pageRes = await api.readPage(target);
          setPage(pageRes);
        } finally {
          setLoadingPage(false);
        }
      }
    },
    [activePath],
  );

  const checkAuthAndLoad = useCallback(async () => {
    const me = await api.me();
    setAuth(me);
    if (me.authenticated) {
      await loadWorkspace();
    }
  }, [loadWorkspace]);

  useEffect(() => {
    checkAuthAndLoad();
  }, [checkAuthAndLoad]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setSearchOpen((prev) => !prev);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  async function selectPage(pagePath: string) {
    setMobileNavOpen(false);
    setActivePath(pagePath);
    setLoadingPage(true);
    try {
      const res = await api.readPage(pagePath);
      runViewTransition(() => {
        setView('reader');
        setPage(res);
      }, 'doc-heading');
    } finally {
      setLoadingPage(false);
    }
  }

  async function handleLogout() {
    await api.logout();
    setAuth((prev) => (prev ? { ...prev, authenticated: false, principal: undefined } : null));
    setPage(null);
    setTree([]);
  }

  const tocHeadings = useMemo(
    () => (page ? extractHeadings(page.content_markdown, page.frontmatter.title) : []),
    [page],
  );

  if (!auth) {
    return (
      <div className="min-h-screen bg-[var(--surface-paper)] flex items-center justify-center text-xs font-mono text-[var(--ink-muted)]">
        Loading Distral…
      </div>
    );
  }

  if (!auth.authenticated || !auth.principal) {
    return <LoginScreen authMode={auth.auth_mode} onLoggedIn={checkAuthAndLoad} />;
  }

  const pendingCount = proposals.filter((p) => p.status === 'pending_review').length;

  return (
    <div className="min-h-screen lg:h-screen lg:overflow-hidden flex bg-[var(--surface-paper)] text-[var(--ink-primary)]">
      <Sidebar
        tree={tree}
        activePath={view === 'reader' || (view === 'editor' && editorMode === 'edit') ? activePath : null}
        pendingCount={pendingCount}
        view={view}
        openMobile={mobileNavOpen}
        onCloseMobile={() => setMobileNavOpen(false)}
        onSelectPage={selectPage}
        onOpenSearch={() => setSearchOpen(true)}
        onOpenActivity={() => {
          setMobileNavOpen(false);
          runViewTransition(() => setView('activity'), 'activity-heading');
          loadWorkspace();
        }}
        onOpenNewPage={() => {
          setMobileNavOpen(false);
          runViewTransition(() => {
            setEditorMode('create');
            setView('editor');
          });
        }}
        onOpenTokens={() => {
          setMobileNavOpen(false);
          setTokensOpen(true);
        }}
        onLogout={handleLogout}
        subject={auth.principal.subject}
      />

      <div className="flex-1 min-w-0 flex flex-col lg:h-screen lg:overflow-hidden">
        {/* Compact 48px Swiss Wayfinding Bar */}
        <header className="h-12 border-b border-[var(--rule-hairline)] px-4 lg:px-8 flex items-center justify-between bg-[var(--surface-paper)] shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileNavOpen(true)}
              className="lg:hidden p-1.5 text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] rounded-sm cursor-pointer"
              aria-label="Open navigation"
            >
              <Menu className="w-4 h-4" />
            </button>

            <nav aria-label="Breadcrumb" className="flex items-center gap-1.5 text-xs text-[var(--ink-muted)] truncate">
              {view === 'activity' ? (
                <>
                  <span>Workspace</span>
                  <span>/</span>
                  <span className="text-[var(--ink-primary)] font-medium">Review &amp; Activity</span>
                </>
              ) : view === 'editor' ? (
                <>
                  <span>{editorMode === 'create' ? 'New Page' : 'Editing'}</span>
                  {editorMode === 'edit' && page && (
                    <>
                      <span>/</span>
                      <span className="text-[var(--ink-primary)] font-medium truncate">
                        {page.frontmatter.title}
                      </span>
                    </>
                  )}
                </>
              ) : page ? (
                <>
                  <span>{formatSpaceName(page.frontmatter.workspace)}</span>
                  <span>/</span>
                  <span className="text-[var(--ink-primary)] font-medium truncate">
                    {formatSpaceName(formatPageSlug(page.page_path))}
                  </span>
                </>
              ) : (
                <span>Canon</span>
              )}
            </nav>
          </div>

          {view === 'reader' && page && (
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => {
                  runViewTransition(() => {
                    setEditorMode('edit');
                    setView('editor');
                  });
                }}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:bg-[var(--surface-hover)] border border-[var(--rule-hairline)] rounded-sm transition cursor-pointer"
              >
                <Pencil className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Edit</span>
              </button>
              <button
                type="button"
                aria-pressed={drawerOpen}
                onClick={() => setDrawerOpen((d) => !d)}
                className={`p-1.5 rounded-sm border transition cursor-pointer ${
                  drawerOpen
                    ? 'bg-[var(--ink-primary)] text-white border-[var(--ink-primary)]'
                    : 'bg-transparent text-[var(--ink-secondary)] border-[var(--rule-hairline)] hover:text-[var(--ink-primary)]'
                }`}
                title="Toggle document margin"
                aria-label="Toggle document margin"
              >
                <PanelRight className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>
          )}
        </header>

        {/* Workspace Split */}
        <div className="flex-1 flex flex-col xl:flex-row min-w-0 lg:overflow-hidden">
          <main className="flex-1 min-w-0 lg:overflow-y-auto swiss-scroll">
            {view === 'activity' && (
              <ActivityInbox
                proposals={proposals}
                activity={activity}
                onOpenPage={selectPage}
                onRefresh={() => loadWorkspace()}
              />
            )}

            {view === 'editor' && (
              <PageEditor
                mode={editorMode}
                initialPage={editorMode === 'edit' && page ? page : undefined}
                onSaved={async (savedPath) => {
                  await loadWorkspace(savedPath);
                  runViewTransition(() => setView('reader'), 'doc-heading');
                }}
                onCancel={() => runViewTransition(() => setView('reader'), 'doc-heading')}
              />
            )}

            {view === 'reader' && (
              <div className="max-w-[780px] mx-auto px-6 sm:px-12 py-10">
                {loadingPage && !page ? (
                  <div className="text-xs font-mono text-[var(--ink-muted)]">Loading document…</div>
                ) : page ? (
                  <article>
                    {/* High-Trust Swiss Document Header */}
                    <header className="mb-8 pb-5 border-b border-[var(--rule-hairline)]">
                      <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                        <div className="text-[11px] font-mono uppercase tracking-[0.09em] text-[var(--ink-muted)]">
                          {formatSpaceName(page.frontmatter.workspace)} · {page.frontmatter.page_type}
                        </div>

                        {page.frontmatter.status === 'superseded' ? (
                          <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-[var(--signal-amber)] bg-[var(--signal-amber-soft)] px-2 py-0.5 rounded-sm">
                            <Clock className="w-3 h-3" aria-hidden="true" />
                            <span>Superseded</span>
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-[var(--signal-forest)] bg-[var(--signal-forest-soft)] px-2 py-0.5 rounded-sm">
                            <CheckCircle2 className="w-3 h-3" aria-hidden="true" />
                            <span>Active Canon</span>
                          </span>
                        )}
                      </div>

                      <h1
                        id="doc-heading"
                        tabIndex={-1}
                        className="swiss-headline text-3xl sm:text-[2.2rem] font-bold tracking-[-0.025em] leading-[1.15] text-[var(--ink-primary)] focus:outline-none"
                      >
                        {page.frontmatter.title}
                      </h1>

                      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--ink-secondary)]">
                        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                          {page.frontmatter.last_modified_by && (
                            <span>
                              Updated by{' '}
                              <strong className="font-medium text-[var(--ink-primary)]">
                                {page.frontmatter.last_modified_by.actor}
                              </strong>
                            </span>
                          )}
                          {page.frontmatter.last_modified_by && (
                            <span className="text-[var(--rule-medium)]" aria-hidden="true">
                              ·
                            </span>
                          )}
                          <time
                            dateTime={page.frontmatter.updated_at}
                            className="tabular text-[var(--ink-muted)]"
                          >
                            {new Date(page.frontmatter.updated_at).toLocaleDateString(undefined, {
                              month: 'short',
                              day: 'numeric',
                              year: 'numeric',
                            })}
                          </time>
                        </div>

                        {page.frontmatter.tags.length > 0 && (
                          <div className="font-mono text-[11px] text-[var(--ink-muted)] flex flex-wrap gap-x-2">
                            {page.frontmatter.tags.map((t) => (
                              <span key={t}>#{t}</span>
                            ))}
                          </div>
                        )}
                      </div>

                      <TimeScrubBar
                        revisions={page.recent_revisions ?? []}
                        currentRevision={page.revision}
                      />
                    </header>

                    {/* Reading Canvas */}
                    <MarkdownRenderer
                      markdown={page.content_markdown}
                      pageTitle={page.frontmatter.title}
                      onWikilinkClick={selectPage}
                    />
                  </article>
                ) : (
                  <div className="text-sm text-[var(--ink-muted)]">
                    Select a canonical page from Spaces or create a new page.
                  </div>
                )}
              </div>
            )}
          </main>

          {view === 'reader' && page && drawerOpen && (
            <ContextDrawer page={page} headings={tocHeadings} onSelectPage={selectPage} />
          )}
        </div>
      </div>

      <SearchModal
        open={searchOpen}
        onClose={() => setSearchOpen(false)}
        onSelectPage={selectPage}
      />
      <TokensModal open={tokensOpen} onClose={() => setTokensOpen(false)} />
    </div>
  );
}

export default App;
