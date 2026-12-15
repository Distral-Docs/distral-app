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
    <section aria-label="Revision transit timeline" className="mt-4 pt-3 border-t border-[var(--rule-hairline)]">
      <div className="flex items-center justify-between gap-2 mb-2">
        <div className="flex items-center gap-1.5 text-[10px] font-mono uppercase tracking-[0.08em] text-[var(--ink-muted)]">
          <GitCommitHorizontal className="w-3.5 h-3.5" aria-hidden="true" />
          <span>History · {chronological.length} passes</span>
        </div>
        {selected && (
          <button
            type="button"
            onClick={() => setSelected(null)}
            className="text-[11px] font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] inline-flex items-center gap-1 cursor-pointer"
          >
            <X className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Close diff</span>
          </button>
        )}
      </div>

      {/* SBB Railway Line Track */}
      <div className="flex flex-wrap sm:flex-nowrap items-center gap-y-1.5 sm:overflow-x-auto pb-1.5 swiss-scroll">
        {chronological.map((rev, idx) => {
          const isHead = rev.commitSha === currentRevision;
          const isOpen = selected?.commitSha === rev.commitSha;
          const actor = rev.trailers['Distral-Actor']?.[0] || rev.authorName;
          return (
            <div key={rev.commitSha} className="flex items-center shrink-0">
              {idx > 0 && (
                <div
                  className="w-3 sm:w-5 h-[1.5px] bg-[var(--rule-medium)]"
                  aria-hidden="true"
                />
              )}
              <button
                type="button"
                onClick={() => inspectRevision(rev.commitSha)}
                aria-pressed={isOpen}
                title={`${rev.subject} (${new Date(rev.committedAt).toLocaleString()})`}
                className={`group inline-flex items-center gap-1.5 px-2 py-1 text-[11px] rounded-sm transition cursor-pointer ${
                  isOpen
                    ? 'bg-[var(--signal-cobalt-soft)] text-[var(--signal-cobalt)] font-semibold'
                    : 'hover:bg-[var(--surface-hover)] text-[var(--ink-secondary)]'
                }`}
              >
                <span
                  aria-hidden="true"
                  className={`w-2.5 h-2.5 rounded-full border-[1.5px] transition ${
                    isOpen
                      ? 'bg-[var(--signal-cobalt)] border-[var(--signal-cobalt)]'
                      : isHead
                        ? 'bg-[var(--ink-primary)] border-[var(--ink-primary)]'
                        : 'bg-[var(--surface-paper)] border-[var(--ink-muted)] group-hover:border-[var(--ink-primary)]'
                  }`}
                />
                <span className="font-mono tabular">{rev.commitSha.slice(0, 7)}</span>
                <span className="text-[var(--ink-muted)] hidden sm:inline">· {actor}</span>
                {loadingSha === rev.commitSha && <span className="font-mono">…</span>}
              </button>
            </div>
          );
        })}
      </div>

      {selected && (
        <div className="mt-3 p-4 bg-[var(--surface-margin)] border border-[var(--rule-hairline)] rounded-sm space-y-3">
          <div className="flex flex-wrap items-baseline justify-between gap-2 text-xs">
            <div className="font-semibold text-[var(--ink-primary)]">{selected.subject}</div>
            <div className="font-mono text-[11px] text-[var(--ink-muted)] tabular">
              {selected.commitSha.slice(0, 10)} · {new Date(selected.committedAt).toLocaleString()}
            </div>
          </div>
          <DiffViewer diff={selected.diff} />
        </div>
      )}
    </section>
  );
}
