import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Eye,
  Inbox,
  RefreshCw,
} from 'lucide-react';
import {
  api,
  ApiError,
  type AuditRecord,
  type ChangeProposal,
  type FreshnessReportResponse,
} from '../api';
import { formatSpaceName, type ThemeMode } from '../ui/platform';
import { describeAuditOutcome, describeModelUse, filterActivityEntries, plainSummary, writtenBy } from '../ui/activity-outcome';
import { countChanges, parseUnifiedDiff } from '../ui/diff';
import { clashReport, withoutMarkers, type ClashReport } from '../ui/clash';
import { ClashChooser } from './ClashChooser';
import { DiffViewer } from './DiffViewer';
import { MarkdownRenderer } from './MarkdownRenderer';
import { PersonName } from './PersonName';
import { ProposalReviewPanel } from './ProposalReviewPanel';
import { ProposedFields } from './ProposedFields';
import { useModeCopy } from './DeveloperMode';
import { EmptyStateCard, ErrorRecoveryBanner } from './UiStates';
import { Status, ViewHeader, ViewTabs } from './ViewChrome';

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

/** "09:41" for today, "Dec 26, 09:41" for anything older. */
function formatWhen(iso: string): string {
  const d = new Date(iso);
  const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  if (d.toDateString() === new Date().toDateString()) return time;
  return `${d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}, ${time}`;
}

function AuditOutcome({ outcome }: { outcome: AuditRecord['outcome'] }) {
  const { label, tone } = describeAuditOutcome(outcome, useModeCopy().mode === 'simple');
  return <Status tone={tone === 'green' || tone === 'amber' || tone === 'red' ? tone : 'gray'}>{label}</Status>;
}

const PAGE_SIZE = 40;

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
  // Entries older than the first page, for the list on screen. `more` is unknown until one is asked for.
  const [older, setOlder] = useState<{ entries: AuditRecord[]; more: boolean } | null>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const watching = filter === 'watching';
  useEffect(() => setOlder(null), [watching, includeReads, activity]);
  useEffect(() => {
    if (filter !== 'watching') return;
    let cancelled = false;
    api
      .watchedActivity(PAGE_SIZE)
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
      .activity(PAGE_SIZE, { includeReads: true })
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
  // Suggestions whose approval found text that changed since, with the choices still to make.
  const [clashes, setClashes] = useState<Record<string, ClashReport>>({});
  const [flashId, setFlashId] = useState<string | null>(null);

  const pending = proposals.filter((p) => p.status === 'pending_review');
  const resolved = proposals.filter((p) => p.status !== 'pending_review');
  const attentionPages = (freshness?.pages ?? []).filter(
    (p) => p.freshness.state === 'stale' || p.freshness.state === 'due_soon',
  );
  const unverifiedActive = (freshness?.pages ?? []).filter(
    (p) => p.freshness.state === 'active',
  );

  function setClash(id: string, report: ClashReport | null) {
    setClashes(({ [id]: _old, ...rest }) => (report ? { ...rest, [id]: report } : rest));
  }

  async function resolve(id: string, action: 'approve' | 'reject', clashTexts?: string[]) {
    setError(null);
    setBusyId(id);
    try {
      const note = notes[id]?.trim();
      const updated = await api.resolveProposal(id, {
        action,
        ...(note ? { resolution_note: note } : {}),
        ...(clashTexts ? { clash_texts: clashTexts, clash_revision: clashes[id]?.revision } : {}),
      });
      setClash(id, null);
      if (action === 'approve') {
        setFlashId(updated.id);
        setTimeout(() => setFlashId(null), 1300);
      }
      onRefresh();
    } catch (err) {
      const report = clashReport(err);
      if (report) setClash(id, report);
      else setError(err instanceof ApiError ? err.message : 'Failed to resolve proposal');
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
  const newest = watching ? (watched ?? []) : mainAuditEntries;
  const seen = new Set(newest.map((e) => e.id));
  // Something new since the first page loaded pushes entries along, so the next page can repeat some.
  const auditEntries = [...newest, ...(older?.entries ?? []).filter((e) => !seen.has(e.id))];
  const hasOlder = older ? older.more : newest.length >= PAGE_SIZE;
  const countLabel = (n: number, more: boolean) => (more ? `${n}+` : n);

  async function loadOlder() {
    setLoadingOlder(true);
    setError(null);
    try {
      const offset = newest.length + (older?.entries.length ?? 0);
      const res = watching
        ? await api.watchedActivity(PAGE_SIZE, offset)
        : await api.activity(PAGE_SIZE, { includeReads, offset });
      setOlder((prev) => ({ entries: [...(prev?.entries ?? []), ...res.entries], more: res.has_more ?? false }));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Couldn’t load older activity');
    } finally {
      setLoadingOlder(false);
    }
  }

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
    <div className="max-w-[52rem] mx-auto px-6 sm:px-10 pt-10 pb-20 space-y-10">
      <ViewHeader
        id="activity-heading"
        title="Review &amp; Activity"
        subtitle={copy.activitySubtitle}
        actions={
          <button type="button" onClick={onRefresh} aria-label="Refresh" title="Refresh" className="p-2 rounded-sm text-[var(--ink-muted)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer">
            <RefreshCw className="w-4 h-4" strokeWidth={1.75} aria-hidden="true" />
          </button>
        }
      >
        <ViewTabs
          label="Show"
          value={filter}
          onChange={setFilter}
          tabs={[
            ['all', 'All'],
            ['pending', copy.filterPending(pending.length)],
            ['freshness', copy.filterFreshness(attentionPages.length)],
            ['resolved', copy.filterResolved(resolved.length)],
            ['audit', copy.filterAudit(
              watching
                ? countLabel(mainAuditEntries.length, mainAuditEntries.length >= PAGE_SIZE)
                : countLabel(auditEntries.length, hasOlder),
            )],
            ['watching', 'Watching'],
          ]}
        />
      </ViewHeader>

      {error && <ErrorRecoveryBanner message={error} onRetry={onRefresh} />}

      {allClear && (
        <p className="text-sm text-[var(--ink-secondary)]">
          <span className="font-medium text-[var(--ink-primary)]">All caught up.</span> No pages are overdue and
          nothing waits for review.
        </p>
      )}

      {/* Freshness SLAs */}
      {showFreshness && freshness && (
        <section className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-base font-semibold tracking-[-0.01em] text-[var(--ink-primary)]">
              {copy.freshnessHeading(freshness.default_review_interval_days)}
            </h2>
            <p className="text-xs text-[var(--ink-muted)] tabular">{copy.freshnessChips(freshness.summary).join(', ')}</p>
          </div>

          {attentionPages.length === 0 ? (
            <div className="text-sm flex flex-wrap items-center justify-between gap-3">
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
                <span className="text-xs text-[var(--ink-muted)]">
                  See unverified pages below
                </span>
              )}
            </div>
          ) : (
            <div className="divide-y divide-[var(--border-subtle)] border-y border-[var(--border-subtle)]">
              {attentionPages.map((item) => {
                const isStale = item.freshness.state === 'stale';
                const rem = item.freshness.days_remaining;
                const badgeText = copy.mode === 'simple'
                  ? 'Needs review'
                  : isStale
                  ? rem !== null && rem < 0
                    ? `Stale, ${Math.abs(rem)}d overdue`
                    : 'Stale'
                  : rem === 0
                    ? 'Due today'
                    : `Due in ${rem}d`;
                return (
                  <div
                    key={item.page_path}
                    className="py-3 flex flex-wrap items-center justify-between gap-3"
                  >
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => onOpenPage(item.page_path)}
                          className="font-medium text-sm text-[var(--ink-primary)] hover:text-[var(--accent)] truncate cursor-pointer"
                        >
                          {item.title}
                        </button>
                        <Status tone="amber">{badgeText}</Status>
                      </div>
                      <div className={`text-2xs text-[var(--ink-muted)] ${copy.mode === 'developer' ? 'font-mono' : ''}`}>
                        {copy.mode === 'developer' ? item.page_path : `${formatSpaceName(item.workspace)}. `}
                        {copy.mode === 'simple'
                          ? item.freshness.verified_by
                            ? <>Last checked by <PersonName id={item.freshness.verified_by} /></>
                            : `Updated ${item.updated_at.slice(0, 10)}`
                          : item.freshness.verified_by
                          ? <>, last verified by <PersonName id={item.freshness.verified_by} /></>
                          : `, updated ${item.updated_at.slice(0, 10)}`}
                      </div>
                    </div>

                    {canWrite && onVerifyPage && (
                      <button
                        type="button"
                        disabled={verifyingPath === item.page_path}
                        onClick={() => void verifyNow(item.page_path, item.revision)}
                        className="px-3 py-1.5 text-xs font-medium text-[var(--ink-primary)] border border-[var(--border-default)] hover:bg-[var(--bg-hover)] disabled:opacity-50 rounded-sm transition-colors cursor-pointer shrink-0"
                      >
                        <span>{verifyingPath === item.page_path ? 'Verifying…' : 'Verify now'}</span>
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {filter === 'freshness' && unverifiedActive.length > 0 && (
            <div className="divide-y divide-[var(--border-subtle)] border-y border-[var(--border-subtle)]">
              <div className="py-2.5 text-xs text-[var(--ink-muted)]">
                Unverified active pages ({unverifiedActive.length})
              </div>
              {unverifiedActive.map((item) => (
                <div
                  key={item.page_path}
                  className="py-2.5 flex flex-wrap items-center justify-between gap-3 text-sm"
                >
                  <div className="min-w-0">
                    <button
                      type="button"
                      onClick={() => onOpenPage(item.page_path)}
                      className="font-medium text-[var(--ink-primary)] hover:text-[var(--accent)] cursor-pointer"
                    >
                      {item.title}
                    </button>
                    <div className="text-2xs text-[var(--ink-muted)]">
                      {copy.mode === 'developer' ? (
                        <>
                          <span className="font-mono">{item.page_path}</span>, SLA {item.freshness.review_interval_days}d
                        </>
                      ) : (
                        formatSpaceName(item.workspace)
                      )}
                    </div>
                  </div>
                  {canWrite && onVerifyPage && (
                    <button
                      type="button"
                      disabled={verifyingPath === item.page_path}
                      onClick={() => void verifyNow(item.page_path, item.revision)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded-sm border border-[var(--border-default)] hover:bg-[var(--bg-hover)] text-[var(--ink-primary)] disabled:opacity-50 cursor-pointer"
                    >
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
          <h2 className="text-base font-semibold tracking-[-0.01em] text-[var(--ink-primary)]">{copy.pendingHeading(pending.length)}</h2>

          {pending.length === 0 ? (
            <div className="text-sm text-[var(--ink-secondary)] space-y-1">
              <div className="font-medium text-[var(--ink-primary)]">Nothing waits for your review.</div>
              <div className="text-xs text-[var(--ink-muted)]">
                When an agent’s edit touches a locked section or clashes with a recent change, it waits here
                until you approve it or keep the current page.
              </div>
            </div>
          ) : (
            <div className="space-y-4">
              {pending.map((prop) => {
                const diff = prop.conflicts.length > 0 ? withoutMarkers(prop.unified_diff) : prop.unified_diff;
                const changes = countChanges(parseUnifiedDiff(diff));
                const clash = clashes[prop.id];
                return (
                  <article
                    key={prop.id}
                    className="border border-[var(--border-default)] rounded-lg"
                  >
                    <div className="px-5 py-4 flex items-start justify-between gap-4">
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <h3 className="font-semibold text-base text-[var(--ink-primary)]">
                            {prop.proposed_title}
                          </h3>
                          <Status tone="accent">{OPERATION_LABEL[prop.operation] ?? prop.operation}</Status>
                        </div>
                        <div className="text-xs text-[var(--ink-muted)]">
                          {copy.mode === 'simple' ? (
                            <>
                              Suggested by <PersonName id={prop.created_by} className="font-medium text-[var(--ink-secondary)]" />
                              {writtenBy(prop.provider_metadata) && `, written by ${writtenBy(prop.provider_metadata)}`}
                              {prop.operation !== 'create' && (
                                <>
                                  {'. '}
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
                                  className="font-mono text-left text-[var(--accent)] hover:underline cursor-pointer"
                                >
                                  {prop.target_path}
                                </button>
                              )}{' '}
                              by <PersonName id={prop.created_by} />.{' '}
                              <span title={prop.provider_metadata.data_flow_disclosure}>{describeModelUse(prop.provider_metadata)}</span>
                            </>
                          )}
                        </div>
                      </div>
                      <div className="shrink-0 pt-1 flex items-center gap-2 text-xs font-medium tabular">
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
                      <div className="px-5 py-3 flex items-start gap-2.5 bg-[var(--status-amber-bg)] text-xs">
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

                    {clash ? (
                      <ClashChooser
                        key={clash.revision}
                        report={clash}
                        busy={busyId === prop.id}
                        onCancel={() => setClash(prop.id, null)}
                        onSave={(texts) => void resolve(prop.id, 'approve', texts)}
                      />
                    ) : (
                      <div className="border-t border-[var(--border-subtle)]">
                        <DiffViewer diff={diff} flush />
                      </div>
                    )}

                    <ProposedFields payload={prop.payload} />

                    <ProposalReviewPanel
                      proposalId={prop.id}
                      workspace={prop.workspace}
                      canWrite={canWrite}
                      note={notes[prop.id] ?? ''}
                      onNoteChange={(text) => setNotes((prev) => ({ ...prev, [prop.id]: text }))}
                    />

                    {canWrite && !clash && (
                      <div className="px-5 pb-5 flex flex-wrap items-center justify-end gap-2">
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
                          aria-label={`${copy.mode === 'simple' ? 'Approve' : 'Approve and merge'} the proposal for ${prop.target_path}`}
                          className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium btn-lit disabled:opacity-50 rounded-sm cursor-pointer"
                        >
                          <span>{busyId === prop.id ? copy.approving : copy.approve}</span>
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
          <h2 className="text-base font-semibold tracking-[-0.01em] text-[var(--ink-primary)]">
            {copy.resolvedHeading(resolved.length)}
          </h2>
          <div className="divide-y divide-[var(--border-subtle)] border-y border-[var(--border-subtle)]">
            {resolved.slice(0, 10).map((prop) => (
              <div
                key={prop.id}
                className={`py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs ${
                  flashId === prop.id ? 'bg-[var(--status-green-bg)]' : ''
                }`}
              >
                <div className="flex flex-wrap items-center gap-2 min-w-0">
                  {prop.status === 'approved' ? (
                    <Status tone="green">Approved</Status>
                  ) : (
                    <Status tone="red">Rejected</Status>
                  )}
                  <button
                    type="button"
                    onClick={() => onOpenPage(prop.target_path)}
                    className={`text-[var(--ink-primary)] hover:text-[var(--accent)] break-words text-left cursor-pointer ${
                      copy.mode === 'developer' ? 'font-mono break-all' : 'text-sm font-medium'
                    }`}
                  >
                    {copy.mode === 'developer' ? prop.target_path : prop.proposed_title}
                  </button>
                  <span className="text-[var(--ink-muted)]">{copy.defaultDecision(prop.resolution_note ?? '')}</span>
                </div>
                {copy.mode === 'developer' && prop.committed_revision && (
                  <span className="font-mono text-2xs text-[var(--ink-muted)] tabular shrink-0">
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
            <h2 className="text-base font-semibold tracking-[-0.01em] text-[var(--ink-primary)]">
              {watching
                ? `Changes to pages you watch (${countLabel(auditEntries.length, hasOlder)})`
                : copy.auditHeading(countLabel(auditEntries.length, hasOlder))}
            </h2>
            {filter !== 'watching' && (
              <button
                type="button"
                role="switch"
                aria-checked={includeReads}
                onClick={() => setIncludeReads((prev) => !prev)}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-sm text-xs font-medium transition-colors cursor-pointer ${
                  includeReads
                    ? 'bg-[var(--bg-active)] text-[var(--ink-primary)]'
                    : 'text-[var(--ink-muted)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-hover)]'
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
            <div className="overflow-x-auto border-b border-[var(--border-subtle)]">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-[var(--border-default)] text-xs text-[var(--ink-muted)]">
                    <th className="py-2 pr-4 font-medium">When</th>
                                        <th className="py-2 pr-4 font-medium">What happened</th>
                    <th className="py-2 pr-4 font-medium">Who</th>
                    <th className="py-2 pr-4 font-medium">Result</th>
                    {copy.mode === 'developer' && <th className="py-2 text-right font-medium">Rev</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-subtle)]">
                  {auditEntries.map((entry) => (
                    <tr key={entry.id}>
                      <td className="py-3 pr-4 align-top text-[var(--ink-muted)] tabular whitespace-nowrap">
                        {formatWhen(entry.timestamp)}
                      </td>
                      <td className="py-3 pr-4 align-top">
                        <div className="text-sm text-[var(--ink-primary)]">
                          {copy.mode === 'simple' ? plainSummary(entry.summary) : entry.summary}
                        </div>
                        <div className="mt-0.5 text-[var(--ink-muted)]">
                          {formatSpaceName(entry.workspace)}
                          {entry.pagePaths[0] && (
                            <>
                              {', '}
                              <button
                                type="button"
                                onClick={() => onOpenPage(entry.pagePaths[0]!)}
                                className={`text-left hover:text-[var(--ink-primary)] hover:underline cursor-pointer ${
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
                      <td className="py-3 pr-4 align-top whitespace-nowrap text-[var(--ink-primary)]">
                        {entry.user_name ?? entry.actor}
                        {entry.user_name && entry.user_name !== entry.actor && entry.actor !== entry.subject && (
                          <span className="block text-[var(--ink-muted)]">with <PersonName id={entry.actor} /></span>
                        )}
                      </td>
                      <td className="py-3 pr-4 align-top whitespace-nowrap">
                        <AuditOutcome outcome={entry.outcome} />
                      </td>
                      {copy.mode === 'developer' && (
                        <td className="py-3 align-top text-right whitespace-nowrap">
                          {entry.commitSha ? (
                            <span className="font-mono text-2xs text-[var(--ink-muted)] tabular">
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
          {hasOlder && auditEntries.length > 0 && (
            <button
              type="button"
              disabled={loadingOlder}
              onClick={() => void loadOlder()}
              className="inline-flex items-center px-3 py-1.5 text-xs font-medium text-[var(--ink-primary)] bg-[var(--bg-card)] border border-[var(--border-default)] rounded-sm hover:bg-[var(--bg-subtle)] disabled:opacity-50 transition cursor-pointer"
            >
              {loadingOlder ? 'Loading…' : 'Show older'}
            </button>
          )}
        </section>
      )}
    </div>
  );
}
