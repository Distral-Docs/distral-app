import { useRef, useState, type ReactNode } from 'react';
import {
  Code2,
  ChevronDown,
  ChevronRight,
  Download,
  FileText,
  Folder,
  Inbox,
  KeyRound,
  Puzzle,
  Users,
  LogOut,
  Mic,
  Moon,
  Plus,
  Search,
  Sun,
  Trash2,
  Network,
  Scale,
  Upload,
  X,
} from 'lucide-react';
import type { PageTreeNode } from '../api';
import { formatPageSlug, formatSpaceName, useNativeDialog, type ThemeMode } from '../ui/platform';
import { modeCopy } from '../ui/mode-copy';
import { BrandWordmark } from './BrandMark';

/** Drag data type for a page dragged in the sidebar. */
const PAGE_DRAG_TYPE = 'application/x-distral-page';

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
  nodes: PageTreeNode[];
  activePath: string | null;
  pendingPath?: string | null;
  onSelect: (path: string) => void;
  onNewPageInSpace?: (dirPath: string) => void;
  onExportSpace?: (workspace: string) => void;
  onMovePage?: (pagePath: string, dirPath: string) => void;
  depth?: number;
}) {
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [dropTarget, setDropTarget] = useState<string | null>(null);

  return (
    <ul className={depth > 0 ? 'space-y-0.5 ml-3 pl-2.5 border-l border-[var(--border-subtle)]' : 'space-y-0.5'}>
      {nodes.map((node) => {
        if (node.type === 'dir') {
          const isClosed = Boolean(collapsed[node.path]);
          return (
            <li key={node.path} className={depth === 0 ? 'pt-1.5 first:pt-0' : 'pt-0.5'}>
              <div
                onDragOver={
                  onMovePage
                    ? (e) => {
                        if (!e.dataTransfer.types.includes(PAGE_DRAG_TYPE)) return;
                        e.preventDefault();
                        e.dataTransfer.dropEffect = 'move';
                        setDropTarget(node.path);
                      }
                    : undefined
                }
                onDragLeave={onMovePage ? () => setDropTarget((t) => (t === node.path ? null : t)) : undefined}
                onDrop={
                  onMovePage
                    ? (e) => {
                        const pagePath = e.dataTransfer.getData(PAGE_DRAG_TYPE);
                        setDropTarget(null);
                        if (!pagePath) return;
                        e.preventDefault();
                        onMovePage(pagePath, node.path);
                      }
                    : undefined
                }
                className={`group flex items-center justify-between gap-1 rounded-sm hover:bg-[var(--bg-hover)] pr-1 transition-colors ${
                  dropTarget === node.path ? 'bg-[var(--accent-soft)] ring-1 ring-[var(--accent)]' : ''
                }`}
              >
                <button
                  type="button"
                  aria-expanded={!isClosed}
                  onClick={() =>
                    setCollapsed((prev) => ({ ...prev, [node.path]: !prev[node.path] }))
                  }
                  className="flex-1 min-w-0 flex items-center gap-1.5 py-1.5 px-2 text-sm font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] cursor-pointer text-left"
                >
                  {isClosed ? (
                    <ChevronRight className="w-3.5 h-3.5 text-[var(--ink-faint)] shrink-0" aria-hidden="true" />
                  ) : (
                    <ChevronDown className="w-3.5 h-3.5 text-[var(--ink-faint)] shrink-0" aria-hidden="true" />
                  )}
                  <Folder className="w-3.5 h-3.5 text-[var(--ink-faint)] shrink-0" aria-hidden="true" />
                  <span className="truncate">{formatSpaceName(node.name)}</span>
                </button>
                {depth === 0 && onExportSpace && (
                  <button
                    type="button"
                    onClick={() => onExportSpace(node.name)}
                    title={`Export ${formatSpaceName(node.name)} as ZIP`}
                    aria-label={`Export ${formatSpaceName(node.name)} as ZIP`}
                    className="space-action touch-visible opacity-0 group-hover:opacity-100 focus:opacity-100 p-1 rounded-sm text-[var(--ink-muted)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-active)] transition cursor-pointer shrink-0"
                  >
                    <Download className="w-3.5 h-3.5" aria-hidden="true" />
                  </button>
                )}
                {onNewPageInSpace && (
                  <button
                    type="button"
                    onClick={() => onNewPageInSpace(node.path)}
                    title={`New document in ${formatSpaceName(node.name)}`}
                    aria-label={`New document in ${formatSpaceName(node.name)}`}
                    className="space-action touch-visible opacity-0 group-hover:opacity-100 focus:opacity-100 p-1 rounded-sm text-[var(--ink-muted)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-active)] transition cursor-pointer shrink-0"
                  >
                    <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                  </button>
                )}
              </div>
              {!isClosed && node.children && node.children.length > 0 && (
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
              )}
            </li>
          );
        }

        const isActive = activePath === node.path;
        return (
          <li key={node.path}>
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
              className={`group w-full flex items-center justify-between gap-2 px-2 py-1.5 rounded-sm text-sm text-left transition-colors aria-busy:text-[var(--accent)] cursor-pointer border ${
                isActive
                  ? 'bg-[var(--bg-card)] border-[var(--border-subtle)] text-[var(--ink-primary)] font-medium shadow-[var(--shadow-xs)]'
                  : 'border-transparent text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-hover)]'
              }`}
            >
              <span className="flex items-center gap-2 min-w-0">
                <FileText
                  className={`w-3.5 h-3.5 shrink-0 ${
                    isActive
                      ? 'text-[var(--ink-primary)]'
                      : 'text-[var(--ink-faint)] group-hover:text-[var(--ink-muted)]'
                  }`}
                  aria-hidden="true"
                />
                <span className="truncate">
                  {node.title || formatSpaceName(formatPageSlug(node.path))}
                </span>
              </span>
              <span className="flex items-center gap-1.5 shrink-0">
                {node.status === 'superseded' && (
                  <span className="text-2xs font-medium px-1.5 py-0.5 rounded-full bg-[var(--status-amber-bg)] text-[var(--status-amber)]">
                    Old
                  </span>
                )}
                {isActive && (
                  <span
                    aria-hidden="true"
                    className="glow-dot"
                  />
                )}
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

const ROOT_INDEX_PATH = 'wiki/index.md';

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
  const initial = subject.trim().charAt(0).toUpperCase() || 'A';
  // The root index page is the home page, reached from the logo; it isn't a space.
  const spaces = tree.filter((node) => !(node.type === 'file' && node.path === ROOT_INDEX_PATH));
  const mobileDialogRef = useRef<HTMLDialogElement>(null);
  // A native modal <dialog> gives the phone drawer Escape-to-close, a backdrop tap,
  // focus moved into it, and the page behind made inert for screen readers.
  useNativeDialog(mobileDialogRef, openMobile, onCloseMobile);

  const rail = (
    <nav
      aria-label="Workspace navigation"
      className="glow-rule h-full flex flex-col bg-[var(--bg-sidebar)] pt-0.5 border-r border-[var(--border-subtle)] w-[256px] select-none"
    >
      {/* Swiss-style header lockup */}
      <div className="h-[52px] px-3.5 flex items-center justify-between shrink-0">
        <div className="flex items-center gap-2.5 min-w-0">
          {onGoHome ? (
            <button
              type="button"
              onClick={() => {
                onGoHome();
                onCloseMobile();
              }}
              aria-label="Go to the home page"
              aria-current={activePath === ROOT_INDEX_PATH ? 'page' : undefined}
              className="rounded-sm cursor-pointer focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
            >
              <BrandWordmark />
            </button>
          ) : (
            <BrandWordmark />
          )}
          {developerMode && (
            <span className="text-2xs font-mono uppercase tracking-[0.06em] px-1.5 py-0.5 rounded-sm bg-[var(--bg-subtle)] text-[var(--ink-muted)] border border-[var(--border-subtle)]">
              Canon
            </span>
          )}
        </div>
        <button
          type="button"
          onClick={onCloseMobile}
          className="lg:hidden p-1.5 rounded-sm text-[var(--ink-muted)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
          aria-label="Close navigation"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Recessed Search + Primary Actions */}
      <div className="px-2.5 pb-3 space-y-2 shrink-0">
        <button
          type="button"
          onClick={onOpenSearch}
          className="w-full flex items-center justify-between px-2.5 py-1.5 text-sm text-[var(--ink-muted)] bg-[var(--bg-card)] border border-[var(--border-subtle)] hover:border-[var(--border-default)] rounded-sm shadow-[var(--shadow-xs)] transition cursor-pointer"
        >
          <span className="flex items-center gap-2">
            <Search className="w-3.5 h-3.5 text-[var(--ink-faint)]" aria-hidden="true" />
            <span>Search docs…</span>
          </span>
          <kbd className="px-1.5 py-0.5 text-2xs font-mono text-[var(--ink-muted)] bg-[var(--bg-subtle)] border border-[var(--border-subtle)] rounded-sm">
            ⌘K
          </kbd>
        </button>

        {onOpenNewPage && (
          <button
            type="button"
            onClick={() => {
              onCloseMobile();
              onOpenNewPage();
            }}
            className="w-full flex items-center justify-center gap-1.5 px-2.5 py-2 text-sm font-medium text-[var(--accent-ink)] bg-[var(--accent)] hover:bg-[var(--accent-hover)] rounded-sm shadow-[var(--shadow-xs)] transition cursor-pointer"
          >
            <Plus className="w-4 h-4" aria-hidden="true" />
            <span>New Page</span>
          </button>
        )}

        <div className="space-y-0.5 pt-1">
          {notifications}
          <button
            type="button"
            onClick={onOpenActivity}
            aria-current={view === 'activity' ? 'page' : undefined}
            className={`w-full flex items-center justify-between px-2.5 py-1.5 text-sm rounded-sm transition-colors cursor-pointer border ${
              view === 'activity'
                ? 'bg-[var(--bg-card)] border-[var(--border-subtle)] text-[var(--ink-primary)] font-medium shadow-[var(--shadow-xs)]'
                : 'border-transparent text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-hover)]'
            }`}
          >
            <span className="flex items-center gap-2">
              <Inbox
                className={`w-4 h-4 ${
                  view === 'activity' ? 'text-[var(--ink-primary)]' : 'text-[var(--ink-faint)]'
                }`}
                aria-hidden="true"
              />
              <span>Review &amp; Activity</span>
            </span>
            <span className="flex items-center gap-1.5">
              {pendingCount > 0 && (
                <span className="tabular px-1.5 py-0.5 text-2xs font-semibold bg-[var(--accent)] text-[var(--accent-ink)] rounded-full leading-none">
                  {pendingCount}
                </span>
              )}
              {staleCount > 0 && (
                <span
                  title={`${staleCount} page${staleCount === 1 ? '' : 's'} need freshness review`}
                  className="tabular px-1.5 py-0.5 text-2xs font-semibold bg-[var(--status-amber-bg)] text-[var(--status-amber)] border border-[var(--status-amber-border)] rounded-full leading-none"
                >
                  {staleCount}
                </span>
              )}
              {view === 'activity' && (
                <span
                  aria-hidden="true"
                  className="glow-dot"
                />
              )}
            </span>
          </button>

          <button
            type="button"
            onClick={onOpenReconciliation}
            aria-current={view === 'reconciliation' ? 'page' : undefined}
            className={`w-full flex items-center justify-between px-2.5 py-1.5 text-sm rounded-sm transition-all cursor-pointer border ${
              view === 'reconciliation'
                ? 'bg-[var(--bg-card)] border-[var(--border-subtle)] text-[var(--ink-primary)] font-medium shadow-[var(--shadow-xs)]'
                : 'border-transparent text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-hover)]'
            }`}
          >
            <span className="flex items-center gap-2">
              <Scale
                className={`w-4 h-4 ${
                  view === 'reconciliation' ? 'text-[var(--ink-primary)]' : 'text-[var(--ink-faint)]'
                }`}
                aria-hidden="true"
              />
              <span>{modeCopy(developerMode).factsNavLabel}</span>
            </span>
            <span className="flex items-center gap-1.5">
              {conflictCount > 0 && (
                <span
                  title={`${conflictCount} open fact conflict${conflictCount === 1 ? '' : 's'}`}
                  className="tabular px-1.5 py-0.5 text-2xs font-semibold bg-[var(--status-amber-bg)] text-[var(--status-amber)] border border-[var(--status-amber-border)] rounded-full leading-none"
                >
                  {conflictCount}
                </span>
              )}
              {view === 'reconciliation' && (
                <span
                  aria-hidden="true"
                  className="glow-dot"
                />
              )}
            </span>
          </button>

          {onOpenImport && (
            <button
              type="button"
              onClick={onOpenImport}
              aria-current={view === 'import' ? 'page' : undefined}
              className={`w-full flex items-center justify-between px-2.5 py-1.5 text-sm rounded-sm transition-colors cursor-pointer border ${
                view === 'import'
                  ? 'bg-[var(--bg-card)] border-[var(--border-subtle)] text-[var(--ink-primary)] font-medium shadow-[var(--shadow-xs)]'
                  : 'border-transparent text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-hover)]'
              }`}
            >
              <span className="flex items-center gap-2">
                <Upload
                  className={`w-4 h-4 ${
                    view === 'import' ? 'text-[var(--ink-primary)]' : 'text-[var(--ink-faint)]'
                  }`}
                  aria-hidden="true"
                />
                <span>Import &amp; Triage</span>
              </span>
              {view === 'import' && (
                <span
                  aria-hidden="true"
                  className="glow-dot"
                />
              )}
            </button>
          )}

          <button
            type="button"
            onClick={onOpenGraph}
            aria-current={view === 'graph' ? 'page' : undefined}
            className={`w-full flex items-center justify-between px-2.5 py-1.5 text-sm rounded-sm transition-all cursor-pointer border ${
              view === 'graph'
                ? 'bg-[var(--bg-card)] border-[var(--border-subtle)] text-[var(--ink-primary)] font-medium shadow-[var(--shadow-xs)]'
                : 'border-transparent text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-hover)]'
            }`}
          >
            <span className="flex items-center gap-2">
              <Network
                className={`w-4 h-4 ${
                  view === 'graph' ? 'text-[var(--ink-primary)]' : 'text-[var(--ink-faint)]'
                }`}
                aria-hidden="true"
              />
              <span>Knowledge Graph</span>
            </span>
            {view === 'graph' && (
              <span
                aria-hidden="true"
                className="glow-dot"
              />
            )}
          </button>

          {onOpenVoiceCapture && (
            <button
              type="button"
              onClick={() => {
                onCloseMobile();
                onOpenVoiceCapture();
              }}
              className="w-full flex items-center gap-2 px-2.5 py-1.5 text-sm text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] rounded-sm transition-colors cursor-pointer"
            >
              <Mic className="w-4 h-4 text-[var(--ink-faint)]" aria-hidden="true" />
              <span>Voice Capture</span>
            </button>
          )}
        </div>
      </div>

      {/* Spaces Tree */}
      <div className="flex-1 overflow-y-auto px-2.5 pt-3 pb-4 border-t border-[var(--border-subtle)] app-scroll">
        <div className="px-2 mb-2 flex items-center justify-between gap-2">
          <span className="text-2xs font-semibold uppercase tracking-[0.07em] text-[var(--ink-muted)]">
            Spaces
          </span>
          {onOpenNewPage && (
            <button
              type="button"
              onClick={() => {
                onCloseMobile();
                onOpenNewPage();
              }}
              aria-label="New space"
              title="Create a page in a new space"
              className="p-0.5 rounded-sm text-[var(--ink-muted)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] cursor-pointer transition"
            >
              <Plus className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          )}
        </div>
        {spaces.length === 0 ? (
          <div className="px-2 py-2 text-xs text-[var(--ink-muted)]">{modeCopy(developerMode).emptySpacesLabel}</div>
        ) : (
          <SpaceBranch
            nodes={spaces}
            activePath={activePath}
            pendingPath={pendingPath}
            onSelect={onSelectPage}
            onNewPageInSpace={onOpenNewPageInSpace}
            onExportSpace={onExportSpace}
            onMovePage={onMovePage}
          />
        )}
      </div>

      {/* Bottom Dock */}
      <div className="px-2.5 py-2.5 border-t border-[var(--border-subtle)] shrink-0 space-y-1.5">
        {onOpenMembers && (
          <button
            type="button"
            onClick={onOpenMembers}
            className="w-full flex items-center gap-2 px-2.5 py-1.5 text-xs font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] rounded-sm transition-colors cursor-pointer"
          >
            <Users className="w-3.5 h-3.5 text-[var(--ink-faint)]" aria-hidden="true" />
            <span>Members</span>
          </button>
        )}
        {onOpenExtensions && (
          <button
            type="button"
            onClick={onOpenExtensions}
            className="w-full flex items-center gap-2 px-2.5 py-1.5 text-xs font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] rounded-sm transition-colors cursor-pointer"
          >
            <Puzzle className="w-3.5 h-3.5 text-[var(--ink-faint)]" aria-hidden="true" />
            <span>Extensions</span>
          </button>
        )}
        {onOpenTrash && (
          <button
            type="button"
            onClick={onOpenTrash}
            className="w-full flex items-center gap-2 px-2.5 py-1.5 text-xs font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] rounded-sm transition-colors cursor-pointer"
          >
            <Trash2 className="w-3.5 h-3.5 text-[var(--ink-faint)]" aria-hidden="true" />
            <span>Trash</span>
          </button>
        )}
        <button
          type="button"
          onClick={onOpenTokens}
          className="w-full flex items-center gap-2 px-2.5 py-1.5 text-xs font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] rounded-sm transition-colors cursor-pointer"
        >
          <KeyRound className="w-3.5 h-3.5 text-[var(--ink-faint)]" aria-hidden="true" />
          <span>{modeCopy(developerMode).connectAiLabel}</span>
        </button>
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
            className="w-full flex items-center gap-2 px-2.5 py-1.5 text-xs font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] rounded-sm transition-colors cursor-pointer"
          >
            <Code2 className="w-3.5 h-3.5 text-[var(--ink-faint)]" aria-hidden="true" />
            <span className="flex-1 text-left">Developer mode</span>
            <span
              aria-hidden="true"
              className={`relative inline-flex h-4 w-7 shrink-0 items-center rounded-full transition-colors ${
                developerMode ? 'bg-[var(--accent)]' : 'bg-[var(--border-default)]'
              }`}
            >
              <span
                className={`inline-block h-3 w-3 rounded-full bg-[var(--bg-card)] shadow-[var(--shadow-xs)] transition-transform ${
                  developerMode ? 'translate-x-3.5' : 'translate-x-0.5'
                }`}
              />
            </span>
          </button>
        )}

        <div className="flex items-center justify-between gap-2 px-2 py-1 rounded-sm">
          <div className="flex items-center gap-2 min-w-0">
            <span
              aria-hidden="true"
              className="w-6 h-6 rounded-full bg-[var(--accent-soft)] text-[var(--accent)] text-2xs font-semibold flex items-center justify-center shrink-0"
            >
              {initial}
            </span>
            <span className="truncate text-sm font-medium text-[var(--ink-primary)]">
              {subject}
            </span>
          </div>
          <div className="flex items-center gap-0.5 shrink-0">
            <button
              type="button"
              onClick={onToggleTheme}
              title={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
              aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
              className="p-1.5 rounded-sm text-[var(--ink-muted)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] transition cursor-pointer"
            >
              {theme === 'dark' ? (
                <Sun className="w-3.5 h-3.5" aria-hidden="true" />
              ) : (
                <Moon className="w-3.5 h-3.5" aria-hidden="true" />
              )}
            </button>
            {onOpenChangePassword && (
              <button
                type="button"
                onClick={onOpenChangePassword}
                title="Change password"
                aria-label="Change password"
                className="p-1.5 rounded-sm text-[var(--ink-muted)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] transition cursor-pointer"
              >
                <KeyRound className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
            )}
            {onLogout && (
              <button
                type="button"
                onClick={onLogout}
                title="Sign out"
                aria-label="Sign out"
                className="p-1.5 rounded-sm text-[var(--ink-muted)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] transition cursor-pointer"
              >
                <LogOut className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
            )}
          </div>
        </div>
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
