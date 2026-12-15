export function DiffViewer({ diff }: { diff: string }) {
  if (!diff.trim()) {
    return (
      <div className="text-xs text-[#6B7280] italic py-3 px-4 bg-[#F4F5F7] rounded border border-[#E2E4E9]">
        No textual diff lines in this revision.
      </div>
    );
  }

  const lines = diff.split('\n');
  return (
    <div className="font-mono text-[12px] leading-relaxed border border-[#E2E4E9] rounded-md overflow-x-auto bg-[#FCFBF9]">
      {lines.map((line, idx) => {
        let cls = 'px-3 py-0.5 whitespace-pre text-[#374151]';
        if (line.startsWith('+++') || line.startsWith('---')) {
          cls = 'px-3 py-0.5 whitespace-pre font-semibold bg-[#F4F5F7] text-[#141517]';
        } else if (line.startsWith('@@')) {
          cls = 'px-3 py-0.5 whitespace-pre bg-[#EFF6FF] text-[#1D4ED8] font-medium';
        } else if (line.startsWith('+')) {
          cls = 'px-3 py-0.5 whitespace-pre bg-[#ECFDF5] text-[#065F46]';
        } else if (line.startsWith('-')) {
          cls = 'px-3 py-0.5 whitespace-pre bg-[#FEF2F2] text-[#991B1B]';
        }
        return (
          <div key={idx} className={cls}>
            {line || ' '}
          </div>
        );
      })}
    </div>
  );
}
