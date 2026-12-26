import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Clock,
  Eye,
  GitPullRequestDraft,
  Inbox,
  RefreshCw,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import {
  api,
  ApiError,
  type AuditRecord,
  type ChangeProposal,
  type FreshnessReportResponse,
} from '../api';
import { formatSpaceName, type ThemeMode } from '../ui/platform';
import { describeAuditOutcome, filterActivityEntries } from '../ui/activity-outcome';
import { countChanges, parseUnifiedDiff } from '../ui/diff';
import { DiffViewer } from './DiffViewer';
import { MarkdownRenderer } from './MarkdownRenderer';
import { ProposalReviewPanel } from './ProposalReviewPanel';
import { useModeCopy } from './DeveloperMode';
import { EmptyStateCard, ErrorRecoveryBanner } from './UiStates';

const OPERATION_LABEL: Record<string, string> = {
  create: 'New page',
  update: 'Edit',
  link: 'Link',
  supersede: 'Replace page',
};

const CONFLICT_REASON: Record<string, string> = {
  overlapping_section_edit: 'also edited since this was proposed',
  human_lock_violation: 'locked, so an agent can’t change it',
};

type ActivityFilter = 'all' | 'freshness' | 'pending' | 'resolved' | 'audit' | 'watching';

export function ActivityInbox({
  proposals,
  activity,
  freshness,
  theme = 'light',
  canWrite = true,
  onOpenPage,
  onVerifyPage,
  onRefresh,
}: {
  proposals: ChangeProposal[];
  activity: AuditRecord[];
  freshness?: FreshnessReportResponse | null;
  theme?: ThemeMode;
  /** False on read-only previews and for viewers: hides approve, reject and verify actions. */
  canWrite?: boolean;
  onOpenPage: (path: string) => void;
  onVerifyPage?: (pagePath: string, expectedRevision?: string) => Promise<void>;
  onRefresh: () => void;
}) {
  const copy = useModeCopy();
  const [filter, setFilter] = useState<ActivityFilter>('all');
  // Changes to the pages this person watches, loaded when that filter is chosen.
  const [watched, setWatched] = useState<AuditRecord[] | null>(null);
  const [includeReads, setIncludeReads] = useState(false);
  const [activityWithReads, setActivityWithReads] = useState<AuditRecord[] | null>(null);
  useEffect(() => {
    if (filter !== 'watching') return;
    let cancelled = false;
    api
      .watchedActivity(40)
      .then((res) => {
        if (!cancelled) setWatched(res.entries);
      })
      .catch(() => {
        if (!cancelled) setWatched([]);
      });
    return () => {
      cancelled = true;
    };
  }, [filter, activity]);
  useEffect(() => {
    if (!includeReads) {
      setActivityWithReads(null);
      return;
    }
    let cancelled = false;
    api
      .activity(40, { includeReads: true })
      .then((res) => {
        if (!cancelled) setActivityWithReads(res.entries);
      })
      .catch(() => {
        if (!cancelled) setActivityWithReads(null);
      });
    return () => {
      cancelled = true;
    };
  }, [includeReads, activity]);
  const [busyId, setBusyId] = useState<string | null>(null);
  // Notes for the proposer, by proposal id, sent with approve or keep-current.
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [verifyingPath, setVerifyingPath] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [flashId, setFlashId] = useState<string | null>(null);

  const pending = proposals.filter((p) => p.status === 'pending_review');
  const resolved = proposals.filter((p) => p.status !== 'pending_review');
  const attentionPages = (freshness?.pages ?? []).filter(
    (p) => p.freshness.state === 'stale' || p.freshness.state === 'due_soon',
  );
  const unverifiedActive = (freshness?.pages ?? []).filter(
    (p) => p.freshness.state === 'active',
  );

  async function resolve(id: string, action: 'approve' | 'reject') {
    setError(null);
    setBusyId(id);
    try {
      const note = notes[id]?.trim();
      const updated = await api.resolveProposal(id, { action, ...(note ? { resolution_note: note } : {}) });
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

  const allClear = filter === 'all' && attentionPages.length === 0 && pending.length === 0;
  const showFreshness = (filter === 'all' && !allClear && attentionPages.length > 0) || filter === 'freshness';
  const showPending = (filter === 'all' && !allClear && pending.length > 0) || filter === 'pending';
  const showResolved = filter === 'all' || filter === 'resolved';
  const showAudit = filter === 'all' || filter === 'audit' || filter === 'watching';
  const mainAuditEntries = includeReads
    ? (activityWithReads ?? activity)
    : filterActivityEntries(activity, { includeReads: false });
  const auditEntries = filter === 'watching' ? (watched ?? []) : mainAuditEntries;

  async function verifyNow(pagePath: string, expectedRevision?: string) {
    if (!onVerifyPage) return;
    setError(null);
    setVerifyingPath(pagePath);
    try {
      // Verify the revision shown in the list, so a newer edit isn't stamped sight-unseen.
      await onVerifyPage(pagePath, expectedRevision);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to verify page');
    } finally {
      setVerifyingPath(null);
    }
  }

  return (
    <div className="max-w-4xl mx-auto px-6 sm:px-10 py-9 space-y-8">
      {/* Header */}
      <header className="pb-5 border-b border-[var(--border-subtle)] flex flex-wrap items-end justify-between gap-4">
        <div>
          {copy.mode === 'developer' && (
            <div className="inline-flex items-center gap-2 mb-1.5">
              <span className="space-tag">
                Timetable
              </span>
              <span className="text-xs text-[var(--ink-muted)]">Station Control</span>
            </div>
          )}
          <h1
            id="activity-heading"
            tabIndex={-1}
            className="doc-headline text-xl font-semibold tracking-[-0.02em] text-[var(--ink-primary)] focus:outline-none"
          >
            Review &amp; Activity
          </h1>
          <p className="mt-1 text-sm text-[var(--ink-muted)]">
            {copy.activitySubtitle}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-sm border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-0.5 text-xs">
            {(
              [
                ['all', 'All'],
                ['freshness', copy.filterFreshness(attentionPages.length)],
                ['pending', copy.filterPending(pending.length)],
                ['resolved', copy.filterResolved(resolved.length)],
                ['audit', copy.filterAudit(mainAuditEntries.length)],
                ['watching', 'Watching'],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                aria-pressed={filter === key}
                onClick={() => setFilter(key)}
                className={`px-2.5 py-1 rounded-sm font-medium transition cursor-pointer ${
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
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] bg-[var(--bg-card)] border border-[var(--border-subtle)] hover:border-[var(--border-default)] rounded-sm shadow-[var(--shadow-xs)] transition cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Refresh</span>
          </button>
        </div>
      </header>

      {error && <ErrorRecoveryBanner message={error} onRetry={onRefresh} />}

      {allClear && (
        <div className="px-4 py-3 rounded-lg border border-[var(--status-green-border)] bg-[var(--status-green-bg)]/55 flex flex-wrap items-center justify-between gap-3 text-xs">
          <div className="flex items-center gap-2 text-[var(--ink-primary)] min-w-0">
            <CheckCircle2 className="w-4 h-4 text-[var(--status-green)] shrink-0" aria-hidden="true" />
            <span className="font-medium">All caught up.</span>
            <span className="text-[var(--ink-secondary)]">
              No pages are overdue and nothing waits for review.
            </span>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setFilter('freshness')}
              className="text-[var(--accent)] font-medium hover:underline cursor-pointer"
            >
              {copy.filterFreshness(0)}
            </button>
            <span className="text-[var(--ink-faint)]" aria-hidden="true">·</span>
            <button
              type="button"
              onClick={() => setFilter('pending')}
              className="text-[var(--accent)] font-medium hover:underline cursor-pointer"
            >
              {copy.filterPending(0)}
            </button>
          </div>
        </div>
      )}

      {/* Freshness SLAs */}
      {showFreshness && freshness && (
        <section className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="flex items-center gap-2 text-xs font-semibold text-[var(--ink-secondary)]">
              <ShieldCheck className="w-4 h-4 text-[var(--status-green)]" aria-hidden="true" />
              <span>{copy.freshnessHeading(freshness.default_review_interval_days)}</span>
            </h2>
            <div className="flex flex-wrap items-center gap-1.5 text-2xs tabular">
              {(() => {
                const [verifiedChip, activeChip, attentionChip] = copy.freshnessChips(freshness.summary);
                return (
                  <>
                    <span className="px-2 py-0.5 rounded-full bg-[var(--status-green-bg)] text-[var(--status-green)] border border-[var(--status-green-border)]">
                      {verifiedChip}
                    </span>
                    <span className="px-2 py-0.5 rounded-full bg-[var(--bg-subtle)] text-[var(--ink-secondary)] border border-[var(--border-subtle)]">
                      {activeChip}
                    </span>
                    <span
                      className={`px-2 py-0.5 rounded-full border ${
                        attentionPages.length > 0
                          ? 'bg-[var(--status-amber-bg)] text-[var(--status-amber)] border-[var(--status-amber-border)]'
                          : 'bg-[var(--bg-subtle)] text-[var(--ink-secondary)] border-[var(--border-subtle)]'
                      }`}
                    >
                      {attentionChip}
                    </span>
                  </>
                );
              })()}
            </div>
          </div>

          {attentionPages.length === 0 ? (
            <div className="p-4 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 text-sm flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="font-medium text-[var(--ink-primary)]">
                  No stale or expiring verifications.
                </div>
                <div className="text-xs text-[var(--ink-muted)] mt-0.5">
                  {unverifiedActive.length > 0
                    ? `${unverifiedActive.length} active page${unverifiedActive.length === 1 ? '' : 's'} have no initial verification stamp yet.`
                    : copy.mode === 'simple'
                      ? 'Every active page is up to date.'
                      : 'Every active page is within its Freshness SLA.'}
                </div>
              </div>
              {filter === 'freshness' && unverifiedActive.length > 0 && (
                <span className="text-xs text-[var(--ink-muted)] font-mono">
                  See unverified pages below
                </span>
              )}
            </div>
          ) : (
            <div className="divide-y divide-[var(--border-subtle)] border border-[var(--border-subtle)] rounded-lg bg-[var(--bg-card)] shadow-[var(--shadow-xs)] overflow-hidden">
              {attentionPages.map((item) => {
                const isStale = item.freshness.state === 'stale';
                const rem = item.freshness.days_remaining;
                const badgeText = copy.mode === 'simple'
                  ? 'Needs review'
                  : isStale
                  ? rem !== null && rem < 0
                    ? `Stale · ${Math.abs(rem)}d overdue`
                    : 'Stale'
                  : rem === 0
                    ? 'Due today'
                    : `Due in ${rem}d`;
                return (
                  <div
                    key={item.page_path}
                    className="px-4 py-3 flex flex-wrap items-center justify-between gap-3"
                  >
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="space-tag">
                          {formatSpaceName(item.workspace)}
                        </span>
                        <button
                          type="button"
                          onClick={() => onOpenPage(item.page_path)}
                          className="font-medium text-sm text-[var(--ink-primary)] hover:text-[var(--accent)] truncate cursor-pointer"
                        >
                          {item.title}
                        </button>
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-2xs font-medium bg-[var(--status-amber-bg)] text-[var(--status-amber)] border border-[var(--status-amber-border)]">
                          <Clock className="w-3 h-3" aria-hidden="true" />
                          <span>{badgeText}</span>
                        </span>
                      </div>
                      <div className={`text-2xs text-[var(--ink-muted)] ${copy.mode === 'developer' ? 'font-mono' : ''}`}>
                        {copy.mode === 'developer' && item.page_path}
                        {copy.mode === 'simple'
                          ? item.freshness.verified_by
                            ? `Last checked by ${item.freshness.verified_by}`
                            : `Updated ${item.updated_at.slice(0, 10)}`
                          : item.freshness.verified_by
                          ? ` · last verified by ${item.freshness.verified_by}`
                          : ` · updated ${item.updated_at.slice(0, 10)}`}
                      </div>
                    </div>

                    {canWrite && onVerifyPage && (
                      <button
                        type="button"
                        disabled={verifyingPath === item.page_path}
                        onClick={() => void verifyNow(item.page_path, item.revision)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[var(--accent-ink)] bg-[var(--accent)] hover:bg-[var(--accent-hover)] disabled:opacity-50 rounded-sm shadow-[var(--shadow-xs)] cursor-pointer shrink-0"
                      >
                        <ShieldCheck className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>{verifyingPath === item.page_path ? 'Verifying…' : 'Verify now'}</span>
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {filter === 'freshness' && unverifiedActive.length > 0 && (
            <div className="divide-y divide-[var(--border-subtle)] border border-[var(--border-subtle)] rounded-lg bg-[var(--bg-card)] overflow-hidden">
              <div className="px-4 py-2.5 bg-[var(--bg-subtle)] text-2xs font-medium text-[var(--ink-secondary)]">
                Unverified active pages ({unverifiedActive.length})
              </div>
              {unverifiedActive.map((item) => (
                <div
                  key={item.page_path}
                  className="px-4 py-2.5 flex flex-wrap items-center justify-between gap-3 text-xs"
                >
                  <div className="min-w-0">
                    <button
                      type="button"
                      onClick={() => onOpenPage(item.page_path)}
                      className="font-medium text-[var(--ink-primary)] hover:text-[var(--accent)] cursor-pointer"
                    >
                      {item.title}
                    </button>
                    <div className="text-2xs font-mono text-[var(--ink-muted)]">
                      {item.page_path} · SLA {item.freshness.review_interval_days}d
                    </div>
                  </div>
                  {canWrite && onVerifyPage && (
                    <button
                      type="button"
                      disabled={verifyingPath === item.page_path}
                      onClick={() => void verifyNow(item.page_path, item.revision)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 text-2xs font-medium rounded-sm border border-[var(--border-subtle)] bg-[var(--bg-subtle)] hover:bg-[var(--bg-hover)] text-[var(--ink-primary)] disabled:opacity-50 cursor-pointer"
                    >
                      <ShieldCheck className="w-3 h-3 text-[var(--status-green)]" aria-hidden="true" />
                      <span>{verifyingPath === item.page_path ? 'Verifying…' : 'Verify'}</span>
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {/* Pending Proposals Queue */}
      {showPending && (
        <section className="space-y-4">
          <h2 className="flex items-center gap-2 text-xs font-semibold text-[var(--ink-secondary)]">
            <GitPullRequestDraft className="w-4 h-4 text-[var(--accent)]" aria-hidden="true" />
            <span>{copy.pendingHeading(pending.length)}</span>
          </h2>

          {pending.length === 0 ? (
            <div className="p-5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 text-sm text-[var(--ink-secondary)] space-y-1">
              <div className="font-medium text-[var(--ink-primary)]">Nothing waits for your review.</div>
              <div className="text-xs text-[var(--ink-muted)]">
                When an agent’s edit touches a locked section or clashes with a recent change, it waits here
                until you approve it or keep the current page.
              </div>
            </div>
          ) : (
            <div className="space-y-4">
              {pending.map((prop) => {
                const changes = countChanges(parseUnifiedDiff(prop.unified_diff));
                return (
                  <article
                    key={prop.id}
                    className="bg-[var(--bg-card)] border border-[var(--border-subtle)] rounded-lg shadow-[var(--shadow-sm)] overflow-hidden"
                  >
                    <div className="px-5 py-4 flex items-start justify-between gap-4">
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <h3 className="font-semibold text-base text-[var(--ink-primary)]">
                            {prop.proposed_title}
                          </h3>
                          <span className="px-2 py-0.5 text-2xs font-medium rounded-full bg-[var(--accent-soft)] text-[var(--accent)]">
                            {OPERATION_LABEL[prop.operation] ?? prop.operation}
                          </span>
                        </div>
                        <div className="text-xs text-[var(--ink-muted)]">
                          {copy.mode === 'simple' ? (
                            <>
                              Suggested by <span className="font-medium text-[var(--ink-secondary)]">{prop.created_by}</span>
                              {prop.operation !== 'create' && (
                                <>
                                  {' · '}
                                  <button
                                    type="button"
                                    onClick={() => onOpenPage(prop.target_path)}
                                    className="text-[var(--accent)] hover:underline cursor-pointer"
                                  >
                                    Open current page
                                  </button>
                                </>
                              )}
                            </>
                          ) : (
                            <>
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
                            </>
                          )}
                        </div>
                      </div>
                      <div className="shrink-0 pt-1 flex items-center gap-2 font-mono text-2xs font-medium tabular">
                        {changes.added > 0 && (
                          <span className="text-[var(--status-green)]">
                            +{changes.added}
                            <span className="sr-only"> lines added</span>
                          </span>
                        )}
                        {changes.removed > 0 && (
                          <span className="text-[var(--status-red)]">
                            −{changes.removed}
                            <span className="sr-only"> lines removed</span>
                          </span>
                        )}
                      </div>
                    </div>

                    {prop.conflicts.length > 0 && (
                      <div className="px-5 py-3 flex items-start gap-2.5 bg-[var(--status-amber-bg)] border-t border-[var(--status-amber-border)] text-xs">
                        <AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0 text-[var(--status-amber)]" aria-hidden="true" />
                        <div className="min-w-0 space-y-0.5">
                          <div className="font-medium text-[var(--ink-primary)]">
                            {prop.conflicts.length === 1
                              ? 'One section conflicts with the current page'
                              : `${prop.conflicts.length} sections conflict with the current page`}
                          </div>
                          <ul className="text-[var(--ink-secondary)]">
                            {prop.conflicts.map((c, idx) => (
                              <li key={idx}>
                                {c.section_heading}: {CONFLICT_REASON[c.reason] ?? c.reason}
                              </li>
                            ))}
                          </ul>
                        </div>
                      </div>
                    )}

                    {prop.derived_mermaid_diagram && (
                      <div className="border-t border-[var(--border-subtle)] px-5 py-3.5">
                        <div className="text-2xs font-medium text-[var(--ink-muted)]">
                          Derived diagram preview
                        </div>
                        <MarkdownRenderer
                          markdown={`\`\`\`mermaid\n${prop.derived_mermaid_diagram}\n\`\`\``}
                          theme={theme}
                        />
                      </div>
                    )}

                    <div className="border-t border-[var(--border-subtle)]">
                      <DiffViewer diff={prop.unified_diff} flush />
                    </div>

                    <ProposalReviewPanel
                      proposalId={prop.id}
                      workspace={prop.workspace}
                      canWrite={canWrite}
                      note={notes[prop.id] ?? ''}
                      onNoteChange={(text) => setNotes((prev) => ({ ...prev, [prop.id]: text }))}
                    />

                    {canWrite && (
                      <div className="px-5 py-3 flex flex-wrap items-center justify-end gap-2 border-t border-[var(--border-subtle)] bg-[var(--bg-sidebar)]">
                        <button
                          type="button"
                          disabled={busyId === prop.id}
                          onClick={() => resolve(prop.id, 'reject')}
                          aria-label={`${prop.operation === 'create' ? 'Decline' : 'Keep the current page instead of'} the proposal for ${prop.target_path}`}
                          className="inline-flex items-center px-3 py-1.5 text-xs font-medium text-[var(--ink-primary)] bg-[var(--bg-card)] border border-[var(--border-default)] rounded-sm hover:bg-[var(--bg-subtle)] disabled:opacity-50 transition cursor-pointer"
                        >
                          <span>{prop.operation === 'create' ? 'Decline' : 'Keep current'}</span>
                        </button>
                        <button
                          type="button"
                          disabled={busyId === prop.id}
                          onClick={() => resolve(prop.id, 'approve')}
                          aria-label={`Approve and merge the proposal for ${prop.target_path}`}
                          className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-[var(--accent-ink)] bg-[var(--accent)] hover:bg-[var(--accent-hover)] disabled:opacity-50 rounded-sm shadow-[var(--shadow-xs)] cursor-pointer"
                        >
                          <Check className="w-3.5 h-3.5" aria-hidden="true" />
                          <span>{busyId === prop.id ? 'Merging…' : 'Approve & merge'}</span>
                        </button>
                      </div>
                    )}
                  </article>
                );
              })}
            </div>
          )}
        </section>
      )}

      {/* Resolved Proposals */}
      {showResolved && resolved.length > 0 && (
        <section className="space-y-3">
          <h2 className="text-xs font-semibold text-[var(--ink-secondary)]">
            {copy.resolvedHeading(resolved.length)}
          </h2>
          <div className="divide-y divide-[var(--border-subtle)] border border-[var(--border-subtle)] rounded-lg bg-[var(--bg-card)] overflow-hidden">
            {resolved.slice(0, 10).map((prop) => (
              <div
                key={prop.id}
                className={`px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs ${
                  flashId === prop.id ? 'tactile-merge-flash' : ''
                }`}
              >
                <div className="flex flex-wrap items-center gap-2 min-w-0">
                  {prop.status === 'approved' ? (
                    <span className="inline-flex items-center gap-1 text-2xs font-medium rounded-full text-[var(--status-green)] bg-[var(--status-green-bg)] px-2 py-0.5 shrink-0">
                      <CheckCircle2 className="w-3 h-3" aria-hidden="true" />
                      Approved
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1 text-2xs font-medium rounded-full text-[var(--status-red)] bg-[var(--status-red-bg)] px-2 py-0.5 shrink-0">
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
                  <span className="font-mono text-2xs px-2 py-0.5 rounded-sm bg-[var(--bg-subtle)] text-[var(--ink-muted)] tabular shrink-0">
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
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-xs font-semibold text-[var(--ink-secondary)]">
              {filter === 'watching'
                ? `Changes to pages you watch (${auditEntries.length})`
                : copy.mode === 'simple'
                  ? `Recent activity (${mainAuditEntries.length})`
                  : `Mutation timetable (${mainAuditEntries.length})`}
            </h2>
            {filter !== 'watching' && (
              <button
                type="button"
                role="switch"
                aria-checked={includeReads}
                onClick={() => setIncludeReads((prev) => !prev)}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-2xs font-medium border transition cursor-pointer ${
                  includeReads
                    ? 'bg-[var(--accent-soft)] text-[var(--accent)] border-[var(--accent)]/25'
                    : 'bg-[var(--bg-subtle)] text-[var(--ink-secondary)] border-[var(--border-subtle)] hover:text-[var(--ink-primary)]'
                }`}
              >
                <Eye className="w-3 h-3" aria-hidden="true" />
                <span>{includeReads ? 'Showing AI reads' : 'Show AI reads'}</span>
              </button>
            )}
          </div>

          {auditEntries.length === 0 ? (
            <EmptyStateCard
              compact
              icon={<Inbox className="w-5 h-5" aria-hidden="true" />}
              title={
                filter === 'watching'
                  ? watched === null
                    ? 'Loading watched changes…'
                    : 'No changes to watched pages yet'
                  : 'No activity recorded yet'
              }
              description={
                filter === 'watching'
                  ? watched === null
                    ? 'Fetching recent updates for pages you follow.'
                    : 'Click Watch on any page to follow edits and updates right here.'
                  : 'Page edits, approvals, and AI updates will show up in this feed as your team works.'
              }
            />
          ) : (
            <div className="overflow-x-auto border border-[var(--border-subtle)] rounded-lg bg-[var(--bg-card)] shadow-[var(--shadow-xs)]">
              <table className="w-full text-left border-collapse text-xs">
                <thead className="bg-[var(--bg-subtle)]">
                  <tr className="border-b border-[var(--border-subtle)] text-2xs font-medium text-[var(--ink-secondary)]">
                    <th className="py-2.5 px-4 font-medium">Time</th>
                    <th className="py-2.5 px-3 font-medium">Status</th>
                    <th className="py-2.5 px-3 font-medium">Event</th>
                    <th className="py-2.5 px-3 font-medium">Actor</th>
                    {copy.mode === 'developer' && <th className="py-2.5 px-4 text-right font-medium">Rev</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-subtle)]">
                  {auditEntries.map((entry) => (
                    <tr key={entry.id} className="hover:bg-[var(--bg-hover)] transition-colors">
                      <td className="py-3 px-4 font-mono text-2xs text-[var(--ink-muted)] tabular whitespace-nowrap">
                        {new Date(entry.timestamp).toLocaleTimeString([], {
                          hour: '2-digit',
                          minute: '2-digit',
                        })}
                      </td>
                      <td className="py-3 px-3 whitespace-nowrap">
                        {(() => {
                          const badge = describeAuditOutcome(entry.outcome);
                          const badgeClass =
                            badge.tone === 'green'
                              ? 'bg-[var(--status-green-bg)] text-[var(--status-green)]'
                              : badge.tone === 'amber'
                                ? 'bg-[var(--status-amber-bg)] text-[var(--status-amber)]'
                                : badge.tone === 'red'
                                  ? 'bg-[var(--status-red-bg)] text-[var(--status-red)]'
                                  : badge.icon === 'eye'
                                    ? 'bg-[var(--bg-subtle)] text-[var(--ink-secondary)] border border-[var(--border-subtle)]'
                                    : 'bg-[var(--bg-hover)] text-[var(--ink-muted)]';
                          const Icon =
                            badge.icon === 'check'
                              ? CheckCircle2
                              : badge.icon === 'alert'
                                ? AlertTriangle
                                : badge.icon === 'x'
                                  ? XCircle
                                  : badge.icon === 'eye'
                                    ? Eye
                                    : Clock;
                          return (
                            <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-2xs font-medium ${badgeClass}`}>
                              <Icon className="w-3 h-3" aria-hidden="true" />
                              {badge.label}
                            </span>
                          );
                        })()}
                      </td>
                      <td className="py-3 px-3">
                        <div className="font-medium text-[var(--ink-primary)]">{entry.summary}</div>
                        <div className="text-2xs text-[var(--ink-muted)]">
                          {formatSpaceName(entry.workspace)}
                          {entry.pagePaths[0] && (
                            <>
                              {' · '}
                              <button
                                type="button"
                                onClick={() => onOpenPage(entry.pagePaths[0]!)}
                                className={`text-[var(--accent)] hover:underline cursor-pointer ${
                                  copy.mode === 'developer' ? 'font-mono' : ''
                                }`}
                              >
                                {copy.mode === 'developer'
                                  ? entry.pagePaths[0]
                                  : formatSpaceName(
                                      entry.pagePaths[0].split('/').pop()?.replace(/\.md$/, '') ?? entry.pagePaths[0],
                                    )}
                              </button>
                            </>
                          )}
                        </div>
                      </td>
                      <td className="py-3 px-3 whitespace-nowrap">
                        <span className="inline-flex items-center gap-1.5 text-[var(--ink-secondary)]">
                          <span className="w-4 h-4 rounded-full bg-[var(--bg-subtle)] text-[var(--ink-primary)] text-2xs font-semibold inline-flex items-center justify-center">
                            {(entry.user_name ?? entry.actor).charAt(0).toUpperCase()}
                          </span>
                          <span className="text-xs text-[var(--ink-primary)]">{entry.user_name ?? entry.actor}</span>
                          {entry.user_name && entry.user_name !== entry.actor && entry.actor !== entry.subject && (
                            <span className="font-mono text-2xs text-[var(--ink-muted)]">via {entry.actor}</span>
                          )}
                        </span>
                      </td>
                      {copy.mode === 'developer' && (
                        <td className="py-3 px-4 text-right whitespace-nowrap">
                          {entry.commitSha ? (
                            <span className="font-mono text-2xs px-1.5 py-0.5 rounded-sm bg-[var(--bg-subtle)] text-[var(--ink-muted)] tabular">
                              {entry.commitSha.slice(0, 7)}
                            </span>
                          ) : (
                            <span className="text-[var(--ink-faint)]">—</span>
                          )}
                        </td>
                      )}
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
