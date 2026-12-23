import { useMemo } from 'react';
import { parseUnifiedDiff } from '../ui/diff';

const ROW_TONE = {
  context: 'text-[var(--ink-secondary)]',
  added: 'bg-[var(--status-green-bg)] text-[var(--ink-primary)]',
  removed: 'bg-[var(--status-red-bg)] text-[var(--ink-primary)]',
} as const;

const SIGN = {
  context: { mark: ' ', tone: '' },
  added: { mark: '+', tone: 'text-[var(--status-green)]' },
  removed: { mark: '−', tone: 'text-[var(--status-red)]' },
} as const;

/** `flush` drops the frame, for a diff that already sits inside a card. */
export function DiffViewer({ diff, flush = false }: { diff: string; flush?: boolean }) {
  const rows = useMemo(() => parseUnifiedDiff(diff), [diff]);
  const frame = flush ? '' : 'border border-[var(--border-subtle)] rounded-lg';

  if (!diff.trim()) {
    return (
      <div className={`text-xs text-[var(--ink-muted)] py-3.5 px-5 bg-[var(--bg-card)] ${frame}`}>
        No text changed in this version.
      </div>
    );
  }

  // A rename or a binary file has headers but no lines to compare.
  if (rows.length === 0) {
    return (
      <pre className={`font-mono text-xs py-3.5 px-5 overflow-x-auto app-scroll bg-[var(--bg-card)] text-[var(--ink-secondary)] ${frame}`}>
        {diff}
      </pre>
    );
  }

  const severalFiles = rows.filter((r) => r.kind === 'file').length > 1;
  return (
    <div className={`font-mono text-xs leading-relaxed overflow-x-auto bg-[var(--bg-card)] tabular app-scroll ${frame}`}>
      {/* As wide as the longest line, so row colours don't stop at the edge when scrolling. */}
      <div className="w-max min-w-full py-1.5">
        {rows.map((row, idx) => {
          if (row.kind === 'file') {
            return severalFiles ? (
              <div key={idx} className="px-5 py-2 font-medium text-[var(--ink-primary)]">
                {row.text}
              </div>
            ) : null;
          }
          if (row.kind === 'hunk') {
            const first = idx === 0 || rows[idx - 1]!.kind === 'file';
            return first ? null : (
              <div key={idx} aria-hidden="true" className="my-1.5 border-t border-dashed border-[var(--border-default)]" />
            );
          }
          const sign = SIGN[row.kind];
          return (
            <div key={idx} className={`flex items-stretch ${ROW_TONE[row.kind]}`}>
              <span className="w-12 shrink-0 select-none pr-3 py-0.5 text-right text-2xs leading-[inherit] text-[var(--ink-muted)]" aria-hidden="true">
                {row.newLine ?? row.oldLine}
              </span>
              <span className={`w-4 shrink-0 py-0.5 font-medium ${sign.tone}`}>{sign.mark}</span>
              <span className="pr-5 py-0.5 whitespace-pre flex-1">{row.text || ' '}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
