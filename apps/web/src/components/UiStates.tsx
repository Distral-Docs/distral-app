import { useRef, type ReactNode } from 'react';
import { AlertTriangle, RefreshCw, X } from 'lucide-react';
import { useNativeDialog } from '../ui/platform';

function Shimmer({ className }: { className: string }) {
  return <div aria-hidden="true" className={`rounded-sm bg-[var(--bg-subtle)] motion-safe:animate-pulse ${className}`} />;
}

/** Layout-matched skeleton shown during initial app boot (replaces blank loading text). */
export function AppShellSkeleton() {
  return (
    <div
      role="status"
      aria-label="Loading workspace"
      className="min-h-screen flex bg-[var(--bg-canvas)] text-[var(--ink-primary)]"
    >
      <span className="sr-only">Loading Distral…</span>
      <div className="hidden lg:flex w-[256px] shrink-0 flex-col border-r border-[var(--border-subtle)] bg-[var(--bg-sidebar)] p-3 gap-4">
        <div className="flex items-center gap-2.5 h-[36px] px-1">
          <Shimmer className="w-6 h-6 rounded-md" />
          <Shimmer className="h-4 w-28" />
        </div>
        <Shimmer className="h-8 w-full" />
        <Shimmer className="h-8 w-full" />
        <div className="space-y-2 pt-1">
          <Shimmer className="h-6 w-4/5" />
          <Shimmer className="h-6 w-3/4" />
          <Shimmer className="h-6 w-5/6" />
          <Shimmer className="h-6 w-2/3" />
        </div>
        <div className="pt-4 border-t border-[var(--border-subtle)] space-y-2">
          <Shimmer className="h-3 w-16" />
          <Shimmer className="h-6 w-full" />
          <Shimmer className="h-6 w-5/6 ml-3" />
          <Shimmer className="h-6 w-3/4 ml-3" />
        </div>
      </div>
      <div className="flex-1 min-w-0 flex flex-col">
        <div className="h-[52px] border-b border-[var(--border-subtle)] px-6 flex items-center justify-between">
          <Shimmer className="h-4 w-44" />
          <div className="flex items-center gap-2">
            <Shimmer className="h-7 w-16" />
            <Shimmer className="h-7 w-16" />
          </div>
        </div>
        <div className="max-w-[880px] w-full mx-auto px-6 sm:px-10 lg:px-12 pt-10">
          <DocumentSkeleton />
        </div>
      </div>
    </div>
  );
}

/** Layout-matched skeleton for a document in the reader. */
export function DocumentSkeleton() {
  return (
    <div role="status" aria-busy="true" className="space-y-6">
      <span className="sr-only">Loading page…</span>
      <div className="space-y-3 pb-6 border-b border-[var(--border-subtle)]">
        <div className="flex items-center gap-2">
          <Shimmer className="h-5 w-20 rounded-full" />
          <Shimmer className="h-4 w-14" />
        </div>
        <Shimmer className="h-9 w-3/4" />
        <div className="flex items-center gap-3 pt-1">
          <Shimmer className="h-5 w-20 rounded-full" />
          <Shimmer className="h-4 w-24" />
          <Shimmer className="h-4 w-16" />
        </div>
      </div>
      <div className="space-y-3">
        <Shimmer className="h-4 w-full" />
        <Shimmer className="h-4 w-11/12" />
        <Shimmer className="h-4 w-4/5" />
      </div>
      <div className="space-y-3 pt-3">
        <Shimmer className="h-6 w-56" />
        <Shimmer className="h-4 w-full" />
        <Shimmer className="h-4 w-10/12" />
        <Shimmer className="h-4 w-2/3" />
      </div>
    </div>
  );
}

/** Reusable skeleton for list/table/graph views (Facts, Graph, Trash, Tokens). */
export function ListViewSkeleton({
  rows = 3,
  label = 'Loading…',
  showChips = true,
  height = 'card',
}: {
  rows?: number;
  label?: string;
  showChips?: boolean;
  height?: 'card' | 'row' | 'canvas';
}) {
  return (
    <div role="status" aria-busy="true" className="space-y-4">
      <span className="sr-only">{label}</span>
      {showChips && (
        <div className="flex flex-wrap gap-2">
          <Shimmer className="h-6 w-24 rounded-full" />
          <Shimmer className="h-6 w-20 rounded-full" />
          <Shimmer className="h-6 w-28 rounded-full" />
        </div>
      )}
      {height === 'canvas' ? (
        <Shimmer className="h-[420px] w-full rounded-lg border border-[var(--border-subtle)]" />
      ) : (
        <div className="space-y-3">
          {Array.from({ length: rows }).map((_, i) => (
            <div
              key={i}
              className={`rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] ${
                height === 'row' ? 'px-4 py-3 flex items-center justify-between gap-4' : 'p-5 space-y-3'
              }`}
            >
              {height === 'row' ? (
                <>
                  <div className="space-y-1.5 flex-1 min-w-0">
                    <Shimmer className="h-4 w-1/3" />
                    <Shimmer className="h-3 w-1/2" />
                  </div>
                  <Shimmer className="h-7 w-16" />
                </>
              ) : (
                <>
                  <div className="flex items-center justify-between gap-3">
                    <Shimmer className="h-4 w-1/3" />
                    <Shimmer className="h-5 w-20 rounded-full" />
                  </div>
                  <Shimmer className="h-3.5 w-11/12" />
                  <Shimmer className="h-3.5 w-2/3" />
                </>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/** Friendly, actionable empty-state card used across views. */
export function EmptyStateCard({
  icon,
  title,
  description,
  primaryAction,
  secondaryAction,
  compact = false,
}: {
  icon: ReactNode;
  title: string;
  description: string;
  primaryAction?: ReactNode;
  secondaryAction?: ReactNode;
  compact?: boolean;
}) {
  return (
    <div
      className={`rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] text-center ${
        compact ? 'px-5 py-7' : 'px-6 py-10'
      }`}
    >
      <div className="w-10 h-10 mx-auto rounded-lg bg-[var(--bg-subtle)] text-[var(--ink-secondary)] flex items-center justify-center mb-3">
        {icon}
      </div>
      <h3 className="text-sm font-semibold text-[var(--ink-primary)]">{title}</h3>
      <p className="mt-1.5 text-xs leading-relaxed text-[var(--ink-muted)] max-w-md mx-auto">{description}</p>
      {(primaryAction || secondaryAction) && (
        <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
          {primaryAction}
          {secondaryAction}
        </div>
      )}
    </div>
  );
}

/** Plain-language error banner with an immediate Retry recovery action. */
export function ErrorRecoveryBanner({
  message,
  onRetry,
  retryLabel = 'Try again',
}: {
  message: string;
  onRetry?: () => void;
  retryLabel?: string;
}) {
  return (
    <div
      role="alert"
      className="p-3.5 rounded-lg text-xs text-[var(--status-red)] bg-[var(--status-red-bg)] border border-[var(--status-red-border)] flex flex-wrap items-center justify-between gap-3"
    >
      <div className="flex items-start gap-2 min-w-0 flex-1">
        <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
        <span className="leading-relaxed">{message}</span>
      </div>
      {onRetry && (
        <button
          type="button"
          onClick={onRetry}
          className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-sm font-medium bg-[var(--bg-card)] border border-[var(--status-red-border)] text-[var(--status-red)] hover:opacity-90 cursor-pointer shrink-0"
        >
          <RefreshCw className="w-3 h-3" aria-hidden="true" />
          <span>{retryLabel}</span>
        </button>
      )}
    </div>
  );
}

/** Accessible in-app confirmation dialog replacing blocking browser window.confirm(). */
export function ConfirmDialog({
  open,
  title,
  message,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  tone = 'default',
  busy = false,
  onConfirm,
  onCancel,
}: {
  open: boolean;
  title: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: 'default' | 'danger';
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  useNativeDialog(dialogRef, open, onCancel);

  return (
    <dialog
      ref={dialogRef}
      {...({ closedby: 'any' } as Record<string, string>)}
      aria-labelledby="confirm-dialog-title"
      className="app-dialog w-[min(26rem,calc(100vw-2rem))] overflow-hidden"
    >
      <div className="px-5 py-4 border-b border-[var(--border-subtle)] bg-[var(--bg-sidebar)] flex items-center justify-between gap-2">
        <h2 id="confirm-dialog-title" className="text-sm font-semibold text-[var(--ink-primary)]">
          {title}
        </h2>
        <button
          type="button"
          onClick={onCancel}
          aria-label="Close"
          className="p-1 rounded-sm text-[var(--ink-muted)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
        >
          <X className="w-4 h-4" aria-hidden="true" />
        </button>
      </div>
      <div className="p-5 bg-[var(--bg-card)] space-y-4 text-sm">
        <p className="text-[var(--ink-secondary)] leading-relaxed">{message}</p>
        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={onCancel}
            className="px-3 py-1.5 rounded-sm text-xs font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={onConfirm}
            className={`px-3.5 py-1.5 rounded-sm text-xs font-medium cursor-pointer disabled:opacity-50 ${
              tone === 'danger'
                ? 'bg-[var(--status-red)] text-white hover:opacity-90'
                : 'bg-[var(--accent)] text-[var(--accent-ink)] hover:bg-[var(--accent-hover)]'
            }`}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </dialog>
  );
}
