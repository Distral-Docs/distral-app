import { useEffect, useState } from 'react';
import { Eye, EyeOff } from 'lucide-react';
import { api, ApiError } from '../api';
import type { Notify } from './Toast';

const REASON_TITLE: Record<string, string> = {
  manual: 'You chose to watch this page.',
  created: 'You watch this page because you created it.',
  edited: 'You watch this page because you edited it.',
  commented: 'You watch this page because you commented on it.',
};

/**
 * Watch / Watching toggle for a page. Watching means a notification when someone else edits,
 * moves or deletes the page, or starts a comment thread on it.
 */
export function WatchButton({ pagePath, onNotify }: { pagePath: string; onNotify?: Notify }) {
  const [watching, setWatching] = useState<boolean | null>(null);
  const [reason, setReason] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setWatching(null);
    api
      .getWatch(pagePath)
      .then((res) => {
        if (cancelled) return;
        setWatching(res.watching);
        setReason(res.reason);
      })
      .catch(() => {
        if (!cancelled) setWatching(false);
      });
    return () => {
      cancelled = true;
    };
  }, [pagePath]);

  async function toggle() {
    if (watching === null) return;
    setBusy(true);
    try {
      const res = await api.setWatch(pagePath, !watching);
      setWatching(res.watching);
      setReason(res.reason);
      onNotify?.(res.watching ? 'Watching this page' : 'Stopped watching this page');
    } catch (err) {
      onNotify?.(err instanceof ApiError ? `Couldn’t change watching: ${err.message}` : 'Couldn’t change watching. Try again.', 'error');
    } finally {
      setBusy(false);
    }
  }

  const Icon = watching ? Eye : EyeOff;
  const title = watching
    ? `${REASON_TITLE[reason ?? 'manual'] ?? ''} You'll hear when someone else changes it or comments. Click to stop.`
    : 'Watch: hear when someone else changes this page or comments on it.';
  return (
    <button
      type="button"
      onClick={toggle}
      disabled={busy || watching === null}
      aria-pressed={Boolean(watching)}
      aria-label={watching ? 'Watching' : 'Watch'}
      title={title}
      className={`inline-flex items-center gap-1.5 px-2 sm:px-2.5 py-1.5 text-xs font-medium rounded-sm transition cursor-pointer disabled:opacity-60 ${
        watching
          ? 'text-[var(--ink-primary)] hover:bg-[var(--bg-hover)]'
          : 'text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-hover)]'
      }`}
    >
      <Icon className="w-3.5 h-3.5" aria-hidden="true" />
      <span className="hidden sm:inline">{watching ? 'Watching' : 'Watch'}</span>
    </button>
  );
}
