import { Check } from 'lucide-react';

/**
 * The live region stays mounted so screen readers announce each new message;
 * a region that appears together with its text is often not announced.
 */
export function Toast({ message }: { message: string | null }) {
  return (
    <div role="status" aria-live="polite" className="fixed bottom-5 right-5 z-50 pointer-events-none">
      {message && (
        <div className="flex items-center gap-2 px-3.5 py-2 rounded-lg bg-[var(--ink-primary)] text-[var(--bg-canvas)] text-[13px] font-medium shadow-[var(--shadow-dialog)]">
          <Check className="w-3.5 h-3.5 text-[var(--status-green)] shrink-0" aria-hidden="true" />
          <span>{message}</span>
        </div>
      )}
    </div>
  );
}
