import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  ChevronRight,
  History,
  Menu,
  PanelRight,
  Pencil,
} from 'lucide-react';
import {
  api,
  type AuditRecord,
  type AuthMeResponse,
  type ChangeProposal,
  type PageReadResponse,
  type PageTreeNode,
  type SourceRef,
} from './api';
import { ActivityInbox } from './components/ActivityInbox';
import { ContextDrawer } from './components/ContextDrawer';
import { ImportTriage } from './components/ImportTriage';
import { LoginScreen } from './components/LoginScreen';
import { extractHeadings, MarkdownRenderer } from './components/MarkdownRenderer';
import { PageEditor } from './components/PageEditor';
import { SearchModal } from './components/SearchModal';
import { Sidebar } from './components/Sidebar';
import { SourceDrawer } from './components/SourceDrawer';
import { MiniTransitTrack, TimeScrubBar } from './components/TimeScrubBar';
import { Toast } from './components/Toast';
import { TokensModal } from './components/TokensModal';
import {
  estimateReadingMinutes,
  flattenTreeFiles,
  formatPageSlug,
  formatShortDate,
  formatSpaceName,
  runViewTransition,
  useTheme,
} from './ui/platform';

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
  const { theme, toggleTheme } = useTheme();
  const [auth, setAuth] = useState<AuthMeResponse | null>(null);
  const [tree, setTree] = useState<PageTreeNode[]>([]);
  const [activePath, setActivePath] = useState<string | null>(null);
  const [page, setPage] = useState<PageReadResponse | null>(null);
  const [proposals, setProposals] = useState<ChangeProposal[]>([]);
  const [activity, setActivity] = useState<AuditRecord[]>([]);
  const [view, setView] = useState<'reader' | 'editor' | 'activity' | 'import'>('reader');
  const [editorMode, setEditorMode] = useState<'create' | 'edit'>('edit');
  const [createPrefix, setCreatePrefix] = useState<string | undefined>(undefined);
  const [drawerOpen, setDrawerOpen] = useState(true);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [selectedRevSha, setSelectedRevSha] = useState<string | null>(null);
  const [activeSource, setActiveSource] = useState<{
    source: SourceRef;
    sectorCode: string;
  } | null>(null);
  const [mergeFlash, setMergeFlash] = useState(false);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [tokensOpen, setTokensOpen] = useState(false);
  const [loadingPage, setLoadingPage] = useState(false);
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const notify = useCallback((msg: string) => {
    setToastMsg(msg);
    if (toastTimerRef.current) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => setToastMsg(null), 2200);
  }, []);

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
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key === '.') {
        e.preventDefault();
        setDrawerOpen((d) => !d);
        return;
      }
      const tag = (e.target as HTMLElement | null)?.tagName;
      const isEditable =
        tag === 'INPUT' ||
        tag === 'TEXTAREA' ||
        tag === 'SELECT' ||
        (e.target as HTMLElement | null)?.isContentEditable;
      if (
        !isEditable &&
        !searchOpen &&
        !tokensOpen &&
        !activeSource &&
        view === 'reader' &&
        page &&
        e.key.toLowerCase() === 'e' &&
        !e.metaKey &&
        !e.ctrlKey
      ) {
        e.preventDefault();
        runViewTransition(() => {
          setEditorMode('edit');
          setView('editor');
        });
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [view, page, searchOpen, tokensOpen, activeSource]);

  const selectPage = useCallback(async (pagePath: string) => {
    setMobileNavOpen(false);
    setActivePath(pagePath);
    setHistoryOpen(false);
    setSelectedRevSha(null);
    setActiveSource(null);
    setLoadingPage(true);
    try {
      const res = await api.readPage(pagePath);
      runViewTransition(() => {
        setView('reader');
        setPage(res);
      }, 'doc-heading');
      document.getElementById('reader-scroll-container')?.scrollTo({ top: 0 });
    } finally {
      setLoadingPage(false);
    }
  }, []);

  async function handleLogout() {
    await api.logout();
    setAuth((prev) => (prev ? { ...prev, authenticated: false, principal: undefined } : null));
    setPage(null);
    setTree([]);
  }

  const handleCopyMarkdown = useCallback(async () => {
    if (!page) return;
    await navigator.clipboard?.writeText(page.content_markdown);
    notify('Markdown copied to clipboard');
  }, [page, notify]);

  const handleCommentMerged = useCallback(() => {
    setMergeFlash(true);
    void loadWorkspace(page?.page_path);
    window.setTimeout(() => setMergeFlash(false), 1300);
  }, [loadWorkspace, page?.page_path]);

  const tocHeadings = useMemo(
    () => (page ? extractHeadings(page.content_markdown, page.frontmatter.title) : []),
    [page],
  );

  const flatPages = useMemo(() => flattenTreeFiles(tree), [tree]);

  const { prevPage, nextPage } = useMemo(() => {
    if (!page) return { prevPage: null, nextPage: null };
    const idx = flatPages.findIndex((item) => item.path === page.page_path);
    if (idx === -1) return { prevPage: null, nextPage: null };
    return {
      prevPage: idx > 0 ? flatPages[idx - 1]! : null,
      nextPage: idx < flatPages.length - 1 ? flatPages[idx + 1]! : null,
    };
  }, [flatPages, page]);

  if (!auth) {
    return (
      <div className="min-h-screen bg-[var(--bg-canvas)] flex items-center justify-center text-xs text-[var(--ink-muted)]">
        Loading Distral…
      </div>
    );
  }

  if (!auth.authenticated || !auth.principal) {
    return <LoginScreen authMode={auth.auth_mode} onLoggedIn={checkAuthAndLoad} />;
  }

  const pendingCount = proposals.filter((p) => p.status === 'pending_review').length;
  const revisionCount = page?.recent_revisions?.length ?? 0;
  const authorActor = page?.frontmatter.last_modified_by?.actor ?? 'system';
  const authorInitial = authorActor.charAt(0).toUpperCase();

  return (
    <div className="min-h-screen lg:h-screen lg:overflow-hidden flex bg-[var(--bg-canvas)] text-[var(--ink-primary)]">
      <Sidebar
        tree={tree}
        activePath={view === 'reader' || (view === 'editor' && editorMode === 'edit') ? activePath : null}
        pendingCount={pendingCount}
        view={view}
        theme={theme}
        openMobile={mobileNavOpen}
        onCloseMobile={() => setMobileNavOpen(false)}
        onSelectPage={selectPage}
        onOpenSearch={() => setSearchOpen(true)}
        onOpenActivity={() => {
          setMobileNavOpen(false);
          runViewTransition(() => setView('activity'), 'activity-heading');
          loadWorkspace();
        }}
        onOpenImport={() => {
          setMobileNavOpen(false);
          runViewTransition(() => setView('import'), 'import-heading');
        }}
        onOpenNewPage={() => {
          setMobileNavOpen(false);
          setCreatePrefix(undefined);
          runViewTransition(() => {
            setEditorMode('create');
            setView('editor');
          });
        }}
        onOpenNewPageInSpace={(dirPath) => {
          setMobileNavOpen(false);
          const cleanDir = dirPath.endsWith('/') ? dirPath : `${dirPath}/`;
          setCreatePrefix(cleanDir);
          runViewTransition(() => {
            setEditorMode('create');
            setView('editor');
          });
        }}
        onOpenTokens={() => {
          setMobileNavOpen(false);
          setTokensOpen(true);
        }}
        onToggleTheme={toggleTheme}
        onLogout={handleLogout}
        subject={auth.principal.subject}
      />

      <div className="flex-1 min-w-0 flex flex-col lg:h-screen lg:overflow-hidden">
        {/* Sticky Frosted Wayfinding Header */}
        <header className="h-[52px] sticky top-0 z-20 border-b border-[var(--border-subtle)] px-4 lg:px-7 flex items-center justify-between gap-3 bg-[var(--bg-canvas)]/88 backdrop-blur-md shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <button
              type="button"
              onClick={() => setMobileNavOpen(true)}
              className="lg:hidden p-1.5 text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] rounded-md cursor-pointer"
              aria-label="Open navigation"
            >
              <Menu className="w-4 h-4" />
            </button>

            <nav aria-label="Breadcrumb" className="flex items-center gap-1.5 text-[13px] text-[var(--ink-muted)] min-w-0">
              {view === 'activity' ? (
                <>
                  <span className="hidden sm:inline">Workspace</span>
                  <ChevronRight className="hidden sm:block w-3.5 h-3.5 text-[var(--ink-faint)] shrink-0" aria-hidden="true" />
                  <span className="text-[var(--ink-primary)] font-medium truncate">
                    Review &amp; Activity
                  </span>
                </>
              ) : view === 'import' ? (
                <>
                  <span className="hidden sm:inline">Workspace</span>
                  <ChevronRight className="hidden sm:block w-3.5 h-3.5 text-[var(--ink-faint)] shrink-0" aria-hidden="true" />
                  <span className="text-[var(--ink-primary)] font-medium truncate">
                    Import &amp; Triage
                  </span>
                </>
              ) : view === 'editor' ? (
                <>
                  <span>{editorMode === 'create' ? 'New Document' : 'Editing'}</span>
                  {editorMode === 'edit' && page && (
                    <>
                      <ChevronRight
                        className="w-3.5 h-3.5 text-[var(--ink-faint)] shrink-0"
                        aria-hidden="true"
                      />
                      <span className="text-[var(--ink-primary)] font-medium truncate">
                        {page.frontmatter.title}
                      </span>
                    </>
                  )}
                </>
              ) : page ? (
                <>
                  <span className="hidden sm:inline truncate">
                    {formatSpaceName(page.frontmatter.workspace)}
                  </span>
                  <ChevronRight
                    className="hidden sm:block w-3.5 h-3.5 text-[var(--ink-faint)] shrink-0"
                    aria-hidden="true"
                  />
                  <span className="text-[var(--ink-primary)] font-medium truncate">
                    {page.frontmatter.title || formatSpaceName(formatPageSlug(page.page_path))}
                  </span>
                </>
              ) : (
                <span className="text-[var(--ink-primary)] font-medium">Distral Canon</span>
              )}
            </nav>
          </div>

          {view === 'reader' && page && (
            <div className="flex items-center gap-1.5 shrink-0">
              {revisionCount > 0 && (
                <button
                  type="button"
                  aria-expanded={historyOpen}
                  onClick={() => {
                    setHistoryOpen((prev) => !prev);
                    setSelectedRevSha(null);
                  }}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 text-[12.5px] font-medium rounded-[7px] transition cursor-pointer ${
                    historyOpen
                      ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                      : 'text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-hover)]'
                  }`}
                >
                  <History className="w-3.5 h-3.5" aria-hidden="true" />
                  <span className="hidden sm:inline">History</span>
                  <span className="tabular text-[11px] opacity-80">({revisionCount})</span>
                </button>
              )}

              <button
                type="button"
                onClick={() => {
                  runViewTransition(() => {
                    setEditorMode('edit');
                    setView('editor');
                  });
                }}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-[12.5px] font-medium text-[var(--ink-primary)] bg-[var(--bg-card)] hover:bg-[var(--bg-subtle)] border border-[var(--border-subtle)] hover:border-[var(--border-default)] rounded-[7px] shadow-[var(--shadow-xs)] transition cursor-pointer"
              >
                <Pencil className="w-3.5 h-3.5 text-[var(--ink-muted)]" aria-hidden="true" />
                <span>Edit</span>
              </button>

              <button
                type="button"
                aria-pressed={drawerOpen}
                onClick={() => setDrawerOpen((d) => !d)}
                className={`p-1.5 rounded-[7px] transition cursor-pointer ${
                  drawerOpen
                    ? 'bg-[var(--bg-active)] text-[var(--ink-primary)]'
                    : 'text-[var(--ink-muted)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-hover)]'
                }`}
                title="Toggle document margin (⌘.)"
                aria-label="Toggle document margin"
              >
                <PanelRight className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>
          )}
        </header>

        {/* Workspace Split */}
        <div className="flex-1 flex flex-col xl:flex-row min-w-0 lg:overflow-hidden">
          <main
            id="reader-scroll-container"
            className="flex-1 min-w-0 lg:overflow-y-auto app-scroll"
          >
            {view === 'activity' && (
              <ActivityInbox
                proposals={proposals}
                activity={activity}
                theme={theme}
                onOpenPage={selectPage}
                onRefresh={() => loadWorkspace()}
              />
            )}

            {view === 'import' && (
              <ImportTriage
                defaultWorkspace={page?.frontmatter.workspace ?? 'default'}
                theme={theme}
                onExecuted={() => {
                  void loadWorkspace();
                }}
                onOpenPage={selectPage}
                onOpenActivity={() => {
                  runViewTransition(() => setView('activity'), 'activity-heading');
                  void loadWorkspace();
                }}
                onNotify={notify}
              />
            )}

            {view === 'editor' && (
              <PageEditor
                mode={editorMode}
                theme={theme}
                initialPathPrefix={createPrefix}
                initialPage={editorMode === 'edit' && page ? page : undefined}
                onSaved={async (savedPath) => {
                  await loadWorkspace(savedPath);
                  notify('Document committed');
                  runViewTransition(() => setView('reader'), 'doc-heading');
                }}
                onCancel={() => runViewTransition(() => setView('reader'), 'doc-heading')}
              />
            )}

            {view === 'reader' && (
              <div className="max-w-[740px] mx-auto px-6 sm:px-10 pt-10 pb-20">
                {loadingPage && !page ? (
                  <div className="text-xs text-[var(--ink-muted)]">Loading document…</div>
                ) : page ? (
                  <article className={mergeFlash ? 'tactile-merge-flash rounded-xl' : ''}>
                    {/* SBB Signboard + High-Trust Wiki Header */}
                    <header className="mb-8 pb-6 border-b border-[var(--border-subtle)]">
                      <div className="flex items-center gap-2 mb-3">
                        <span className="inline-flex items-center px-1.5 py-0.5 rounded-[4px] bg-[var(--sector-bg)] text-[var(--sector-ink)] font-mono text-[10.5px] font-semibold uppercase tracking-[0.06em]">
                          {page.frontmatter.workspace}
                        </span>
                        <span className="text-[12.5px] font-medium text-[var(--ink-muted)]">
                          {formatSpaceName(page.frontmatter.page_type)}
                        </span>
                      </div>

                      <h1
                        id="doc-heading"
                        tabIndex={-1}
                        className="doc-headline text-[30px] sm:text-[34px] font-semibold tracking-[-0.03em] leading-[1.18] text-[var(--ink-primary)] focus:outline-none"
                      >
                        {page.frontmatter.title}
                      </h1>

                      <div className="mt-4 flex flex-wrap items-center justify-between gap-x-4 gap-y-2.5 text-[12.5px] text-[var(--ink-muted)]">
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
                          {page.frontmatter.status === 'superseded' ? (
                            <span className="inline-flex items-center gap-1.5 text-[11.5px] font-medium text-[var(--status-amber)] bg-[var(--status-amber-bg)] border border-[var(--status-amber-border)] px-2 py-0.5 rounded-full">
                              <span className="w-1.5 h-1.5 rounded-full bg-[var(--status-amber)]" />
                              <span>Superseded</span>
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1.5 text-[11.5px] font-medium text-[var(--status-green)] bg-[var(--status-green-bg)] border border-[var(--status-green-border)] px-2 py-0.5 rounded-full">
                              <span className="w-1.5 h-1.5 rounded-full bg-[var(--status-green)]" />
                              <span>Verified · Active Canon</span>
                            </span>
                          )}

                          {page.frontmatter.last_modified_by && (
                            <span className="inline-flex items-center gap-1.5 text-[var(--ink-secondary)]">
                              <span
                                aria-hidden="true"
                                className="w-4 h-4 rounded-full bg-[var(--bg-active)] text-[var(--ink-primary)] text-[10px] font-semibold inline-flex items-center justify-center"
                              >
                                {authorInitial}
                              </span>
                              <span className="font-medium text-[var(--ink-primary)]">
                                {page.frontmatter.last_modified_by.actor}
                              </span>
                            </span>
                          )}

                          <time dateTime={page.frontmatter.updated_at} className="tabular">
                            Updated {formatShortDate(page.frontmatter.updated_at)}
                          </time>

                          <span className="tabular">
                            {estimateReadingMinutes(page.content_markdown)} min read
                          </span>
                        </div>

                        <div className="flex flex-wrap items-center gap-2.5">
                          {revisionCount > 0 && (
                            <MiniTransitTrack
                              revisions={page.recent_revisions ?? []}
                              currentRevision={page.revision}
                              onSelectPass={(sha) => {
                                setHistoryOpen(true);
                                setSelectedRevSha(sha);
                              }}
                              onToggleHistory={() => {
                                setHistoryOpen((prev) => !prev);
                                setSelectedRevSha(null);
                              }}
                            />
                          )}

                          {page.frontmatter.tags.length > 0 && (
                            <div className="flex flex-wrap gap-1.5">
                              {page.frontmatter.tags.map((t) => (
                                <span
                                  key={t}
                                  className="px-2 py-0.5 rounded-full bg-[var(--bg-subtle)] text-[var(--ink-secondary)] text-[11.5px] font-medium"
                                >
                                  {t}
                                </span>
                              ))}
                            </div>
                          )}
                        </div>
                      </div>

                      {historyOpen && (
                        <TimeScrubBar
                          revisions={page.recent_revisions ?? []}
                          currentRevision={page.revision}
                          initialSelectedSha={selectedRevSha}
                          onClose={() => {
                            setHistoryOpen(false);
                            setSelectedRevSha(null);
                          }}
                        />
                      )}
                    </header>

                    {/* Reading Canvas */}
                    <MarkdownRenderer
                      markdown={page.content_markdown}
                      pageTitle={page.frontmatter.title}
                      theme={theme}
                      onWikilinkClick={selectPage}
                      onOpenSourceIndex={(idx) => {
                        const src = page.frontmatter.sources[idx];
                        if (src) {
                          setActiveSource({
                            source: src,
                            sectorCode: `S${String(idx + 1).padStart(2, '0')}`,
                          });
                        }
                      }}
                      onNotify={notify}
                    />

                    {/* Document Footer + SBB Directional Platform Cards */}
                    <footer className="mt-14 pt-6 border-t border-[var(--border-subtle)] space-y-6">
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--ink-muted)]">
                        <button
                          type="button"
                          onClick={() => {
                            runViewTransition(() => {
                              setEditorMode('edit');
                              setView('editor');
                            });
                          }}
                          className="inline-flex items-center gap-1.5 text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] cursor-pointer transition-colors"
                        >
                          <Pencil className="w-3.5 h-3.5" aria-hidden="true" />
                          <span>Edit this page</span>
                        </button>

                        {revisionCount > 0 && (
                          <button
                            type="button"
                            onClick={() => {
                              setHistoryOpen(true);
                              setSelectedRevSha(null);
                              document.getElementById('reader-scroll-container')?.scrollTo({ top: 0, behavior: 'smooth' });
                            }}
                            className="font-mono text-[11px] tabular px-2 py-0.5 rounded-md bg-[var(--bg-subtle)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] cursor-pointer transition-colors"
                          >
                            rev {page.revision.slice(0, 7)}
                          </button>
                        )}
                      </div>

                      {(prevPage || nextPage) && (
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                          {prevPage ? (
                            <button
                              type="button"
                              onClick={() => selectPage(prevPage.path)}
                              className="group text-left p-4 rounded-xl border border-[var(--border-subtle)] hover:border-[var(--border-default)] hover:bg-[var(--bg-subtle)]/60 transition cursor-pointer"
                            >
                              <div className="flex items-center gap-1.5 text-[11.5px] text-[var(--ink-muted)] mb-1">
                                <ArrowLeft className="w-3.5 h-3.5 group-hover:-translate-x-0.5 transition-transform" aria-hidden="true" />
                                <span>Previous · {formatSpaceName(prevPage.workspace)}</span>
                              </div>
                              <div className="text-[14px] font-semibold text-[var(--ink-primary)] truncate">
                                {prevPage.title}
                              </div>
                            </button>
                          ) : (
                            <div className="hidden sm:block" />
                          )}

                          {nextPage && (
                            <button
                              type="button"
                              onClick={() => selectPage(nextPage.path)}
                              className="group text-right p-4 rounded-xl border border-[var(--border-subtle)] hover:border-[var(--border-default)] hover:bg-[var(--bg-subtle)]/60 transition cursor-pointer"
                            >
                              <div className="flex items-center justify-end gap-1.5 text-[11.5px] text-[var(--ink-muted)] mb-1">
                                <span>{formatSpaceName(nextPage.workspace)} · Next</span>
                                <ArrowRight className="w-3.5 h-3.5 group-hover:translate-x-0.5 transition-transform" aria-hidden="true" />
                              </div>
                              <div className="text-[14px] font-semibold text-[var(--ink-primary)] truncate">
                                {nextPage.title}
                              </div>
                            </button>
                          )}
                        </div>
                      )}
                    </footer>
                  </article>
                ) : (
                  <div className="text-sm text-[var(--ink-muted)]">
                    Select a canonical page from Spaces or create a new document.
                  </div>
                )}
              </div>
            )}
          </main>

          {view === 'reader' && page && drawerOpen && (
            <ContextDrawer
              page={page}
              headings={tocHeadings}
              onSelectPage={selectPage}
              onOpenSource={(source, sectorCode) => setActiveSource({ source, sectorCode })}
              onCopyMarkdown={handleCopyMarkdown}
              onCommentMerged={handleCommentMerged}
              onNotify={notify}
            />
          )}
        </div>
      </div>

      <SearchModal
        open={searchOpen}
        pages={flatPages}
        theme={theme}
        onClose={() => setSearchOpen(false)}
        onSelectPage={selectPage}
        onOpenNewPage={() => {
          setCreatePrefix(undefined);
          runViewTransition(() => {
            setEditorMode('create');
            setView('editor');
          });
        }}
        onOpenActivity={() => {
          runViewTransition(() => setView('activity'), 'activity-heading');
          loadWorkspace();
        }}
        onOpenImport={() => {
          runViewTransition(() => setView('import'), 'import-heading');
        }}
        onOpenTokens={() => setTokensOpen(true)}
        onToggleTheme={toggleTheme}
        onCopyMarkdown={view === 'reader' && page ? handleCopyMarkdown : undefined}
      />
      <SourceDrawer
        source={activeSource?.source ?? null}
        sectorCode={activeSource?.sectorCode ?? null}
        activity={activity}
        theme={theme}
        onClose={() => setActiveSource(null)}
      />
      <TokensModal open={tokensOpen} onClose={() => setTokensOpen(false)} onNotify={notify} />
      <Toast message={toastMsg} />
    </div>
  );
}

export default App;
