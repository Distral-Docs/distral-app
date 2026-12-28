import { useEffect, useRef, useState } from 'react';
import { Check, Copy, Link2, X } from 'lucide-react';
import { api, ApiError, type PageShare } from '../api';
import { copyText, useNativeDialog } from '../ui/platform';
import { PersonName } from './PersonName';

function errorText(err: unknown, fallback: string): string {
  if (err instanceof ApiError) return err.message || fallback;
  return err instanceof Error ? err.message : fallback;
}

function when(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, { dateStyle: 'medium' });
}

const EXPIRY_CHOICES: Array<{ value: string; label: string }> = [
  { value: '', label: 'Never expires' },
  { value: '7', label: 'Expires in 7 days' },
  { value: '30', label: 'Expires in 30 days' },
  { value: '90', label: 'Expires in 90 days' },
];

/**
 * Share one page with people outside the wiki: a read-only link that shows this page and
 * nothing else, which can be turned off at any time. The link's address is shown once, when
 * it is made, because only a fingerprint of it is stored.
 */
export function ShareDialog({
  open,
  pagePath,
  pageTitle,
  canShare,
  onClose,
  onNotify,
}: {
  open: boolean;
  pagePath: string;
  pageTitle: string;
  /** Viewers can see the links but not make or turn them off. */
  canShare: boolean;
  onClose: () => void;
  onNotify?: (message: string) => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  useNativeDialog(dialogRef, open, onClose);
  const [shares, setShares] = useState<PageShare[] | null>(null);
  const [expiry, setExpiry] = useState('');
  const [created, setCreated] = useState<{ id: string; url: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function refresh() {
    try {
      setShares((await api.listShares(pagePath)).shares);
      setError(null);
    } catch (err) {
      setShares([]);
      setError(errorText(err, 'Could not load this page’s share links.'));
    }
  }

  useEffect(() => {
    if (!open) return;
    setCreated(null);
    setCopied(false);
    void refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, pagePath]);

  async function createLink() {
    setBusy(true);
    setError(null);
    try {
      const res = await api.createShare({
        page_path: pagePath,
        ...(expiry ? { expires_in_days: Number.parseInt(expiry, 10) } : {}),
      });
      setCreated({ id: res.share.id, url: res.url });
      setCopied(false);
      await refresh();
    } catch (err) {
      setError(errorText(err, 'Could not make a share link.'));
    } finally {
      setBusy(false);
    }
  }

  async function copyLink() {
    if (!created) return;
    const ok = await copyText(created.url);
    setCopied(ok);
    if (!ok) return setError('Could not copy. Select the link and copy it manually.');
    setError(null);
    onNotify?.('Share link copied');
  }

  async function revoke(share: PageShare) {
    setBusy(true);
    setError(null);
    try {
      await api.revokeShare(share.id);
      if (created?.id === share.id) setCreated(null);
      await refresh();
      onNotify?.('Share link turned off');
    } catch (err) {
      setError(errorText(err, 'Could not turn off the link.'));
    } finally {
      setBusy(false);
    }
  }

  const active = (shares ?? []).filter((s) => s.status === 'active');
  const ended = (shares ?? []).filter((s) => s.status !== 'active');

  return (
    <dialog
      ref={dialogRef}
      {...({ closedby: 'any' } as Record<string, string>)}
      aria-labelledby="share-dialog-title"
      className="app-dialog w-[min(32rem,calc(100vw-2rem))] overflow-hidden"
    >
      <div className="dialog-head flex items-center justify-between gap-3">
        <div className="min-w-0">
          <h2 id="share-dialog-title" className="font-semibold text-sm text-[var(--ink-primary)]">
            Share “{pageTitle}”
          </h2>
          <p className="text-2xs text-[var(--ink-muted)]">
            Anyone with the link can read this page, and nothing else in the wiki.
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close share dialog"
          className="p-1.5 rounded-sm text-[var(--ink-muted)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      <div className="p-5 space-y-5 text-xs bg-[var(--bg-card)] max-h-[70dvh] overflow-y-auto app-scroll">
        {error && (
          <div
            role="alert"
            className="rounded-sm border border-[var(--status-red-border)] bg-[var(--status-red-bg)] px-3 py-2 text-[var(--status-red)]"
          >
            {error}
          </div>
        )}

        {canShare && (
          <div className="space-y-2.5">
            <div className="flex flex-wrap items-center gap-2">
              <label htmlFor="share-expiry" className="sr-only">
                Link expiry
              </label>
              <select
                id="share-expiry"
                value={expiry}
                onChange={(e) => setExpiry(e.target.value)}
                className="px-2.5 py-1.5 rounded-sm bg-[var(--bg-card)] border border-[var(--border-subtle)] text-[var(--ink-primary)] focus:outline-none focus:border-[var(--accent)] cursor-pointer"
              >
                {EXPIRY_CHOICES.map((c) => (
                  <option key={c.value} value={c.value}>
                    {c.label}
                  </option>
                ))}
              </select>
              <button
                type="button"
                disabled={busy}
                onClick={() => void createLink()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-sm font-medium btn-lit disabled:opacity-50 cursor-pointer"
              >
                <Link2 className="w-3.5 h-3.5" aria-hidden="true" />
                <span>{busy ? 'Working…' : 'Create link'}</span>
              </button>
            </div>

            {created && (
              <div className="rounded-lg border border-[var(--status-green-border)] bg-[var(--status-green-bg)] p-3 space-y-2">
                <div className="flex items-center gap-2">
                  <label htmlFor="share-link-url" className="sr-only">
                    Share link
                  </label>
                  <input
                    id="share-link-url"
                    type="text"
                    readOnly
                    value={created.url}
                    onFocus={(e) => e.currentTarget.select()}
                    className="flex-1 min-w-0 px-2.5 py-1.5 rounded-sm bg-[var(--bg-card)] border border-[var(--border-subtle)] font-mono text-2xs text-[var(--ink-primary)]"
                  />
                  <button
                    type="button"
                    onClick={() => void copyLink()}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-sm bg-[var(--bg-card)] border border-[var(--border-subtle)] font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] cursor-pointer"
                  >
                    {copied ? (
                      <Check className="w-3.5 h-3.5 text-[var(--status-green)]" aria-hidden="true" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                    )}
                    <span>{copied ? 'Copied' : 'Copy link'}</span>
                  </button>
                </div>
                <p className="text-2xs text-[var(--ink-secondary)]">
                  Copy it now: for safety, the full link is shown only this once. You can turn it off below at any time.
                </p>
              </div>
            )}
          </div>
        )}

        <section aria-labelledby="share-active-title" className="space-y-2">
          <h3 id="share-active-title" className="text-xs font-medium text-[var(--ink-muted)]">
            Active links {shares ? `(${active.length})` : ''}
          </h3>
          {shares === null ? (
            <p className="text-[var(--ink-muted)]">Loading…</p>
          ) : active.length === 0 ? (
            <p className="text-[var(--ink-muted)]">No one outside the wiki can open this page.</p>
          ) : (
            <ul className="divide-y divide-[var(--border-subtle)] border border-[var(--border-subtle)] rounded-lg">
              {active.map((s) => (
                <li key={s.id} className="px-3 py-2 flex items-center justify-between gap-3">
                  <span className="min-w-0 text-[var(--ink-secondary)]">
                    Made by <PersonName id={s.created_by} /> on {when(s.created_at)} ·{' '}
                    {s.expires_at ? `expires ${when(s.expires_at)}` : 'never expires'}
                  </span>
                  {canShare && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void revoke(s)}
                      aria-label={`Turn off the link made on ${when(s.created_at)}`}
                      className="shrink-0 px-2.5 py-1 rounded-sm font-medium text-[var(--status-red)] hover:bg-[var(--status-red-bg)] disabled:opacity-50 cursor-pointer"
                    >
                      Turn off
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>

        {ended.length > 0 && (
          <details className="text-[var(--ink-muted)]">
            <summary className="cursor-pointer select-none">Turned off or expired ({ended.length})</summary>
            <ul className="mt-2 space-y-1">
              {ended.map((s) => (
                <li key={s.id}>
                  Made by <PersonName id={s.created_by} /> on {when(s.created_at)} ·{' '}
                  {s.status === 'revoked'
                    ? (
                      <>
                        turned off{s.revoked_at && ` on ${when(s.revoked_at)}`}
                        {s.revoked_by && <> by <PersonName id={s.revoked_by} /></>}
                      </>
                    )
                    : `expired ${s.expires_at ? when(s.expires_at) : ''}`}
                </li>
              ))}
            </ul>
          </details>
        )}
      </div>
    </dialog>
  );
}
