import { useState } from 'react';
import { GitCommitHorizontal, X } from 'lucide-react';
import { api, type RevisionDetail, type RevisionSummary } from '../api';
import { DiffViewer } from './DiffViewer';

export function TimeScrubBar({
  revisions,
  currentRevision,
}: {
  revisions: RevisionSummary[];
  currentRevision: string;
}) {
  const [selected, setSelected] = useState<RevisionDetail | null>(null);
  const [loadingSha, setLoadingSha] = useState<string | null>(null);

  if (revisions.length === 0) return null;

  // Show oldest -> newest left-to-right like a transit line
  const chronological = [...revisions].reverse();

  async function inspectRevision(sha: string) {
    if (selected?.commitSha === sha) {
      setSelected(null);
      return;
    }
    setLoadingSha(sha);
    try {
      const res = await api.getRevision(sha);
      setSelected(res.revision);
    } finally {
      setLoadingSha(null);
    }
  }

  return (
    <div className="mt-6 pt-4 border-t border-[#E2E4E9]">
      <div className="flex items-center justify-between mb-2">
        <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-[#6B7280]">
          <GitCommitHorizontal className="w-3.5 h-3.5" />
          Revision Transit Line ({chronological.length})
        </div>
        {selected && (
          <button
            type="button"
            onClick={() => setSelected(null)}
            className="text-xs text-[#6B7280] hover:text-[#141517] flex items-center gap-1 cursor-pointer"
          >
            <X className="w-3.5 h-3.5" /> Close diff
          </button>
        )}
      </div>

      <div className="flex items-center gap-2 overflow-x-auto pb-2">
        {chronological.map((rev, idx) => {
          const isHead = rev.commitSha === currentRevision;
          const isOpen = selected?.commitSha === rev.commitSha;
          const actor = rev.trailers['Distral-Actor']?.[0] || rev.authorName;
          return (
            <div key={rev.commitSha} className="flex items-center gap-2 shrink-0">
              {idx > 0 && <div className="w-5 h-[2px] bg-[#D1D5DB]" />}
              <button
                type="button"
                onClick={() => inspectRevision(rev.commitSha)}
                title={`${rev.subject}\n${rev.committedAt}`}
                className={`flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] border transition cursor-pointer ${
                  isOpen
                    ? 'bg-[#1D4ED8] text-white border-[#1D4ED8]'
                    : isHead
                      ? 'bg-[#141517] text-white border-[#141517]'
                      : 'bg-[#F4F5F7] text-[#374151] border-[#E2E4E9] hover:border-[#9CA3AF]'
                }`}
              >
                <span className="font-mono">{rev.commitSha.slice(0, 7)}</span>
                <span className="opacity-80">· {actor}</span>
                {loadingSha === rev.commitSha && <span>...</span>}
              </button>
            </div>
          );
        })}
      </div>

      {selected && (
        <div className="mt-3 p-4 bg-[#F4F5F7] border border-[#E2E4E9] rounded-md space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="font-semibold text-[#141517]">{selected.subject}</div>
            <div className="font-mono text-[11px] text-[#6B7280]">
              {selected.commitSha.slice(0, 12)} · {new Date(selected.committedAt).toLocaleString()}
            </div>
          </div>
          <DiffViewer diff={selected.diff} />
        </div>
      )}
    </div>
  );
}
