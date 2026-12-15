import { useEffect, useRef, useState } from 'react';
import { ExternalLink, FileCode2, GitCommitHorizontal, Link2, X } from 'lucide-react';
import { api, type AuditRecord, type RawCaptureResponse, type SourceRef } from '../api';
import { formatShortDate, useNativeDialog, type ThemeMode } from '../ui/platform';
import { MarkdownRenderer } from './MarkdownRenderer';

export function SourceDrawer({
  source,
  sectorCode,
  activity,
  theme,
  onClose,
}: {
  source: SourceRef | null;
  sectorCode: string | null;
  activity: AuditRecord[];
  theme: ThemeMode;
  onClose: () => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [rawCapture, setRawCapture] = useState<RawCaptureResponse | null>(null);
  const [rawError, setRawError] = useState<string | null>(null);
  const [loadingRaw, setLoadingRaw] = useState(false);

  const open = Boolean(source);
  useNativeDialog(dialogRef, open, onClose);

  const isRawSource = Boolean(
    source && (source.type === 'raw_capture' || source.ref.startsWith('raw/')),
  );

  useEffect(() => {
    if (!source || !isRawSource) {
      setRawCapture(null);
      setRawError(null);
      return;
    }
    let cancelled = false;
    setLoadingRaw(true);
    setRawError(null);
    api
      .readRaw(source.ref)
      .then((res) => {
        if (!cancelled) setRawCapture(res);
      })
      .catch((err) => {
        if (!cancelled) {
          setRawError(err instanceof Error ? err.message : 'Unable to load raw transcript');
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingRaw(false);
      });
    return () => {
      cancelled = true;
    };
  }, [source, isRawSource]);

  const matchingEvents = source
    ? activity.filter((ev) =>
        ev.sources.some((s) => s.ref.toLowerCase() === source.ref.toLowerCase()),
      )
    : [];

  return (
    <dialog
      ref={dialogRef}
      {...({ closedby: 'any' } as Record<string, string>)}
      aria-labelledby="source-drawer-title"
      className="app-dialog w-[min(44rem,calc(100vw-2rem))] overflow-hidden"
    >
      {source && (
        <>
          <div className="px-5 py-4 border-b border-[var(--border-subtle)] bg-[var(--bg-sidebar)] flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              {sectorCode && (
                <span className="tabular font-mono text-[11px] font-semibold px-2 py-0.5 rounded bg-[var(--accent-soft)] text-[var(--accent)] shrink-0">
                  {sectorCode}
                </span>
              )}
              <div className="min-w-0">
                <h2
                  id="source-drawer-title"
                  className="font-semibold text-sm text-[var(--ink-primary)] truncate"
                >
                  {source.title || source.ref}
                </h2>
                <div className="text-[11.5px] text-[var(--ink-muted)] font-mono truncate">
                  {source.type === 'linear_issue' ? 'Linear Issue' : source.type} · {source.ref}
                </div>
              </div>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              {source.url && (
                <a
                  href={source.url}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-medium bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-[var(--accent-ink)] transition"
                >
                  <span>Open source</span>
                  <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
                </a>
              )}
              <button
                type="button"
                onClick={onClose}
                aria-label="Close provenance drawer"
                className="p-1.5 rounded-md text-[var(--ink-muted)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          <div className="p-5 max-h-[74dvh] overflow-y-auto app-scroll space-y-5 bg-[var(--bg-card)] text-xs">
            {/* Immutable /raw/ Transcript View */}
            {isRawSource && (
              <section className="space-y-3">
                <div className="flex items-center justify-between gap-2 text-[11.5px] text-[var(--ink-muted)]">
                  <span className="inline-flex items-center gap-1.5 font-medium text-[var(--ink-primary)]">
                    <FileCode2 className="w-3.5 h-3.5 text-[var(--accent)]" aria-hidden="true" />
                    <span>Immutable Raw Transcript</span>
                  </span>
                  {rawCapture && (
                    <span className="font-mono tabular">
                      rev {rawCapture.revision.slice(0, 7)} · {formatShortDate(rawCapture.updated_at)}
                    </span>
                  )}
                </div>

                {loadingRaw && (
                  <div className="py-6 text-center text-[var(--ink-muted)]">
                    Loading raw capture…
                  </div>
                )}

                {rawError && (
                  <div className="p-3 rounded-lg bg-[var(--status-amber-bg)] border border-[var(--status-amber-border)] text-[var(--status-amber)]">
                    {rawError}
                  </div>
                )}

                {rawCapture && (
                  <div className="p-4 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]">
                    <MarkdownRenderer markdown={rawCapture.raw} theme={theme} />
                  </div>
                )}
              </section>
            )}

            {/* Citation Metadata Summary */}
            {!isRawSource && (
              <section className="p-4 rounded-xl bg-[var(--bg-subtle)]/75 border border-[var(--border-subtle)] space-y-2">
                <div className="flex items-center gap-1.5 font-semibold text-[var(--ink-primary)]">
                  <Link2 className="w-3.5 h-3.5 text-[var(--accent)]" aria-hidden="true" />
                  <span>Canonical Provenance Reference</span>
                </div>
                <dl className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                  <div>
                    <dt className="text-[11px] text-[var(--ink-muted)]">Reference ID</dt>
                    <dd className="font-mono font-medium text-[var(--ink-primary)] mt-0.5">
                      {source.ref}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-[11px] text-[var(--ink-muted)]">Source Type</dt>
                    <dd className="font-medium text-[var(--ink-primary)] mt-0.5">{source.type}</dd>
                  </div>
                  {source.url && (
                    <div className="sm:col-span-2">
                      <dt className="text-[11px] text-[var(--ink-muted)]">URI</dt>
                      <dd className="font-mono text-[var(--accent)] break-all mt-0.5">
                        {source.url}
                      </dd>
                    </div>
                  )}
                </dl>
              </section>
            )}

            {/* Correlated Synthesis / Commit Events */}
            <section className="space-y-2">
              <h3 className="flex items-center gap-1.5 text-[12px] font-semibold text-[var(--ink-secondary)]">
                <GitCommitHorizontal className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Linked canonical mutations ({matchingEvents.length})</span>
              </h3>
              {matchingEvents.length === 0 ? (
                <p className="text-[var(--ink-muted)]">
                  Referenced directly in page frontmatter without standalone audit entries in the recent window.
                </p>
              ) : (
                <div className="divide-y divide-[var(--border-subtle)] border border-[var(--border-subtle)] rounded-xl overflow-hidden">
                  {matchingEvents.map((ev) => (
                    <div key={ev.id} className="px-3.5 py-2.5 flex items-center justify-between gap-3">
                      <div className="min-w-0">
                        <div className="font-medium text-[var(--ink-primary)] truncate">
                          {ev.summary}
                        </div>
                        <div className="text-[11px] text-[var(--ink-muted)]">
                          {ev.actor} via {ev.client} · {formatShortDate(ev.timestamp)}
                        </div>
                      </div>
                      {ev.commitSha && (
                        <span className="font-mono text-[11px] px-1.5 py-0.5 rounded bg-[var(--bg-subtle)] text-[var(--ink-muted)] tabular shrink-0">
                          {ev.commitSha.slice(0, 7)}
                        </span>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </section>
          </div>
        </>
      )}
    </dialog>
  );
}
