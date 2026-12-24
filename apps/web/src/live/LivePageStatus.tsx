import { createPortal } from 'react-dom';
import { RefreshCw, X } from 'lucide-react';
import { PresenceAvatars } from './PresenceAvatars';
import { describePageChange, pathAfterChange } from './presence-logic';
import { usePagePresence } from './usePagePresence';

/**
 * For the page reader's header: who else has the page open, and a quiet note with a button when
 * someone saves it while you read, so you never read a stale version without knowing.
 */
export function LivePageStatus({
  pageId,
  pagePath,
  revision,
  onShowLatest,
}: {
  pageId: string;
  pagePath: string;
  revision: string;
  /** Opens the latest version, at the page's new path if it moved. */
  onShowLatest: (pagePath: string) => void;
}) {
  const live = usePagePresence(pageId, 'viewing');
  const change = live.lastChange && live.lastChange.revision !== revision ? live.lastChange : null;
  return (
    <div className="flex items-center gap-2">
      {change &&
        typeof document !== 'undefined' &&
        // A floating note, so the page doesn't shift under the reader's eyes. Portalled to <body>
        // because the header's backdrop blur would otherwise pin it inside the header.
        createPortal(
          <div
            role="status"
            data-testid="live-change-toast"
            className="no-print fixed z-40 bottom-5 left-1/2 -translate-x-1/2 max-w-[calc(100vw-2rem)] inline-flex items-center gap-2 pl-3.5 pr-1.5 py-1.5 rounded-full text-xs font-medium border border-[var(--border-default)] bg-[var(--bg-card)] text-[var(--ink-primary)] shadow-[var(--shadow-dialog)]"
          >
            <span className="truncate">{describePageChange(change)}</span>
            {change.operation !== 'delete' && (
              <button
                type="button"
                onClick={() => {
                  live.dismissChange();
                  onShowLatest(pathAfterChange(change, pagePath));
                }}
                className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[var(--accent-ink)] bg-[var(--accent)] hover:bg-[var(--accent-hover)] cursor-pointer"
              >
                <RefreshCw className="w-3 h-3" aria-hidden="true" />
                Show latest
              </button>
            )}
            <button
              type="button"
              onClick={live.dismissChange}
              aria-label="Dismiss"
              className="shrink-0 p-1 rounded-full text-[var(--ink-muted)] hover:bg-[var(--bg-hover)] cursor-pointer"
            >
              <X className="w-3 h-3" aria-hidden="true" />
            </button>
          </div>,
          document.body,
        )}
      <PresenceAvatars members={live.others} />
    </div>
  );
}
