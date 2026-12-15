import { useState } from 'react';
import { GitCommitHorizontal, X } from 'lucide-react';
import { api, type RevisionDetail, type RevisionSummary } from '../api';
import { formatShortDate } from '../ui/platform';
import { DiffViewer } from './DiffViewer';

export function TimeScrubBar({
  revisions,
  currentRevision,
  onClose,
}: {
  revisions: RevisionSummary[];
  currentRevision: string;
  onClose: () => void;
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
    <section
      aria-label="Revision history"
      className="mt-5 p-4 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] space-y-3"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-xs font-medium text-[var(--ink-secondary)]">
          <GitCommitHorizontal className="w-3.5 h-3.5 text-[var(--ink-muted)]" aria-hidden="true" />
          <span>Revision history ({chronological.length} commits)</span>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="text-xs text-[var(--ink-muted)] hover:text-[var(--ink-primary)] inline-flex items-center gap-1 px-1.5 py-0.5 rounded hover:bg-[var(--bg-hover)] cursor-pointer"
        >
          <X className="w-3.5 h-3.5" aria-hidden="true" />
          <span>Hide</span>
        </button>
      </div>

      {/* Revision Pills */}
      <div className="flex flex-wrap items-center gap-2">
        {chronological.map((rev) => {
          const isHead = rev.commitSha === currentRevision;
          const isOpen = selected?.commitSha === rev.commitSha;
          const actor = rev.trailers['Distral-Actor']?.[0] || rev.authorName;
          return (
            <button
              key={rev.commitSha}
              type="button"
              onClick={() => inspectRevision(rev.commitSha)}
              aria-pressed={isOpen}
              title={`${rev.subject} (${formatShortDate(rev.committedAt)})`}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs rounded-full border transition cursor-pointer ${
                isOpen
                  ? 'bg-[var(--accent-soft)] border-[var(--accent)] text-[var(--accent)] font-medium'
                  : 'bg-[var(--bg-card)] border-[var(--border-subtle)] hover:border-[var(--border-default)] text-[var(--ink-secondary)]'
              }`}
            >
              <span
                aria-hidden="true"
                className={`w-2 h-2 rounded-full ${
                  isOpen
                    ? 'bg-[var(--accent)]'
                    : isHead
                      ? 'bg-[var(--status-green)]'
                      : 'bg-[var(--ink-faint)]'
                }`}
              />
              <span className="font-mono tabular text-[11px]">{rev.commitSha.slice(0, 7)}</span>
              <span className="text-[var(--ink-muted)]">{actor}</span>
              {isHead && (
                <span className="text-[10px] font-medium px-1.5 py-0.2 rounded-full bg-[var(--status-green-bg)] text-[var(--status-green)]">
                  Head
                </span>
              )}
              {loadingSha === rev.commitSha && <span className="font-mono">…</span>}
            </button>
          );
        })}
      </div>

      {selected && (
        <div className="pt-3 border-t border-[var(--border-subtle)] space-y-2.5">
          <div className="flex flex-wrap items-baseline justify-between gap-2 text-xs">
            <div className="font-medium text-[var(--ink-primary)]">{selected.subject}</div>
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
