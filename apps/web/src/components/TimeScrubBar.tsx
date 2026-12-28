import { useEffect, useState } from 'react';
import { GitCommitHorizontal, X } from 'lucide-react';
import { api, type RevisionDetail, type RevisionSummary } from '../api';
import { formatShortDate } from '../ui/platform';
import { DiffViewer } from './DiffViewer';
import { useModeCopy } from './DeveloperMode';
import { PersonName } from './PersonName';

export function TimeScrubBar({
  revisions,
  truncated = false,
  currentRevision,
  initialSelectedSha,
  onClose,
}: {
  revisions: RevisionSummary[];
  /** The page has older versions than these, so they can't be numbered from the first. */
  truncated?: boolean;
  currentRevision: string;
  initialSelectedSha?: string | null;
  onClose: () => void;
}) {
  const copy = useModeCopy();
  const [selected, setSelected] = useState<RevisionDetail | null>(null);
  const [loadingSha, setLoadingSha] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    if (!initialSelectedSha) return;
    let cancelled = false;
    setLoadingSha(initialSelectedSha);
    setLoadError(null);
    api
      .getRevision(initialSelectedSha)
      .then((res) => {
        if (!cancelled) setSelected(res.revision);
      })
      .catch(() => {
        if (!cancelled) setLoadError('That version didn’t load. Try again in a moment.');
      })
      .finally(() => {
        if (!cancelled) setLoadingSha(null);
      });
    return () => {
      cancelled = true;
    };
  }, [initialSelectedSha]);

  if (revisions.length === 0) return null;

  const chronological = [...revisions].reverse();

  async function inspectRevision(sha: string) {
    if (selected?.commitSha === sha) {
      setSelected(null);
      return;
    }
    setLoadingSha(sha);
    setLoadError(null);
    try {
      const res = await api.getRevision(sha);
      setSelected(res.revision);
    } catch {
      setLoadError('That version didn’t load. Try again in a moment.');
    } finally {
      setLoadingSha(null);
    }
  }

  return (
    <section
      aria-label="Page history"
      className="mt-5 p-4 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] space-y-3"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-xs font-medium text-[var(--ink-secondary)]">
          <GitCommitHorizontal className="w-3.5 h-3.5 text-[var(--ink-muted)]" aria-hidden="true" />
          <span>
            {copy.historyButton}, {truncated ? `latest ${chronological.length}` : chronological.length}{' '}
            {chronological.length === 1 ? 'version' : 'versions'}
          </span>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="text-xs text-[var(--ink-muted)] hover:text-[var(--ink-primary)] inline-flex items-center gap-1 px-1.5 py-0.5 rounded-sm hover:bg-[var(--bg-hover)] cursor-pointer"
        >
          <X className="w-3.5 h-3.5" aria-hidden="true" />
          <span>Hide history</span>
        </button>
      </div>

      {/* Horizontal transit line */}
      <div className="flex flex-wrap items-center gap-y-2 overflow-x-auto pb-1 app-scroll">
        {chronological.map((rev, idx) => {
          const isHead = rev.commitSha === currentRevision;
          const isOpen = selected?.commitSha === rev.commitSha;
          const actor = rev.trailers['Distral-Actor']?.[0] || rev.authorName;
          return (
            <div key={rev.commitSha} className="flex items-center shrink-0">
              {idx > 0 && (
                <div
                  className="w-4 sm:w-6 h-[1.5px] bg-[var(--border-default)]"
                  aria-hidden="true"
                />
              )}
              <button
                type="button"
                onClick={() => inspectRevision(rev.commitSha)}
                aria-pressed={isOpen}
                title={copy.revisionTitle(rev.commitSha, rev.subject, formatShortDate(rev.committedAt))}
                className={`group inline-flex items-center gap-2 px-2.5 py-1 text-xs rounded-sm border transition cursor-pointer ${
                  isOpen
                    ? 'bg-[var(--accent-soft)] border-[var(--accent)] text-[var(--accent)] font-medium'
                    : 'bg-[var(--bg-card)] border-[var(--border-subtle)] hover:border-[var(--border-default)] text-[var(--ink-secondary)]'
                }`}
              >
                <span
                  aria-hidden="true"
                  className={`w-2.5 h-2.5 rounded-full border-[1.5px] transition ${
                    isOpen
                      ? 'bg-[var(--accent)] border-[var(--accent)]'
                      : isHead
                        ? 'bg-[var(--ink-secondary)] border-[var(--ink-secondary)]'
                        : 'bg-[var(--bg-canvas)] border-[var(--ink-muted)] group-hover:border-[var(--ink-primary)]'
                  }`}
                />
                <span>{isHead ? 'Current' : truncated ? formatShortDate(rev.committedAt) : `Version ${idx + 1}`}</span>
                <span className="text-[var(--ink-muted)]">· <PersonName id={actor} /></span>
                {loadingSha === rev.commitSha && (
                  <span className="font-mono" aria-label="loading">
                    …
                  </span>
                )}
              </button>
            </div>
          );
        })}
      </div>

      {loadError && (
        <div role="alert" className="text-xs text-[var(--status-red)]">
          {loadError}
        </div>
      )}

      {selected && (
        <div className="pt-3 border-t border-[var(--border-subtle)] space-y-2.5">
          <div className="flex flex-wrap items-baseline justify-between gap-2 text-xs">
            <div className="font-medium text-[var(--ink-primary)]">{selected.subject}</div>
            <div className="font-mono text-2xs text-[var(--ink-muted)] tabular">
              {copy.revisionHeading(selected.commitSha, new Date(selected.committedAt).toLocaleString())}
            </div>
          </div>
          <DiffViewer diff={selected.diff} />
        </div>
      )}
    </section>
  );
}
