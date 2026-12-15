export function DiffViewer({ diff }: { diff: string }) {
  if (!diff.trim()) {
    return (
      <div className="text-xs text-[var(--ink-muted)] italic py-3 px-4 bg-[var(--surface-mist)] border border-[var(--rule-hairline)]">
        No textual diff lines in this revision.
      </div>
    );
  }

  const lines = diff.split('\n');
  return (
    <div className="font-mono text-[12px] leading-relaxed border border-[var(--rule-hairline)] rounded-sm overflow-x-auto bg-[var(--surface-sheet)] tabular">
      {lines.map((line, idx) => {
        let rowCls = 'px-3 py-0.5 whitespace-pre text-[var(--ink-secondary)]';
        if (line.startsWith('+++') || line.startsWith('---')) {
          rowCls =
            'px-3 py-1 whitespace-pre font-semibold bg-[var(--surface-mist)] text-[var(--ink-primary)] border-b border-[var(--rule-hairline)]';
        } else if (line.startsWith('@@')) {
          rowCls =
            'px-3 py-0.5 whitespace-pre bg-[var(--signal-cobalt-soft)] text-[var(--signal-cobalt)] font-medium';
        } else if (line.startsWith('+')) {
          rowCls = 'px-3 py-0.5 whitespace-pre bg-[var(--signal-forest-soft)] text-[var(--signal-forest)]';
        } else if (line.startsWith('-')) {
          rowCls = 'px-3 py-0.5 whitespace-pre bg-[#FEF2F2] text-[#991B1B]';
        }
        return (
          <div key={idx} className={rowCls}>
            {line || ' '}
          </div>
        );
      })}
    </div>
  );
}
