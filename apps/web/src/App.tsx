import { useCallback, useEffect, useState } from 'react';
import { Menu, PanelRight, Pencil } from 'lucide-react';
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
import { MarkdownRenderer } from './components/MarkdownRenderer';
import { PageEditor } from './components/PageEditor';
import { SearchModal } from './components/SearchModal';
import { Sidebar } from './components/Sidebar';
import { TimeScrubBar } from './components/TimeScrubBar';
import { TokensModal } from './components/TokensModal';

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

  const loadWorkspace = useCallback(async (preferredPath?: string) => {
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
  }, [activePath]);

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

  // Global Cmd/Ctrl+K shortcut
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
    setView('reader');
    setActivePath(pagePath);
    setLoadingPage(true);
    try {
      const res = await api.readPage(pagePath);
      setPage(res);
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

  if (!auth) {
    return (
      <div className="min-h-screen bg-[#FCFBF9] flex items-center justify-center text-xs text-[#6B7280]">
        Loading Distral Docs...
      </div>
    );
  }

  if (!auth.authenticated || !auth.principal) {
    return <LoginScreen authMode={auth.auth_mode} onLoggedIn={checkAuthAndLoad} />;
  }

  const pendingCount = proposals.filter((p) => p.status === 'pending_review').length;

  return (
    <div className="min-h-screen lg:h-screen lg:overflow-hidden flex bg-[#FCFBF9] text-[#141517]">
      <Sidebar
        tree={tree}
        activePath={activePath}
        pendingCount={pendingCount}
        view={view}
        openMobile={mobileNavOpen}
        onCloseMobile={() => setMobileNavOpen(false)}
        onSelectPage={selectPage}
        onOpenSearch={() => setSearchOpen(true)}
        onOpenActivity={() => {
          setMobileNavOpen(false);
          setView('activity');
          loadWorkspace();
        }}
        onOpenNewPage={() => {
          setMobileNavOpen(false);
          setEditorMode('create');
          setView('editor');
        }}
        onOpenTokens={() => {
          setMobileNavOpen(false);
          setTokensOpen(true);
        }}
        onLogout={handleLogout}
        subject={auth.principal.subject}
      />

      <div className="flex-1 min-w-0 flex flex-col lg:h-screen lg:overflow-hidden">
        {/* Top Minimalist Header Bar */}
        <header className="h-12 border-b border-[#E2E4E9] px-4 lg:px-6 flex items-center justify-between bg-[#FCFBF9]/95 sticky top-0 z-20">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileNavOpen(true)}
              className="lg:hidden p-1.5 text-[#374151] hover:bg-[#F4F5F7] rounded cursor-pointer"
              aria-label="Open navigation"
            >
              <Menu className="w-4 h-4" />
            </button>
            <div className="text-xs font-mono text-[#6B7280] truncate">
              {view === 'activity'
                ? 'review / activity-feed'
                : view === 'editor'
                  ? editorMode === 'create'
                    ? 'wiki / new-page'
                    : `edit / ${page?.page_path ?? ''}`
                  : page?.page_path ?? 'wiki'}
            </div>
          </div>

          {view === 'reader' && page && (
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => {
                  setEditorMode('edit');
                  setView('editor');
                }}
                className="flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium text-[#374151] bg-[#F4F5F7] border border-[#E2E4E9] rounded hover:bg-[#EAECEF] cursor-pointer"
              >
                <Pencil className="w-3.5 h-3.5" /> Edit
              </button>
              <button
                type="button"
                onClick={() => setDrawerOpen((d) => !d)}
                className={`p-1.5 rounded border transition cursor-pointer ${
                  drawerOpen
                    ? 'bg-[#141517] text-white border-[#141517]'
                    : 'bg-[#F4F5F7] text-[#374151] border-[#E2E4E9]'
                }`}
                title="Toggle provenance & backlinks drawer"
              >
                <PanelRight className="w-4 h-4" />
              </button>
            </div>
          )}
        </header>

        {/* Main Body */}
        <div className="flex-1 flex flex-col xl:flex-row min-w-0 lg:overflow-hidden">
          <main className="flex-1 min-w-0 lg:overflow-y-auto">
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
                  setView('reader');
                }}
                onCancel={() => setView('reader')}
              />
            )}

            {view === 'reader' && (
              <div className="max-w-3xl mx-auto px-6 sm:px-10 py-8">
                {loadingPage && !page ? (
                  <div className="text-xs text-[#6B7280]">Loading page...</div>
                ) : page ? (
                  <article>
                    {/* High-Trust Swiss Document Header */}
                    <div className="mb-7 pb-5 border-b border-[#E2E4E9]">
                      <div className="flex flex-wrap items-center gap-2 text-[11px] font-medium text-[#6B7280] mb-2">
                        <span className="px-2 py-0.5 rounded bg-[#F4F5F7] border border-[#E2E4E9] text-[#141517] uppercase tracking-wider">
                          {page.frontmatter.workspace}
                        </span>
                        <span className="px-2 py-0.5 rounded bg-[#F4F5F7] border border-[#E2E4E9] uppercase tracking-wider">
                          {page.frontmatter.page_type}
                        </span>
                        <span
                          className={`px-2 py-0.5 rounded uppercase tracking-wider ${
                            page.frontmatter.status === 'superseded'
                              ? 'bg-[#FEF3C7] text-[#92400E]'
                              : 'bg-[#ECFDF5] text-[#065F46]'
                          }`}
                        >
                          {page.frontmatter.status}
                        </span>
                        {page.frontmatter.tags.map((tag) => (
                          <span key={tag} className="font-mono text-[#4B5563]">
                            #{tag}
                          </span>
                        ))}
                      </div>

                      <h1 className="text-3xl font-bold tracking-tight text-[#141517]">
                        {page.frontmatter.title}
                      </h1>
                    </div>

                    <MarkdownRenderer
                      markdown={page.content_markdown}
                      onWikilinkClick={selectPage}
                    />

                    <TimeScrubBar
                      revisions={page.recent_revisions ?? []}
                      currentRevision={page.revision}
                    />
                  </article>
                ) : (
                  <div className="text-sm text-[#6B7280]">
                    Select a canonical page from the sidebar or create a new page.
                  </div>
                )}
              </div>
            )}
          </main>

          {view === 'reader' && page && drawerOpen && (
            <ContextDrawer page={page} onSelectPage={selectPage} />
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
