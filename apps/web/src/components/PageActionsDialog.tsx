import { useEffect, useRef, useState, type FormEvent } from 'react';
import { FolderInput, Trash2, X } from 'lucide-react';
import { api, ApiError, type PageReadResponse } from '../api';
import { useNativeDialog } from '../ui/platform';

export type PageAction = 'move' | 'delete';

function errorText(err: unknown, fallback: string): string {
  if (err instanceof ApiError) return err.message || fallback;
  return err instanceof Error ? err.message : fallback;
}

/** Splits wiki/eng/auth/tokens.md into folder "eng/auth" and name "tokens". */
export function splitPagePath(pagePath: string): { folder: string; name: string } {
  const rel = pagePath.replace(/^wiki\//, '').replace(/\.md$/, '');
  const cut = rel.lastIndexOf('/');
  return cut === -1 ? { folder: '', name: rel } : { folder: rel.slice(0, cut), name: rel.slice(cut + 1) };
}

export function joinPagePath(folder: string, name: string): string {
  const cleanFolder = folder.trim().replace(/^\/+|\/+$/g, '').replace(/^wiki\//, '');
  const cleanName = name.trim().replace(/\.md$/, '').replace(/^\/+|\/+$/g, '');
  return `wiki/${cleanFolder ? `${cleanFolder}/` : ''}${cleanName}.md`;
}

/** Rename / move and delete for the open page. */
export function PageActionsDialog({
  action,
  page,
  onClose,
  onMoved,
  onDeleted,
}: {
  action: PageAction | null;
  page: PageReadResponse | null;
  onClose: () => void;
  onMoved: (result: { page_path: string; updated_references: Array<{ page_path: string }> }) => void;
  onDeleted: (result: { page_path: string; linked_from: string[] }) => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const open = Boolean(action && page);
  useNativeDialog(dialogRef, open, onClose);
  const [title, setTitle] = useState('');
  const [folder, setFolder] = useState('');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open || !page) return;
    const parts = splitPagePath(page.page_path);
    setTitle(page.frontmatter.title);
    setFolder(parts.folder);
    setName(parts.name);
    setError(null);
    setBusy(false);
  }, [open, page]);

  if (!page) return null;
  const nextPath = joinPagePath(folder, name);
  const pathChanged = nextPath !== page.page_path;
  const titleChanged = title.trim() !== page.frontmatter.title;
  const linkingPages = new Set(
    (page.backlinks ?? []).map((b) => b.source_path).filter((p) => p !== page.page_path),
  ).size;

  async function handleMove(e: FormEvent) {
    e.preventDefault();
    if (!page || (!pathChanged && !titleChanged)) return;
    setBusy(true);
    try {
      const res = await api.movePage({
        page_path: page.page_path,
        expected_revision: page.revision,
        ...(pathChanged ? { new_path: nextPath } : {}),
        ...(titleChanged ? { title: title.trim() } : {}),
      });
      onMoved(res);
    } catch (err) {
      setError(errorText(err, 'The page was not moved.'));
      setBusy(false);
    }
  }

  async function handleDelete() {
    if (!page) return;
    setBusy(true);
    try {
      onDeleted(await api.deletePage({ page_path: page.page_path, expected_revision: page.revision }));
    } catch (err) {
      setError(errorText(err, 'The page was not deleted.'));
      setBusy(false);
    }
  }

  const inputClass =
    'w-full px-2.5 py-1.5 bg-[var(--bg-canvas)] border border-[var(--border-default)] rounded-lg focus:border-[var(--accent)] focus:outline-none text-[13px] text-[var(--ink-primary)]';

  return (
    <dialog
      ref={dialogRef}
      {...({ closedby: 'any' } as Record<string, string>)}
      aria-labelledby="page-action-title"
      className="app-dialog w-[min(30rem,calc(100vw-2rem))] overflow-hidden"
    >
      <div className="px-5 py-4 border-b border-[var(--border-subtle)] bg-[var(--bg-sidebar)] flex items-center justify-between">
        <div className="flex items-center gap-2.5">
          <div
            className={`w-7 h-7 rounded-lg flex items-center justify-center ${
              action === 'delete'
                ? 'bg-[var(--status-red-bg)] text-[var(--status-red)]'
                : 'bg-[var(--accent-soft)] text-[var(--accent)]'
            }`}
          >
            {action === 'delete' ? (
              <Trash2 className="w-4 h-4" aria-hidden="true" />
            ) : (
              <FolderInput className="w-4 h-4" aria-hidden="true" />
            )}
          </div>
          <h2 id="page-action-title" className="font-semibold text-sm text-[var(--ink-primary)]">
            {action === 'delete' ? 'Delete page' : 'Rename or move page'}
          </h2>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close"
          className="p-1.5 rounded-md text-[var(--ink-muted)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      <div className="p-5 bg-[var(--bg-card)] text-[13px] space-y-4">
        {error && (
          <div
            role="alert"
            className="rounded-lg border border-[var(--status-red-border)] bg-[var(--status-red-bg)] px-3 py-2 text-[12px] text-[var(--status-red)]"
          >
            {error}
          </div>
        )}

        {action === 'delete' ? (
          <>
            <p className="text-[var(--ink-secondary)] leading-relaxed">
              <strong className="text-[var(--ink-primary)]">{page.frontmatter.title}</strong> moves to the trash.
              You or anyone who can edit this space can restore it from Trash in the sidebar, and its history stays
              in Git.
            </p>
            {linkingPages > 0 && (
              <p className="text-[12px] text-[var(--status-amber)]">
                {linkingPages} page(s) link here. Their links stop working
                until the page is restored.
              </p>
            )}
            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={onClose}
                className="px-3 py-1.5 rounded-[7px] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={handleDelete}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-[7px] font-medium bg-[var(--status-red)] text-white hover:opacity-90 disabled:opacity-60 cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                {busy ? 'Deleting…' : 'Move to trash'}
              </button>
            </div>
          </>
        ) : (
          <form onSubmit={handleMove} className="space-y-3.5">
            <label className="block space-y-1">
              <span className="text-[12px] font-medium text-[var(--ink-secondary)]">Title</span>
              <input className={inputClass} value={title} onChange={(e) => setTitle(e.target.value)} required />
            </label>
            <div className="grid grid-cols-[1fr_1fr] gap-2">
              <label className="block space-y-1">
                <span className="text-[12px] font-medium text-[var(--ink-secondary)]">Folder</span>
                <input
                  className={inputClass}
                  value={folder}
                  onChange={(e) => setFolder(e.target.value)}
                  placeholder="engineering/auth"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-[12px] font-medium text-[var(--ink-secondary)]">File name</span>
                <input className={inputClass} value={name} onChange={(e) => setName(e.target.value)} required />
              </label>
            </div>
            <p className="text-[11.5px] text-[var(--ink-muted)] font-mono break-all">{nextPath}</p>
            <p className="text-[12px] text-[var(--ink-muted)] leading-relaxed">
              Links, backlinks and relations on other pages are updated in the same commit.
            </p>
            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={onClose}
                className="px-3 py-1.5 rounded-[7px] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busy || (!pathChanged && !titleChanged)}
                className="px-3.5 py-1.5 rounded-[7px] font-medium bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-[var(--accent-ink)] disabled:opacity-50 cursor-pointer"
              >
                {busy ? 'Saving…' : 'Save'}
              </button>
            </div>
          </form>
        )}
      </div>
    </dialog>
  );
}
