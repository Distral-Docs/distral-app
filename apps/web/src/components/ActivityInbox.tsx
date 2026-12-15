import { useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Clock,
  GitPullRequestDraft,
  X,
} from 'lucide-react';
import { api, ApiError, type AuditRecord, type ChangeProposal } from '../api';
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
    <div className="max-w-4xl mx-auto px-6 py-8 space-y-8">
      <div className="border-b border-[#E2E4E9] pb-4 flex items-center justify-between">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-[#141517]">
            Review Queue &amp; Activity Feed
          </h1>
          <p className="text-xs text-[#6B7280] mt-1">
            Inspect proposed agent changes, conflict hunks, derived diagrams, and recent Git commits.
          </p>
        </div>
        <button
          type="button"
          onClick={onRefresh}
          className="px-3 py-1.5 text-xs font-medium bg-[#F4F5F7] border border-[#E2E4E9] rounded hover:bg-[#EAECEF] cursor-pointer"
        >
          Refresh
        </button>
      </div>

      {error && (
        <div className="p-3 text-xs text-[#991B1B] bg-[#FEF2F2] border border-[#FECACA] rounded flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* Pending Proposals */}
      <section className="space-y-4">
        <h2 className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-[#6B7280]">
          <GitPullRequestDraft className="w-4 h-4 text-[#1D4ED8]" />
          Pending Review Proposals ({pending.length})
        </h2>

        {pending.length === 0 ? (
          <div className="p-5 bg-[#F4F5F7] border border-[#E2E4E9] rounded-md text-xs text-[#6B7280]">
            No pending change proposals waiting for review.
          </div>
        ) : (
          <div className="space-y-4">
            {pending.map((prop) => (
              <div
                key={prop.id}
                className="bg-white border border-[#E2E4E9] rounded-lg p-5 space-y-4 shadow-2xs"
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="px-2 py-0.5 text-[10px] font-semibold uppercase rounded bg-[#EFF6FF] text-[#1D4ED8]">
                        {prop.operation}
                      </span>
                      <span className="font-semibold text-sm text-[#141517]">
                        {prop.proposed_title}
                      </span>
                    </div>
                    <div className="text-xs text-[#6B7280] font-mono mt-1">
                      {prop.target_path} · by {prop.created_by} ·{' '}
                      {prop.provider_metadata.data_flow_disclosure}
                    </div>
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={busyId === prop.id}
                      onClick={() => resolve(prop.id, 'reject')}
                      className="flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-[#991B1B] bg-[#FEF2F2] border border-[#FECACA] rounded hover:bg-[#FEE2E2] disabled:opacity-50 cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" /> Reject
                    </button>
                    <button
                      type="button"
                      disabled={busyId === prop.id}
                      onClick={() => resolve(prop.id, 'approve')}
                      className="flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-white bg-[#1D4ED8] hover:bg-[#1E40AF] disabled:opacity-50 rounded cursor-pointer"
                    >
                      <Check className="w-3.5 h-3.5" />
                      {busyId === prop.id ? 'Committing...' : 'Approve & Commit'}
                    </button>
                  </div>
                </div>

                {prop.conflicts.length > 0 && (
                  <div className="p-3 bg-[#FFFBEB] border border-[#FDE68A] rounded text-xs text-[#92400E] space-y-1">
                    <div className="font-semibold flex items-center gap-1.5">
                      <AlertTriangle className="w-3.5 h-3.5" />
                      {prop.conflicts.length} Overlapping Conflict(s) Detected
                    </div>
                    {prop.conflicts.map((c, idx) => (
                      <div key={idx} className="font-mono text-[11px]">
                        • {c.section_heading} ({c.reason})
                      </div>
                    ))}
                  </div>
                )}

                {prop.derived_mermaid_diagram && (
                  <div className="border border-[#E2E4E9] rounded p-3 bg-[#FCFBF9]">
                    <div className="text-[11px] font-semibold uppercase tracking-wider text-[#6B7280] mb-1">
                      Optional Derived Diagram (Reviewable)
                    </div>
                    <MarkdownRenderer
                      markdown={`\`\`\`mermaid\n${prop.derived_mermaid_diagram}\n\`\`\``}
                    />
                  </div>
                )}

                <DiffViewer diff={prop.unified_diff} />
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Recently Resolved Proposals */}
      {resolved.length > 0 && (
        <section className="space-y-3">
          <h2 className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-[#6B7280]">
            <CheckCircle2 className="w-4 h-4 text-[#059669]" />
            Resolved Proposals ({resolved.length})
          </h2>
          <div className="divide-y divide-[#E2E4E9] border border-[#E2E4E9] rounded-md bg-white">
            {resolved.slice(0, 10).map((prop) => (
              <div
                key={prop.id}
                className={`px-4 py-3 flex items-center justify-between gap-3 text-xs ${
                  flashId === prop.id ? 'tactile-merge-flash' : ''
                }`}
              >
                <div className="min-w-0">
                  <span
                    className={`inline-block px-1.5 py-0.5 rounded text-[10px] font-semibold uppercase mr-2 ${
                      prop.status === 'approved'
                        ? 'bg-[#ECFDF5] text-[#065F46]'
                        : 'bg-[#FEF2F2] text-[#991B1B]'
                    }`}
                  >
                    {prop.status}
                  </span>
                  <button
                    type="button"
                    onClick={() => onOpenPage(prop.target_path)}
                    className="font-mono text-[#1D4ED8] hover:underline cursor-pointer"
                  >
                    {prop.target_path}
                  </button>
                  <span className="text-[#6B7280] ml-2">{prop.resolution_note}</span>
                </div>
                {prop.committed_revision && (
                  <span className="font-mono text-[11px] text-[#6B7280] shrink-0">
                    {prop.committed_revision.slice(0, 7)}
                  </span>
                )}
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Audit Activity Feed */}
      <section className="space-y-3">
        <h2 className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-[#6B7280]">
          <Clock className="w-4 h-4" />
          Audit &amp; Mutation Activity ({activity.length})
        </h2>
        <div className="divide-y divide-[#E2E4E9] border border-[#E2E4E9] rounded-md bg-white">
          {activity.length === 0 ? (
            <div className="px-4 py-5 text-xs text-[#6B7280]">No recorded mutations yet.</div>
          ) : (
            activity.map((entry) => (
              <div key={entry.id} className="px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="space-y-0.5 min-w-0">
                  <div className="flex items-center gap-2">
                    <span
                      className={`px-1.5 py-0.5 text-[10px] font-semibold uppercase rounded ${
                        entry.outcome === 'committed'
                          ? 'bg-[#ECFDF5] text-[#065F46]'
                          : entry.outcome === 'conflict'
                            ? 'bg-[#FEF3C7] text-[#92400E]'
                            : 'bg-[#FEF2F2] text-[#991B1B]'
                      }`}
                    >
                      {entry.outcome}
                    </span>
                    <span className="font-medium text-[#141517]">{entry.summary}</span>
                  </div>
                  <div className="text-[11px] text-[#6B7280]">
                    {entry.actor} ({entry.client}) · ws:{entry.workspace}
                    {entry.pagePaths[0] && (
                      <>
                        {' · '}
                        <button
                          type="button"
                          onClick={() => onOpenPage(entry.pagePaths[0]!)}
                          className="font-mono text-[#1D4ED8] hover:underline cursor-pointer"
                        >
                          {entry.pagePaths[0]}
                        </button>
                      </>
                    )}
                  </div>
                </div>
                <div className="text-[11px] font-mono text-[#6B7280] shrink-0">
                  {entry.commitSha ? `${entry.commitSha.slice(0, 7)} · ` : ''}
                  {new Date(entry.timestamp).toLocaleString()}
                </div>
              </div>
            ))
          )}
        </div>
      </section>
    </div>
  );
}
