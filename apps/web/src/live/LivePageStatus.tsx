import { createPortal } from 'react-dom';
import { PencilLine, RefreshCw, X } from 'lucide-react';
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
  onContinueEditing,
  onCommentsChanged,
}: {
  pageId: string;
  pagePath: string;
  revision: string;
  /** Opens the latest version, at the page's new path if it moved. */
  onShowLatest: (pagePath: string) => void;
  /** Opens the editor, for people who may edit. */
  onContinueEditing?: () => void;
  /** Someone changed a comment thread on this page. */
  onCommentsChanged?: () => void;
}) {
  const live = usePagePresence(pageId, 'viewing', { onCommentsChanged });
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
            className="no-print fixed z-40 bottom-5 left-1/2 -translate-x-1/2 max-w-[calc(100vw-2rem)] inline-flex items-center gap-2 pl-3.5 pr-1.5 py-1.5 rounded-lg text-xs font-medium border border-[var(--border-default)] bg-[var(--bg-card)] text-[var(--ink-primary)] shadow-[var(--shadow-dialog)]"
          >
            <span className="truncate">{describePageChange(change)}</span>
            {change.operation !== 'delete' && (
              <button
                type="button"
                onClick={() => {
                  live.dismissChange();
                  onShowLatest(pathAfterChange(change, pagePath));
                }}
                className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1 rounded-sm btn-lit cursor-pointer"
              >
                <RefreshCw className="w-3 h-3" aria-hidden="true" />
                Show latest
              </button>
            )}
            <button
              type="button"
              onClick={live.dismissChange}
              aria-label="Dismiss"
              className="shrink-0 p-1 rounded-sm text-[var(--ink-muted)] hover:bg-[var(--bg-hover)] cursor-pointer"
            >
              <X className="w-3 h-3" aria-hidden="true" />
            </button>
          </div>,
          document.body,
        )}
      {live.draft && onContinueEditing && (
        <button
          type="button"
          onClick={onContinueEditing}
          title={draftTitle(live.draft.editors)}
          data-testid="live-draft-note"
          className="no-print hidden md:inline-flex items-center gap-1.5 px-2.5 py-1 rounded-sm text-2xs font-medium border border-[var(--status-amber-border)] bg-[var(--status-amber-bg)] text-[var(--status-amber)] hover:brightness-95 cursor-pointer"
        >
          <PencilLine className="w-3 h-3" aria-hidden="true" />
          Unsaved draft
        </button>
      )}
      <PresenceAvatars members={live.others} className="hidden sm:flex" />
    </div>
  );
}

function draftTitle(editors: string[]): string {
  if (editors.length === 0) return 'Someone has unsaved changes to this page. Open the editor to see or save them.';
  const who = editors.length === 1 ? editors[0] : `${editors.slice(0, -1).join(', ')} and ${editors[editors.length - 1]}`;
  return `${who} ${editors.length === 1 ? 'has' : 'have'} unsaved changes to this page. Open the editor to see or save them.`;
}
