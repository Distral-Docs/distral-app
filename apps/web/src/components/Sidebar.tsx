import { useState } from 'react';
import {
  Activity,
  ChevronDown,
  ChevronRight,
  FileText,
  Folder,
  KeyRound,
  LogOut,
  Plus,
  Search,
  X,
} from 'lucide-react';
import type { PageTreeNode } from '../api';

function TreeBranch({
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
            <li key={node.path}>
              <button
                type="button"
                onClick={() =>
                  setCollapsed((prev) => ({ ...prev, [node.path]: !prev[node.path] }))
                }
                style={{ paddingLeft: `${depth * 12 + 8}px` }}
                className="w-full flex items-center gap-1.5 py-1.5 pr-2 text-xs font-semibold uppercase tracking-wider text-[#4B5563] hover:text-[#141517] hover:bg-[#EAECEF] rounded transition cursor-pointer"
              >
                {isClosed ? (
                  <ChevronRight className="w-3.5 h-3.5 shrink-0" />
                ) : (
                  <ChevronDown className="w-3.5 h-3.5 shrink-0" />
                )}
                <Folder className="w-3.5 h-3.5 shrink-0 text-[#6B7280]" />
                <span className="truncate">{node.name}</span>
              </button>
              {!isClosed && node.children && node.children.length > 0 && (
                <TreeBranch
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
              style={{ paddingLeft: `${depth * 12 + 12}px` }}
              className={`w-full flex items-center gap-2 py-1.5 pr-2 text-[13px] rounded text-left transition cursor-pointer ${
                isActive
                  ? 'bg-white text-[#141517] font-medium shadow-2xs border border-[#E2E4E9]'
                  : 'text-[#374151] hover:bg-[#EAECEF] hover:text-[#141517]'
              }`}
            >
              <FileText
                className={`w-3.5 h-3.5 shrink-0 ${
                  isActive ? 'text-[#E60000]' : 'text-[#6B7280]'
                }`}
              />
              <span className="truncate flex-1">{node.title || node.name}</span>
              {node.status === 'superseded' && (
                <span className="text-[10px] px-1.5 py-0.5 rounded bg-[#FEF3C7] text-[#92400E] font-medium">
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
  const inner = (
    <div className="h-full flex flex-col bg-[#F4F5F7] border-r border-[#E2E4E9] w-72 select-none">
      {/* Header */}
      <div className="px-4 py-3.5 border-b border-[#E2E4E9] flex items-center justify-between">
        <div className="flex items-center gap-2">
          <span className="inline-block w-2 h-5 bg-[#E60000] rounded-xs" />
          <span className="font-semibold text-sm tracking-tight text-[#141517]">
            Distral Docs
          </span>
        </div>
        <button
          type="button"
          onClick={onCloseMobile}
          className="lg:hidden p-1 text-[#6B7280] hover:text-[#141517]"
          aria-label="Close navigation"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Quick Actions */}
      <div className="p-3 space-y-1.5 border-b border-[#E2E4E9]">
        <button
          type="button"
          onClick={onOpenSearch}
          className="w-full flex items-center justify-between px-2.5 py-1.5 text-xs text-[#4B5563] bg-white border border-[#E2E4E9] rounded hover:border-[#C5C9D2] transition cursor-pointer"
        >
          <span className="flex items-center gap-2">
            <Search className="w-3.5 h-3.5 text-[#6B7280]" />
            Search knowledge...
          </span>
          <kbd className="text-[10px] font-mono text-[#6B7280] bg-[#F4F5F7] px-1.5 py-0.5 rounded border border-[#E2E4E9]">
            ⌘K
          </kbd>
        </button>

        <button
          type="button"
          onClick={onOpenActivity}
          className={`w-full flex items-center justify-between px-2.5 py-1.5 text-xs font-medium rounded transition cursor-pointer ${
            view === 'activity'
              ? 'bg-[#141517] text-white'
              : 'text-[#374151] hover:bg-[#EAECEF]'
          }`}
        >
          <span className="flex items-center gap-2">
            <Activity className="w-3.5 h-3.5" />
            Review &amp; Activity
          </span>
          {pendingCount > 0 && (
            <span className="px-1.5 py-0.5 text-[10px] font-semibold rounded-full bg-[#1D4ED8] text-white">
              {pendingCount}
            </span>
          )}
        </button>

        <button
          type="button"
          onClick={onOpenNewPage}
          className="w-full flex items-center gap-2 px-2.5 py-1.5 text-xs font-medium text-[#374151] hover:bg-[#EAECEF] rounded transition cursor-pointer"
        >
          <Plus className="w-3.5 h-3.5" />
          New Canonical Page
        </button>
      </div>

      {/* Page Tree */}
      <div className="flex-1 overflow-y-auto px-2.5 py-3">
        <div className="px-2 mb-2 text-[11px] font-semibold uppercase tracking-wider text-[#6B7280]">
          Canonical Spaces
        </div>
        {tree.length === 0 ? (
          <div className="px-2 text-xs text-[#6B7280]">No pages yet.</div>
        ) : (
          <TreeBranch nodes={tree} activePath={activePath} onSelect={onSelectPage} />
        )}
      </div>

      {/* Footer */}
      <div className="p-3 border-t border-[#E2E4E9] space-y-1">
        <button
          type="button"
          onClick={onOpenTokens}
          className="w-full flex items-center gap-2 px-2.5 py-1.5 text-xs text-[#374151] hover:bg-[#EAECEF] rounded transition cursor-pointer"
        >
          <KeyRound className="w-3.5 h-3.5 text-[#6B7280]" />
          MCP Tokens &amp; Setup
        </button>
        <div className="flex items-center justify-between px-2.5 pt-1 text-[11px] text-[#6B7280]">
          <span className="truncate">{subject}</span>
          <button
            type="button"
            onClick={onLogout}
            title="Sign out"
            className="flex items-center gap-1 hover:text-[#141517] cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
    </div>
  );

  return (
    <>
      <aside className="hidden lg:block shrink-0 h-full">{inner}</aside>
      {openMobile && (
        <div className="fixed inset-0 z-40 lg:hidden flex">
          <div className="relative z-10 h-full">{inner}</div>
          <div className="flex-1 bg-black/30" onClick={onCloseMobile} />
        </div>
      )}
    </>
  );
}
