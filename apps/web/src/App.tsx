import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  ChevronRight,
  Download,
  FileDown,
  History,
  KeyRound,
  Link2,
  Maximize2,
  Menu,
  Mic,
  Minimize2,
  FolderInput,
  MoreHorizontal,
  Network,
  PanelRight,
  Pencil,
  Printer,
  Search,
  Share2,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import {
  api,
  ApiError,
  type AuditRecord,
  type AuthMeResponse,
  type ChangeProposal,
  type CommentThread,
  type FreshnessReportResponse,
  type PageReadResponse,
  type PageTreeNode,
  type SourceRef,
} from './api';
import { BrandMark } from './components/BrandMark';
import { ContextDrawer } from './components/ContextDrawer';
import { DocumentPanel, useDocumentPanel } from './components/DocumentPanel';
import type { UnsavedEdits } from './ui/editor-logic';
import { workspaceOfPath } from './ui/extension-blocks';
import { LoginScreen } from './components/LoginScreen';
import { extractHeadings, MarkdownRenderer } from './components/MarkdownRenderer';
import { OpenApiReferenceBlock } from './components/OpenApiReferenceBlock';
import { LivePageStatus } from './live/LivePageStatus';
import { SearchModal } from './components/SearchModal';
import { Sidebar } from './components/Sidebar';
import { NotificationsMenu } from './components/NotificationsMenu';
import { useTaskToggles } from './components/useTaskToggles';
import { WatchButton } from './components/WatchButton';
import { QuotedPage } from './components/QuotedPage';
import { SourceDrawer } from './components/SourceDrawer';
import { TimeScrubBar } from './components/TimeScrubBar';
import { Status } from './components/ViewChrome';

const ActivityInbox = lazy(() =>
  import('./components/ActivityInbox').then((m) => ({ default: m.ActivityInbox })),
);
const ImportTriage = lazy(() =>
  import('./components/ImportTriage').then((m) => ({ default: m.ImportTriage })),
);
const GraphView = lazy(() =>
  import('./components/GraphView').then((m) => ({ default: m.GraphView })),
);
const ReconciliationView = lazy(() =>
  import('./components/ReconciliationView').then((m) => ({ default: m.ReconciliationView })),
);
const PageEditor = lazy(() =>
  import('./components/PageEditor').then((m) => ({ default: m.PageEditor })),
);
const TokensModal = lazy(() =>
  import('./components/TokensModal').then((m) => ({ default: m.TokensModal })),
);
const VoiceCaptureModal = lazy(() =>
  import('./components/VoiceCaptureModal').then((m) => ({ default: m.VoiceCaptureModal })),
);
const UsersModal = lazy(() =>
  import('./components/UsersModal').then((m) => ({ default: m.UsersModal })),
);
const ExtensionsModal = lazy(() =>
  import('./components/ExtensionsModal').then((m) => ({ default: m.ExtensionsModal })),
);
const TrashModal = lazy(() =>
  import('./components/TrashModal').then((m) => ({ default: m.TrashModal })),
);
import {
  EmptyWikiPanel,
  InlineBanner,
  PageProblemPanel,
  ServerUnreachable,
  useOnline,
  type PageProblem,
} from './components/StatePanels';
import { AppShellSkeleton, ConfirmDialog, DocumentSkeleton } from './components/UiStates';
import { Toast, type Notice, type NoticeAction, type Notify } from './components/Toast';
import { DOCS_ROOT, extractSpaces, SAMPLE_STARTER_PAGES } from './ui/page-templates';
import { publicDocsUrl } from './ui/public-docs-route';
import { operationOfPage, operationUrl } from './ui/dev-docs';
import { shortPagePath } from './ui/markdown-render';
import { joinPageFolders } from './ui/page-tree';
import { ChangePasswordModal } from './components/ChangePasswordModal';
import { ShareDialog } from './components/ShareDialog';
import { PageActionsDialog, type PageAction } from './components/PageActionsDialog';
import {
  copyText,
  estimateReadingMinutes,
  flattenTreeFiles,
  formatPageSlug,
  formatShortDate,
  formatSpaceName,
  reducedMotion,
  runViewTransition,
  shortcutLabel,
  useDocWidth,
  useTheme,
} from './ui/platform';
import { usePersonNames } from './ui/person-names';
import { describeFreshness } from './ui/freshness';
import { menuItems, nextMenuItem } from './ui/menu-keys';
import {
  defaultDeveloperMode,
  isCloudWorkspace,
  loadDeveloperMode,
  modeCopy,
  saveDeveloperMode,
} from './ui/mode-copy';
import { classifyBootError, type BootErrorState } from './ui/boot-error';
import type { CommentQuote } from './ui/comment-quotes';
import { DeveloperModeContext } from './components/DeveloperMode';
import { PersonName } from './components/PersonName';
import { parseLocation, routeHref, type Route } from './ui/routes';

type ErrorKind = 'not_found' | 'forbidden' | 'unauthorized' | 'offline' | 'failed';

function classifyError(err: unknown): ErrorKind {
  if (err instanceof ApiError) {
    if (err.status === 404) return 'not_found';
    if (err.status === 403) return 'forbidden';
    if (err.status === 401) return 'unauthorized';
    return 'failed';
  }
  // fetch() rejects with a TypeError when the network or server is unreachable.
  if (err instanceof TypeError) return 'offline';
  return 'failed';
}

function defaultPagePath(nodes: PageTreeNode[]): string | null {
  return nodes.some((n) => n.path === 'wiki/index.md') ? 'wiki/index.md' : findFirstFilePath(joinPageFolders(nodes));
}

function currentLocation(): string {
  return `${window.location.pathname}${window.location.search}`;
}

/** The `#...` part of the address, or '' when there is none or it isn't valid. */
function headingInUrl(): string {
  try {
    return decodeURIComponent(window.location.hash.slice(1));
  } catch {
    return '';
  }
}

function findFirstFilePath(nodes: readonly PageTreeNode[]): string | null {
  for (const n of nodes) {
    if (n.type === 'file') return n.path;
    if (n.children) {
      const found = findFirstFilePath(n.children);
      if (found) return found;
    }
  }
  return null;
}

/** Search in the header on small screens, where the sidebar's search box is folded away. */
function PhoneSearchButton({ onClick }: { onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label="Search docs"
      className="lg:hidden shrink-0 p-2 rounded-sm text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
    >
      <Search className="w-3.5 h-3.5" aria-hidden="true" />
    </button>
  );
}

export function App() {
  const { theme, toggleTheme } = useTheme();
  const { docWidth, toggleDocWidth } = useDocWidth();
  const [auth, setAuth] = useState<AuthMeResponse | null>(null);
  // Simple mode by default in Cloud workspaces and read-only demos; each person can switch in the sidebar.
  const isDemo = Boolean(auth?.read_only_demo);
  /** Whether this person may add and change pages; read-only people aren't offered it. */
  const canWriteNow = Boolean(
    !isDemo && auth?.principal && auth.principal.role !== 'viewer' && auth.principal.scopes.includes('knowledge:write'),
  );
  const [developerMode, setDeveloperMode] = useState(() => defaultDeveloperMode());
  const authSubject = auth?.principal?.subject ?? null;
  const personName = usePersonNames();
  const modeSubject = authSubject ?? 'guest';
  useEffect(() => {
    setDeveloperMode(loadDeveloperMode(modeSubject, undefined, undefined, isDemo));
  }, [modeSubject, isDemo]);
  const toggleDeveloperMode = useCallback(() => {
    setDeveloperMode((prev) => {
      const next = !prev;
      saveDeveloperMode(modeSubject, next);
      return next;
    });
  }, [modeSubject]);
  const copy = modeCopy(developerMode);
  const [tree, setTree] = useState<PageTreeNode[]>([]);
  const [page, setPage] = useState<PageReadResponse | null>(null);
  const activePath = page?.page_path ?? null;
  const [proposals, setProposals] = useState<ChangeProposal[]>([]);
  const [activity, setActivity] = useState<AuditRecord[]>([]);
  const [freshnessReport, setFreshnessReport] = useState<FreshnessReportResponse | null>(null);
  const [conflictCount, setConflictCount] = useState(0);
  const [reconciliationRoute, setReconciliationRoute] = useState<{
    claimId?: string;
    entityId?: string;
  }>({});
  const [verifyingPage, setVerifyingPage] = useState(false);
  const [view, setView] = useState<
    'reader' | 'editor' | 'activity' | 'reconciliation' | 'import' | 'graph'
  >('reader');
  const [graphFocus, setGraphFocus] = useState<string | undefined>(undefined);
  const [editorMode, setEditorMode] = useState<'create' | 'edit'>('edit');
  const [createPrefix, setCreatePrefix] = useState<string | undefined>(undefined);
  const [createTemplateId, setCreateTemplateId] = useState<string | undefined>(undefined);
  const [createInitialContent, setCreateInitialContent] = useState<string | undefined>(undefined);
  const [pendingLeaveAction, setPendingLeaveAction] = useState<(() => void) | null>(null);
  const [activationDismissed, setActivationDismissed] = useState<boolean>(() => {
    try {
      return typeof window !== 'undefined' && window.localStorage.getItem('distral:activation-dismissed') === '1';
    } catch {
      return false;
    }
  });
  const margin = useDocumentPanel(true);
  // The comment thread a notification pointed at, so the drawer can open on it.
  const [focusThread, setFocusThread] = useState<{ path: string; threadId: string } | null>(null);
  // Words the reader chose to comment on, the page's threads, and the thread whose words to show.
  const [commentQuote, setCommentQuote] = useState<CommentQuote | null>(null);
  const [pageThreads, setPageThreads] = useState<CommentThread[]>([]);
  const [shownThread, setShownThread] = useState<{ threadId: string } | null>(null);
  const [commentsVersion, setCommentsVersion] = useState(0);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [selectedRevSha, setSelectedRevSha] = useState<string | null>(null);
  const [activeSource, setActiveSource] = useState<{
    source: SourceRef;
    sectorCode: string;
  } | null>(null);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [tokensOpen, setTokensOpen] = useState(false);
  const [voiceCaptureOpen, setVoiceCaptureOpen] = useState(false);
  const [passwordModalOpen, setPasswordModalOpen] = useState(false);
  const [membersOpen, setMembersOpen] = useState(false);
  const [extensionsOpen, setExtensionsOpen] = useState(false);
  const [trashOpen, setTrashOpen] = useState(false);
  const [pageAction, setPageAction] = useState<PageAction | null>(null);
  const [pageMenuOpen, setPageMenuOpen] = useState(false);
  const pageMenuRef = useRef<HTMLDivElement>(null);
  const [pendingPath, setPendingPath] = useState<string | null>(null);
  const loadingPage = pendingPath !== null;
  const [toastMsg, setToastMsg] = useState<Notice | null>(null);
  const [shareOpen, setShareOpen] = useState(false);
  const toastTimerRef = useRef<number | null>(null);
  const [bootError, setBootError] = useState<BootErrorState | null>(null);
  const [pageProblem, setPageProblem] = useState<PageProblem | null>(null);
  const [listsError, setListsError] = useState<string | null>(null);
  const [listsLoaded, setListsLoaded] = useState(false);
  const pageRequestRef = useRef(0);
  const refreshRequestRef = useRef(0);
  const openMarginOnLoad = useRef(false);
  /** Heading to scroll to once the page being opened is on screen. */
  const pendingHeadingRef = useRef<string | null>(null);
  /** Path and query of the route on screen, to tell real navigation from in-page #anchor jumps. */
  const appliedUrlRef = useRef<string | null>(null);
  const treeRef = useRef<PageTreeNode[]>([]);
  /** True while the editor holds changes that aren't saved yet. */
  const editorDirtyRef = useRef(false);
  const [editorDirty, setEditorDirty] = useState(false);
  /** True when only the details would be lost: the page's text is kept in the shared draft. */
  const [onlyDetailsUnsaved, setOnlyDetailsUnsaved] = useState(false);
  const handleDirtyChange = useCallback((unsaved: UnsavedEdits) => {
    editorDirtyRef.current = unsaved !== false;
    setEditorDirty(unsaved !== false);
    // Kept while the dialog closes, so its words don't change under the reader.
    if (unsaved) setOnlyDetailsUnsaved(unsaved === 'details');
  }, []);
  /** Asks before throwing away unsaved edits using an accessible in-app dialog. */
  const confirmLeave = useCallback((onProceed?: () => void) => {
    if (!editorDirtyRef.current) return true;
    if (onProceed) {
      setPendingLeaveAction(() => onProceed);
    }
    return false;
  }, []);
  const online = useOnline();

  const notify = useCallback<Notify>((text, tone = 'success', action?: NoticeAction) => {
    setToastMsg({ text, tone, action });
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current =
      tone === 'error'
        ? null
        : window.setTimeout(() => setToastMsg(null), action ? 6000 : 2500);
  }, []);
  useEffect(() => () => { if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current); }, []);

  // Every destination owns its fetch, deferred DOM update and focus transfer.
  const beginNavigation = useCallback((path: string | null = null) => {
    const id = ++pageRequestRef.current;
    openMarginOnLoad.current = false;
    setFocusThread(null);
    setToastMsg((notice) => notice?.tone === 'error' ? null : notice);
    setPendingPath(path);
    setMobileNavOpen(false);
    margin.closeSheet();
    return () => id === pageRequestRef.current;
  }, [margin.closeSheet]);

  const handleAuthLost = useCallback(() => {
    beginNavigation();
    setPage(null);
    setToastMsg(null);
    setAuth((prev) => (prev ? { ...prev, authenticated: false, principal: undefined } : prev));
  }, [beginNavigation]);

  /** Reloads the page tree, proposals and activity log. Returns the tree, or null on failure. */
  const refreshLists = useCallback(async (): Promise<PageTreeNode[] | null> => {
    try {
      const [treeRes, docsRes, propRes, actRes, freshRes, conflictRes] = await Promise.all([
        api.tree(),
        api.tree('docs'),
        api.proposals(),
        api.activity(40),
        api.freshness().catch(() => null),
        api.listReconciliationConflicts({ limit: 200 }).catch(() => null),
      ]);
      // Developer docs follow the spaces, under a heading of their own, once there are any.
      const pages: PageTreeNode[] =
        docsRes.pages.length > 0
          ? [...treeRes.pages, { name: 'developer-docs', path: DOCS_ROOT, type: 'dir', children: docsRes.pages }]
          : treeRes.pages;
      treeRef.current = pages;
      setTree(pages);
      setProposals(propRes.proposals);
      setActivity(actRes.entries);
      setFreshnessReport(freshRes);
      if (conflictRes) {
        setConflictCount(
          conflictRes.conflicts.filter(
            (c) => c.status === 'open' || c.status === 'under_review' || c.status === 'reopened',
          ).length,
        );
      }
      setListsError(null);
      setListsLoaded(true);
      return pages;
    } catch (err) {
      const kind = classifyError(err);
      if (kind === 'unauthorized') {
        handleAuthLost();
        return null;
      }
      setListsError(
        kind === 'offline'
          ? 'Can’t reach the server, so the page list may be out of date.'
          : 'The page list didn’t load. The server returned an error.',
      );
      return null;
    }
  }, [handleAuthLost]);

  /** A refresh may supersede another refresh, but never a navigation or its focus transfer. */
  const refreshPage = useCallback(
    async (path: string, mergedFrom?: string) => {
      if (currentLocation() !== routeHref({ kind: 'page', path })) return false;
      const navigation = pageRequestRef.current;
      const refresh = ++refreshRequestRef.current;
      const current = () => navigation === pageRequestRef.current && refresh === refreshRequestRef.current;
      try {
        const res = await api.readPage(path);
        if (!current()) return false;
        setPage(res);
        if (mergedFrom && res.revision !== mergedFrom) notify('Merged into the page');
        return true;
      } catch (err) {
        if (!current()) return false;
        const kind = classifyError(err);
        if (kind === 'unauthorized') handleAuthLost();
        else if (kind === 'offline' || kind === 'failed') {
          notify('Could not refresh this page. Reload to see the latest changes.', 'error');
        } else {
          setPage(null);
          setPageProblem({ kind, target: path });
        }
        return false;
      }
    },
    [handleAuthLost, notify],
  );

  const openPage = useCallback(
    async (pagePath: string) => {
      const current = beginNavigation(pagePath);
      try {
        const res = await api.readPage(pagePath);
        if (!current()) return;
        runViewTransition(() => {
          pendingHeadingRef.current = headingInUrl();
          setHistoryOpen(false);
          setSelectedRevSha(null);
          setActiveSource(null);
          setPageProblem(null);
          setPendingPath(null);
          setView('reader');
          setPage(res);
        }, 'doc-heading', current);
      } catch (err) {
        if (!current()) return;
        setPendingPath(null);
        const kind = classifyError(err);
        if (kind === 'unauthorized') {
          handleAuthLost();
          return;
        }
        runViewTransition(() => {
          setPage(null);
          setView('reader');
          setPageProblem({ kind, target: pagePath });
        }, 'problem-heading', current);
      }
    },
    [beginNavigation, handleAuthLost],
  );

  // Position the committed page before the browser captures its new frame.
  useLayoutEffect(() => {
    if (!page || view !== 'reader' || pendingHeadingRef.current === null) return;
    if (openMarginOnLoad.current) {
      openMarginOnLoad.current = false;
      margin.setOpen(true);
    }
    const anchor = pendingHeadingRef.current && document.getElementById(pendingHeadingRef.current);
    pendingHeadingRef.current = null;
    if (anchor) anchor.scrollIntoView();
    else {
      document.getElementById('reader-scroll-container')?.scrollTo({ top: 0 });
      window.scrollTo({ top: 0 });
    }
  }, [page, view, margin.setOpen]);

  const editPage = useCallback(() => {
    if (loadingPage) return;
    const current = beginNavigation();
    runViewTransition(() => {
      setEditorMode('edit');
      setView('editor');
    }, undefined, current);
  }, [beginNavigation, loadingPage]);

  /** Shows the view a route names, without touching browser history. */
  const applyRoute = useCallback(
    async (route: Route) => {
      appliedUrlRef.current = currentLocation();
      if (route.kind === 'page') return openPage(route.path);
      const current = beginNavigation();
      switch (route.kind) {
        case 'activity':
          setPageProblem(null);
          runViewTransition(() => setView('activity'), 'activity-heading', current);
          return;
        case 'reconciliation':
          setPageProblem(null);
          setReconciliationRoute({ claimId: route.claimId, entityId: route.entityId });
          runViewTransition(() => setView('reconciliation'), 'reconciliation-heading', current);
          return;
        case 'import':
          setPageProblem(null);
          runViewTransition(() => setView('import'), 'import-heading', current);
          return;
        case 'graph':
          setPageProblem(null);
          setGraphFocus(route.focus);
          runViewTransition(() => setView('graph'), 'graph-heading', current);
          return;
        case 'new':
          setPageProblem(null);
          setCreatePrefix(route.prefix);
          runViewTransition(() => {
            setEditorMode('create');
            setView('editor');
          }, undefined, current);
          return;
        case 'home': {
          const target = defaultPagePath(treeRef.current);
          if (target) {
            window.history.replaceState(null, '', routeHref({ kind: 'page', path: target }));
            appliedUrlRef.current = currentLocation();
            await openPage(target);
          } else {
            setPage(null);
            setPageProblem(null);
            setView('reader');
          }
          return;
        }
        case 'not_found':
          setPage(null);
          setView('reader');
          setPageProblem({ kind: 'bad_url', target: route.url });
          return;
      }
    },
    [beginNavigation, openPage],
  );

  /** Moves to a route and records it in browser history, so links, refresh and Back work. */
  const navigate = useCallback(
    (route: Route, opts: { replace?: boolean; force?: boolean; heading?: string; openMargin?: boolean; threadId?: string } = {}) => {
      if (!canWriteNow && (route.kind === 'new' || route.kind === 'import')) {
        return;
      }
      const go = () => {
        if (route.kind !== 'new') {
          setCreateTemplateId(undefined);
          setCreateInitialContent(undefined);
        }
        const hash = opts.heading ? `#${opts.heading}` : '';
        const url = `${routeHref(route)}${hash}`;
        if (url !== `${currentLocation()}${hash && window.location.hash}`) {
          if (opts.replace) window.history.replaceState(null, '', url);
          else window.history.pushState(null, '', url);
        }
        void applyRoute(route);
        if (route.kind === 'page' && opts.openMargin) {
          openMarginOnLoad.current = true;
          if (opts.threadId) setFocusThread({ path: route.path, threadId: opts.threadId });
        }
      };
      if (!opts.force && !confirmLeave(go)) return;
      go();
    },
    [applyRoute, confirmLeave, canWriteNow],
  );

  const selectPage = useCallback(
    (pagePath: string, heading?: string) => navigate({ kind: 'page', path: pagePath }, { heading }),
    [navigate],
  );

  // The address bar can still ask for a page that only writers get (a shared link to /new).
  useEffect(() => {
    if (!auth?.authenticated || canWriteNow) return;
    if (view !== 'import' && !(view === 'editor' && editorMode === 'create')) return;
    navigate({ kind: 'home' }, { replace: true, force: true });
    if (!isDemo) notify('Your access here is read-only. Ask an admin if you need to add pages.', 'info');
  }, [auth?.authenticated, canWriteNow, isDemo, view, editorMode, navigate, notify]);

  const checkAuthAndLoad = useCallback(async (opts?: { silent?: boolean }) => {
    if (!opts?.silent) setBootError(null);
    let me: AuthMeResponse;
    try {
      me = await api.me();
    } catch (err) {
      const next = classifyBootError(err, { cloudWorkspace: isCloudWorkspace() });
      if (next.redirectToLogin) {
        window.location.assign(`/login?next=${encodeURIComponent(window.location.pathname + window.location.search)}`);
        return;
      }
      setBootError(next);
      return;
    }
    setBootError(null);
    setAuth(me);
    if (me.authenticated) {
      await refreshLists();
      await applyRoute(parseLocation(window.location.pathname, window.location.search));
    }
  }, [refreshLists, applyRoute]);

  useEffect(() => {
    void checkAuthAndLoad();
    // Run once on start; later sign-ins call checkAuthAndLoad directly.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const signedIn = Boolean(auth?.authenticated);
  useEffect(() => {
    if (!signedIn) return;
    const onPopState = () => {
      // Table-of-contents links change only the #hash; the page on screen stays.
      if (currentLocation() === appliedUrlRef.current) return;
      const targetUrl = currentLocation();
      if (!confirmLeave(() => {
        window.history.pushState(null, '', targetUrl);
        void applyRoute(parseLocation(window.location.pathname, window.location.search));
      })) {
        // Undo the Back or Forward step so the address still matches the open editor.
        if (appliedUrlRef.current) window.history.pushState(null, '', appliedUrlRef.current);
        return;
      }
      void applyRoute(parseLocation(window.location.pathname, window.location.search));
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, [applyRoute, signedIn, confirmLeave]);

  // Closing the tab, reloading or typing a new address while edits are unsaved gets the browser's own warning.
  useEffect(() => {
    if (!editorDirty) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [editorDirty]);

  useEffect(() => {
    const base = 'Distral Docs';
    let title = base;
    if (view === 'activity') title = `Review & Activity · ${base}`;
    else if (view === 'reconciliation') title = `Facts & Reconciliation · ${base}`;
    else if (view === 'import') title = `Import · ${base}`;
    else if (view === 'graph') title = `Knowledge Graph · ${base}`;
    else if (view === 'editor')
      title =
        editorMode === 'create'
          ? `New page · ${base}`
          : `Editing ${page?.frontmatter.title ?? 'page'} · ${base}`;
    else if (page) title = `${page.frontmatter.title} · ${base}`;
    else if (pageProblem) title = `Page not found · ${base}`;
    document.title = title;
  }, [view, editorMode, page, pageProblem]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setSearchOpen((prev) => !prev);
        return;
      }
      if (view === 'reader' && page && (e.metaKey || e.ctrlKey) && e.key === '.') {
        e.preventDefault();
        margin.toggle();
        return;
      }
      const tag = (e.target as HTMLElement | null)?.tagName;
      const isEditable =
        tag === 'INPUT' ||
        tag === 'TEXTAREA' ||
        tag === 'SELECT' ||
        (e.target as HTMLElement | null)?.isContentEditable;
      if (
        canWriteNow &&
        !isEditable &&
        !searchOpen &&
        !tokensOpen &&
        !activeSource &&
        !document.querySelector('dialog[open]') &&
        view === 'reader' &&
        page &&
        e.key.toLowerCase() === 'e' &&
        !e.metaKey &&
        !e.ctrlKey
      ) {
        e.preventDefault();
        editPage();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [canWriteNow, view, page, searchOpen, tokensOpen, activeSource, editPage, margin.toggle]);

  async function handleLogout() {
    const runLogout = async () => {
      beginNavigation();
      try {
        const res = await api.logout();
        // Single sign-on: let the provider end its session too, so the next sign-in asks again.
        if (res.logout_url && /^https?:\/\//.test(res.logout_url)) {
          window.location.assign(res.logout_url);
          return;
        }
      } catch {
        // Signing out locally still matters if the server is unreachable.
      }
      setAuth((prev) => (prev ? { ...prev, authenticated: false, principal: undefined } : null));
      setPage(null);
      setTree([]);
      treeRef.current = [];
      setListsLoaded(false);
    };
    if (!confirmLeave(() => void runLogout())) return;
    await runLogout();
  }

  useEffect(() => {
    if (!pageMenuOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (pageMenuRef.current && !pageMenuRef.current.contains(e.target as Node)) setPageMenuOpen(false);
    };
    const button = pageMenuRef.current?.querySelector('button');
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setPageMenuOpen(false);
        button?.focus();
      } else if (e.key === 'Tab') {
        setPageMenuOpen(false);
      } else {
        const items = menuItems(pageMenuRef.current);
        const next = nextMenuItem(e.key, items.indexOf(document.activeElement as HTMLElement), items.length);
        if (next === null) return;
        e.preventDefault();
        items[next]!.focus();
      }
    };
    menuItems(pageMenuRef.current)[0]?.focus();
    document.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [pageMenuOpen]);

  /** Sidebar drag and drop: move a page into a folder, keeping its file name. */
  const handleDropPage = useCallback(
    async (pagePath: string, dirPath: string) => {
      const fileName = pagePath.split('/').pop()!;
      const target = `${dirPath.replace(/\/+$/, '')}/${fileName}`;
      if (target === pagePath) return;
      try {
        const current = await api.readPage(pagePath);
        const res = await api.movePage({ page_path: pagePath, expected_revision: current.revision, new_path: target });
        await refreshLists();
        if (activePath === pagePath && currentLocation() === routeHref({ kind: 'page', path: pagePath })) navigate({ kind: 'page', path: res.page_path }, { replace: true, force: true });
        const n = res.updated_references.length;
        notify(`Moved to ${formatSpaceName(dirPath === DOCS_ROOT ? 'developer-docs' : dirPath.replace(/^wiki\//, ''))}${n ? `, and updated ${n} linking page${n === 1 ? '' : 's'}` : ''}`);
      } catch (err) {
        notify(err instanceof ApiError ? err.message : 'The page was not moved', 'error');
      }
    },
    [activePath, navigate, notify, refreshLists],
  );

  const triggerDownload = useCallback((url: string) => {
    const a = document.createElement('a');
    a.href = url;
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    a.remove();
  }, []);

  const handleVerifyPage = useCallback(
    async (pagePath: string, expectedRevision?: string) => {
      setVerifyingPage(true);
      try {
        const res = await api.verifyPage({
          page_path: pagePath,
          expected_revision: expectedRevision,
        });
        await refreshLists();
        if (page?.page_path === pagePath && !(await refreshPage(pagePath))) return;
        notify(`Verified for ${res.review_interval_days} days`);
      } catch (err) {
        notify(err instanceof ApiError ? err.message : 'Failed to verify page', 'error');
      } finally {
        setVerifyingPage(false);
      }
    },
    [notify, refreshPage, page?.page_path, refreshLists],
  );

  const handleRestoreVersion = useCallback(
    async (pagePath: string, revision: string, onScreen: string) => {
      try {
        await api.restorePageVersion({ page_path: pagePath, revision, expected_revision: onScreen });
        await refreshLists();
        setSelectedRevSha(null);
        await refreshPage(pagePath);
        notify('Version restored');
      } catch (err) {
        const stale = err instanceof ApiError && err.code === 'REVISION_CONFLICT';
        if (stale) await refreshPage(pagePath);
        notify(
          stale
            ? 'The page changed while you were looking. Check the newest version, then restore again.'
            : err instanceof ApiError
              ? err.message
              : 'Couldn’t restore that version',
          'error',
        );
      }
    },
    [notify, refreshPage, refreshLists],
  );

  const handleCopyMarkdown = useCallback(async () => {
    if (!page) return;
    if (await copyText(page.content_markdown)) {
      notify('Markdown copied to clipboard');
    } else {
      notify('Could not copy. Download the Markdown from Export instead.', 'error');
    }
  }, [page, notify]);

  const handleLoadSampleSpace = useCallback(async () => {
    try {
      for (const sample of SAMPLE_STARTER_PAGES) {
        await api.createPage({
          page_path: sample.page_path,
          title: sample.title,
          page_type: sample.page_type,
          tags: sample.tags,
          content_markdown: sample.content_markdown,
          change_summary: 'Seed sample starter page',
        });
      }
      await refreshLists();
      navigate({ kind: 'page', path: SAMPLE_STARTER_PAGES[0]!.page_path }, { replace: true, force: true });
      notify('Loaded 3 sample pages');
    } catch (err) {
      notify(err instanceof ApiError ? err.message : 'Could not load sample pages.', 'error');
    }
  }, [navigate, notify, refreshLists]);

  /** Forgiving 1-click soft delete with Undo toast instead of a blocking modal. */
  const handleQuickDeletePage = useCallback(async () => {
    if (!page) return;
    const target = page;
    try {
      const res = await api.deletePage({
        page_path: target.page_path,
        expected_revision: target.revision,
      });
      setPage(null);
      await refreshLists();
      navigate({ kind: 'home' }, { replace: true, force: true });
      const linked = res.linked_from.length;
      const msg =
        linked > 0
          ? `Moved "${target.frontmatter.title}" to trash (${linked} page${linked === 1 ? '' : 's'} linked here)`
          : `Moved "${target.frontmatter.title}" to trash`;
      notify(msg, 'info', {
        label: 'Undo',
        onClick: async () => {
          try {
            const restored = await api.restorePage({ trash_path: res.trash_path });
            await refreshLists();
            navigate({ kind: 'page', path: restored.page_path }, { replace: true, force: true });
            notify('Page restored');
          } catch (restoreErr) {
            notify(
              restoreErr instanceof ApiError ? restoreErr.message : 'Could not restore the page from Trash.',
              'error',
            );
          }
        },
      });
    } catch (err) {
      notify(err instanceof ApiError ? err.message : 'The page was not moved to trash.', 'error');
    }
  }, [navigate, notify, page, refreshLists]);

  const dismissActivation = useCallback(() => {
    setActivationDismissed(true);
    try {
      window.localStorage.setItem('distral:activation-dismissed', '1');
    } catch {
      // Ignore storage failures.
    }
  }, []);

  const handleCommentMerged = useCallback(() => {
    void refreshLists();
    if (page) void refreshPage(page.page_path, page.revision);
  }, [refreshLists, refreshPage, page]);

  const toggleTask = useTaskToggles({
    page,
    onSaved: (path, revision, markdown) => {
      // Shown at once with its new revision; the full read then brings the date and history along.
      setPage((shown) =>
        shown?.page_path === path
          ? { ...shown, revision, content_markdown: markdown ?? shown.content_markdown }
          : shown,
      );
      if (markdown !== null) void refreshPage(path);
    },
    onFailed: (path, err) => {
      notify(
        err instanceof ApiError && err.status === 409
          ? 'Someone just changed this page. It’s up to date now, so tick the box again.'
          : 'Couldn’t save that tick. Try again in a moment.',
        'error',
      );
      void refreshPage(path);
    },
  });

  const tocHeadings = useMemo(
    () => (page ? extractHeadings(page.content_markdown, page.frontmatter.title) : []),
    [page],
  );

  const openedPath = page?.page_path;
  useEffect(() => {
    setCommentQuote(null);
    setShownThread(null);
    setPageThreads([]);
  }, [openedPath]);

  const flatPages = useMemo(() => flattenTreeFiles(joinPageFolders(tree)), [tree]);
  const spaces = useMemo(() => extractSpaces(tree), [tree]);
  const pageTitles = useMemo(
    () => new Map(flatPages.map((item) => [item.path, item.title] as const)),
    [flatPages],
  );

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
    if (bootError) {
      return (
        <ServerUnreachable
          kind={bootError.kind}
          retryAfterSeconds={bootError.retryAfter}
          cloudWorkspace={isCloudWorkspace()}
          onRetry={() => checkAuthAndLoad({ silent: bootError.kind === 'waking' })}
        />
      );
    }
    return <AppShellSkeleton />;
  }

  if (!auth.authenticated || !auth.principal) {
    return (
      <LoginScreen
        authMode={auth.auth_mode}
        setupRequired={auth.setup_required}
        setupTokenRequired={auth.setup_token_required}
        oidc={auth.oidc}
        onLoggedIn={checkAuthAndLoad}
      />
    );
  }

  const pendingCount = proposals.filter((p) => p.status === 'pending_review').length;
  const staleCount =
    (freshnessReport?.summary.stale ?? 0) + (freshnessReport?.summary.due_soon ?? 0);
  const revisionCount = page?.recent_revisions?.length ?? 0;
  const freshness = page
    ? describeFreshness(
        page.frontmatter,
        page.freshness && {
          ...page.freshness,
          verified_by: page.freshness.verified_by && personName(page.freshness.verified_by),
        },
        new Date(),
        developerMode ? 'developer' : 'simple',
      )
    : null;
  const canWrite = canWriteNow;
  const demoMcpOrigin = typeof window !== 'undefined' ? window.location.origin : 'https://demo.distral.app';

  return (
    <DeveloperModeContext.Provider value={developerMode}>
    <div className="min-h-screen lg:h-screen lg:overflow-hidden flex bg-[var(--bg-canvas)] lg:bg-[var(--bg-sidebar)] text-[var(--ink-primary)]">
      <Sidebar
        tree={tree}
        onGoHome={() => navigate({ kind: 'home' })}
        activePath={view === 'reader' || (view === 'editor' && editorMode === 'edit') ? activePath : null}
        pendingPath={pendingPath}
        pendingCount={pendingCount}
        notifications={
          isDemo ? undefined : (
            <NotificationsMenu
              pageTitles={pageTitles}
              onOpenThread={(pagePath, threadId) => {
                navigate({ kind: 'page', path: pagePath }, { openMargin: true, threadId: threadId ?? undefined });
              }}
              onOpenReviews={() => navigate({ kind: 'activity' })}
              onNavigate={() => setMobileNavOpen(false)}
            />
          )
        }
        staleCount={staleCount}
        conflictCount={conflictCount}
        view={view}
        theme={theme}
        openMobile={mobileNavOpen}
        onCloseMobile={() => setMobileNavOpen(false)}
        onSelectPage={selectPage}
        onOpenSearch={() => setSearchOpen(true)}
        onOpenActivity={() => {
          navigate({ kind: 'activity' });
          void refreshLists();
        }}
        onOpenReconciliation={() => {
          navigate({ kind: 'reconciliation' });
        }}
        onOpenImport={!canWrite ? undefined : () => navigate({ kind: 'import' })}
        onOpenGraph={() => navigate({ kind: 'graph' })}
        onOpenNewPage={!canWrite ? undefined : () => navigate({ kind: 'new' })}
        onOpenVoiceCapture={canWrite ? () => setVoiceCaptureOpen(true) : undefined}
        onOpenNewPageInSpace={
          !canWrite
            ? undefined
            : (dirPath) => {
                const cleanDir = dirPath.endsWith('/') ? dirPath : `${dirPath}/`;
                navigate({ kind: 'new', prefix: cleanDir === `${DOCS_ROOT}/` ? `${DOCS_ROOT}/default/` : cleanDir });
              }
        }
        onExportSpace={(workspace) => {
          triggerDownload(api.exportBundleUrl({ workspace, format: 'zip' }));
          notify(`Exporting ${formatSpaceName(workspace)} (.zip)`, 'info');
        }}
        onOpenTokens={() => {
          setMobileNavOpen(false);
          setTokensOpen(true);
        }}
        onOpenMembers={
          !isDemo && (auth.principal.role === 'owner' || auth.principal.role === 'admin')
            ? () => {
                setMobileNavOpen(false);
                setMembersOpen(true);
              }
            : undefined
        }
        onOpenExtensions={
          !isDemo && (auth.principal.role === 'owner' || auth.principal.role === 'admin' || auth.principal.scopes.includes('admin'))
            ? () => {
                setMobileNavOpen(false);
                setExtensionsOpen(true);
              }
            : undefined
        }
        onOpenTrash={
          isDemo
            ? undefined
            : () => {
                setMobileNavOpen(false);
                setTrashOpen(true);
              }
        }
        onMovePage={canWrite ? (pagePath, dirPath) => void handleDropPage(pagePath, dirPath) : undefined}
        onToggleTheme={toggleTheme}
        developerMode={developerMode}
        onToggleDeveloperMode={toggleDeveloperMode}
        onOpenChangePassword={
          auth.local_password_managed_by && !isDemo
            ? () => {
                setMobileNavOpen(false);
                setPasswordModalOpen(true);
              }
            : undefined
        }
        onLogout={isDemo ? undefined : handleLogout}
        subject={auth.principal.subject}
      />

      <div className="app-sheet flex-1 min-w-0 flex flex-col bg-[var(--bg-canvas)] lg:overflow-hidden">
        {loadingPage && (
          <div role="status" className="fixed top-0 inset-x-0 z-30 h-0.5 lit-bar pointer-events-none">
            <span className="sr-only">Opening {formatPageSlug(pendingPath)}…</span>
          </div>
        )}
        {view === 'editor' ? (
          <Suspense
            fallback={
              <div className="max-w-[880px] mx-auto px-6 sm:px-10 lg:px-12 pt-10 pb-20 w-full">
                <DocumentSkeleton />
              </div>
            }
          >
            <PageEditor
              key={`${editorMode}:${createPrefix ?? ''}:${createTemplateId ?? ''}:${activePath ?? ''}`}
              mode={editorMode}
              theme={theme}
              docWidth={docWidth}
              onToggleDocWidth={toggleDocWidth}
              initialPathPrefix={createPrefix}
              initialPage={editorMode === 'edit' && page ? page : undefined}
              initialTemplateId={editorMode === 'create' ? createTemplateId : undefined}
              initialContent={editorMode === 'create' ? createInitialContent : undefined}
              spaces={spaces}
              pages={flatPages}
              publishing={!auth.public_docs ? 'off' : auth.principal?.scopes.includes('admin') ? 'allowed' : 'ask_admin'}
              onOpenMobileNav={() => setMobileNavOpen(true)}
              onDirtyChange={handleDirtyChange}
              onSaved={async (savedPath) => {
                handleDirtyChange(false);
                setCreateTemplateId(undefined);
                setCreateInitialContent(undefined);
                await refreshLists();
                // Replace the editor's address so Back doesn't reopen an empty editor.
                navigate({ kind: 'page', path: savedPath }, { replace: true, force: true });
                notify(developerMode ? 'Document committed' : 'Page saved');
              }}
              onCancel={() => {
                const cancel = () => {
                  setCreateTemplateId(undefined);
                  setCreateInitialContent(undefined);
                  if (editorMode === 'edit' && page) {
                    runViewTransition(() => setView('reader'), 'doc-heading', beginNavigation());
                    // Someone may have saved the page while it was being edited here.
                    if (online) void refreshPage(page.page_path);
                  } else if (activePath && page) {
                    navigate({ kind: 'page', path: activePath }, { replace: true, force: true });
                  } else {
                    navigate({ kind: 'home' }, { replace: true, force: true });
                  }
                };
                if (!confirmLeave(cancel)) return;
                cancel();
              }}
            />
          </Suspense>
        ) : (
          <>
            {/* Wayfinding. On a wide screen the sidebar and the view's own title already say where you are. */}
            <header
              className={`h-[52px] sticky top-0 z-20 pl-4 pr-3 lg:pl-6 flex items-center justify-between gap-3 bg-[var(--bg-canvas)] shrink-0 ${
                view === 'reader' ? '' : 'lg:hidden'
              }`}
            >
          <div className="flex items-center gap-2.5 min-w-0">
            <button
              type="button"
              onClick={() => setMobileNavOpen(true)}
              className="lg:hidden shrink-0 p-1.5 text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] rounded-sm cursor-pointer"
              aria-label="Open navigation"
            >
              <Menu className="w-4 h-4" />
            </button>

            {/* The sidebar (and its logo) is hidden on small screens, so the mark rides in the header. */}
            <BrandMark className="lg:hidden shrink-0 w-5 h-5 max-[359px]:hidden" />

            <nav aria-label="Breadcrumb" className="flex items-center gap-1.5 text-sm text-[var(--ink-muted)] min-w-0">
              {view === 'reader' && page ? (
                <>
                  <span className="hidden sm:inline truncate">
                    {formatSpaceName(page.frontmatter.workspace)}
                  </span>
                  <ChevronRight
                    className="hidden sm:block w-3.5 h-3.5 text-[var(--ink-faint)] shrink-0"
                    aria-hidden="true"
                  />
                  {/* On a phone the title is right below, so the room goes to the buttons. */}
                  <span className="hidden sm:inline text-[var(--ink-primary)] font-medium truncate">
                    {page.frontmatter.title || formatSpaceName(formatPageSlug(page.page_path))}
                  </span>
                </>
              ) : (
                <span className="text-[var(--ink-primary)] font-medium">Distral Docs</span>
              )}
            </nav>
          </div>

          {!(view === 'reader' && page) && <PhoneSearchButton onClick={() => setSearchOpen(true)} />}

          {/* Focused, high-hierarchy reader header (5–6 primary controls; secondary utilities live in More) */}
          {view === 'reader' && page && (
            <div className="flex items-center gap-1 sm:gap-1.5 shrink-0">
              <PhoneSearchButton onClick={() => setSearchOpen(true)} />
              {!isDemo && (
                <LivePageStatus
                  pageId={page.page_id}
                  pagePath={page.page_path}
                  revision={page.revision}
                  onContinueEditing={canWrite ? editPage : undefined}
                  onCommentsChanged={() => setCommentsVersion((v) => v + 1)}
                  onShowLatest={(latestPath) =>
                    latestPath === page.page_path
                      ? void refreshPage(latestPath)
                      : navigate({ kind: 'page', path: latestPath }, { replace: true, force: true })
                  }
                />
              )}
              {revisionCount > 0 && (
                <button
                  type="button"
                  aria-expanded={historyOpen}
                  aria-label={copy.historyButton}
                  onClick={() => {
                    setHistoryOpen((prev) => !prev);
                    setSelectedRevSha(null);
                  }}
                  className={`inline-flex items-center gap-1.5 px-2 sm:px-2.5 py-1.5 text-xs font-medium rounded-sm transition cursor-pointer ${
                    historyOpen
                      ? 'bg-[var(--bg-active)] text-[var(--ink-primary)]'
                      : 'text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-hover)]'
                  }`}
                >
                  <History className="w-3.5 h-3.5" aria-hidden="true" />
                  <span className="hidden sm:inline">{copy.historyButton}</span>
                  <span className="hidden sm:inline tabular font-normal text-[var(--ink-muted)]">{revisionCount}</span>
                </button>
              )}

              {!isDemo && <WatchButton pagePath={page.page_path} onNotify={notify} />}

              {canWrite && (
                <button
                  type="button"
                  onClick={() => setShareOpen(true)}
                  title="Share a read-only link to this page"
                  className="inline-flex items-center gap-1.5 px-2 sm:px-2.5 py-1.5 text-xs font-medium rounded-sm text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] transition cursor-pointer"
                >
                  <Share2 className="w-3.5 h-3.5" aria-hidden="true" />
                  <span className="hidden sm:inline">Share</span>
                </button>
              )}

              {canWrite && (
                <button
                  type="button"
                  disabled={loadingPage}
                  onClick={editPage}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium btn-lit rounded-sm transition cursor-pointer disabled:opacity-50"
                >
                  <Pencil className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Edit</span>
                </button>
              )}

              <div ref={pageMenuRef} className="relative">
                <button
                  type="button"
                  aria-expanded={pageMenuOpen}
                  aria-haspopup="menu"
                  onClick={() => setPageMenuOpen((prev) => !prev)}
                  title="More page actions and export options"
                  aria-label="More page actions"
                  className={`p-1.5 rounded-sm transition cursor-pointer ${
                    pageMenuOpen
                      ? 'bg-[var(--bg-active)] text-[var(--ink-primary)]'
                      : 'text-[var(--ink-muted)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-hover)]'
                  }`}
                >
                  <MoreHorizontal className="w-4 h-4" aria-hidden="true" />
                </button>
                {pageMenuOpen && (
                  <div
                    role="menu"
                    aria-label="Page actions"
                    className="absolute right-0 mt-1.5 w-60 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] shadow-[var(--shadow-dialog)] p-1.5 z-30 text-xs"
                  >
                    {canWrite && (
                      <>
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            setPageMenuOpen(false);
                            setVoiceCaptureOpen(true);
                          }}
                          className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-sm text-left text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                        >
                          <Mic className="w-3.5 h-3.5 text-[var(--ink-muted)]" aria-hidden="true" />
                          <span>Voice capture</span>
                        </button>
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            setPageMenuOpen(false);
                            setPageAction('move');
                          }}
                          className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-sm text-left text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                        >
                          <FolderInput className="w-3.5 h-3.5 text-[var(--ink-muted)]" aria-hidden="true" />
                          <span>Rename or move…</span>
                        </button>
                      </>
                    )}
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setPageMenuOpen(false);
                        navigate({ kind: 'graph', focus: page.page_path });
                      }}
                      className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-sm text-left text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                    >
                      <Network className="w-3.5 h-3.5 text-[var(--ink-muted)]" aria-hidden="true" />
                      <span>Show in knowledge graph</span>
                    </button>
                    <button
                      type="button"
                      role="menuitemcheckbox"
                      aria-checked={docWidth === 'wide'}
                      onClick={() => {
                        toggleDocWidth();
                        setPageMenuOpen(false);
                      }}
                      className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-sm text-left text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                    >
                      {docWidth === 'wide' ? (
                        <Minimize2 className="w-3.5 h-3.5 text-[var(--ink-muted)]" aria-hidden="true" />
                      ) : (
                        <Maximize2 className="w-3.5 h-3.5 text-[var(--ink-muted)]" aria-hidden="true" />
                      )}
                      <span className="flex-1">Full width</span>
                      <span
                        aria-hidden="true"
                        className="text-xs text-[var(--ink-muted)]"
                      >
                        {docWidth === 'wide' ? 'On' : 'Off'}
                      </span>
                    </button>

                    <div className="my-1 border-t border-[var(--border-subtle)]" />
                    <div className="px-2.5 py-1 text-2xs font-medium text-[var(--ink-faint)]">
                      Export
                    </div>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setPageMenuOpen(false);
                        triggerDownload(api.exportPageUrl(page.page_path));
                        notify('Downloading Markdown', 'info');
                      }}
                      className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-sm text-left text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                    >
                      <FileDown className="w-3.5 h-3.5 text-[var(--ink-muted)]" aria-hidden="true" />
                      <span>Download page (.md)</span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setPageMenuOpen(false);
                        window.setTimeout(() => window.print(), 60);
                      }}
                      className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-sm text-left text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                    >
                      <Printer className="w-3.5 h-3.5 text-[var(--ink-muted)]" aria-hidden="true" />
                      <span>Print / Save PDF</span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setPageMenuOpen(false);
                        triggerDownload(
                          api.exportBundleUrl({
                            workspace: page.frontmatter.workspace,
                            format: 'zip',
                          }),
                        );
                        notify(`Exporting ${formatSpaceName(page.frontmatter.workspace)} (.zip)`, 'info');
                      }}
                      className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-sm text-left text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                    >
                      <Download className="w-3.5 h-3.5 text-[var(--ink-muted)]" aria-hidden="true" />
                      <span>Export {formatSpaceName(page.frontmatter.workspace)} (.zip)</span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setPageMenuOpen(false);
                        triggerDownload(api.exportBundleUrl({ format: 'zip' }));
                        notify('Exporting entire wiki (.zip)', 'info');
                      }}
                      className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-sm text-left text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                    >
                      <Download className="w-3.5 h-3.5 text-[var(--accent)]" aria-hidden="true" />
                      <span>Export entire wiki (.zip)</span>
                    </button>

                    {canWrite && (
                      <>
                        <div className="my-1 border-t border-[var(--border-subtle)]" />
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            setPageMenuOpen(false);
                            void handleQuickDeletePage();
                          }}
                          className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-sm text-left text-[var(--status-red)] hover:bg-[var(--status-red-bg)] cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                          <span>Move to trash</span>
                        </button>
                      </>
                    )}
                  </div>
                )}
              </div>

              <button
                type="button"
                aria-pressed={margin.open}
                onClick={margin.toggle}
                className={`p-1.5 rounded-sm transition cursor-pointer ${
                  margin.open
                    ? 'bg-[var(--bg-active)] text-[var(--ink-primary)]'
                    : 'text-[var(--ink-muted)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-hover)]'
                }`}
                title={`Toggle document margin (${shortcutLabel('.')})`}
                aria-label="Toggle document margin"
              >
                <PanelRight className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>
          )}
        </header>

        {isDemo && (
          <div
            role="status"
            className="no-print px-4 lg:px-7 py-2 border-b border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-xs text-[var(--ink-secondary)] flex flex-wrap items-center justify-between gap-2 shrink-0"
          >
            <span className="min-w-0">
              <strong className="font-semibold text-[var(--ink-primary)]">Read-only live preview</strong>
              {' · '}
              Browse pre-seeded pages or test read-only MCP at{' '}
              <code className="font-mono text-2xs px-1 py-0.5 rounded-sm bg-[var(--bg-card)] border border-[var(--border-subtle)]">
                {demoMcpOrigin}/mcp
              </code>
            </span>
            <span className="flex items-center gap-3 shrink-0">
              <a
                href="https://distral.app"
                target="_blank"
                rel="noopener noreferrer"
                className="font-medium text-[var(--accent)] hover:underline"
              >
                Distral Cloud
              </a>
              <a
                href="https://github.com/Distral-Docs/distral-app"
                target="_blank"
                rel="noopener noreferrer"
                className="font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:underline"
              >
                GitHub
              </a>
            </span>
          </div>
        )}

        {/* Workspace Split */}
        <div className="flex-1 flex flex-col xl:flex-row min-w-0 lg:overflow-hidden">
          <main
            id="reader-scroll-container"
            aria-busy={loadingPage}
            className="flex-1 min-w-0 lg:overflow-y-auto app-scroll"
          >
            {!online && (
              <InlineBanner tone="amber">
                You’re offline. Pages you open will load again when you reconnect.
              </InlineBanner>
            )}
            {online && listsError && (
              <InlineBanner tone="red" onRetry={() => void refreshLists()}>
                {listsError}
              </InlineBanner>
            )}
            {view !== 'reader' && (
              <Suspense
                fallback={
                  <div className="max-w-[880px] mx-auto px-6 sm:px-10 lg:px-12 pt-10 pb-20">
                    <DocumentSkeleton />
                  </div>
                }
              >
                {view === 'activity' && (
                  <ActivityInbox
                    proposals={proposals}
                    activity={activity}
                    freshness={freshnessReport}
                    theme={theme}
                    canWrite={canWrite}
                    onOpenPage={selectPage}
                    onVerifyPage={(pagePath, revision) => handleVerifyPage(pagePath, revision)}
                    onRefresh={() => refreshLists()}
                  />
                )}

                {view === 'reconciliation' && (
                  <ReconciliationView
                    canWrite={canWrite}
                    initialClaimId={reconciliationRoute.claimId}
                    initialEntityId={reconciliationRoute.entityId}
                    onOpenPage={selectPage}
                    onConflictsChanged={(count) => setConflictCount(count)}
                    onNotify={notify}
                  />
                )}

                {view === 'graph' && (
                  <GraphView
                    initialFocus={graphFocus}
                    onOpenPage={selectPage}
                    onFocusChange={(path) => {
                      const url = routeHref({ kind: 'graph', focus: path ?? undefined });
                      window.history.replaceState(null, '', url);
                      appliedUrlRef.current = currentLocation();
                    }}
                  />
                )}

                {view === 'import' && (
                  <ImportTriage
                    defaultWorkspace={page?.frontmatter.workspace ?? 'default'}
                    spaces={spaces}
                    theme={theme}
                    onExecuted={() => {
                      void refreshLists();
                    }}
                    onOpenPage={selectPage}
                    onOpenActivity={() => {
                      navigate({ kind: 'activity' });
                      void refreshLists();
                    }}
                    onNotify={notify}
                  />
                )}
              </Suspense>
            )}

            {view === 'reader' && (
              <div
                className={`${
                  docWidth === 'wide' ? 'max-w-[1200px] doc-wide' : 'max-w-[880px]'
                } mx-auto px-6 sm:px-10 lg:px-12 pt-10 pb-20 transition-[max-width] duration-200`}
              >
                {pageProblem ? (
                  <PageProblemPanel
                    problem={pageProblem}
                    onRetry={() => {
                      if (pageProblem.kind === 'bad_url') return;
                      void refreshLists();
                      void openPage(pageProblem.target);
                    }}
                    onSearch={() => setSearchOpen(true)}
                    onCreateHere={
                      canWrite && pageProblem.kind === 'not_found' && /^(wiki|docs)\//.test(pageProblem.target)
                        ? () => navigate({ kind: 'new', prefix: pageProblem.target })
                        : undefined
                    }
                    onGoHome={() => navigate({ kind: 'home' })}
                  />
                ) : loadingPage && !page ? (
                  <DocumentSkeleton />
                ) : page ? (
                  <article>
                    <header className="mb-9">
                      <h1
                        id="doc-heading"
                        tabIndex={-1}
                        className="doc-headline text-display font-semibold tracking-[-0.035em] leading-[1.14] text-[var(--ink-primary)] focus:outline-none"
                      >
                        {page.frontmatter.title}
                      </h1>

                      {page.frontmatter.superseded_by && (
                        <div
                          role="note"
                          className="mt-4 flex flex-wrap items-center gap-x-2 gap-y-1 px-3 py-2 rounded-sm border border-[var(--status-amber-border)] bg-[var(--status-amber-bg)] text-sm text-[var(--status-amber)]"
                        >
                          <span>A newer page replaces this one.</span>
                          <button
                            type="button"
                            onClick={() => selectPage(page.frontmatter.superseded_by!)}
                            className="font-semibold underline underline-offset-2 cursor-pointer"
                          >
                            Read {formatSpaceName(formatPageSlug(page.frontmatter.superseded_by))}
                          </button>
                        </div>
                      )}

                      <div className="mt-3.5 text-xs text-[var(--ink-muted)]">
                        <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
                          {freshness && (
                            <Status tone={freshness.tone} title={freshness.detail}>
                              <span>
                                {freshness.label}
                                <span className="sr-only">. {freshness.detail}</span>
                              </span>
                            </Status>
                          )}

                          {auth.public_docs && page.frontmatter.visibility === 'public' && page.frontmatter.status === 'active' && (
                            <a
                              href={publicDocsUrl(page.page_path)}
                              target="_blank"
                              rel="noreferrer"
                              className="underline underline-offset-2 hover:text-[var(--ink-primary)]"
                            >
                              Public page
                            </a>
                          )}

                          {page.frontmatter.last_modified_by && (
                            <PersonName id={page.frontmatter.last_modified_by.actor} />
                          )}

                          <time dateTime={page.frontmatter.updated_at} className="tabular">
                            Updated {formatShortDate(page.frontmatter.updated_at)}
                          </time>

                          <span className="tabular">
                            {estimateReadingMinutes(page.content_markdown)} min read
                          </span>

                          {canWrite && page.frontmatter.status === 'active' && (
                            <button
                              type="button"
                              disabled={verifyingPage}
                              onClick={() => void handleVerifyPage(page.page_path, page.revision)}
                              title={copy.verifyButtonTitle}
                              className="no-print font-medium text-[var(--ink-primary)] underline decoration-[var(--border-default)] underline-offset-4 hover:decoration-[var(--ink-primary)] disabled:opacity-50 transition-colors cursor-pointer"
                            >
                              {verifyingPage
                                ? 'Verifying…'
                                : page.frontmatter.verified_at
                                  ? 'Verify again'
                                  : 'Verify'}
                            </button>
                          )}
                        </div>

                      </div>

                      {historyOpen && (
                        <TimeScrubBar
                          pagePath={page.page_path}
                          theme={theme}
                          onRestore={canWrite ? (revision) => handleRestoreVersion(page.page_path, revision, page.revision) : undefined}
                          revisions={page.recent_revisions ?? []}
                          truncated={page.recent_revisions_truncated}
                          currentRevision={page.revision}
                          initialSelectedSha={selectedRevSha}
                          onClose={() => {
                            setHistoryOpen(false);
                            setSelectedRevSha(null);
                          }}
                        />
                      )}
                    </header>

                    {/* Zero-dead-end next-step strip for brand-new workspaces (1–2 pages) */}
                    {!isDemo && canWrite && !activationDismissed && flatPages.length >= 1 && flatPages.length <= 2 && (
                      <div
                        role="region"
                        aria-label="Suggested next steps"
                        className="no-print mb-7 px-4 py-3 rounded-lg bg-[var(--bg-subtle)] flex flex-wrap items-center justify-between gap-3 text-xs"
                      >
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 min-w-0">
                          <span className="inline-flex items-center gap-1.5 font-semibold text-[var(--ink-primary)]">
                            <CheckCircle2 className="w-3.5 h-3.5 text-[var(--status-green)] shrink-0" aria-hidden="true" />
                            First page ready
                          </span>
                          <span className="text-[var(--ink-secondary)]">
                            Next: connect your AI assistant or link a second page.
                          </span>
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          <button
                            type="button"
                            onClick={() => setTokensOpen(true)}
                            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-sm font-medium btn-lit cursor-pointer"
                          >
                            <KeyRound className="w-3 h-3" aria-hidden="true" />
                            <span>Connect AI</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setCreateTemplateId(undefined);
                              setCreateInitialContent(
                                `See also [[${shortPagePath(page.page_path)}|${page.frontmatter.title}]].\n\n`,
                              );
                              navigate({ kind: 'new', prefix: `wiki/${page.frontmatter.workspace}/` });
                            }}
                            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-sm font-medium bg-[var(--bg-card)] border border-[var(--border-subtle)] hover:border-[var(--border-default)] text-[var(--ink-primary)] cursor-pointer"
                          >
                            <Link2 className="w-3 h-3" aria-hidden="true" />
                            <span>Link a page</span>
                          </button>
                          <button
                            type="button"
                            onClick={dismissActivation}
                            aria-label="Dismiss next steps"
                            className="p-1 rounded-sm text-[var(--ink-muted)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                          >
                            <X className="w-3.5 h-3.5" aria-hidden="true" />
                          </button>
                        </div>
                      </div>
                    )}

                    {/* Reading Canvas */}
                    <QuotedPage
                      threads={pageThreads}
                      headings={tocHeadings}
                      canComment={canWrite && !isDemo}
                      shown={shownThread}
                      chosen={commentQuote}
                      onComment={(quote) => {
                        setCommentQuote(quote);
                        margin.setOpen(true);
                      }}
                      onOpenThread={(threadId) => {
                        margin.setOpen(true);
                        // Cleared first, so clicking the same words again goes to the thread again.
                        setFocusThread(null);
                        requestAnimationFrame(() => setFocusThread({ path: page.page_path, threadId }));
                      }}
                    >
                      {operationOfPage(page.frontmatter) && (
                        <OpenApiReferenceBlock endpointUrl={operationUrl(operationOfPage(page.frontmatter)!, false)} />
                      )}
                      <MarkdownRenderer
                        markdown={page.content_markdown}
                        workspace={workspaceOfPath(page.page_path)}
                        pageTitle={page.frontmatter.title}
                        pageTitles={pageTitles}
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
                        onToggleTask={canWrite && !isDemo ? toggleTask : undefined}
                      />
                    </QuotedPage>

                    {/* Document footer + directional platform cards */}
                    <footer className="mt-14 pt-6 border-t border-[var(--border-subtle)] space-y-6">
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--ink-muted)]">
                        {canWrite ? (
                          <button
                            type="button"
                            disabled={loadingPage}
                            onClick={editPage}
                            className="inline-flex items-center gap-1.5 text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] cursor-pointer transition-colors"
                          >
                            <Pencil className="w-3.5 h-3.5" aria-hidden="true" />
                            <span>Edit this page</span>
                          </button>
                        ) : (
                          <span />
                        )}

                        {revisionCount > 0 && (
                          <button
                            type="button"
                            onClick={() => {
                              setHistoryOpen(true);
                              setSelectedRevSha(null);
                              const reader = document.getElementById('reader-scroll-container');
                              const scroller = reader && reader.scrollHeight > reader.clientHeight ? reader : window;
                              scroller.scrollTo({ top: 0, behavior: reducedMotion() ? 'instant' : 'smooth' });
                            }}
                            className={`${developerMode ? 'font-mono tabular' : 'font-medium'} text-2xs px-2 py-0.5 rounded-sm bg-[var(--bg-subtle)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] cursor-pointer transition-colors`}
                          >
                            {copy.revisionChip(page.revision)}
                          </button>
                        )}
                      </div>

                      {(prevPage || nextPage) && (
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                          {prevPage ? (
                            <button
                              type="button"
                              onClick={() => selectPage(prevPage.path)}
                              className="group text-left p-4 rounded-lg border border-[var(--border-subtle)] hover:border-[var(--border-default)] hover:bg-[var(--bg-subtle)]/60 transition cursor-pointer"
                            >
                              <div className="flex items-center gap-1.5 text-2xs text-[var(--ink-muted)] mb-1">
                                <ArrowLeft className="w-3.5 h-3.5 group-hover:-translate-x-0.5 transition-transform" aria-hidden="true" />
                                <span>Previous</span>
                              </div>
                              <div className="text-base font-semibold text-[var(--ink-primary)] truncate">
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
                              className="group text-right p-4 rounded-lg border border-[var(--border-subtle)] hover:border-[var(--border-default)] hover:bg-[var(--bg-subtle)]/60 transition cursor-pointer"
                            >
                              <div className="flex items-center justify-end gap-1.5 text-2xs text-[var(--ink-muted)] mb-1">
                                <span>Next</span>
                                <ArrowRight className="w-3.5 h-3.5 group-hover:translate-x-0.5 transition-transform" aria-hidden="true" />
                              </div>
                              <div className="text-base font-semibold text-[var(--ink-primary)] truncate">
                                {nextPage.title}
                              </div>
                            </button>
                          )}
                        </div>
                      )}
                    </footer>
                  </article>
                ) : listsLoaded && tree.length === 0 && !listsError ? (
                  <EmptyWikiPanel
                    readOnly={!canWrite}
                    onCreateWithTemplate={(templateId) => {
                      setCreateTemplateId(templateId);
                      setCreateInitialContent(undefined);
                      navigate({ kind: 'new' });
                    }}
                    onLoadSample={canWrite ? handleLoadSampleSpace : undefined}
                    onImport={() => navigate({ kind: 'import' })}
                    onConnect={() => setTokensOpen(true)}
                  />
                ) : (
                  <div className="text-sm text-[var(--ink-muted)]">
                    Pick a page from the sidebar, or press {shortcutLabel('K')} to search.
                  </div>
                )}
              </div>
            )}
          </main>

          {view === 'reader' && page && (
            <DocumentPanel panel={margin} name="Document margin">
              <ContextDrawer
                page={page}
                headings={tocHeadings}
                pageTitles={pageTitles}
                canWrite={canWrite}
                onSelectPage={selectPage}
                onOpenSource={(source, sectorCode) => setActiveSource({ source, sectorCode })}
                onCopyMarkdown={handleCopyMarkdown}
                onCommentMerged={handleCommentMerged}
                onNotify={notify}
                focusThreadId={focusThread && focusThread.path === page.page_path ? focusThread.threadId : null}
                comments={{
                  quote: commentQuote,
                  onQuoteChange: setCommentQuote,
                  commentsVersion,
                  onThreadsChange: setPageThreads,
                  onShowQuote: (threadId) => {
                    if (margin.compact) margin.closeSheet();
                    setShownThread({ threadId });
                  },
                }}
                viewer={{
                  subject: auth.principal.subject,
                  isAdmin: auth.principal.scopes.includes('admin'),
                }}
              />
            </DocumentPanel>
          )}
        </div>
          </>
        )}
      </div>

      <SearchModal
        open={searchOpen}
        pages={flatPages}
        theme={theme}
        onClose={() => setSearchOpen(false)}
        onSelectPage={selectPage}
        onOpenNewPage={!canWrite ? undefined : () => navigate({ kind: 'new' })}
        onOpenActivity={() => {
          navigate({ kind: 'activity' });
          void refreshLists();
        }}
        onOpenImport={!canWrite ? undefined : () => navigate({ kind: 'import' })}
        onOpenTokens={() => setTokensOpen(true)}
        onToggleTheme={toggleTheme}
        onCopyMarkdown={view === 'reader' && page ? handleCopyMarkdown : undefined}
        onPrintPage={view === 'reader' && page ? () => window.setTimeout(() => window.print(), 60) : undefined}
        onExportBundle={() => {
          const ws = page?.frontmatter.workspace;
          triggerDownload(api.exportBundleUrl(ws ? { workspace: ws, format: 'zip' } : { format: 'zip' }));
          notify(ws ? `Exporting ${formatSpaceName(ws)} (.zip)` : 'Exporting wiki (.zip)', 'info');
        }}
      />
      <SourceDrawer
        source={activeSource?.source ?? null}
        sectorCode={activeSource?.sectorCode ?? null}
        activity={activity}
        theme={theme}
        onClose={() => setActiveSource(null)}
      />
      <Suspense fallback={null}>
        {tokensOpen && (
          <TokensModal
            open={tokensOpen}
            readOnlyDemo={isDemo}
            isAdmin={auth.principal.scopes.includes('admin')}
            onClose={() => setTokensOpen(false)}
            onNotify={notify}
          />
        )}
        {voiceCaptureOpen && (
          <VoiceCaptureModal
            open={voiceCaptureOpen}
            defaultWorkspace={page?.frontmatter.workspace ?? 'default'}
            onClose={() => setVoiceCaptureOpen(false)}
            onCaptured={async (res) => {
              notify(res.voice_confirmation);
              await refreshLists();
              if (res.action_taken === 'proposed') {
                navigate({ kind: 'activity' });
              } else {
                navigate({ kind: 'page', path: res.page_path });
              }
            }}
          />
        )}
        {membersOpen && (
          <UsersModal
            open={membersOpen}
            onClose={() => setMembersOpen(false)}
            spaces={spaces}
            currentUserId={auth.principal.userId}
            currentRole={auth.principal.role}
            onNotify={notify}
          />
        )}
        {extensionsOpen && (
          <ExtensionsModal open={extensionsOpen} onClose={() => setExtensionsOpen(false)} onNotify={notify} />
        )}
        {trashOpen && (
          <TrashModal
            open={trashOpen}
            onClose={() => setTrashOpen(false)}
            onRestored={async (pagePath) => {
              await refreshLists();
              notify('Page restored');
              setTrashOpen(false);
              navigate({ kind: 'page', path: pagePath });
            }}
          />
        )}
      </Suspense>
      <ChangePasswordModal
        open={passwordModalOpen}
        onClose={() => setPasswordModalOpen(false)}
        managedBy={auth.local_password_managed_by}
        onNotify={notify}
      />
      {page && (
        <ShareDialog
          open={shareOpen}
          pagePath={page.page_path}
          pageTitle={page.frontmatter.title}
          canShare={canWrite}
          onClose={() => setShareOpen(false)}
          onNotify={notify}
        />
      )}
      <PageActionsDialog
        action={pageAction}
        page={page}
        onClose={() => setPageAction(null)}
        onMoved={async (res) => {
          setPageAction(null);
          await refreshLists();
          navigate({ kind: 'page', path: res.page_path }, { replace: true, force: true });
          const n = res.updated_references.length;
          notify(n ? `Saved, and updated ${n} linking page${n === 1 ? '' : 's'}` : 'Saved');
        }}
        onDeleted={async () => {
          setPageAction(null);
          setPage(null);
          await refreshLists();
          navigate({ kind: 'home' }, { replace: true, force: true });
          notify('Moved to trash');
        }}
      />
      <ConfirmDialog
        open={pendingLeaveAction !== null}
        title="Leave without saving?"
        message={
          onlyDetailsUnsaved
            ? 'Your changes to this page’s details (properties, relations, tracked code, review interval or change note) aren’t saved. Leaving now will discard them. The text stays in the shared draft.'
            : 'You have unsaved edits on this page. Leaving now will discard them.'
        }
        confirmLabel="Discard and leave"
        cancelLabel="Keep editing"
        tone="danger"
        onConfirm={() => {
          const action = pendingLeaveAction;
          setPendingLeaveAction(null);
          editorDirtyRef.current = false;
          setEditorDirty(false);
          action?.();
        }}
        onCancel={() => setPendingLeaveAction(null)}
      />
      <Toast message={toastMsg} dismiss={() => setToastMsg(null)} />
    </div>
    </DeveloperModeContext.Provider>
  );
}

export default App;
