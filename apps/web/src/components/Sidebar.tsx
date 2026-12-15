import { useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  Inbox,
  KeyRound,
  LogOut,
  Plus,
  Search,
  X,
} from 'lucide-react';
import type { PageTreeNode } from '../api';
import { formatPageSlug, formatSpaceName } from '../ui/platform';

function SpaceBranch({
  nodes,
  activePath,
  onSelect,
  depth = 0,
}: {
  nodes: PageTreeNode[];
  activePath: string | null;
  onSelect: (path: string) => void;
  depth?: number;
}) {
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});

  return (
    <ul className="space-y-0.5">
      {nodes.map((node) => {
        if (node.type === 'dir') {
          const isClosed = Boolean(collapsed[node.path]);
          return (
            <li key={node.path} className={depth === 0 ? 'pt-2 first:pt-0' : ''}>
              <button
                type="button"
                aria-expanded={!isClosed}
                onClick={() =>
                  setCollapsed((prev) => ({ ...prev, [node.path]: !prev[node.path] }))
                }
                style={{ paddingInlineStart: `${depth * 10 + 8}px` }}
                className="w-full flex items-center gap-1.5 py-1.5 pr-2 text-[11px] font-semibold uppercase tracking-[0.07em] text-[var(--ink-muted)] hover:text-[var(--ink-primary)] rounded-sm transition cursor-pointer"
              >
                {isClosed ? (
                  <ChevronRight className="w-3 h-3 shrink-0" aria-hidden="true" />
                ) : (
                  <ChevronDown className="w-3 h-3 shrink-0" aria-hidden="true" />
                )}
                <span className="truncate">{formatSpaceName(node.name)}</span>
              </button>
              {!isClosed && node.children && node.children.length > 0 && (
                <SpaceBranch
                  nodes={node.children}
                  activePath={activePath}
                  onSelect={onSelect}
                  depth={depth + 1}
                />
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
              style={{ paddingInlineStart: `${depth * 12 + 12}px` }}
              aria-current={isActive ? 'page' : undefined}
              className={`group relative w-full flex items-center justify-between gap-2 py-1.5 pr-2.5 text-[13.5px] text-left transition cursor-pointer ${
                isActive
                  ? 'text-[var(--ink-primary)] font-semibold bg-[var(--surface-active)]'
                  : 'text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:bg-[var(--surface-hover)]'
              }`}
            >
              {isActive && (
                <span
                  aria-hidden="true"
                  className="absolute inset-y-1 left-0 w-[2.5px] bg-[var(--signal-red)]"
                />
              )}
              <span className="truncate">
                {node.title || formatSpaceName(formatPageSlug(node.path))}
              </span>
              {node.status === 'superseded' && (
                <span className="text-[10px] font-mono uppercase tracking-wider px-1 py-0.5 text-[var(--signal-amber)] bg-[var(--signal-amber-soft)] shrink-0">
                  old
                </span>
              )}
            </button>
          </li>
        );
      })}
    </ul>
  );
}

export function Sidebar({
  tree,
  activePath,
  pendingCount,
  view,
  openMobile,
  onCloseMobile,
  onSelectPage,
  onOpenSearch,
  onOpenActivity,
  onOpenNewPage,
  onOpenTokens,
  onLogout,
  subject,
}: {
  tree: PageTreeNode[];
  activePath: string | null;
  pendingCount: number;
  view: 'reader' | 'editor' | 'activity';
  openMobile: boolean;
  onCloseMobile: () => void;
  onSelectPage: (path: string) => void;
  onOpenSearch: () => void;
  onOpenActivity: () => void;
  onOpenNewPage: () => void;
  onOpenTokens: () => void;
  onLogout: () => void;
  subject: string;
}) {
  const initial = subject.trim().charAt(0).toUpperCase() || 'A';

  const rail = (
    <nav
      aria-label="Workspace navigation"
      className="h-full flex flex-col bg-[var(--surface-mist)] border-r border-[var(--rule-hairline)] w-[268px] select-none"
    >
      {/* Swiss Wayfinding Brand Lockup */}
      <div className="h-12 px-4 border-b border-[var(--rule-hairline)] flex items-center justify-between shrink-0">
        <div className="flex items-center gap-2.5">
          <span className="inline-block w-1.5 h-5 bg-[var(--signal-red)]" aria-hidden="true" />
          <span className="font-bold text-[15px] tracking-tight text-[var(--ink-primary)]">
            Distral
          </span>
          <span className="text-[10px] font-mono uppercase tracking-[0.1em] text-[var(--ink-muted)]">
            Canon
          </span>
        </div>
        <button
          type="button"
          onClick={onCloseMobile}
          className="lg:hidden p-1 text-[var(--ink-muted)] hover:text-[var(--ink-primary)] cursor-pointer"
          aria-label="Close navigation"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Primary Utilities */}
      <div className="px-3 pt-3 pb-2.5 space-y-1 border-b border-[var(--rule-hairline)] shrink-0">
        <button
          type="button"
          onClick={onOpenSearch}
          className="w-full flex items-center justify-between px-2.5 py-1.5 text-xs text-[var(--ink-secondary)] bg-[var(--surface-sheet)] border border-[var(--rule-hairline)] hover:border-[var(--rule-medium)] rounded-sm transition cursor-pointer"
        >
          <span className="flex items-center gap-2">
            <Search className="w-3.5 h-3.5 text-[var(--ink-muted)]" aria-hidden="true" />
            <span>Search or jump…</span>
          </span>
          <kbd className="text-[10px] font-mono text-[var(--ink-muted)]">⌘K</kbd>
        </button>

        <button
          type="button"
          onClick={onOpenActivity}
          className={`relative w-full flex items-center justify-between px-2.5 py-1.5 text-[13px] font-medium rounded-sm transition cursor-pointer ${
            view === 'activity'
              ? 'bg-[var(--surface-active)] text-[var(--ink-primary)] font-semibold'
              : 'text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:bg-[var(--surface-hover)]'
          }`}
        >
          {view === 'activity' && (
            <span
              aria-hidden="true"
              className="absolute inset-y-1 left-0 w-[2.5px] bg-[var(--signal-red)]"
            />
          )}
          <span className="flex items-center gap-2">
            <Inbox className="w-3.5 h-3.5 text-[var(--ink-muted)]" aria-hidden="true" />
            <span>Review &amp; Activity</span>
          </span>
          {pendingCount > 0 && (
            <span className="tabular px-1.5 py-0.5 text-[10px] font-mono font-semibold bg-[var(--signal-cobalt)] text-white rounded-sm">
              {pendingCount}
            </span>
          )}
        </button>

        <button
          type="button"
          onClick={onOpenNewPage}
          className="w-full flex items-center gap-2 px-2.5 py-1.5 text-[13px] font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:bg-[var(--surface-hover)] rounded-sm transition cursor-pointer"
        >
          <Plus className="w-3.5 h-3.5 text-[var(--ink-muted)]" aria-hidden="true" />
          <span>New Page</span>
        </button>
      </div>

      {/* Team Spaces Tree */}
      <div className="flex-1 px-2.5 py-3 swiss-scroll scroll-shadow">
        <div className="px-2 mb-1.5 text-[10px] font-mono uppercase tracking-[0.1em] text-[var(--ink-muted)]">
          Spaces
        </div>
        {tree.length === 0 ? (
          <div className="px-2 py-2 text-xs text-[var(--ink-muted)]">No canonical pages yet.</div>
        ) : (
          <SpaceBranch nodes={tree} activePath={activePath} onSelect={onSelectPage} />
        )}
      </div>

      {/* Quiet Footer */}
      <div className="px-3 py-2.5 border-t border-[var(--rule-hairline)] shrink-0 space-y-2">
        <button
          type="button"
          onClick={onOpenTokens}
          className="w-full flex items-center gap-2 px-2 py-1.5 text-xs font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:bg-[var(--surface-hover)] rounded-sm transition cursor-pointer"
        >
          <KeyRound className="w-3.5 h-3.5 text-[var(--ink-muted)]" aria-hidden="true" />
          <span>MCP &amp; Tokens</span>
        </button>

        <div className="flex items-center justify-between px-2 pt-1 text-xs text-[var(--ink-muted)]">
          <div className="flex items-center gap-2 min-w-0">
            <span
              aria-hidden="true"
              className="w-5 h-5 rounded-full bg-[var(--ink-primary)] text-white text-[10px] font-semibold flex items-center justify-center shrink-0"
            >
              {initial}
            </span>
            <span className="truncate font-mono text-[11px]">{subject}</span>
          </div>
          <button
            type="button"
            onClick={onLogout}
            title="Sign out"
            aria-label="Sign out"
            className="p-1 hover:text-[var(--ink-primary)] cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5" aria-hidden="true" />
          </button>
        </div>
      </div>
    </nav>
  );

  return (
    <>
      <aside className="hidden lg:block shrink-0 h-full">{rail}</aside>
      {openMobile && (
        <div className="fixed inset-0 z-40 lg:hidden flex">
          <div className="relative z-10 h-full">{rail}</div>
          <div
            className="flex-1 bg-black/30 backdrop-blur-[1px]"
            onClick={onCloseMobile}
            aria-hidden="true"
          />
        </div>
      )}
    </>
  );
}
