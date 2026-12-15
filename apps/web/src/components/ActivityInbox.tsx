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
import { formatSpaceName, type ThemeMode } from '../ui/platform';
import { DiffViewer } from './DiffViewer';
import { MarkdownRenderer } from './MarkdownRenderer';

type ActivityFilter = 'all' | 'pending' | 'resolved' | 'audit';

export function ActivityInbox({
  proposals,
  activity,
  theme = 'light',
  onOpenPage,
  onRefresh,
}: {
  proposals: ChangeProposal[];
  activity: AuditRecord[];
  theme?: ThemeMode;
  onOpenPage: (path: string) => void;
  onRefresh: () => void;
}) {
  const [filter, setFilter] = useState<ActivityFilter>('all');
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

  const showPending = filter === 'all' || filter === 'pending';
  const showResolved = filter === 'all' || filter === 'resolved';
  const showAudit = filter === 'all' || filter === 'audit';

  return (
    <div className="max-w-4xl mx-auto px-6 sm:px-10 py-9 space-y-8">
      {/* Header */}
      <header className="pb-5 border-b border-[var(--border-subtle)] flex flex-wrap items-end justify-between gap-4">
        <div>
          <div className="inline-flex items-center gap-2 mb-1.5">
            <span className="px-1.5 py-0.5 rounded-[4px] bg-[var(--sector-bg)] text-[var(--sector-ink)] font-mono text-[10px] font-semibold uppercase tracking-[0.06em]">
              Timetable
            </span>
            <span className="text-[12px] text-[var(--ink-muted)]">Station Control</span>
          </div>
          <h1
            id="activity-heading"
            tabIndex={-1}
            className="doc-headline text-2xl sm:text-[26px] font-semibold tracking-[-0.02em] text-[var(--ink-primary)] focus:outline-none"
          >
            Review &amp; Activity
          </h1>
          <p className="mt-1 text-[13px] text-[var(--ink-muted)]">
            Approve agent-proposed edits, inspect conflict hunks, and trace canonical commits.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-0.5 text-xs">
            {(
              [
                ['all', 'All'],
                ['pending', `Pending (${pending.length})`],
                ['resolved', `Resolved (${resolved.length})`],
                ['audit', `Timetable (${activity.length})`],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                aria-pressed={filter === key}
                onClick={() => setFilter(key)}
                className={`px-2.5 py-1 rounded-md font-medium transition cursor-pointer ${
                  filter === key
                    ? 'bg-[var(--bg-card)] text-[var(--ink-primary)] shadow-[var(--shadow-xs)]'
                    : 'text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={onRefresh}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] bg-[var(--bg-card)] border border-[var(--border-subtle)] hover:border-[var(--border-default)] rounded-[7px] shadow-[var(--shadow-xs)] transition cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Refresh</span>
          </button>
        </div>
      </header>

      {error && (
        <div
          role="alert"
          className="p-3.5 rounded-xl text-xs text-[var(--status-red)] bg-[var(--status-red-bg)] border border-[var(--status-red-border)] flex items-center gap-2"
        >
          <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
          <span>{error}</span>
        </div>
      )}

      {/* Pending Proposals Queue */}
      {showPending && (
        <section className="space-y-4">
          <h2 className="flex items-center gap-2 text-xs font-semibold text-[var(--ink-secondary)]">
            <GitPullRequestDraft className="w-4 h-4 text-[var(--accent)]" aria-hidden="true" />
            <span>Pending proposals ({pending.length})</span>
          </h2>

          {pending.length === 0 ? (
            <div className="p-5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 text-[13px] text-[var(--ink-secondary)] space-y-1">
              <div className="font-medium text-[var(--ink-primary)]">Nothing waits for your review.</div>
              <div className="text-xs text-[var(--ink-muted)]">
                When an agent’s edit touches a locked section or clashes with a recent change, it waits here
                until you approve it or keep the current page.
              </div>
            </div>
          ) : (
            <div className="space-y-4">
              {pending.map((prop) => (
                <article
                  key={prop.id}
                  className="bg-[var(--bg-card)] border border-[var(--border-subtle)] rounded-xl p-5 shadow-[var(--shadow-xs)] space-y-4"
                >
                  <div className="flex flex-wrap items-start justify-between gap-4">
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="px-2 py-0.5 text-[11px] font-medium rounded-full bg-[var(--accent-soft)] text-[var(--accent)]">
                          {prop.operation}
                        </span>
                        <h3 className="font-semibold text-[15px] text-[var(--ink-primary)]">
                          {prop.proposed_title}
                        </h3>
                      </div>
                      <div className="text-xs text-[var(--ink-muted)]">
                        {prop.operation === 'create' ? (
                          <span className="font-mono">{prop.target_path}</span>
                        ) : (
                          <button
                            type="button"
                            onClick={() => onOpenPage(prop.target_path)}
                            title="Open the current page"
                            className="font-mono text-[var(--accent)] hover:underline cursor-pointer"
                          >
                            {prop.target_path}
                          </button>
                        )}{' '}
                        · {prop.created_by} · {prop.provider_metadata.data_flow_disclosure}
                      </div>
                    </div>

                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={busyId === prop.id}
                        onClick={() => resolve(prop.id, 'reject')}
                        aria-label={`${prop.operation === 'create' ? 'Decline' : 'Keep the current page instead of'} the proposal for ${prop.target_path}`}
                        className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-[var(--status-red)] bg-[var(--status-red-bg)] border border-[var(--status-red-border)] rounded-[7px] hover:opacity-90 disabled:opacity-50 cursor-pointer"
                      >
                        <X className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>{prop.operation === 'create' ? 'Decline' : 'Keep current'}</span>
                      </button>
                      <button
                        type="button"
                        disabled={busyId === prop.id}
                        onClick={() => resolve(prop.id, 'approve')}
                        aria-label={`Approve and merge the proposal for ${prop.target_path}`}
                        className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-white bg-[var(--accent)] hover:bg-[var(--accent-hover)] disabled:opacity-50 rounded-[7px] shadow-[var(--shadow-xs)] cursor-pointer"
                      >
                        <Check className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>{busyId === prop.id ? 'Merging…' : 'Approve & merge'}</span>
                      </button>
                    </div>
                  </div>

                  {prop.conflicts.length > 0 && (
                    <div className="p-3.5 rounded-lg bg-[var(--status-amber-bg)] border border-[var(--status-amber-border)] text-xs text-[var(--status-amber)] space-y-1">
                      <div className="font-semibold flex items-center gap-1.5">
                        <AlertTriangle className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>{prop.conflicts.length} Overlapping conflict(s) detected</span>
                      </div>
                      {prop.conflicts.map((c, idx) => (
                        <div key={idx} className="font-mono text-[11px]">
                          • {c.section_heading} ({c.reason})
                        </div>
                      ))}
                    </div>
                  )}

                  {prop.derived_mermaid_diagram && (
                    <div className="rounded-lg border border-[var(--border-subtle)] p-3.5 bg-[var(--bg-subtle)]/50">
                      <div className="text-[11px] font-medium text-[var(--ink-muted)] mb-1">
                        Derived diagram preview
                      </div>
                      <MarkdownRenderer
                        markdown={`\`\`\`mermaid\n${prop.derived_mermaid_diagram}\n\`\`\``}
                        theme={theme}
                      />
                    </div>
                  )}

                  <DiffViewer diff={prop.unified_diff} />
                </article>
              ))}
            </div>
          )}
        </section>
      )}

      {/* Resolved Proposals */}
      {showResolved && resolved.length > 0 && (
        <section className="space-y-3">
          <h2 className="text-xs font-semibold text-[var(--ink-secondary)]">
            Resolved proposals ({resolved.length})
          </h2>
          <div className="divide-y divide-[var(--border-subtle)] border border-[var(--border-subtle)] rounded-xl bg-[var(--bg-card)] overflow-hidden">
            {resolved.slice(0, 10).map((prop) => (
              <div
                key={prop.id}
                className={`px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs ${
                  flashId === prop.id ? 'tactile-merge-flash' : ''
                }`}
              >
                <div className="flex flex-wrap items-center gap-2 min-w-0">
                  {prop.status === 'approved' ? (
                    <span className="inline-flex items-center gap-1 text-[11px] font-medium rounded-full text-[var(--status-green)] bg-[var(--status-green-bg)] px-2 py-0.5 shrink-0">
                      <CheckCircle2 className="w-3 h-3" aria-hidden="true" />
                      Approved
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1 text-[11px] font-medium rounded-full text-[var(--status-red)] bg-[var(--status-red-bg)] px-2 py-0.5 shrink-0">
                      <XCircle className="w-3 h-3" aria-hidden="true" />
                      Rejected
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={() => onOpenPage(prop.target_path)}
                    className="font-mono text-[var(--accent)] hover:underline break-all text-left cursor-pointer"
                  >
                    {prop.target_path}
                  </button>
                  <span className="text-[var(--ink-muted)]">{prop.resolution_note}</span>
                </div>
                {prop.committed_revision && (
                  <span className="font-mono text-[11px] px-2 py-0.5 rounded-md bg-[var(--bg-subtle)] text-[var(--ink-muted)] tabular shrink-0">
                    {prop.committed_revision.slice(0, 7)}
                  </span>
                )}
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Audit Timetable */}
      {showAudit && (
        <section className="space-y-3">
          <h2 className="text-xs font-semibold text-[var(--ink-secondary)]">
            Mutation timetable ({activity.length})
          </h2>

          {activity.length === 0 ? (
            <div className="p-5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 text-xs text-[var(--ink-muted)]">
              No recorded mutations yet.
            </div>
          ) : (
            <div className="overflow-x-auto border border-[var(--border-subtle)] rounded-xl bg-[var(--bg-card)] shadow-[var(--shadow-xs)]">
              <table className="w-full text-left border-collapse text-xs">
                <thead className="bg-[var(--bg-subtle)]">
                  <tr className="border-b border-[var(--border-subtle)] text-[11.5px] font-medium text-[var(--ink-secondary)]">
                    <th className="py-2.5 px-4 font-medium">Time</th>
                    <th className="py-2.5 px-3 font-medium">Status</th>
                    <th className="py-2.5 px-3 font-medium">Event</th>
                    <th className="py-2.5 px-3 font-medium">Actor</th>
                    <th className="py-2.5 px-4 text-right font-medium">Rev</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-subtle)]">
                  {activity.map((entry) => (
                    <tr key={entry.id} className="hover:bg-[var(--bg-hover)] transition-colors">
                      <td className="py-3 px-4 font-mono text-[11.5px] text-[var(--ink-muted)] tabular whitespace-nowrap">
                        {new Date(entry.timestamp).toLocaleTimeString([], {
                          hour: '2-digit',
                          minute: '2-digit',
                        })}
                      </td>
                      <td className="py-3 px-3 whitespace-nowrap">
                        {entry.outcome === 'committed' ? (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-[var(--status-green-bg)] text-[var(--status-green)]">
                            <CheckCircle2 className="w-3 h-3" aria-hidden="true" />
                            Committed
                          </span>
                        ) : entry.outcome === 'conflict' ? (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-[var(--status-amber-bg)] text-[var(--status-amber)]">
                            <AlertTriangle className="w-3 h-3" aria-hidden="true" />
                            Conflict
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-[var(--status-red-bg)] text-[var(--status-red)]">
                            <XCircle className="w-3 h-3" aria-hidden="true" />
                            Rejected
                          </span>
                        )}
                      </td>
                      <td className="py-3 px-3">
                        <div className="font-medium text-[var(--ink-primary)]">{entry.summary}</div>
                        <div className="text-[11.5px] text-[var(--ink-muted)]">
                          {formatSpaceName(entry.workspace)}
                          {entry.pagePaths[0] && (
                            <>
                              {' · '}
                              <button
                                type="button"
                                onClick={() => onOpenPage(entry.pagePaths[0]!)}
                                className="font-mono text-[var(--accent)] hover:underline cursor-pointer"
                              >
                                {entry.pagePaths[0]}
                              </button>
                            </>
                          )}
                        </div>
                      </td>
                      <td className="py-3 px-3 whitespace-nowrap">
                        <span className="inline-flex items-center gap-1.5 text-[var(--ink-secondary)]">
                          <span className="w-4 h-4 rounded-full bg-[var(--bg-subtle)] text-[var(--ink-primary)] text-[10px] font-semibold inline-flex items-center justify-center">
                            {entry.actor.charAt(0).toUpperCase()}
                          </span>
                          <span className="font-mono text-[11.5px]">{entry.actor}</span>
                        </span>
                      </td>
                      <td className="py-3 px-4 text-right whitespace-nowrap">
                        {entry.commitSha ? (
                          <span className="font-mono text-[11px] px-1.5 py-0.5 rounded bg-[var(--bg-subtle)] text-[var(--ink-muted)] tabular">
                            {entry.commitSha.slice(0, 7)}
                          </span>
                        ) : (
                          <span className="text-[var(--ink-faint)]">—</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
