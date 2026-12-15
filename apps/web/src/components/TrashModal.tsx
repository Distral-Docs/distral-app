import { useEffect, useRef, useState } from 'react';
import { RotateCcw, Trash2, X } from 'lucide-react';
import { api, ApiError, type TrashItem } from '../api';
import { formatSpaceName, useNativeDialog } from '../ui/platform';

function errorText(err: unknown, fallback: string): string {
  if (err instanceof ApiError) return err.message || fallback;
  return err instanceof Error ? err.message : fallback;
}

function when(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  return d.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

/** Deleted pages, with a restore button for each. */
export function TrashModal({
  open,
  onClose,
  onRestored,
}: {
  open: boolean;
  onClose: () => void;
  onRestored: (pagePath: string) => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  useNativeDialog(dialogRef, open, onClose);
  const [items, setItems] = useState<TrashItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  /** Set when the old path is taken, so the person can pick another. */
  const [restoreTo, setRestoreTo] = useState<Record<string, string>>({});

  async function refresh() {
    try {
      setItems((await api.listTrash()).items);
      setError(null);
    } catch (err) {
      setItems([]);
      setError(errorText(err, 'Could not load the trash.'));
    }
  }

  useEffect(() => {
    if (open) {
      setRestoreTo({});
      void refresh();
    }
  }, [open]);

  async function restore(item: TrashItem) {
    setBusy(item.trash_path);
    try {
      const custom = restoreTo[item.trash_path];
      const res = await api.restorePage({
        trash_path: item.trash_path,
        ...(custom ? { restore_to: custom } : {}),
      });
      onRestored(res.page_path);
      await refresh();
    } catch (err) {
      if (err instanceof ApiError && err.status === 409 && restoreTo[item.trash_path] === undefined) {
        setRestoreTo((prev) => ({
          ...prev,
          [item.trash_path]: item.original_path.replace(/\.md$/, '-restored.md'),
        }));
      }
      setError(errorText(err, 'The page was not restored.'));
    } finally {
      setBusy(null);
    }
  }

  return (
    <dialog
      ref={dialogRef}
      {...({ closedby: 'any' } as Record<string, string>)}
      aria-labelledby="trash-dialog-title"
      className="app-dialog w-[min(40rem,calc(100vw-2rem))] overflow-hidden"
    >
      <div className="px-5 py-4 border-b border-[var(--border-subtle)] bg-[var(--bg-sidebar)] flex items-center justify-between">
        <div className="flex items-center gap-2.5">
          <div className="w-7 h-7 rounded-lg bg-[var(--bg-active)] text-[var(--ink-secondary)] flex items-center justify-center">
            <Trash2 className="w-4 h-4" aria-hidden="true" />
          </div>
          <div>
            <h2 id="trash-dialog-title" className="font-semibold text-sm text-[var(--ink-primary)]">
              Trash
            </h2>
            <p className="text-[11.5px] text-[var(--ink-muted)]">Deleted pages you can see. Restore puts them back.</p>
          </div>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close trash"
          className="p-1.5 rounded-md text-[var(--ink-muted)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      <div className="p-5 max-h-[70dvh] overflow-y-auto app-scroll bg-[var(--bg-card)] text-[13px] space-y-3">
        {error && (
          <div
            role="alert"
            className="rounded-lg border border-[var(--status-red-border)] bg-[var(--status-red-bg)] px-3 py-2 text-[12px] text-[var(--status-red)]"
          >
            {error}
          </div>
        )}
        {items === null ? (
          <p className="text-[var(--ink-muted)]">Loading…</p>
        ) : items.length === 0 ? (
          <p className="text-[var(--ink-muted)] py-6 text-center">The trash is empty.</p>
        ) : (
          <ul className="divide-y divide-[var(--border-subtle)] rounded-xl border border-[var(--border-subtle)]">
            {items.map((item) => (
              <li key={item.trash_path} className="px-4 py-3 space-y-2">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="font-medium text-[var(--ink-primary)] truncate">{item.title}</div>
                    <div className="text-[11.5px] text-[var(--ink-muted)] truncate">
                      {formatSpaceName(item.workspace)} · {item.original_path.replace(/^wiki\//, '')}
                    </div>
                    <div className="text-[11.5px] text-[var(--ink-faint)]">
                      Deleted {when(item.deleted_at)}
                      {item.deleted_by ? ` by ${item.deleted_by}` : ''}
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={busy === item.trash_path}
                    onClick={() => restore(item)}
                    className="shrink-0 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[7px] text-[12.5px] font-medium border border-[var(--border-subtle)] hover:border-[var(--border-default)] hover:bg-[var(--bg-subtle)] text-[var(--ink-primary)] disabled:opacity-60 cursor-pointer"
                  >
                    <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                    {busy === item.trash_path ? 'Restoring…' : 'Restore'}
                  </button>
                </div>
                {restoreTo[item.trash_path] !== undefined && (
                  <label className="block space-y-1">
                    <span className="text-[11.5px] text-[var(--ink-secondary)]">
                      A page now uses the old path. Restore it to:
                    </span>
                    <input
                      value={restoreTo[item.trash_path]}
                      onChange={(e) =>
                        setRestoreTo((prev) => ({ ...prev, [item.trash_path]: e.target.value }))
                      }
                      className="w-full px-2.5 py-1.5 bg-[var(--bg-canvas)] border border-[var(--border-default)] rounded-lg focus:border-[var(--accent)] focus:outline-none font-mono text-[12px]"
                    />
                  </label>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </dialog>
  );
}
