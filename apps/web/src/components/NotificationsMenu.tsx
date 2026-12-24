import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AtSign,
  Bell,
  CheckCheck,
  CheckCircle2,
  FilePen,
  GitPullRequestDraft,
  MessageSquare,
  MessageSquareReply,
  Settings2,
  UserCheck,
} from 'lucide-react';
import { api, type AppNotification } from '../api';
import { formatCommentTime } from '../ui/comment-logic';
import { describeNotification } from '../ui/mentions';
import { formatPageSlug, formatSpaceName } from '../ui/platform';
import { EmailSettingsPanel } from './EmailSettingsPanel';

const POLL_MS = 30_000;

const KIND_ICON = {
  mention: AtSign,
  reply: MessageSquareReply,
  thread_resolved: CheckCircle2,
  page_comment: MessageSquare,
  page_updated: FilePen,
  review_requested: UserCheck,
  proposal_created: GitPullRequestDraft,
  proposal_resolved: CheckCircle2,
  proposal_comment: MessageSquare,
} as const;

/**
 * The Notifications item in the sidebar: an unread count that refreshes every 30 seconds and
 * when the window gets focus, and a list that opens below it. Choosing a notification marks it
 * read and opens the page on that comment thread.
 */
export function NotificationsMenu({
  pageTitles,
  onOpenThread,
  onOpenReviews,
  onNavigate,
}: {
  pageTitles?: ReadonlyMap<string, string>;
  onOpenThread: (pagePath: string, threadId: string | null) => void;
  /** Opens Review & Activity, for notifications about proposed changes. */
  onOpenReviews?: () => void;
  /** Called after choosing a notification, e.g. to close the mobile sidebar. */
  onNavigate?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [unread, setUnread] = useState(0);
  const [items, setItems] = useState<AppNotification[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [showEmail, setShowEmail] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  const refreshCount = useCallback(() => {
    api
      .unreadNotificationCount()
      .then((res) => setUnread(res.unread_count))
      .catch(() => {});
  }, []);

  useEffect(() => {
    refreshCount();
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') refreshCount();
    }, POLL_MS);
    window.addEventListener('focus', refreshCount);
    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', refreshCount);
    };
  }, [refreshCount]);

  useEffect(() => {
    if (!open) {
      setShowEmail(false);
      return;
    }
    setLoading(true);
    api
      .listNotifications({ limit: 30 })
      .then((res) => {
        setItems(res.notifications);
        setUnread(res.unread_count);
      })
      .catch(() => setItems([]))
      .finally(() => setLoading(false));
    const onDoc = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDoc);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDoc);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  async function choose(n: AppNotification) {
    if (!n.read_at) {
      setItems((prev) => prev?.map((x) => (x.id === n.id ? { ...x, read_at: new Date().toISOString() } : x)) ?? null);
      api
        .markNotificationsRead({ ids: [n.id] })
        .then((res) => setUnread(res.unread_count))
        .catch(() => {});
    }
    setOpen(false);
    const aboutProposal = n.proposal_id && n.kind !== 'reply' && n.kind !== 'mention';
    // An approved proposal is now part of the page; anything else about a proposal is in Review.
    if (aboutProposal && !(n.kind === 'proposal_resolved' && n.excerpt.startsWith('Approved')) && onOpenReviews) onOpenReviews();
    else if (n.page_path) onOpenThread(n.page_path, n.proposal_id ? null : n.thread_id);
    onNavigate?.();
  }

  async function markAll() {
    const res = await api.markNotificationsRead({ all: true }).catch(() => null);
    if (!res) return;
    setUnread(res.unread_count);
    const now = new Date().toISOString();
    setItems((prev) => prev?.map((x) => ({ ...x, read_at: x.read_at ?? now })) ?? null);
  }

  const titleFor = (path: string) => pageTitles?.get(path) ?? formatSpaceName(formatPageSlug(path));

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-haspopup="dialog"
        className={`w-full flex items-center justify-between px-2.5 py-1.5 text-sm rounded-sm transition-all cursor-pointer border ${
          open
            ? 'bg-[var(--bg-card)] border-[var(--border-subtle)] text-[var(--ink-primary)] font-medium shadow-[var(--shadow-xs)]'
            : 'border-transparent text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-hover)]'
        }`}
      >
        <span className="flex items-center gap-2">
          <Bell className={`w-4 h-4 ${open ? 'text-[var(--ink-primary)]' : 'text-[var(--ink-faint)]'}`} aria-hidden="true" />
          <span>Notifications</span>
        </span>
        {unread > 0 && (
          <span
            aria-label={`${unread} unread`}
            className="tabular px-1.5 py-0.5 text-2xs font-semibold bg-[var(--accent)] text-[var(--accent-ink)] rounded-full leading-none"
          >
            {unread > 99 ? '99+' : unread}
          </span>
        )}
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="Notifications"
          className="absolute z-40 left-0 mt-1 w-[min(22rem,calc(100vw-1.5rem))] max-h-[70vh] flex flex-col rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] shadow-[var(--shadow-md,0_12px_32px_rgba(0,0,0,0.16))] overflow-hidden"
        >
          {showEmail ? (
            <EmailSettingsPanel onBack={() => setShowEmail(false)} />
          ) : (
            <>
              <div className="flex items-center justify-between px-3 py-2 border-b border-[var(--border-subtle)]">
                <span className="text-xs font-semibold text-[var(--ink-primary)]">Notifications</span>
                <span className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={markAll}
                    disabled={unread === 0}
                    className="inline-flex items-center gap-1 text-2xs font-medium text-[var(--ink-muted)] hover:text-[var(--ink-primary)] disabled:opacity-40 cursor-pointer"
                  >
                    <CheckCheck className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Mark all read</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowEmail(true)}
                    aria-label="Email settings"
                    title="Email settings"
                    className="p-0.5 rounded text-[var(--ink-muted)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                  >
                    <Settings2 className="w-3.5 h-3.5" aria-hidden="true" />
                  </button>
                </span>
              </div>
              <div className="overflow-auto">
                {loading && !items ? (
                  <div className="px-3 py-6 text-center text-xs text-[var(--ink-muted)]">Loading…</div>
                ) : !items || items.length === 0 ? (
                  <div className="px-3 py-8 text-center text-xs text-[var(--ink-muted)]">
                    Nothing yet. You'll see @mentions, replies, review requests and changes to pages you watch here.
                  </div>
                ) : (
                  <ul>
                    {items.map((n) => {
                      const Icon = KIND_ICON[n.kind] ?? Bell;
                      return (
                        <li key={n.id}>
                          <button
                            type="button"
                            onClick={() => choose(n)}
                            className={`w-full text-left flex gap-2.5 px-3 py-2.5 border-b border-[var(--border-subtle)] last:border-b-0 hover:bg-[var(--bg-hover)] cursor-pointer ${
                              n.read_at ? '' : 'bg-[var(--accent-soft)]/40'
                            }`}
                          >
                            <Icon
                              className={`w-4 h-4 mt-0.5 shrink-0 ${n.read_at ? 'text-[var(--ink-faint)]' : 'text-[var(--accent)]'}`}
                              aria-hidden="true"
                            />
                            <span className="min-w-0 flex-1 space-y-0.5">
                              <span className="flex items-baseline gap-2">
                                <span className={`text-xs truncate ${n.read_at ? 'text-[var(--ink-secondary)]' : 'font-medium text-[var(--ink-primary)]'}`}>
                                  {describeNotification(n)}
                                </span>
                                <span className="ml-auto shrink-0 text-2xs text-[var(--ink-muted)] tabular">
                                  {formatCommentTime(n.created_at)}
                                </span>
                              </span>
                              {n.page_path && (
                                <span className="block text-2xs text-[var(--ink-muted)] truncate">on {titleFor(n.page_path)}</span>
                              )}
                              {n.excerpt && (
                                <span className="block text-2xs text-[var(--ink-secondary)] line-clamp-2">{n.excerpt}</span>
                              )}
                            </span>
                            {!n.read_at && <span className="sr-only">Unread</span>}
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
