import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { Bot, CornerDownRight, MessageSquare, UserPlus, X } from 'lucide-react';
import { api, ApiError, type MentionTarget, type ProposalReview } from '../api';
import { commentAuthorLabel, formatCommentTime, initials } from '../ui/comment-logic';
import { filterMentionTargets, splitMentions } from '../ui/mentions';
import { MentionTextarea } from './MentionTextarea';

const smallButton =
  'inline-flex items-center gap-1 whitespace-nowrap px-2 py-1 rounded-sm text-2xs font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-50 transition cursor-pointer';
const inputClass =
  'w-full p-2 text-xs rounded-sm bg-[var(--bg-card)] border border-[var(--border-subtle)] text-[var(--ink-primary)] placeholder:text-[var(--ink-faint)] focus:border-[var(--accent)] focus:outline-none resize-none';

function Chip({ name, kind }: { name: string; kind: 'person' | 'agent' }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      {kind === 'agent' ? (
        <span aria-hidden="true" className="w-4 h-4 rounded-full bg-[var(--bg-active)] text-[var(--ink-secondary)] inline-flex items-center justify-center">
          <Bot className="w-2.5 h-2.5" />
        </span>
      ) : (
        <span aria-hidden="true" className="w-4 h-4 rounded-full bg-[var(--bg-active)] text-[var(--ink-primary)] text-[9px] font-semibold inline-flex items-center justify-center">
          {initials(name)}
        </span>
      )}
      <span className="text-[var(--ink-primary)]">{name}</span>
    </span>
  );
}

/**
 * Review details on a proposed change in Review & Activity: who proposed it (and for whom, when
 * an agent did), who is asked to review, a discussion with the proposer, and a note that goes
 * back to the proposer with the decision.
 */
export function ProposalReviewPanel({
  proposalId,
  workspace,
  canWrite,
  note,
  onNoteChange,
}: {
  proposalId: string;
  workspace: string;
  canWrite: boolean;
  note: string;
  onNoteChange: (note: string) => void;
}) {
  const [review, setReview] = useState<ProposalReview | null>(null);
  const [people, setPeople] = useState<MentionTarget[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState('');
  const [replyTo, setReplyTo] = useState<string | null>(null);
  const [reply, setReply] = useState('');
  const handles = useMemo(() => new Set(people.map((p) => p.handle.toLowerCase())), [people]);

  useEffect(() => {
    let cancelled = false;
    api
      .proposalReview(proposalId)
      .then((r) => !cancelled && setReview(r))
      .catch(() => !cancelled && setReview(null));
    api
      .listPeople(workspace)
      .then((r) => !cancelled && setPeople(r.people))
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [proposalId, workspace]);

  async function run(fn: () => Promise<void>, fallback: string) {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : fallback);
    } finally {
      setBusy(false);
    }
  }

  const askable = filterMentionTargets(
    people.filter((p) => !review?.reviewers.some((r) => r.handle === p.handle) && review?.author?.handle !== p.handle),
    query,
    5,
  );

  const ask = (handle: string) =>
    run(async () => {
      const res = await api.requestReviewers(proposalId, [handle]);
      setReview(res);
      setAsking(false);
      setQuery('');
      if (res.cannot_read.length > 0) setError(`${res.cannot_read.join(', ')} can't read this page, so they weren't asked.`);
    }, 'Couldn’t ask for a review');

  const startThread = (e: FormEvent) => {
    e.preventDefault();
    if (!draft.trim()) return;
    void run(async () => {
      await api.createComment({ proposal_id: proposalId, body: draft.trim() });
      setDraft('');
      setReview(await api.proposalReview(proposalId));
    }, 'Couldn’t post the comment');
  };

  const sendReply = (e: FormEvent, threadId: string) => {
    e.preventDefault();
    if (!reply.trim()) return;
    void run(async () => {
      await api.createComment({ parent_id: threadId, body: reply.trim() });
      setReply('');
      setReplyTo(null);
      setReview(await api.proposalReview(proposalId));
    }, 'Couldn’t send the reply');
  };

  const body = (text: string) =>
    splitMentions(text, handles).map((part, i) =>
      part.mention ? (
        <span key={i} className="font-medium text-[var(--accent)]">
          {part.text}
        </span>
      ) : (
        <span key={i}>{part.text}</span>
      ),
    );

  return (
    <div className="px-5 py-3.5 border-t border-[var(--border-subtle)] space-y-3 text-xs">
      {error && (
        <div role="alert" className="text-2xs text-[var(--status-red)]">
          {error}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        {review?.author && (
          <div className="flex items-center gap-1.5 text-[var(--ink-muted)]">
            <span>Proposed by</span>
            <Chip name={review.author.name} kind={review.author.kind} />
            {review.author.on_behalf_of && <span>for {review.author.on_behalf_of}</span>}
          </div>
        )}
        <div className="flex flex-wrap items-center gap-1.5 text-[var(--ink-muted)]">
          <span>Reviewers</span>
          {review && review.reviewers.length === 0 && <span className="text-[var(--ink-faint)]">none yet</span>}
          {review?.reviewers.map((r) => (
            <span key={r.recipient} className="inline-flex items-center gap-1 pl-1 pr-0.5 py-0.5 rounded-full border border-[var(--border-subtle)]">
              <Chip name={r.name} kind={r.kind} />
              {canWrite && (
                <button
                  type="button"
                  aria-label={`Remove ${r.name} as a reviewer`}
                  onClick={() => run(async () => setReview(await api.removeReviewer(proposalId, r.recipient)), 'Couldn’t remove the reviewer')}
                  className="p-0.5 rounded-full text-[var(--ink-faint)] hover:text-[var(--ink-primary)] cursor-pointer"
                >
                  <X className="w-3 h-3" aria-hidden="true" />
                </button>
              )}
            </span>
          ))}
          {canWrite && (
            <span className="relative">
              <button type="button" onClick={() => setAsking((a) => !a)} aria-expanded={asking} className={smallButton}>
                <UserPlus className="w-3 h-3" aria-hidden="true" />
                <span>Ask for review</span>
              </button>
              {asking && (
                <div className="absolute z-30 left-0 mt-1 w-64 rounded-sm border border-[var(--border-subtle)] bg-[var(--bg-card)] shadow-[var(--shadow-dialog)] p-1.5 space-y-1">
                  <input
                    aria-label="Find a person or agent"
                    autoFocus
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="Name or @handle"
                    className="w-full px-2 py-1 text-xs rounded-sm bg-[var(--bg-card)] border border-[var(--border-subtle)] text-[var(--ink-primary)] focus:outline-none focus:border-[var(--accent)]"
                  />
                  <ul>
                    {askable.map((p) => (
                      <li key={`${p.kind}:${p.handle}`}>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => ask(p.handle)}
                          className="w-full flex items-center gap-2 px-2 py-1.5 rounded-sm hover:bg-[var(--bg-hover)] text-left cursor-pointer"
                        >
                          <Chip name={p.name} kind={p.kind} />
                          <span className="ml-auto text-2xs text-[var(--ink-muted)]">@{p.handle}</span>
                        </button>
                      </li>
                    ))}
                    {askable.length === 0 && <li className="px-2 py-1.5 text-2xs text-[var(--ink-muted)]">No one else matches.</li>}
                  </ul>
                </div>
              )}
            </span>
          )}
        </div>
      </div>

      {review?.publishes && (
        <p role="note" className="text-xs text-[var(--status-amber)]">
          Approving this changes a public page, which anyone on the internet can read. Only an owner or admin can approve it.
        </p>
      )}

      {review && review.threads.length > 0 && (
        <ol aria-label="Discussion" className="space-y-2.5">
          {review.threads.map((t) => (
            <li key={t.id} className="rounded-sm border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/40 p-2.5 space-y-2">
              {[t, ...t.replies].map((c, i) => (
                <div key={c.id} className={i > 0 ? 'pl-3 border-l border-[var(--border-subtle)]' : ''}>
                  <div className="flex items-center gap-2">
                    <Chip name={commentAuthorLabel(c).name} kind={c.author_type === 'agent' ? 'agent' : 'person'} />
                    <span className="ml-auto text-2xs text-[var(--ink-muted)]">{formatCommentTime(c.created_at)}</span>
                  </div>
                  <p className="mt-0.5 text-[var(--ink-body)] whitespace-pre-wrap break-words">{body(c.body)}</p>
                </div>
              ))}
              {canWrite &&
                (replyTo === t.id ? (
                  <form onSubmit={(e) => sendReply(e, t.id)} className="space-y-1.5">
                    <MentionTextarea id={`proposal-reply-${t.id}`} aria-label="Reply" value={reply} onValueChange={setReply} targets={people} rows={2} autoFocus className={inputClass} />
                    <div className="flex justify-end gap-1">
                      <button type="button" onClick={() => setReplyTo(null)} className={smallButton}>
                        Cancel
                      </button>
                      <button type="submit" disabled={busy || !reply.trim()} className="px-2.5 py-1 rounded-sm text-2xs font-medium btn-lit disabled:opacity-50 cursor-pointer">
                        Reply
                      </button>
                    </div>
                  </form>
                ) : (
                  <button
                    type="button"
                    onClick={() => {
                      setReplyTo(t.id);
                      setReply('');
                    }}
                    className={smallButton}
                  >
                    <CornerDownRight className="w-3 h-3" aria-hidden="true" />
                    <span>Reply</span>
                  </button>
                ))}
            </li>
          ))}
        </ol>
      )}

      {canWrite && (
        <div className="grid gap-2 sm:grid-cols-2">
          <form onSubmit={startThread} className="space-y-1.5">
            <MentionTextarea
              id={`proposal-discuss-${proposalId}`}
              aria-label="Ask the proposer something"
              value={draft}
              onValueChange={setDraft}
              targets={people}
              rows={2}
              placeholder="Ask about this change. Type @ to mention someone…"
              className={inputClass}
            />
            <div className="flex justify-end">
              <button type="submit" disabled={busy || !draft.trim()} className={smallButton}>
                <MessageSquare className="w-3 h-3" aria-hidden="true" />
                <span>Comment</span>
              </button>
            </div>
          </form>
          <label className="space-y-1.5 block">
            <textarea
              aria-label="Note for the proposer"
              value={note}
              onChange={(e) => onNoteChange(e.target.value)}
              rows={2}
              maxLength={2000}
              placeholder="Note sent with your decision (optional)…"
              className={inputClass}
            />
            <span className="block text-right text-2xs text-[var(--ink-muted)]">Sent when you approve or keep current</span>
          </label>
        </div>
      )}
    </div>
  );
}
