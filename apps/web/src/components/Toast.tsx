import { Check } from 'lucide-react';

export function Toast({ message }: { message: string | null }) {
  if (!message) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className="fixed bottom-5 right-5 z-50 pointer-events-none flex items-center gap-2 px-3.5 py-2 rounded-lg bg-[var(--ink-primary)] text-[var(--bg-canvas)] text-[13px] font-medium shadow-[var(--shadow-dialog)]"
    >
      <Check className="w-3.5 h-3.5 text-[var(--status-green)] shrink-0" aria-hidden="true" />
      <span>{message}</span>
    </div>
  );
}
