import { useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  GitPullRequestDraft,
  RefreshCw,
  X,
  XCircle,
} from 'lucide-react';
import { api, ApiError, type AuditRecord, type ChangeProposal } from '../api';
import { formatSpaceName } from '../ui/platform';
import { DiffViewer } from './DiffViewer';
import { MarkdownRenderer } from './MarkdownRenderer';

export function ActivityInbox({
  proposals,
  activity,
  onOpenPage,
  onRefresh,
}: {
  proposals: ChangeProposal[];
  activity: AuditRecord[];
  onOpenPage: (path: string) => void;
  onRefresh: () => void;
}) {
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [flashId, setFlashId] = useState<string | null>(null);

  const pending = proposals.filter((p) => p.status === 'pending_review');
  const resolved = proposals.filter((p) => p.status !== 'pending_review');

  async function resolve(id: string, action: 'approve' | 'reject') {
    setError(null);
    setBusyId(id);
    try {
      const updated = await api.resolveProposal(id, { action });
      if (action === 'approve') {
        setFlashId(updated.id);
        setTimeout(() => setFlashId(null), 1300);
      }
      onRefresh();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to resolve proposal');
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="max-w-4xl mx-auto px-6 sm:px-10 py-9 space-y-10">
      {/* Header */}
      <header className="border-b-2 border-[var(--rule-strong)] pb-4 flex flex-wrap items-end justify-between gap-4">
        <div>
          <div className="text-[11px] font-mono uppercase tracking-[0.1em] text-[var(--ink-muted)]">
            Editorial Timetable
          </div>
          <h1
            id="activity-heading"
            tabIndex={-1}
            className="swiss-headline mt-1 text-2xl font-bold tracking-tight text-[var(--ink-primary)] focus:outline-none"
          >
            Review Inbox &amp; Activity
          </h1>
        </div>
        <button
          type="button"
          onClick={onRefresh}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[var(--ink-secondary)] bg-[var(--surface-mist)] border border-[var(--rule-hairline)] hover:border-[var(--rule-medium)] rounded-sm transition cursor-pointer"
        >
          <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
          <span>Refresh</span>
        </button>
      </header>

      {error && (
        <div
          role="alert"
          className="p-3.5 text-xs text-[#991B1B] bg-[#FEF2F2] border-l-2 border-[var(--signal-red)] flex items-center gap-2"
        >
          <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
          <span>{error}</span>
        </div>
      )}

      {/* Pending Proposals Queue */}
      <section className="space-y-4">
        <h2 className="flex items-center gap-2 text-[11px] font-mono uppercase tracking-[0.1em] text-[var(--ink-muted)]">
          <GitPullRequestDraft className="w-3.5 h-3.5 text-[var(--signal-cobalt)]" aria-hidden="true" />
          <span>Pending Proposals ({pending.length})</span>
        </h2>

        {pending.length === 0 ? (
          <div className="py-5 px-4 border-y border-[var(--rule-hairline)] text-xs text-[var(--ink-muted)]">
            Queue clear — no pending change proposals awaiting approval.
          </div>
        ) : (
          <div className="space-y-5">
            {pending.map((prop) => (
              <article
                key={prop.id}
                className="bg-[var(--surface-sheet)] border border-[var(--rule-hairline)] border-l-[3px] border-l-[var(--signal-cobalt)] p-5 space-y-4"
              >
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="px-1.5 py-0.5 text-[10px] font-mono font-semibold uppercase tracking-wider bg-[var(--signal-cobalt-soft)] text-[var(--signal-cobalt)]">
                        {prop.operation}
                      </span>
                      <h3 className="font-semibold text-sm text-[var(--ink-primary)]">
                        {prop.proposed_title}
                      </h3>
                    </div>
                    <div className="text-xs font-mono text-[var(--ink-muted)]">
                      {prop.target_path} · {prop.created_by} ·{' '}
                      {prop.provider_metadata.data_flow_disclosure}
                    </div>
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={busyId === prop.id}
                      onClick={() => resolve(prop.id, 'reject')}
                      className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-[#991B1B] bg-[#FEF2F2] border border-[#FECACA] rounded-sm hover:bg-[#FEE2E2] disabled:opacity-50 cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Reject</span>
                    </button>
                    <button
                      type="button"
                      disabled={busyId === prop.id}
                      onClick={() => resolve(prop.id, 'approve')}
                      className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-white bg-[var(--signal-cobalt)] hover:bg-[#1640B0] disabled:opacity-50 rounded-sm cursor-pointer"
                    >
                      <Check className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>{busyId === prop.id ? 'Committing…' : 'Approve & Commit'}</span>
                    </button>
                  </div>
                </div>

                {prop.conflicts.length > 0 && (
                  <div className="p-3 bg-[var(--signal-amber-soft)] border-l-2 border-[var(--signal-amber)] text-xs text-[var(--signal-amber)] space-y-1">
                    <div className="font-semibold flex items-center gap-1.5">
                      <AlertTriangle className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>{prop.conflicts.length} Overlapping Conflict(s) Detected</span>
                    </div>
                    {prop.conflicts.map((c, idx) => (
                      <div key={idx} className="font-mono text-[11px]">
                        • {c.section_heading} ({c.reason})
                      </div>
                    ))}
                  </div>
                )}

                {prop.derived_mermaid_diagram && (
                  <div className="border border-[var(--rule-hairline)] p-3 bg-[var(--surface-paper)]">
                    <div className="text-[10px] font-mono uppercase tracking-[0.08em] text-[var(--ink-muted)] mb-1">
                      Optional Derived Diagram (Reviewable)
                    </div>
                    <MarkdownRenderer
                      markdown={`\`\`\`mermaid\n${prop.derived_mermaid_diagram}\n\`\`\``}
                    />
                  </div>
                )}

                <DiffViewer diff={prop.unified_diff} />
              </article>
            ))}
          </div>
        )}
      </section>

      {/* Recently Resolved Proposals */}
      {resolved.length > 0 && (
        <section className="space-y-3">
          <h2 className="text-[11px] font-mono uppercase tracking-[0.1em] text-[var(--ink-muted)]">
            Resolved Proposals ({resolved.length})
          </h2>
          <div className="divide-y divide-[var(--rule-hairline)] border-y border-[var(--rule-hairline)]">
            {resolved.slice(0, 10).map((prop) => (
              <div
                key={prop.id}
                className={`py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs ${
                  flashId === prop.id ? 'tactile-merge-flash' : ''
                }`}
              >
                <div className="flex flex-wrap items-center gap-2 min-w-0">
                  {prop.status === 'approved' ? (
                    <span className="inline-flex items-center gap-1 font-mono text-[10px] uppercase tracking-wider text-[var(--signal-forest)] bg-[var(--signal-forest-soft)] px-1.5 py-0.5 shrink-0">
                      <CheckCircle2 className="w-3 h-3" aria-hidden="true" />
                      Approved
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1 font-mono text-[10px] uppercase tracking-wider text-[#991B1B] bg-[#FEF2F2] px-1.5 py-0.5 shrink-0">
                      <XCircle className="w-3 h-3" aria-hidden="true" />
                      Rejected
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={() => onOpenPage(prop.target_path)}
                    className="font-mono text-[var(--signal-cobalt)] hover:underline break-all text-left cursor-pointer"
                  >
                    {prop.target_path}
                  </button>
                  <span className="text-[var(--ink-muted)]">{prop.resolution_note}</span>
                </div>
                {prop.committed_revision && (
                  <span className="font-mono text-[11px] text-[var(--ink-muted)] tabular shrink-0">
                    {prop.committed_revision.slice(0, 7)}
                  </span>
                )}
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Swiss Departure Board Audit Timetable */}
      <section className="space-y-3">
        <h2 className="text-[11px] font-mono uppercase tracking-[0.1em] text-[var(--ink-muted)]">
          Mutation Timetable ({activity.length})
        </h2>

        {activity.length === 0 ? (
          <div className="py-5 text-xs text-[var(--ink-muted)] border-y border-[var(--rule-hairline)]">
            No recorded mutations yet.
          </div>
        ) : (
          <div className="overflow-x-auto border-t-2 border-[var(--rule-strong)] border-b border-[var(--rule-medium)]">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-[var(--rule-medium)] text-[10px] font-mono uppercase tracking-[0.08em] text-[var(--ink-muted)]">
                  <th className="py-2.5 pr-3 font-medium">Time</th>
                  <th className="py-2.5 pr-3 font-medium">Status</th>
                  <th className="py-2.5 pr-3 font-medium">Summary</th>
                  <th className="py-2.5 pr-3 font-medium">Actor</th>
                  <th className="py-2.5 text-right font-medium">Rev</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--rule-hairline)]">
                {activity.map((entry) => (
                  <tr key={entry.id} className="hover:bg-[var(--surface-hover)]">
                    <td className="py-2.5 pr-3 font-mono text-[11px] text-[var(--ink-muted)] tabular whitespace-nowrap">
                      {new Date(entry.timestamp).toLocaleTimeString([], {
                        hour: '2-digit',
                        minute: '2-digit',
                      })}
                    </td>
                    <td className="py-2.5 pr-3 whitespace-nowrap">
                      {entry.outcome === 'committed' ? (
                        <span className="inline-flex items-center gap-1 font-mono text-[10px] uppercase text-[var(--signal-forest)]">
                          <CheckCircle2 className="w-3 h-3" aria-hidden="true" />
                          Committed
                        </span>
                      ) : entry.outcome === 'conflict' ? (
                        <span className="inline-flex items-center gap-1 font-mono text-[10px] uppercase text-[var(--signal-amber)]">
                          <AlertTriangle className="w-3 h-3" aria-hidden="true" />
                          Conflict
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 font-mono text-[10px] uppercase text-[#991B1B]">
                          <XCircle className="w-3 h-3" aria-hidden="true" />
                          Rejected
                        </span>
                      )}
                    </td>
                    <td className="py-2.5 pr-3">
                      <div className="font-medium text-[var(--ink-primary)]">{entry.summary}</div>
                      <div className="text-[11px] text-[var(--ink-muted)]">
                        {formatSpaceName(entry.workspace)}
                        {entry.pagePaths[0] && (
                          <>
                            {' · '}
                            <button
                              type="button"
                              onClick={() => onOpenPage(entry.pagePaths[0]!)}
                              className="font-mono text-[var(--signal-cobalt)] hover:underline cursor-pointer"
                            >
                              {entry.pagePaths[0]}
                            </button>
                          </>
                        )}
                      </div>
                    </td>
                    <td className="py-2.5 pr-3 font-mono text-[11px] text-[var(--ink-secondary)] whitespace-nowrap">
                      {entry.actor}
                    </td>
                    <td className="py-2.5 text-right font-mono text-[11px] text-[var(--ink-muted)] tabular whitespace-nowrap">
                      {entry.commitSha ? entry.commitSha.slice(0, 7) : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
