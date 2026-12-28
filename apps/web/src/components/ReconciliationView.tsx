import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  FileText,
  GitBranch,
  History,
  Link2,
  Lock,
  RefreshCw,
  Scale,
  Search,
  ShieldCheck,
  Unlock,
  X,
  XCircle,
} from 'lucide-react';
import {
  api,
  ApiError,
  type ExplainClaimResponse,
  type ReconciliationClaim,
  type ReconciliationClaimState,
  type ReconciliationConflict,
  type ReconciliationEntity,
} from '../api';
import { formatSpaceName, useNativeDialog } from '../ui/platform';
import { describeIntegrity, describePolicy, plainWords } from '../ui/fact-words';
import { useModeCopy } from './DeveloperMode';
import { EmptyStateCard, ErrorRecoveryBanner, ListViewSkeleton } from './UiStates';
import { Status, ViewHeader, ViewTabs, type StatusTone } from './ViewChrome';
import { PersonName } from './PersonName';

const iconButton =
  'p-2 rounded-sm text-[var(--ink-muted)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer';

type Tab = 'conflicts' | 'claims' | 'entities';

const ACTIVE_CONFLICT_STATUSES = new Set(['open', 'under_review', 'reopened']);

const CLAIM_STATE_TONE: Record<ReconciliationClaimState, StatusTone> = {
  verified: 'green',
  proposed: 'accent',
  disputed: 'amber',
  superseded: 'gray',
  obsolete: 'red',
  unknown: 'gray',
};

const CONFLICT_KIND_LABEL: Record<ReconciliationConflict['conflict_kind'], string> = {
  contradiction: 'Two answers on record',
  human_lock_blocked: 'Challenges a locked fact',
  ambiguous_entity: 'Could mean more than one thing',
  temporal_overlap: 'Overlapping dates',
};

function formatClaimValue(value: unknown): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (value === null || value === undefined) return '—';
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function formatDate(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

/** `rate_limit` reads as "rate limit". */
function predicateLabel(predicate: string): string {
  return predicate.replace(/[_-]+/g, ' ');
}

function StatePill({ state }: { state: ReconciliationClaimState }) {
  return <Status tone={CLAIM_STATE_TONE[state]}>{state.charAt(0).toUpperCase() + state.slice(1)}</Status>;
}

function LockBadge({ locked }: { locked: boolean }) {
  if (!locked) return null;
  return (
    <span className="inline-flex items-center gap-1 text-xs text-[var(--ink-secondary)]">
      <Lock className="w-3 h-3" aria-hidden="true" />
      <span>Locked</span>
    </span>
  );
}

function ClaimProvenanceDialog({
  claimRef,
  canWrite,
  onClose,
  onChanged,
  onSelectClaim,
  onNotify,
}: {
  claimRef: { claimId: string; workspace: string } | null;
  canWrite: boolean;
  onClose: () => void;
  onChanged: () => Promise<void> | void;
  onSelectClaim: (claimId: string, workspace: string) => void;
  onNotify?: (msg: string) => void;
}) {
  const developer = useModeCopy().mode === 'developer';
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [data, setData] = useState<ExplainClaimResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [supersedeCompetitors, setSupersedeCompetitors] = useState(true);
  const [rejectOpen, setRejectOpen] = useState(false);
  const [rejectReason, setRejectReason] = useState('');

  useNativeDialog(dialogRef, Boolean(claimRef), onClose);

  const loadExplanation = useCallback(async (claimId: string, workspace: string) => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.explainReconciliationClaim(claimId, workspace);
      setData(res);
    } catch (err) {
      setData(null);
      setError(err instanceof ApiError ? err.message : 'Failed to load claim provenance.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (claimRef) {
      setNote('');
      setRejectOpen(false);
      setRejectReason('');
      void loadExplanation(claimRef.claimId, claimRef.workspace);
    }
  }, [claimRef, loadExplanation]);

  async function runGovernance(action: 'verify' | 'lock' | 'unlock' | 'reject') {
    if (!data) return;
    const { claim } = data;
    setBusy(action);
    setError(null);
    try {
      if (action === 'verify') {
        await api.verifyReconciliationClaim(claim.id, {
          workspace: claim.workspace,
          expected_version: claim.version,
          ...(note.trim() ? { note: note.trim() } : {}),
          supersede_competitors: supersedeCompetitors,
        });
        onNotify?.('Claim verified');
      } else if (action === 'lock') {
        await api.lockReconciliationClaim(claim.id, {
          workspace: claim.workspace,
          expected_version: claim.version,
          ...(note.trim() ? { reason: note.trim() } : {}),
        });
        onNotify?.('Claim locked');
      } else if (action === 'unlock') {
        await api.unlockReconciliationClaim(claim.id, {
          workspace: claim.workspace,
          expected_version: claim.version,
        });
        onNotify?.('Claim unlocked');
      } else if (action === 'reject') {
        const reason = rejectReason.trim() || 'Rejected during reconciliation review.';
        await api.rejectReconciliationClaim(claim.id, {
          workspace: claim.workspace,
          expected_version: claim.version,
          reason,
        });
        setRejectOpen(false);
        setRejectReason('');
        onNotify?.('Claim marked obsolete');
      }
      await loadExplanation(claim.id, claim.workspace);
      await onChanged();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : `Failed to ${action} claim.`);
    } finally {
      setBusy(null);
    }
  }

  return (
    <dialog
      ref={dialogRef}
      {...({ closedby: 'any' } as Record<string, string>)}
      aria-labelledby="provenance-dialog-title"
      className="app-dialog w-[min(46rem,calc(100vw-2rem))] overflow-hidden"
    >
      <div className="dialog-head flex items-start justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2
              id="provenance-dialog-title"
              className="font-semibold text-base text-[var(--ink-primary)] truncate"
            >
              {data ? `${data.entity.canonical_name} ${data.claim.predicate.replaceAll('_', ' ')}` : 'Evidence'}
            </h2>
            {data && <StatePill state={data.claim.state} />}
            {data && <LockBadge locked={data.claim.human_locked} />}
          </div>
          <p className="text-2xs text-[var(--ink-muted)]">
            {data
              ? developer
                ? `${data.claim.workspace}, scope ${data.claim.scope_key}, v${data.claim.version}`
                : `In ${formatSpaceName(data.claim.workspace)}`
              : 'Where this answer came from.'}
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close provenance inspector"
          className="p-1.5 rounded-sm text-[var(--ink-muted)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] cursor-pointer shrink-0"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      <div className="p-5 max-h-[78dvh] overflow-y-auto app-scroll space-y-5 text-xs bg-[var(--bg-card)]">
        {loading && (
          <div className="py-10 text-center text-[var(--ink-muted)]">Loading provenance…</div>
        )}

        {error && (
          <div
            role="alert"
            className="p-3 rounded-lg text-xs text-[var(--status-red)] bg-[var(--status-red-bg)] border border-[var(--status-red-border)] flex items-start gap-2"
          >
            <AlertTriangle className="w-4 h-4 shrink-0 mt-px" aria-hidden="true" />
            <span>{error}</span>
          </div>
        )}

        {!loading && data && (
          <>
            {/* Summary & Echo warnings */}
            <div className="space-y-2.5">
              <p className="text-xl font-semibold tracking-[-0.02em] text-[var(--ink-primary)] break-words">
                {formatClaimValue(data.claim.value)}
              </p>
              {developer && (
                <p className="text-sm text-[var(--ink-secondary)] leading-relaxed">{data.summary}</p>
              )}
              {(data.evidence_profile.has_echo_chamber_warning ||
                data.uncertainties.warnings.length > 0) && (
                <div className="p-3 rounded-lg bg-[var(--status-amber-bg)] text-[var(--status-amber)] space-y-1">
                  <div className="flex items-center gap-1.5 font-semibold text-2xs">
                    <AlertTriangle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                    <span>Before you rely on this</span>
                  </div>
                  <ul className="space-y-0.5 pl-5 list-disc text-2xs">
                    {data.evidence_profile.has_echo_chamber_warning && (
                      <li>
                        Several of these records trace back to the same source, so they don’t confirm each
                        other.
                      </li>
                    )}
                    {data.uncertainties.warnings.map((w) => (
                      <li key={w}>{w}</li>
                    ))}
                  </ul>
                </div>
              )}
            </div>

            {/* Metadata strip */}
            <dl className="flex flex-wrap gap-x-10 gap-y-3 text-sm">
              <div>
                <dt className="text-xs text-[var(--ink-muted)]">Holds</dt>
                <dd className="mt-0.5 text-[var(--ink-primary)]">
                  {data.claim.valid_from && `from ${formatDate(data.claim.valid_from)} `}
                  {data.claim.valid_until ? `until ${formatDate(data.claim.valid_until)}` : 'until replaced'}
                </dd>
              </div>
              <div className="min-w-0">
                <dt className="text-xs text-[var(--ink-muted)]">Verified by</dt>
                <dd className="mt-0.5 text-[var(--ink-primary)] truncate">
                  {data.human_governance.verified_by ? <PersonName id={data.human_governance.verified_by} /> : 'Nobody yet'}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-[var(--ink-muted)]">Records</dt>
                <dd className="mt-0.5 text-[var(--ink-primary)] tabular">
                  {data.evidence_profile.supporting_total} for, {data.evidence_profile.contradicting_total} against
                  {developer && `, from ${data.evidence_profile.supporting_independent_lineages} separate ${data.evidence_profile.supporting_independent_lineages === 1 ? 'source' : 'sources'}`}
                </dd>
              </div>
            </dl>

            {/* Evidence timeline */}
            <section className="space-y-2.5">
              <h3 className="text-xs font-semibold text-[var(--ink-secondary)]">
                Evidence ({data.evidence_profile.items.length})
              </h3>
              {data.evidence_profile.items.length === 0 ? (
                <p className="text-[var(--ink-muted)]">No evidence items attached yet.</p>
              ) : (
                <ol className="divide-y divide-[var(--border-subtle)] border-y border-[var(--border-subtle)]">
                  {data.evidence_profile.items.map((item) => (
                    <li key={`${item.evidence.id}-${item.stance}`} className="py-3 space-y-1.5">
                      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                        <span className="text-sm font-medium text-[var(--ink-primary)]"><PersonName id={item.evidence.actor} /></span>
                        <Status
                          tone={item.stance === 'supports' ? 'green' : item.stance === 'contradicts' ? 'amber' : 'gray'}
                        >
                          <span className="capitalize">{item.stance}</span>
                        </Status>
                        <span className="text-[var(--ink-muted)]">
                          {formatDate(item.evidence.occurred_at ?? item.evidence.recorded_at)}
                        </span>
                      </div>
                      {item.evidence.excerpt && (
                        <p className="text-sm text-[var(--ink-secondary)] leading-relaxed whitespace-pre-wrap">
                          {item.evidence.excerpt}
                        </p>
                      )}
                      {developer && (
                        <p className="text-[var(--ink-muted)]">
                          {plainWords(item.evidence.evidence_kind)} ({plainWords(item.evidence.origin_kind).toLowerCase()}).
                          Authority: {plainWords(item.dimensions.authority).toLowerCase()}. Directness:{' '}
                          {plainWords(item.dimensions.directness).toLowerCase()}. Age:{' '}
                          {plainWords(item.dimensions.recency.bucket).toLowerCase()}. Separate sources:{' '}
                          {item.dimensions.corroboration.independent_lineages}. Text{' '}
                          {describeIntegrity(item.dimensions.integrity.status)}.
                        </p>
                      )}
                    </li>
                  ))}
                </ol>
              )}
            </section>

            {/* Supersession history & applied policies */}
            {(data.supersession_chain.previous_claims.length > 0 ||
              data.supersession_chain.superseded_by) && (
              <section className="space-y-2">
                <h3 className="flex items-center gap-1.5 text-xs font-semibold text-[var(--ink-secondary)]">
                  <History className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Supersession history</span>
                </h3>
                <div className="divide-y divide-[var(--border-subtle)] border border-[var(--border-subtle)] rounded-lg overflow-hidden">
                  {data.supersession_chain.superseded_by && (
                    <button
                      type="button"
                      onClick={() =>
                        onSelectClaim(
                          data.supersession_chain.superseded_by!.claim_id,
                          data.claim.workspace,
                        )
                      }
                      className="w-full px-3 py-2 flex items-center justify-between gap-2 text-left hover:bg-[var(--bg-hover)] cursor-pointer"
                    >
                      <span className="min-w-0 truncate">
                        <span className="text-[var(--ink-muted)] mr-1.5">Replaced by</span>
                        <code className="text-[var(--ink-primary)] font-medium">
                          {formatClaimValue(data.supersession_chain.superseded_by.value)}
                        </code>
                      </span>
                      <StatePill state={data.supersession_chain.superseded_by.state} />
                    </button>
                  )}
                  {data.supersession_chain.previous_claims.map((prev) => (
                    <button
                      key={prev.claim_id}
                      type="button"
                      onClick={() => onSelectClaim(prev.claim_id, data.claim.workspace)}
                      className="w-full px-3 py-2 flex items-center justify-between gap-2 text-left hover:bg-[var(--bg-hover)] cursor-pointer"
                    >
                      <span className="min-w-0 truncate">
                        <span className="text-[var(--ink-muted)] mr-1.5">Previously</span>
                        <code className="text-[var(--ink-secondary)] line-through">
                          {formatClaimValue(prev.value)}
                        </code>
                        {prev.policy_id && (
                          <span className="ml-2 text-2xs text-[var(--ink-muted)]" title={developer ? prev.policy_id : undefined}>
                            {describePolicy(prev.policy_id)}
                          </span>
                        )}
                      </span>
                      <span className="text-2xs font-mono text-[var(--ink-faint)] shrink-0">
                        {formatDate(prev.valid_until ?? prev.superseded_at)}
                      </span>
                    </button>
                  ))}
                </div>
              </section>
            )}

            {data.policies_applied.length > 0 && (
              <section className="space-y-2">
                <h3 className="text-xs font-semibold text-[var(--ink-secondary)]">
                  Why it stands this way
                </h3>
                <ul className="space-y-1.5 text-sm text-[var(--ink-primary)]">
                  {[...new Set(data.policies_applied.map((p) => p.policy_id))].map((pid) => (
                    <li key={pid} className="flex flex-wrap items-baseline gap-x-2">
                      <span>{describePolicy(pid)}.</span>
                      {developer && <code className="font-mono text-2xs text-[var(--ink-muted)]">{pid}</code>}
                    </li>
                  ))}
                </ul>
              </section>
            )}

            {/* Human governance actions */}
            {canWrite &&
              data.claim.state !== 'superseded' &&
              data.claim.state !== 'obsolete' && (
                <section className="pt-4 border-t border-[var(--border-subtle)] space-y-3">
                  <div className="space-y-2">
                    <label
                      htmlFor="gov-note"
                      className="block text-2xs font-medium text-[var(--ink-secondary)]"
                    >
                      Review note (optional)
                    </label>
                    <input
                      id="gov-note"
                      type="text"
                      value={note}
                      onChange={(e) => setNote(e.target.value)}
                      placeholder="Why this fact is confirmed or locked…"
                      className="w-full px-3 py-1.5 bg-[var(--bg-canvas)] border border-[var(--border-default)] rounded-sm focus:border-[var(--accent)] focus:outline-none"
                    />
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label className="flex items-center gap-2 text-2xs text-[var(--ink-secondary)] cursor-pointer">
                      <input
                        type="checkbox"
                        checked={supersedeCompetitors}
                        onChange={(e) => setSupersedeCompetitors(e.target.checked)}
                        className="accent-[var(--accent)]"
                      />
                      <span>Supersede competing claims when verifying</span>
                    </label>
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        disabled={busy !== null}
                        onClick={() => void runGovernance('verify')}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-sm btn-lit font-medium disabled:opacity-50 cursor-pointer"
                      >
                        <ShieldCheck className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>{busy === 'verify' ? 'Verifying…' : 'Verify'}</span>
                      </button>
                      <button
                        type="button"
                        disabled={busy !== null}
                        onClick={() =>
                          void runGovernance(data.claim.human_locked ? 'unlock' : 'lock')
                        }
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-sm bg-[var(--bg-card)] border border-[var(--border-default)] text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-50 cursor-pointer"
                      >
                        {data.claim.human_locked ? (
                          <>
                            <Unlock className="w-3.5 h-3.5" aria-hidden="true" />
                            <span>{busy === 'unlock' ? 'Unlocking…' : 'Unlock'}</span>
                          </>
                        ) : (
                          <>
                            <Lock className="w-3.5 h-3.5" aria-hidden="true" />
                            <span>{busy === 'lock' ? 'Locking…' : 'Lock'}</span>
                          </>
                        )}
                      </button>
                      <button
                        type="button"
                        disabled={busy !== null}
                        onClick={() => setRejectOpen((v) => !v)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-sm border border-[var(--status-red-border)] bg-[var(--status-red-bg)] text-[var(--status-red)] hover:opacity-90 disabled:opacity-50 cursor-pointer"
                      >
                        <XCircle className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>Reject</span>
                      </button>
                    </div>
                  </div>
                  {rejectOpen && (
                    <div className="flex flex-wrap items-center gap-2 p-3 rounded-lg bg-[var(--status-red-bg)] border border-[var(--status-red-border)]">
                      <input
                        type="text"
                        value={rejectReason}
                        onChange={(e) => setRejectReason(e.target.value)}
                        placeholder="Reason for marking this claim obsolete…"
                        className="flex-1 min-w-[200px] px-2.5 py-1.5 bg-[var(--bg-card)] border border-[var(--border-default)] rounded-sm focus:border-[var(--accent)] focus:outline-none"
                      />
                      <button
                        type="button"
                        disabled={busy !== null}
                        onClick={() => void runGovernance('reject')}
                        className="px-3 py-1.5 rounded-sm bg-[var(--status-red)] text-[var(--bg-canvas)] font-medium disabled:opacity-50 cursor-pointer"
                      >
                        {busy === 'reject' ? 'Rejecting…' : 'Confirm reject'}
                      </button>
                    </div>
                  )}
                </section>
              )}
          </>
        )}
      </div>
    </dialog>
  );
}

export function ReconciliationView({
  canWrite = true,
  initialClaimId,
  initialEntityId,
  onOpenPage,
  onConflictsChanged,
  onNotify,
}: {
  canWrite?: boolean;
  initialClaimId?: string;
  initialEntityId?: string;
  onOpenPage: (path: string) => void;
  onConflictsChanged?: (openCount: number) => void;
  onNotify?: (msg: string) => void;
}) {
  const copy = useModeCopy();
  const [tab, setTab] = useState<Tab>(initialEntityId ? 'entities' : 'conflicts');
  const [entities, setEntities] = useState<ReconciliationEntity[]>([]);
  const [aliasesByEntity, setAliasesByEntity] = useState<Record<string, string[]>>({});
  const [claims, setClaims] = useState<ReconciliationClaim[]>([]);
  const [conflicts, setConflicts] = useState<ReconciliationConflict[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showResolvedConflicts, setShowResolvedConflicts] = useState(false);
  const [claimStateFilter, setClaimStateFilter] = useState<'all' | ReconciliationClaimState>('all');
  const [claimQuery, setClaimQuery] = useState('');
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [dismissTargetId, setDismissTargetId] = useState<string | null>(null);
  const [dismissReason, setDismissReason] = useState('');
  const [editingEntityId, setEditingEntityId] = useState<string | null>(null);
  const [wikiLinkDraft, setWikiLinkDraft] = useState('');
  const [inspectedClaim, setInspectedClaim] = useState<{
    claimId: string;
    workspace: string;
  } | null>(null);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [entRes, claimRes, conflictRes] = await Promise.all([
        api.listReconciliationEntities({ limit: 200 }),
        api.listReconciliationClaims({ include_superseded: true, limit: 200 }),
        api.listReconciliationConflicts({ limit: 200 }),
      ]);
      setEntities(entRes.entities);
      setAliasesByEntity(entRes.aliases_by_entity_id);
      setClaims(claimRes.claims);
      setConflicts(conflictRes.conflicts);
      const openCount = conflictRes.conflicts.filter((c) =>
        ACTIVE_CONFLICT_STATUSES.has(c.status),
      ).length;
      onConflictsChanged?.(openCount);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load reconciliation data.');
    } finally {
      setLoading(false);
    }
  }, [onConflictsChanged]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  useEffect(() => {
    if (!initialClaimId || claims.length === 0) return;
    const found = claims.find((c) => c.id === initialClaimId);
    if (found) setInspectedClaim({ claimId: found.id, workspace: found.workspace });
  }, [initialClaimId, claims]);

  const entityById = useMemo(
    () => new Map(entities.map((e) => [e.id, e])),
    [entities],
  );
  const claimById = useMemo(
    () => new Map(claims.map((c) => [c.id, c])),
    [claims],
  );

  const openConflicts = useMemo(
    () => conflicts.filter((c) => ACTIVE_CONFLICT_STATUSES.has(c.status)),
    [conflicts],
  );
  const visibleConflicts = showResolvedConflicts ? conflicts : openConflicts;

  const filteredClaims = useMemo(() => {
    const q = claimQuery.trim().toLowerCase();
    return claims.filter((c) => {
      if (claimStateFilter !== 'all' && c.state !== claimStateFilter) return false;
      if (!q) return true;
      const entName = entityById.get(c.entity_id)?.canonical_name.toLowerCase() ?? '';
      return (
        entName.includes(q) ||
        c.predicate.toLowerCase().includes(q) ||
        formatClaimValue(c.value).toLowerCase().includes(q) ||
        c.scope_key.toLowerCase().includes(q)
      );
    });
  }, [claims, claimStateFilter, claimQuery, entityById]);

  async function acceptWinningClaim(conflict: ReconciliationConflict, winningClaimId: string) {
    setBusyKey(`${conflict.id}:${winningClaimId}`);
    setError(null);
    try {
      await api.resolveReconciliationConflict(conflict.id, {
        workspace: conflict.workspace,
        action: 'resolve',
        winning_claim_id: winningClaimId,
        resolution_summary: 'Accepted winning claim in reconciliation review.',
      });
      onNotify?.('Conflict resolved');
      await loadAll();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to resolve conflict.');
    } finally {
      setBusyKey(null);
    }
  }

  async function dismissConflict(conflict: ReconciliationConflict) {
    setBusyKey(`${conflict.id}:dismiss`);
    setError(null);
    try {
      await api.resolveReconciliationConflict(conflict.id, {
        workspace: conflict.workspace,
        action: 'dismiss',
        resolution_summary: dismissReason.trim() || 'Dismissed during reconciliation review.',
      });
      setDismissTargetId(null);
      setDismissReason('');
      onNotify?.('Conflict dismissed');
      await loadAll();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to dismiss conflict.');
    } finally {
      setBusyKey(null);
    }
  }

  async function saveWikiLink(entity: ReconciliationEntity) {
    setBusyKey(`link:${entity.id}`);
    setError(null);
    try {
      const trimmed = wikiLinkDraft.trim();
      await api.linkReconciliationEntityWiki(entity.id, {
        workspace: entity.workspace,
        expected_version: entity.version,
        wiki_page_path: trimmed ? trimmed : null,
      });
      setEditingEntityId(null);
      setWikiLinkDraft('');
      onNotify?.(trimmed ? `Linked to ${trimmed}` : 'Unlinked wiki page');
      await loadAll();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to update wiki link.');
    } finally {
      setBusyKey(null);
    }
  }

  async function projectEntity(entity: ReconciliationEntity) {
    setBusyKey(`project:${entity.id}`);
    setError(null);
    try {
      const res = await api.projectReconciliationEntity({
        workspace: entity.workspace,
        entity_id: entity.id,
      });
      onNotify?.(
        res.outcome?.action === 'unchanged'
          ? 'Wiki page already up to date'
          : `Projected ${entity.canonical_name} to wiki`,
      );
      await loadAll();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to project entity to wiki.');
    } finally {
      setBusyKey(null);
    }
  }

  return (
    <div className="max-w-[52rem] mx-auto px-6 sm:px-10 pt-10 pb-20 space-y-8">
      <ViewHeader
        id="reconciliation-heading"
        title={copy.factsHeading}
        subtitle={copy.factsSubtitle}
        actions={
          <button type="button" onClick={() => void loadAll()} aria-label="Refresh" title="Refresh" className={iconButton}>
            <RefreshCw className="w-4 h-4" strokeWidth={1.75} aria-hidden="true" />
          </button>
        }
      >
        <ViewTabs
          label="Facts"
          value={tab}
          onChange={setTab}
          tabs={[
            ['conflicts', `${copy.factsTabs.conflicts} (${openConflicts.length})`],
            ['claims', `${copy.factsTabs.claims} (${claims.length})`],
            ['entities', `${copy.factsTabs.entities} (${entities.length})`],
          ]}
        />
      </ViewHeader>

      {error && <ErrorRecoveryBanner message={error} onRetry={() => void loadAll()} />}

      {loading ? (
        <ListViewSkeleton rows={3} label="Loading fact checks…" showChips={false} />
      ) : tab === 'conflicts' ? (
        <section className="space-y-4">
          {conflicts.length > openConflicts.length && (
            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => setShowResolvedConflicts((v) => !v)}
                className="text-xs text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] cursor-pointer"
              >
                {showResolvedConflicts
                  ? 'Show open only'
                  : `Show resolved (${conflicts.length - openConflicts.length})`}
              </button>
            </div>
          )}

          {visibleConflicts.length === 0 ? (
            <EmptyStateCard
              icon={<Scale className="w-5 h-5" aria-hidden="true" />}
              title={
                copy.mode === 'simple'
                  ? 'No contradictions found'
                  : 'No open conflicts.'
              }
              description={
                copy.mode === 'simple'
                  ? 'As you and your AI assistants write notes across spaces, Distral watches for disagreements (like two different launch dates or owners) and flags them here.'
                  : 'When agents disagree or challenge a human-verified fact, the competing claims appear here for review.'
              }
            />
          ) : (
            <div className="space-y-12">
              {visibleConflicts.map((conflict) => {
                const entity = conflict.entity_id ? entityById.get(conflict.entity_id) : undefined;
                const isActive = ACTIVE_CONFLICT_STATUSES.has(conflict.status);
                return (
                  <article key={conflict.id} aria-labelledby={`conflict-${conflict.id}`}>
                    <div className="mb-3 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                      <h2
                        id={`conflict-${conflict.id}`}
                        className="min-w-0 text-lg font-semibold tracking-[-0.02em] text-[var(--ink-primary)]"
                      >
                        {entity?.canonical_name ?? conflict.entity_id ?? 'Entity'}
                        {conflict.predicate && ` ${predicateLabel(conflict.predicate)}`}
                      </h2>
                      <p className="text-xs text-[var(--ink-muted)]">
                        {isActive
                          ? CONFLICT_KIND_LABEL[conflict.conflict_kind]
                          : conflict.status.charAt(0).toUpperCase() + conflict.status.slice(1).replace('_', ' ')}{' '}
                        in {formatSpaceName(conflict.workspace)}
                        {conflict.scope_key && conflict.scope_key !== 'global' && ` (${conflict.scope_key})`}
                      </p>
                    </div>

                    {conflict.conflict_kind === 'ambiguous_entity' ? (
                      <div className="text-sm text-[var(--ink-secondary)] space-y-2">
                        <div>
                          Candidate entities:{' '}
                          {conflict.candidate_entity_ids
                            .map((id) => entityById.get(id)?.canonical_name ?? id)
                            .join(', ')}
                        </div>
                        {canWrite && isActive && (
                          <button
                            type="button"
                            onClick={() => setDismissTargetId(conflict.id)}
                            className="px-2.5 py-1 rounded-sm border border-[var(--border-default)] text-2xs font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] cursor-pointer"
                          >
                            Dismiss
                          </button>
                        )}
                      </div>
                    ) : (
                      <div className="grid sm:grid-cols-2 gap-3">
                        {conflict.claim_ids.map((claimId) => {
                          const claim = claimById.get(claimId);
                          if (!claim) {
                            return (
                              <div key={claimId} className="p-5 rounded-lg border border-[var(--border-subtle)] text-xs text-[var(--ink-muted)] font-mono break-all">
                                {claimId}
                              </div>
                            );
                          }
                          return (
                            <div
                              key={claim.id}
                              className="p-5 rounded-lg border border-[var(--border-default)] flex flex-col gap-5"
                            >
                              <div className="flex-1 min-w-0 space-y-2">
                                <p className="text-lg font-medium tracking-[-0.015em] leading-snug text-[var(--ink-primary)] break-words">
                                  {formatClaimValue(claim.value)}
                                </p>
                                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[var(--ink-muted)]">
                                  <StatePill state={claim.state} />
                                  <LockBadge locked={claim.human_locked} />
                                  <span>
                                    {claim.verified_by
                                      ? <>Checked by <PersonName id={claim.verified_by} /></>
                                      : `Recorded ${formatDate(claim.recorded_at)}`}
                                  </span>
                                </div>
                              </div>

                              <div className="flex flex-wrap items-center gap-1.5">
                                {canWrite &&
                                  isActive &&
                                  claim.state !== 'superseded' &&
                                  claim.state !== 'obsolete' && (
                                    <button
                                      type="button"
                                      disabled={busyKey !== null}
                                      onClick={() => void acceptWinningClaim(conflict, claim.id)}
                                      aria-label={`${copy.factsAccept}: ${formatClaimValue(claim.value)}`}
                                      className="px-3 py-1.5 rounded-sm btn-lit text-xs font-medium disabled:opacity-50 transition-colors cursor-pointer"
                                    >
                                      {busyKey === `${conflict.id}:${claim.id}` ? 'Saving…' : copy.factsAccept}
                                    </button>
                                  )}
                                <button
                                  type="button"
                                  onClick={() =>
                                    setInspectedClaim({
                                      claimId: claim.id,
                                      workspace: claim.workspace,
                                    })
                                  }
                                  aria-label={`${copy.factsEvidence}: ${formatClaimValue(claim.value)}`}
                                  className="px-3 py-1.5 rounded-sm text-xs font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
                                >
                                  {copy.factsEvidence}
                                </button>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}

                    {conflict.resolution_summary && (
                      <div className="mt-3 text-xs text-[var(--ink-muted)]">
                        {conflict.resolution_summary}
                        {conflict.resolved_by ? ` (${conflict.resolved_by})` : ''}
                      </div>
                    )}

                    {canWrite && isActive && conflict.conflict_kind !== 'ambiguous_entity' && (
                      <div className="mt-3 flex flex-wrap items-center gap-2">
                        {dismissTargetId === conflict.id ? (
                          <>
                            <input
                              type="text"
                              value={dismissReason}
                              onChange={(e) => setDismissReason(e.target.value)}
                              placeholder="Reason for dismissing…"
                              className="flex-1 min-w-[180px] px-2.5 py-1 text-xs bg-[var(--bg-card)] border border-[var(--border-default)] rounded-sm focus:border-[var(--accent)] focus:outline-none"
                            />
                            <button
                              type="button"
                              disabled={busyKey !== null}
                              onClick={() => void dismissConflict(conflict)}
                              className="px-2.5 py-1 rounded-sm bg-[var(--ink-primary)] text-[var(--bg-card)] text-2xs font-medium disabled:opacity-50 cursor-pointer"
                            >
                              Confirm dismiss
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setDismissTargetId(null);
                                setDismissReason('');
                              }}
                              className="px-2 py-1 text-2xs text-[var(--ink-muted)] hover:text-[var(--ink-primary)] cursor-pointer"
                            >
                              Cancel
                            </button>
                          </>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setDismissTargetId(conflict.id)}
                            className="text-xs text-[var(--ink-muted)] hover:text-[var(--ink-primary)] cursor-pointer"
                          >
                            Dismiss conflict
                          </button>
                        )}
                      </div>
                    )}
                  </article>
                );
              })}
            </div>
          )}
        </section>
      ) : tab === 'claims' ? (
        <section className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1">
              {(['all', 'disputed', 'proposed', 'verified', 'superseded', 'obsolete'] as const).map(
                (st) => (
                  <button
                    key={st}
                    type="button"
                    aria-pressed={claimStateFilter === st}
                    onClick={() => setClaimStateFilter(st)}
                    className={`px-2.5 py-1 rounded-sm text-xs font-medium capitalize cursor-pointer transition-colors ${
                      claimStateFilter === st
                        ? 'bg-[var(--bg-active)] text-[var(--ink-primary)] shadow-[var(--shadow-xs)]'
                        : 'text-[var(--ink-muted)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-hover)]'
                    }`}
                  >
                    {st}
                  </button>
                ),
              )}
            </div>
            <div className="relative w-full sm:w-64">
              <Search
                className="w-3.5 h-3.5 text-[var(--ink-faint)] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
                aria-hidden="true"
              />
              <input
                type="search"
                value={claimQuery}
                onChange={(e) => setClaimQuery(e.target.value)}
                placeholder={`Filter ${copy.factsTabs.claims.toLowerCase()}…`}
                className="w-full pl-8 pr-2.5 py-1.5 text-xs bg-[var(--bg-card)] border border-[var(--border-subtle)] rounded-sm focus:border-[var(--accent)] focus:outline-none"
              />
            </div>
          </div>

          {filteredClaims.length === 0 ? (
            <EmptyStateCard
              icon={<ShieldCheck className="w-5 h-5" aria-hidden="true" />}
              title={copy.mode === 'simple' ? 'No tracked facts yet' : 'No matching claims.'}
              description={
                copy.mode === 'simple'
                  ? 'Key facts extracted from your pages and connected AI assistants appear here so you can verify them once.'
                  : 'No claims match the current filters.'
              }
            />
          ) : (
            <div className="divide-y divide-[var(--border-subtle)] border-y border-[var(--border-subtle)]">
              {filteredClaims.map((claim) => {
                const entity = entityById.get(claim.entity_id);
                return (
                  <button
                    key={claim.id}
                    type="button"
                    onClick={() =>
                      setInspectedClaim({ claimId: claim.id, workspace: claim.workspace })
                    }
                    className="w-full py-3 text-left flex flex-wrap items-center justify-between gap-x-4 gap-y-1 hover:bg-[var(--bg-hover)] transition cursor-pointer"
                  >
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 text-sm">
                        <span className="text-[var(--ink-muted)]">
                          {entity?.canonical_name ?? claim.entity_id} {predicateLabel(claim.predicate)}
                        </span>
                        <span
                          className={`font-medium ${
                            claim.state === 'superseded'
                              ? 'line-through text-[var(--ink-muted)]'
                              : 'text-[var(--ink-primary)]'
                          }`}
                        >
                          {formatClaimValue(claim.value)}
                        </span>
                      </div>
                      {copy.mode === 'developer' && (
                        <div className="text-2xs font-mono text-[var(--ink-faint)]">
                          {claim.workspace}, {claim.scope_key}, {formatDate(claim.valid_from ?? claim.recorded_at)}
                          {claim.valid_until ? ` to ${formatDate(claim.valid_until)}` : ''}
                        </div>
                      )}
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <LockBadge locked={claim.human_locked} />
                      <StatePill state={claim.state} />
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </section>
      ) : (
        <section className="space-y-4">
          {entities.length === 0 ? (
            <EmptyStateCard
              icon={<GitBranch className="w-5 h-5" aria-hidden="true" />}
              title={copy.mode === 'simple' ? 'No topics tracked yet' : 'No tracked entities yet.'}
              description={
                copy.mode === 'simple'
                  ? 'Projects, services, and decisions mentioned across your docs are grouped here automatically.'
                  : 'Entities appear as agents or humans submit observations via MCP or the API.'
              }
            />
          ) : (
            <div className="divide-y divide-[var(--border-subtle)] border-y border-[var(--border-subtle)]">
              {entities.map((entity) => {
                const aliases = (aliasesByEntity[entity.id] ?? []).filter((a) => a !== entity.canonical_name);
                const isEditing = editingEntityId === entity.id;
                return (
                  <div key={entity.id} className="py-4 space-y-2.5">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-medium text-sm text-[var(--ink-primary)]">
                            {entity.canonical_name}
                          </span>
                          <span className="text-xs text-[var(--ink-muted)]">
                            {formatSpaceName(entity.entity_type)} in {formatSpaceName(entity.workspace)}
                          </span>
                        </div>
                        {aliases.length > 0 && (
                          <div className="text-2xs text-[var(--ink-muted)]">
                            Also called {aliases.join(', ')}
                          </div>
                        )}
                        {entity.wiki_page_path && (
                          <button
                            type="button"
                            onClick={() => onOpenPage(entity.wiki_page_path!)}
                            className="inline-flex items-center gap-1 text-2xs text-[var(--accent)] hover:underline cursor-pointer"
                          >
                            <FileText className="w-3 h-3" aria-hidden="true" />
                            <span>{entity.wiki_page_path}</span>
                          </button>
                        )}
                      </div>

                      {canWrite && (
                        <div className="flex flex-wrap items-center gap-2 shrink-0">
                          <button
                            type="button"
                            onClick={() => {
                              setEditingEntityId(isEditing ? null : entity.id);
                              setWikiLinkDraft(entity.wiki_page_path ?? '');
                            }}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-sm border border-[var(--border-default)] bg-[var(--bg-card)] hover:bg-[var(--bg-hover)] text-2xs font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] cursor-pointer"
                          >
                            <Link2 className="w-3 h-3" aria-hidden="true" />
                            <span>{entity.wiki_page_path ? 'Edit link' : 'Link page'}</span>
                          </button>
                          {entity.wiki_page_path && (
                            <button
                              type="button"
                              disabled={busyKey !== null}
                              onClick={() => void projectEntity(entity)}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-sm btn-lit text-2xs font-medium disabled:opacity-50 cursor-pointer"
                            >
                              <span>
                                {busyKey === `project:${entity.id}`
                                  ? 'Projecting…'
                                  : 'Project to wiki'}
                              </span>
                            </button>
                          )}
                        </div>
                      )}
                    </div>

                    {isEditing && (
                      <div className="flex flex-wrap items-center gap-2 pt-1">
                        <input
                          type="text"
                          value={wikiLinkDraft}
                          onChange={(e) => setWikiLinkDraft(e.target.value)}
                          placeholder={`wiki/${entity.workspace}/service.md (blank to unlink)`}
                          className="flex-1 min-w-[220px] px-2.5 py-1.5 text-xs font-mono bg-[var(--bg-canvas)] border border-[var(--border-default)] rounded-sm focus:border-[var(--accent)] focus:outline-none"
                        />
                        <button
                          type="button"
                          disabled={busyKey !== null}
                          onClick={() => void saveWikiLink(entity)}
                          className="px-3 py-1.5 rounded-sm bg-[var(--ink-primary)] text-[var(--bg-card)] text-2xs font-medium disabled:opacity-50 cursor-pointer"
                        >
                          Save link
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setEditingEntityId(null);
                            setWikiLinkDraft('');
                          }}
                          className="px-2 py-1.5 text-2xs text-[var(--ink-muted)] hover:text-[var(--ink-primary)] cursor-pointer"
                        >
                          Cancel
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}

      <ClaimProvenanceDialog
        claimRef={inspectedClaim}
        canWrite={canWrite}
        onClose={() => setInspectedClaim(null)}
        onChanged={loadAll}
        onSelectClaim={(claimId, workspace) => setInspectedClaim({ claimId, workspace })}
        onNotify={onNotify}
      />
    </div>
  );
}
