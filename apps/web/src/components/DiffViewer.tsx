export function DiffViewer({ diff }: { diff: string }) {
  if (!diff.trim()) {
    return (
      <div className="text-xs text-[var(--ink-muted)] italic py-3.5 px-4 bg-[var(--bg-subtle)] border border-[var(--border-subtle)] rounded-lg">
        No textual diff lines in this revision.
      </div>
    );
  }

  const lines = diff.split('\n');
  return (
    <div className="font-mono text-[12px] leading-relaxed border border-[var(--border-subtle)] rounded-lg overflow-x-auto bg-[var(--bg-card)] tabular app-scroll">
      {lines.map((line, idx) => {
        const num = idx + 1;
        let rowCls = 'flex items-stretch text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)]';
        let gutterCls =
          'w-10 shrink-0 select-none px-2 py-0.5 text-right text-[11px] text-[var(--ink-faint)] border-r border-[var(--border-subtle)]';
        let textCls = 'px-3 py-0.5 whitespace-pre flex-1';

        if (line.startsWith('+++') || line.startsWith('---')) {
          rowCls = 'flex items-stretch bg-[var(--bg-subtle)] text-[var(--ink-primary)] font-medium border-b border-[var(--border-subtle)]';
          gutterCls =
            'w-10 shrink-0 select-none px-2 py-1 text-right text-[11px] text-[var(--ink-faint)] border-r border-[var(--border-subtle)]';
          textCls = 'px-3 py-1 whitespace-pre flex-1';
        } else if (line.startsWith('@@')) {
          rowCls = 'flex items-stretch bg-[var(--accent-soft)] text-[var(--accent)] font-medium';
        } else if (line.startsWith('+')) {
          rowCls = 'flex items-stretch bg-[var(--status-green-bg)] text-[var(--status-green)]';
        } else if (line.startsWith('-')) {
          rowCls = 'flex items-stretch bg-[var(--status-red-bg)] text-[var(--status-red)]';
        }

        return (
          <div key={idx} className={rowCls}>
            <span className={gutterCls} aria-hidden="true">
              {num}
            </span>
            <span className={textCls}>{line || ' '}</span>
          </div>
        );
      })}
    </div>
  );
}
