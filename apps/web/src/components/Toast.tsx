import { useLayoutEffect, useState } from 'react';
import { Check, CircleAlert, Info, X } from 'lucide-react';
import { createPortal } from 'react-dom';

export type NoticeAction = {
  label: string;
  onClick: () => void | Promise<void>;
};

export type Notice = {
  text: string;
  tone: 'success' | 'error' | 'info';
  action?: NoticeAction;
};

export type Notify = (text: string, tone?: Notice['tone'], action?: NoticeAction) => void;

/**
 * The live region stays mounted so screen readers announce each new message;
 * a region that appears together with its text is often not announced.
 */
export function Toast({ message, dismiss }: { message: Notice | null; dismiss?: () => void }) {
  const error = message?.tone === 'error';
  const Icon = error ? CircleAlert : message?.tone === 'info' ? Info : Check;
  const [sheet, setSheet] = useState<Element | null>(null);
  useLayoutEffect(() => {
    const update = () => setSheet(document.querySelector('dialog.app-sheet-right[open]'));
    update();
    const observer = new MutationObserver(update);
    observer.observe(document.body, { attributes: true, subtree: true, attributeFilter: ['open'] });
    return () => observer.disconnect();
  }, [message]);

  const handleAction = () => {
    const fn = message?.action?.onClick;
    dismiss?.();
    if (fn) void fn();
  };

  const toast = (
    <div className="fixed bottom-5 right-5 max-w-[min(26rem,calc(100vw-2.5rem))] z-50 pointer-events-none">
      <div
        className={
          message
            ? `flex items-center gap-2 pl-3.5 rounded-sm text-sm font-medium shadow-[var(--shadow-dialog)] ${
                error
                  ? 'bg-[var(--bg-card)] border border-[var(--status-red-border)] pr-1 py-1 text-[var(--ink-primary)]'
                  : `bg-[var(--ink-primary)] text-[var(--bg-canvas)] ${message.action ? 'pr-1.5 py-1.5' : 'pr-3.5 py-2'}`
              }`
            : undefined
        }
      >
        {message && <Icon className={`size-4 shrink-0 ${error ? 'text-[var(--status-red)]' : ''}`} aria-hidden="true" />}
        <span role="status" aria-live="polite" className={error ? 'sr-only' : 'break-words min-w-0 flex-1'}>
          {!error && message?.text}
        </span>
        <span role="alert" className={error ? 'break-words min-w-0 flex-1' : 'sr-only'}>
          {error && message.text}
        </span>
        {message?.action && (
          <button
            type="button"
            onClick={handleAction}
            className={`shrink-0 px-2.5 py-1 rounded-sm text-xs font-semibold pointer-events-auto cursor-pointer transition ${
              error
                ? 'bg-[var(--status-red-bg)] text-[var(--status-red)] hover:opacity-90'
                : 'bg-[var(--bg-canvas)]/18 text-[var(--bg-canvas)] hover:bg-[var(--bg-canvas)]/28 border border-[var(--bg-canvas)]/25'
            }`}
          >
            {message.action.label}
          </button>
        )}
        {error && (
          <button
            type="button"
            aria-label="Dismiss notification"
            onClick={dismiss}
            className="size-10 shrink-0 grid place-items-center pointer-events-auto cursor-pointer hover:bg-[var(--bg-hover)] rounded-sm"
          >
            <X className="size-4" aria-hidden="true" />
          </button>
        )}
      </div>
    </div>
  );
  // The rest of the document is inert behind a modal, including fixed overlays.
  return sheet ? createPortal(toast, sheet) : toast;
}
