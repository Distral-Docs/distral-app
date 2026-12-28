import type { ReactNode } from 'react';

/**
 * The frame every workspace view shares (Review, Facts, Import, Graph): one title row,
 * one row of tabs, one status mark. Views should not draw their own versions of these.
 */

export function ViewHeader({
  id,
  title,
  subtitle,
  actions,
  children,
}: {
  /** The heading's id, which navigation focuses when the view opens. */
  id: string;
  title: string;
  subtitle?: ReactNode;
  actions?: ReactNode;
  /** The tab row, if the view has one. */
  children?: ReactNode;
}) {
  return (
    <header className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-4">
        <div className="min-w-0 max-w-full flex-1 basis-56">
          <h1
            id={id}
            tabIndex={-1}
            className="doc-headline text-xl font-semibold tracking-[-0.025em] leading-tight text-[var(--ink-primary)] focus:outline-none"
          >
            {title}
          </h1>
          {subtitle && <p className="mt-1.5 max-w-[60ch] text-sm text-[var(--ink-muted)]">{subtitle}</p>}
        </div>
        {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
      </div>
      {children}
    </header>
  );
}

/** Splits "Pending (3)" or "Activity (40+)" so the count can be set quieter than the label. */
function splitCount(label: string): { text: string; count: string | null } {
  const m = /^(.*) \((\d+\+?)\)$/.exec(label);
  return m ? { text: m[1]!, count: m[2]! } : { text: label, count: null };
}

export function ViewTabs<K extends string>({
  label,
  tabs,
  value,
  onChange,
}: {
  label: string;
  tabs: ReadonlyArray<readonly [key: K, label: string]>;
  value: K;
  onChange: (key: K) => void;
}) {
  return (
    <div
      role="group"
      aria-label={label}
      className="flex gap-5 overflow-x-auto [scrollbar-width:none] border-b border-[var(--border-subtle)]"
    >
      {tabs.map(([key, text]) => {
        const on = value === key;
        const part = splitCount(text);
        return (
          <button
            key={key}
            type="button"
            aria-pressed={on}
            onClick={() => onChange(key)}
            className={`shrink-0 pb-2.5 pt-1 text-sm font-medium border-b-2 transition-colors cursor-pointer focus-visible:-outline-offset-2 ${
              on
                ? 'lit-under text-[var(--ink-primary)]'
                : 'border-transparent text-[var(--ink-muted)] hover:text-[var(--ink-primary)]'
            }`}
          >
            {part.text}
            {part.count !== null && (
              <span className="tabular ml-1.5 font-normal text-[var(--ink-muted)]">{part.count}</span>
            )}
          </button>
        );
      })}
    </div>
  );
}

export type StatusTone = 'green' | 'amber' | 'red' | 'accent' | 'gray';

/** A state as a coloured dot beside plain text. */
export function Status({ tone, title, children }: { tone: StatusTone; title?: string; children: ReactNode }) {
  return (
    <span className="status" data-tone={tone} title={title}>
      {children}
    </span>
  );
}
