import { useEffect, useId, useMemo, useRef, useState, type DragEvent, type ReactNode } from 'react';
import {
  Code2,
  ChevronDown,
  ChevronRight,
  ChevronsUpDown,
  Download,
  Inbox,
  KeyRound,
  Puzzle,
  Users,
  LayoutGrid,
  LockKeyhole,
  LogOut,
  Mic,
  Moon,
  Plus,
  Search,
  SquarePen,
  Sun,
  Trash2,
  Network,
  Scale,
  Upload,
  X,
  type LucideIcon,
} from 'lucide-react';
import type { PageTreeNode } from '../api';
import { formatPageSlug, formatSpaceName, shortcutLabel, useNativeDialog, type ThemeMode } from '../ui/platform';
import { isCloudWorkspace, modeCopy } from '../ui/mode-copy';
import { joinPageFolders, type SidebarNode } from '../ui/page-tree';
import { BrandWordmark } from './BrandMark';
import { usePersonNames } from '../ui/person-names';

export const navRow =
  'w-full flex items-center justify-between gap-2 px-2.5 py-1.5 text-sm rounded-sm transition-colors cursor-pointer text-left';
export const navRowActive = 'lit-here bg-[var(--bg-active)] text-[var(--ink-primary)] font-medium';
export const navRowIdle = 'text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-hover)]';

/** Drag data type for a page dragged in the sidebar. */
const PAGE_DRAG_TYPE = 'application/x-distral-page';

const rowAction =
  'space-action touch-visible opacity-0 group-hover:opacity-100 focus:opacity-100 p-1 rounded-sm text-[var(--ink-muted)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-active)] transition cursor-pointer shrink-0';

/** Lets a page be dropped on a row, to move it into that row's folder. */
function useRowDrop(onMovePage?: (pagePath: string, dirPath: string) => void) {
  const [target, setTarget] = useState<string | null>(null);
  const dropOn = (folder: string) =>
    onMovePage
      ? {
          onDragOver: (e: DragEvent) => {
            if (!e.dataTransfer.types.includes(PAGE_DRAG_TYPE)) return;
            e.preventDefault();
            e.dataTransfer.dropEffect = 'move';
            setTarget(folder);
          },
          onDragLeave: () => setTarget((t) => (t === folder ? null : t)),
          onDrop: (e: DragEvent) => {
            const pagePath = e.dataTransfer.getData(PAGE_DRAG_TYPE);
            setTarget(null);
            if (!pagePath) return;
            e.preventDefault();
            // A page can't go into its own folder.
            if (pagePath.replace(/\.md$/, '') !== folder) onMovePage(pagePath, folder);
          },
        }
      : {};
  const dropClass = (folder: string) => (target === folder ? 'bg-[var(--accent-soft)] ring-1 ring-[var(--accent)]' : '');
  return { dropOn, dropClass };
}

/** The arrow in front of a row that opens. */
function RowArrow({ closed }: { closed: boolean }) {
  const Icon = closed ? ChevronRight : ChevronDown;
  return <Icon className="w-3.5 h-3.5 text-[var(--ink-faint)] shrink-0" aria-hidden="true" />;
}

function SpaceBranch({
  nodes,
  activePath,
  pendingPath,
  onSelect,
  onNewPageInSpace,
  onExportSpace,
  onMovePage,
  depth = 0,
}: {
  nodes: SidebarNode[];
  activePath: string | null;
  pendingPath?: string | null;
  onSelect: (path: string) => void;
  onNewPageInSpace?: (dirPath: string) => void;
  onExportSpace?: (workspace: string) => void;
  onMovePage?: (pagePath: string, dirPath: string) => void;
  depth?: number;
}) {
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const toggle = (key: string) => setCollapsed((prev) => ({ ...prev, [key]: !prev[key] }));
  const { dropOn, dropClass } = useRowDrop(onMovePage);

  const under = (node: SidebarNode) =>
    !collapsed[node.path] &&
    node.children &&
    node.children.length > 0 && (
      <div className="mt-0.5">
        <SpaceBranch
          nodes={node.children}
          activePath={activePath}
          pendingPath={pendingPath}
          onSelect={onSelect}
          onNewPageInSpace={onNewPageInSpace}
          onExportSpace={onExportSpace}
          onMovePage={onMovePage}
          depth={depth + 1}
        />
      </div>
    );

  return (
    <ul className={depth > 0 ? 'space-y-px pl-4' : 'space-y-px'}>
      {nodes.map((node) => {
        const isClosed = Boolean(collapsed[node.path]);
        if (node.type === 'dir') {
          const name = formatSpaceName(node.name);
          return (
            <li key={node.path} className={depth === 0 ? 'pt-2 first:pt-0' : ''}>
              <div
                {...dropOn(node.path)}
                className={`group flex items-center justify-between gap-1 rounded-sm hover:bg-[var(--bg-hover)] pr-1 transition-colors ${dropClass(node.path)}`}
              >
                <button
                  type="button"
                  aria-expanded={!isClosed}
                  onClick={() => toggle(node.path)}
                  className="flex-1 min-w-0 flex items-center gap-1.5 py-1.5 px-2 text-sm font-medium text-[var(--ink-primary)] cursor-pointer text-left"
                >
                  <RowArrow closed={isClosed} />
                  <span className="truncate">{name}</span>
                </button>
                {depth === 0 && onExportSpace && (
                  <button
                    type="button"
                    onClick={() => onExportSpace(node.name)}
                    title={`Export ${name} as ZIP`}
                    aria-label={`Export ${name} as ZIP`}
                    className={rowAction}
                  >
                    <Download className="w-3.5 h-3.5" aria-hidden="true" />
                  </button>
                )}
                {onNewPageInSpace && (
                  <button
                    type="button"
                    onClick={() => onNewPageInSpace(node.path)}
                    title={`New document in ${name}`}
                    aria-label={`New document in ${name}`}
                    className={rowAction}
                  >
                    <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                  </button>
                )}
              </div>
              {under(node)}
            </li>
          );
        }

        const isActive = activePath === node.path;
        const title = node.title || formatSpaceName(formatPageSlug(node.path));
        const folder = node.folderPath;
        const opens = Boolean(folder && node.children && node.children.length > 0);
        return (
          <li key={node.path}>
            <div
              {...(folder ? dropOn(folder) : {})}
              className={`group flex items-center rounded-sm transition-colors ${folder ? 'pr-1' : ''} ${
                isActive ? 'lit-here bg-[var(--bg-active)]' : 'hover:bg-[var(--bg-hover)]'
              } ${folder ? dropClass(folder) : ''}`}
            >
              {opens && (
                <button
                  type="button"
                  aria-expanded={!isClosed}
                  aria-label={`Pages under ${title}`}
                  onClick={() => toggle(node.path)}
                  className="shrink-0 self-stretch flex items-center pl-2 pr-1.5 rounded-sm cursor-pointer"
                >
                  <RowArrow closed={isClosed} />
                </button>
              )}
              <button
                type="button"
                onClick={() => onSelect(node.path)}
                draggable={Boolean(onMovePage)}
                onDragStart={(e) => {
                  e.dataTransfer.setData(PAGE_DRAG_TYPE, node.path);
                  e.dataTransfer.effectAllowed = 'move';
                }}
                aria-current={isActive ? 'page' : undefined}
                aria-busy={node.path === pendingPath || undefined}
                className={`flex-1 min-w-0 flex items-center justify-between gap-2 py-1.5 rounded-sm text-sm text-left transition-colors aria-busy:text-[var(--accent)] cursor-pointer ${
                  opens ? 'pr-1' : 'px-2.5'
                } ${
                  isActive
                    ? 'text-[var(--ink-primary)] font-medium'
                    : 'text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
                }`}
              >
                <span className="truncate">{title}</span>
                {node.status === 'superseded' && (
                  <span className="shrink-0 text-2xs text-[var(--ink-muted)]">Old</span>
                )}
              </button>
              {folder && onNewPageInSpace && (
                <button
                  type="button"
                  onClick={() => onNewPageInSpace(folder)}
                  title={`New page under ${title}`}
                  aria-label={`New page under ${title}`}
                  className={rowAction}
                >
                  <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                </button>
              )}
            </div>
            {opens && under(node)}
          </li>
        );
      })}
    </ul>
  );
}

/** One row of the workspace navigation: icon, label and a quiet count of things that need someone. */
function NavItem({
  icon: Icon,
  label,
  active = false,
  count = 0,
  countTitle,
  onClick,
}: {
  icon: LucideIcon;
  label: string;
  active?: boolean;
  count?: number;
  countTitle?: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-current={active ? 'page' : undefined}
      className={`${navRow} ${active ? navRowActive : navRowIdle}`}
    >
      <span className="flex items-center gap-2.5 min-w-0">
        <Icon className="w-4 h-4 shrink-0" strokeWidth={1.75} aria-hidden="true" />
        <span className="truncate">{label}</span>
      </span>
      {count > 0 && (
        <span title={countTitle} className="tabular text-xs font-medium text-[var(--ink-primary)]">
          {count}
        </span>
      )}
    </button>
  );
}

const menuRow =
  'w-full flex items-center gap-2.5 px-2.5 py-2 rounded-sm text-sm text-left text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] cursor-pointer';
const menuIcon = 'w-4 h-4 shrink-0 text-[var(--ink-muted)]';

/**
 * The person's row at the foot of the sidebar. Things set up once (members, extensions,
 * password) open from their name, which leaves the sidebar's height to the pages.
 */
/** The scrolling page list. Opening a page from a link or search brings its row into view. */
function PageTreeScroller({
  activePath,
  shown,
  count,
  children,
}: {
  activePath: string | null;
  /** Changes when the phone drawer opens, which is when its copy of the list gets a size. */
  shown: boolean;
  /** Changes when the list has loaded. */
  count: number;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const box = ref.current;
    const row = box?.querySelector<HTMLElement>('[aria-current="page"]');
    if (!box || !row || box.clientHeight === 0) return;
    const top = row.getBoundingClientRect().top - box.getBoundingClientRect().top;
    if (top >= 0 && top + row.offsetHeight <= box.clientHeight) return;
    // Scroll the list only: scrollIntoView could move the page behind it too.
    box.scrollTop += top - box.clientHeight / 3;
  }, [activePath, shown, count]);
  return (
    <div ref={ref} className="flex-1 min-h-0 overflow-y-auto px-2.5 pb-4 app-scroll">
      {children}
    </div>
  );
}

function AccountMenu({
  subject,
  theme,
  onToggleTheme,
  developerMode,
  onToggleDeveloperMode,
  onOpenMembers,
  onOpenExtensions,
  onOpenTrash,
  onOpenChangePassword,
  onLogout,
}: {
  subject: string;
  theme: ThemeMode;
  onToggleTheme: () => void;
  developerMode: boolean;
  onToggleDeveloperMode?: () => void;
  onOpenMembers?: () => void;
  onOpenExtensions?: () => void;
  onOpenTrash?: () => void;
  onOpenChangePassword?: () => void;
  onLogout?: () => void;
}) {
  const name = usePersonNames()(subject);
  const initial = name.trim().charAt(0).toUpperCase() || 'A';
  const menuId = useId();
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (!menuRef.current?.contains(e.target as Node)) setMenuOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      // Close only the menu, not the phone drawer it may be in.
      e.preventDefault();
      setMenuOpen(false);
      menuButtonRef.current?.focus();
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [menuOpen]);
  const fromMenu = (action: () => void) => () => {
    setMenuOpen(false);
    // The row is about to hide. A dialog it opens gives focus back to where it was, so leave it
    // on the button that opened the menu.
    menuButtonRef.current?.focus();
    action();
  };

  return (
    <div ref={menuRef} className="relative">
      <div
        id={menuId}
        hidden={!menuOpen}
        role="group"
        aria-label="Workspace and account"
        className="absolute z-40 bottom-full inset-x-0 mb-1.5 p-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] shadow-[var(--shadow-dialog)]"
      >
        {isCloudWorkspace() && (
          <a href="/" className={menuRow}>
            <LayoutGrid className={menuIcon} strokeWidth={1.75} aria-hidden="true" />
            Your workspaces
          </a>
        )}
        {onOpenMembers && (
          <button type="button" onClick={fromMenu(onOpenMembers)} className={menuRow}>
            <Users className={menuIcon} strokeWidth={1.75} aria-hidden="true" />
            Members
          </button>
        )}
        {onOpenExtensions && (
          <button type="button" onClick={fromMenu(onOpenExtensions)} className={menuRow}>
            <Puzzle className={menuIcon} strokeWidth={1.75} aria-hidden="true" />
            Extensions
          </button>
        )}
        {onOpenTrash && (
          <button type="button" onClick={fromMenu(onOpenTrash)} className={menuRow}>
            <Trash2 className={menuIcon} strokeWidth={1.75} aria-hidden="true" />
            Trash
          </button>
        )}
        {(onOpenMembers || onOpenExtensions || onOpenTrash || isCloudWorkspace()) && (
          <div className="my-1.5 mx-2.5 border-t border-[var(--border-subtle)]" />
        )}
        {onToggleDeveloperMode && (
          <button
            type="button"
            role="switch"
            aria-checked={developerMode}
            onClick={onToggleDeveloperMode}
            title={
              developerMode
                ? 'Developer mode is on: Git paths, commit SHAs, SLAs and MCP details are shown'
                : 'Turn on to see Git paths, commit SHAs, SLAs and MCP details'
            }
            className={menuRow}
          >
            <Code2 className={menuIcon} strokeWidth={1.75} aria-hidden="true" />
            <span className="flex-1">Developer mode</span>
            <span
              aria-hidden="true"
              className={`inline-flex h-4 w-7 shrink-0 items-center rounded-full transition-colors ${
                developerMode ? 'bg-[var(--accent)]' : 'bg-[var(--ink-faint)]'
              }`}
            >
              <span
                className={`inline-block h-3 w-3 rounded-full bg-[var(--bg-card)] transition-transform ${
                  developerMode ? 'translate-x-3.5' : 'translate-x-0.5'
                }`}
              />
            </span>
          </button>
        )}
        {onOpenChangePassword && (
          <button type="button" onClick={fromMenu(onOpenChangePassword)} className={menuRow}>
            <LockKeyhole className={menuIcon} strokeWidth={1.75} aria-hidden="true" />
            Change password
          </button>
        )}
        {onLogout && (
          <button type="button" onClick={fromMenu(onLogout)} className={menuRow}>
            <LogOut className={menuIcon} strokeWidth={1.75} aria-hidden="true" />
            Sign out
          </button>
        )}
      </div>

      <div className="flex items-center gap-1">
        <button
          ref={menuButtonRef}
          type="button"
          aria-expanded={menuOpen}
          aria-controls={menuId}
          aria-label={`Account and workspace settings, signed in as ${name}`}
          onClick={() => setMenuOpen((open) => !open)}
          className={`flex-1 min-w-0 flex items-center gap-2.5 px-2 py-1.5 rounded-sm text-sm transition-colors cursor-pointer ${
            menuOpen ? navRowActive : `${navRowIdle} text-[var(--ink-primary)]`
          }`}
        >
          <span
            aria-hidden="true"
            className="w-5 h-5 rounded-full bg-[var(--ribbon)] text-[var(--ribbon-ink)] text-[11px] font-medium flex items-center justify-center shrink-0"
          >
            {initial}
          </span>
          <span className="truncate font-medium" title={subject}>{name}</span>
          <ChevronsUpDown className="w-3.5 h-3.5 ml-auto shrink-0 text-[var(--ink-muted)]" aria-hidden="true" />
        </button>
        <button
          type="button"
          onClick={onToggleTheme}
          title={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
          aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
          className="p-2 rounded-sm text-[var(--ink-muted)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
        >
          {theme === 'dark' ? (
            <Sun className="w-4 h-4" strokeWidth={1.75} aria-hidden="true" />
          ) : (
            <Moon className="w-4 h-4" strokeWidth={1.75} aria-hidden="true" />
          )}
        </button>
      </div>
    </div>
  );
}

const ROOT_INDEX_PATH = 'wiki/index.md';

function filterNodesByZone(nodes: SidebarNode[], zone: 'all' | 'wiki' | 'docs'): SidebarNode[] {
  if (zone === 'all') return nodes;
  const out: SidebarNode[] = [];
  for (const node of nodes) {
    if (node.type === 'file') {
      const nodeZone = node.path.startsWith('docs/') ? 'docs' : 'wiki';
      if (nodeZone === zone) out.push(node);
    } else {
      const children = filterNodesByZone(node.children ?? [], zone);
      if (children.length > 0) out.push({ ...node, children });
    }
  }
  return out;
}

export function Sidebar({
  tree,
  activePath,
  pendingPath,
  pendingCount,
  notifications,
  staleCount = 0,
  conflictCount = 0,
  view,
  theme,
  openMobile,
  onCloseMobile,
  onSelectPage,
  onGoHome,
  onOpenSearch,
  onOpenActivity,
  onOpenReconciliation,
  onOpenImport,
  onOpenGraph,
  onOpenNewPage,
  onOpenVoiceCapture,
  onOpenNewPageInSpace,
  onExportSpace,
  onOpenTokens,
  onOpenMembers,
  onOpenExtensions,
  onOpenTrash,
  onMovePage,
  onToggleTheme,
  developerMode = true,
  onToggleDeveloperMode,
  onOpenChangePassword,
  onLogout,
  subject,
}: {
  tree: PageTreeNode[];
  activePath: string | null;
  pendingPath?: string | null;
  pendingCount: number;
  /** The Notifications item (bell and list), shown above Review & Activity. */
  notifications?: ReactNode;
  staleCount?: number;
  conflictCount?: number;
  view: 'reader' | 'editor' | 'activity' | 'reconciliation' | 'import' | 'graph';
  theme: ThemeMode;
  openMobile: boolean;
  onCloseMobile: () => void;
  onSelectPage: (path: string) => void;
  /** Opens the wiki's home page (`wiki/index.md`), which the spaces list leaves out. */
  onGoHome?: () => void;
  onOpenSearch: () => void;
  onOpenActivity: () => void;
  onOpenReconciliation: () => void;
  onOpenImport?: () => void;
  onOpenGraph: () => void;
  onOpenNewPage?: () => void;
  onOpenVoiceCapture?: () => void;
  onOpenNewPageInSpace?: (dirPath: string) => void;
  onExportSpace?: (workspace: string) => void;
  onOpenTokens: () => void;
  /** Shown only to admins and owners. */
  onOpenMembers?: () => void;
  /** Admins and owners: manage extensions. */
  onOpenExtensions?: () => void;
  onOpenTrash?: () => void;
  /** Drag a page onto a folder to move it there. Left out for read-only users. */
  onMovePage?: (pagePath: string, dirPath: string) => void;
  onToggleTheme: () => void;
  /** Developer mode shows Git, SLA and MCP details; Simple mode hides them. */
  developerMode?: boolean;
  onToggleDeveloperMode?: () => void;
  /** Shown in local auth mode to update the admin password. */
  onOpenChangePassword?: () => void;
  onLogout?: () => void;
  subject: string;
}) {
  // The root index page is the home page, reached from the logo; it isn't a space.
  const spaces = useMemo(
    () => joinPageFolders(tree).filter((node) => !(node.type === 'file' && node.path === ROOT_INDEX_PATH)),
    [tree],
  );
  const [zoneFilter, setZoneFilter] = useState<'all' | 'wiki' | 'docs'>('all');
  const filteredSpaces = useMemo(() => filterNodesByZone(spaces, zoneFilter), [spaces, zoneFilter]);
  const mobileDialogRef = useRef<HTMLDialogElement>(null);
  // A native modal <dialog> gives the phone drawer Escape-to-close, a backdrop tap,
  // focus moved into it, and the page behind made inert for screen readers.
  useNativeDialog(mobileDialogRef, openMobile, onCloseMobile);

  const rail = (
    <nav
      aria-label="Workspace navigation"
      className="h-full flex flex-col bg-[var(--bg-sidebar)] w-[264px] select-none"
    >
      <div className="h-[60px] pl-4 pr-3 flex items-center justify-between shrink-0">
        {onGoHome ? (
          <button
            type="button"
            onClick={() => {
              onGoHome();
              onCloseMobile();
            }}
            aria-label="Go to the home page"
            aria-current={activePath === ROOT_INDEX_PATH ? 'page' : undefined}
            className="rounded-sm cursor-pointer"
          >
            <BrandWordmark />
          </button>
        ) : (
          <BrandWordmark />
        )}
        <button
          type="button"
          onClick={onCloseMobile}
          className="lg:hidden p-1.5 rounded-sm text-[var(--ink-muted)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
          aria-label="Close navigation"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      <div className="px-2.5 pb-4 space-y-px shrink-0">
        <button
          type="button"
          onClick={onOpenSearch}
          className="w-full mb-2 flex items-center justify-between px-2.5 py-1.5 text-sm text-[var(--ink-muted)] bg-[var(--bg-card)] border border-[var(--border-subtle)] hover:border-[var(--border-default)] rounded-sm transition-colors cursor-pointer"
        >
          <span className="flex items-center gap-2.5">
            <Search className="w-4 h-4" strokeWidth={1.75} aria-hidden="true" />
            <span>Search docs…</span>
          </span>
          <kbd className="font-sans text-2xs text-[var(--ink-muted)]">{shortcutLabel('K')}</kbd>
        </button>

        {onOpenNewPage && (
          <NavItem
            icon={SquarePen}
            label="New Page"
            onClick={() => {
              onCloseMobile();
              onOpenNewPage();
            }}
          />
        )}
        {notifications}
        <NavItem
          icon={Inbox}
          label="Review & Activity"
          active={view === 'activity'}
          count={pendingCount + staleCount}
          countTitle={[
            pendingCount > 0 && `${pendingCount} suggested change${pendingCount === 1 ? '' : 's'} to review`,
            staleCount > 0 && `${staleCount} page${staleCount === 1 ? '' : 's'} due for a check`,
          ]
            .filter(Boolean)
            .join(', ')}
          onClick={onOpenActivity}
        />
        <NavItem
          icon={Scale}
          label={modeCopy(developerMode).factsNavLabel}
          active={view === 'reconciliation'}
          count={conflictCount}
          countTitle={`${conflictCount} open fact conflict${conflictCount === 1 ? '' : 's'}`}
          onClick={onOpenReconciliation}
        />
        <NavItem icon={Network} label="Knowledge Graph" active={view === 'graph'} onClick={onOpenGraph} />
        {onOpenImport && (
          <NavItem icon={Upload} label="Import" active={view === 'import'} onClick={onOpenImport} />
        )}
        {onOpenVoiceCapture && (
          <NavItem
            icon={Mic}
            label="Voice Capture"
            onClick={() => {
              onCloseMobile();
              onOpenVoiceCapture();
            }}
          />
        )}
      </div>

      {/* Spaces Tree */}
      <PageTreeScroller activePath={activePath} shown={openMobile} count={filteredSpaces.length}>
        <div className="pl-2.5 pr-1 mb-1 flex items-center justify-between gap-2">
          <span className="text-xs text-[var(--ink-muted)]">Spaces</span>
          <div className="flex items-center gap-1">
            <div role="tablist" aria-label="Zone filter" className="inline-flex rounded-sm border border-[var(--border-subtle)] bg-[var(--bg-card)] p-0.5 text-2xs">
              {(['all', 'wiki', 'docs'] as const).map((z) => (
                <button
                  key={z}
                  type="button"
                  role="tab"
                  aria-selected={zoneFilter === z}
                  onClick={() => setZoneFilter(z)}
                  className={`px-1.5 py-0.5 rounded-[2px] capitalize cursor-pointer ${
                    zoneFilter === z
                      ? 'bg-[var(--bg-active)] text-[var(--ink-primary)] font-medium'
                      : 'text-[var(--ink-muted)] hover:text-[var(--ink-primary)]'
                  }`}
                >
                  {z}
                </button>
              ))}
            </div>
            {onOpenNewPage && (
              <button
                type="button"
                onClick={() => {
                  onCloseMobile();
                  onOpenNewPage();
                }}
                aria-label="New space"
                title="Create a page in a new space"
                className="p-1 rounded-sm text-[var(--ink-muted)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] cursor-pointer transition-colors"
              >
                <Plus className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
            )}
          </div>
        </div>
        {filteredSpaces.length === 0 ? (
          <div className="px-2 py-2 text-xs text-[var(--ink-muted)]">{modeCopy(developerMode).emptySpacesLabel}</div>
        ) : (
          <SpaceBranch
            nodes={filteredSpaces}
            activePath={activePath}
            pendingPath={pendingPath}
            onSelect={onSelectPage}
            onNewPageInSpace={onOpenNewPageInSpace}
            onExportSpace={onExportSpace}
            onMovePage={onMovePage}
          />
        )}
      </PageTreeScroller>

      <div className="px-2.5 py-2.5 shrink-0 space-y-px">
        <NavItem icon={KeyRound} label={modeCopy(developerMode).connectAiLabel} onClick={onOpenTokens} />

        <AccountMenu
          subject={subject}
          theme={theme}
          onToggleTheme={onToggleTheme}
          developerMode={developerMode}
          onToggleDeveloperMode={onToggleDeveloperMode}
          onOpenMembers={onOpenMembers}
          onOpenExtensions={onOpenExtensions}
          onOpenTrash={onOpenTrash}
          onOpenChangePassword={onOpenChangePassword}
          onLogout={onLogout}
        />
      </div>
    </nav>
  );

  return (
    <>
      <aside className="hidden lg:block shrink-0 h-full">{rail}</aside>
      <dialog
        ref={mobileDialogRef}
        {...({ closedby: 'any' } as Record<string, string>)}
        aria-label="Navigation"
        className="app-dialog app-sheet-left lg:hidden"
      >
        {rail}
      </dialog>
    </>
  );
}
