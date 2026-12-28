import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { Bot, Check, ChevronRight, CornerDownRight, GitMerge, Pencil, RotateCcw, Trash2, X } from 'lucide-react';
import { api, ApiError, type CommentThread, type MentionTarget, type PageComment, type PageReadResponse } from '../api';
import type { CommentQuote } from '../ui/comment-quotes';
import { splitMentions } from '../ui/mentions';
import { reducedMotion } from '../ui/platform';
import { MentionTextarea } from './MentionTextarea';
import {
  applyCommentChange,
  canDeleteComment,
  canEditComment,
  commentAuthorLabel,
  formatCommentTime,
  initials,
  removeComment,
  type CommentViewer,
} from '../ui/comment-logic';
import { useDeveloperMode } from './DeveloperMode';
import type { TocHeading } from './MarkdownRenderer';

const inputClass =
  'w-full p-2 text-xs rounded-sm bg-[var(--bg-card)] border border-[var(--border-subtle)] text-[var(--ink-primary)] placeholder:text-[var(--ink-faint)] focus:border-[var(--accent)] focus:outline-none resize-none';
const quietButton =
  'inline-flex items-center gap-1 whitespace-nowrap px-1.5 py-1 rounded-sm text-2xs font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-50 transition cursor-pointer';

function Avatar({ comment, small = false }: { comment: PageComment; small?: boolean }) {
  const { name } = commentAuthorLabel(comment);
  const size = small ? 'w-4 h-4 text-[9px]' : 'w-5 h-5 text-2xs';
  if (comment.author_type === 'agent') {
    return (
      <span
        aria-hidden="true"
        className={`${size} rounded-full bg-[var(--bg-active)] text-[var(--ink-secondary)] inline-flex items-center justify-center shrink-0`}
      >
        <Bot className={small ? 'w-2.5 h-2.5' : 'w-3 h-3'} />
      </span>
    );
  }
  return (
    <span
      aria-hidden="true"
      className={`${size} rounded-full bg-[var(--bg-active)] text-[var(--ink-primary)] font-semibold inline-flex items-center justify-center shrink-0`}
    >
      {initials(name)}
    </span>
  );
}

function AuthorLine({ comment, small = false }: { comment: PageComment; small?: boolean }) {
  const { name, agent } = commentAuthorLabel(comment);
  return (
    <div className="flex items-center gap-2 min-w-0">
      <Avatar comment={comment} small={small} />
      <span className="font-medium text-[var(--ink-primary)] truncate">{name}</span>
      {agent && (
        <span className="shrink-0 text-2xs text-[var(--ink-muted)]" title={`An agent working for ${agent}`}>
          agent
        </span>
      )}
      <span className="ml-auto text-2xs text-[var(--ink-muted)] tabular shrink-0" title={new Date(comment.created_at).toLocaleString()}>
        {formatCommentTime(comment.created_at)}
        {comment.edited_at && ', edited'}
      </span>
    </div>
  );
}

/**
 * The Comments tab of the page drawer: threads on the page, newest first, each with its replies,
 * a reply box, and resolve / merge / edit / delete. Loads whenever the page or its revision
 * changes, and reports how many threads are open so the tab can show a count.
 */
export function CommentsPanel({
  page,
  headings,
  canWrite,
  viewer,
  hidden = false,
  focusThreadId = null,
  quote = null,
  commentsVersion = 0,
  onQuoteChange,
  onThreadsChange,
  onShowQuote,
  onOpenCountChange,
  onCommentMerged,
  onNotify,
}: {
  page: PageReadResponse;
  headings: TocHeading[];
  canWrite: boolean;
  viewer: Omit<CommentViewer, 'canWrite'>;
  /** Kept mounted but hidden while another tab shows, so the open count stays current. */
  hidden?: boolean;
  /** Scroll to and highlight this thread (from a notification). */
  focusThreadId?: string | null;
  /** Words selected on the page: the new comment is about them. */
  quote?: CommentQuote | null;
  onQuoteChange?: (quote: CommentQuote | null) => void;
  /** Goes up when someone else changed a thread on this page. */
  commentsVersion?: number;
  /** The threads as loaded, so the page can mark the words they are about. */
  onThreadsChange?: (threads: CommentThread[]) => void;
  onShowQuote?: (threadId: string) => void;
  onOpenCountChange?: (count: number) => void;
  onCommentMerged: () => void;
  onNotify?: (msg: string) => void;
}) {
  const developerMode = useDeveloperMode();
  const who: CommentViewer = { ...viewer, canWrite };
  const [threads, setThreads] = useState<CommentThread[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [body, setBody] = useState('');
  const [sectionAnchor, setSectionAnchor] = useState('');
  const [suggestedMd, setSuggestedMd] = useState('');
  const [showSuggestionBox, setShowSuggestionBox] = useState(false);
  const [posting, setPosting] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [replyingTo, setReplyingTo] = useState<string | null>(null);
  const [replyBody, setReplyBody] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editBody, setEditBody] = useState('');
  const [people, setPeople] = useState<MentionTarget[]>([]);
  const [flashId, setFlashId] = useState<string | null>(null);
  const workspace = page.frontmatter.workspace;
  const handles = useMemo(() => new Set(people.map((p) => p.handle.toLowerCase())), [people]);

  useEffect(() => {
    let cancelled = false;
    api
      .listPeople(workspace)
      .then((res) => {
        if (!cancelled) setPeople(res.people);
      })
      .catch(() => {
        if (!cancelled) setPeople([]);
      });
    return () => {
      cancelled = true;
    };
  }, [workspace]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    api
      .listComments(page.page_path)
      .then((res) => {
        if (!cancelled) setThreads(res.comments);
      })
      .catch(() => {
        if (!cancelled) setThreads([]);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [page.page_path, page.revision]);

  // Someone else wrote, resolved or deleted something: catch up quietly, keeping what's being typed here.
  useEffect(() => {
    if (commentsVersion === 0) return;
    let cancelled = false;
    api
      .listComments(page.page_path)
      .then((res) => {
        if (!cancelled) setThreads(res.comments);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [commentsVersion]);

  useEffect(() => {
    onThreadsChange?.(threads);
  }, [threads, onThreadsChange]);

  useEffect(() => {
    if (!quote || hidden) return;
    // On a phone the panel is a sheet that takes focus as it opens; go after it.
    const t = setTimeout(() => document.getElementById('new-comment')?.focus(), 80);
    return () => clearTimeout(t);
  }, [quote, hidden]);

  const open = threads.filter((t) => t.status === 'open');
  const closed = threads.filter((t) => t.status !== 'open');

  // Bring a thread into view when a notification points at it, once it has loaded.
  useEffect(() => {
    if (!focusThreadId || hidden || !threads.some((t) => t.id === focusThreadId)) return;
    const el = document.getElementById(`comment-thread-${focusThreadId}`);
    if (!el) return;
    el.scrollIntoView({ block: 'center', behavior: reducedMotion() ? 'instant' : 'smooth' });
    setFlashId(focusThreadId);
    const t = setTimeout(() => setFlashId(null), 1800);
    return () => clearTimeout(t);
  }, [focusThreadId, hidden, threads]);

  useEffect(() => {
    onOpenCountChange?.(open.length);
  }, [open.length, onOpenCountChange]);

  async function run<T>(id: string | null, fn: () => Promise<T>, fallback: string): Promise<T | undefined> {
    setBusyId(id);
    setError(null);
    try {
      return await fn();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : fallback);
      return undefined;
    } finally {
      setBusyId(null);
    }
  }

  async function startThread(e: FormEvent) {
    e.preventDefault();
    if (!body.trim()) return;
    setPosting(true);
    const res = await run(
      null,
      () =>
        api.createComment({
          page_path: page.page_path,
          section_heading: (quote ? quote.section : sectionAnchor) || undefined,
          quote_text: quote?.text,
          body: body.trim(),
          suggested_markdown: showSuggestionBox && suggestedMd.trim() ? suggestedMd.trim() : undefined,
        }),
      'Couldn’t post the comment',
    );
    setPosting(false);
    if (!res) return;
    setThreads((prev) => applyCommentChange(prev, res.comment));
    setBody('');
    setSuggestedMd('');
    setShowSuggestionBox(false);
    onQuoteChange?.(null);
    onNotify?.('Comment added');
  }

  async function sendReply(e: FormEvent, threadId: string) {
    e.preventDefault();
    if (!replyBody.trim()) return;
    const res = await run(threadId, () => api.createComment({ parent_id: threadId, body: replyBody.trim() }), 'Couldn’t send the reply');
    if (!res) return;
    setThreads((prev) => applyCommentChange(prev, res.comment));
    setReplyBody('');
    setReplyingTo(null);
  }

  async function saveEdit(e: FormEvent, id: string) {
    e.preventDefault();
    if (!editBody.trim()) return;
    const res = await run(id, () => api.editComment(id, { body: editBody.trim() }), 'Couldn’t save the change');
    if (!res) return;
    setThreads((prev) => applyCommentChange(prev, res.comment));
    setEditingId(null);
  }

  async function resolve(id: string, action: 'resolve' | 'reopen' | 'merge') {
    const res = await run(
      id,
      () => api.resolveComment(id, { action, expected_revision: action === 'merge' ? page.revision : undefined }),
      'Action failed',
    );
    if (!res) return;
    setThreads((prev) => applyCommentChange(prev, res.comment));
    if (action === 'merge') {
      onCommentMerged();
    } else if (action === 'resolve') {
      onNotify?.('Thread resolved');
    }
  }

  async function remove(id: string) {
    const res = await run(id, () => api.deleteComment(id), 'Couldn’t delete the comment');
    if (res) setThreads((prev) => removeComment(prev, id));
  }

  function startEdit(comment: PageComment) {
    setEditingId(comment.id);
    setEditBody(comment.body);
  }

  // A plain function, not a component: a component defined here would remount on every keystroke.
  function renderBody(comment: PageComment, thread: CommentThread) {
    if (editingId === comment.id) {
      return (
        <form onSubmit={(e) => saveEdit(e, comment.id)} className="space-y-1.5">
          <MentionTextarea
            id={`edit-${comment.id}`}
            aria-label="Edit comment"
            value={editBody}
            onValueChange={setEditBody}
            targets={people}
            rows={3}
            autoFocus
            className={inputClass}
          />
          <div className="flex justify-end gap-1">
            <button type="button" onClick={() => setEditingId(null)} className={quietButton}>
              Cancel
            </button>
            <button
              type="submit"
              disabled={busyId === comment.id || !editBody.trim()}
              className="px-2.5 py-1 rounded-sm text-2xs font-medium btn-lit disabled:opacity-50 cursor-pointer"
            >
              Save
            </button>
          </div>
        </form>
      );
    }
    return (
      <div className="group/comment relative">
        <p className="text-xs text-[var(--ink-body)] leading-relaxed whitespace-pre-wrap break-words">
          {splitMentions(comment.body, handles).map((part, i) =>
            part.mention ? (
              <span key={i} className="font-medium text-[var(--accent)]">
                {part.text}
              </span>
            ) : (
              <span key={i}>{part.text}</span>
            ),
          )}
        </p>
        {(canEditComment(comment, thread, who) || (comment.parent_id && canDeleteComment(comment, who))) && (
          <div className="absolute -top-1 right-0 hidden group-hover/comment:flex group-focus-within/comment:flex gap-0.5 bg-[var(--bg-card)] rounded-sm">
            {canEditComment(comment, thread, who) && (
              <button type="button" aria-label="Edit comment" onClick={() => startEdit(comment)} className="p-1 rounded-sm text-[var(--ink-faint)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] cursor-pointer">
                <Pencil className="w-3 h-3" aria-hidden="true" />
              </button>
            )}
            {comment.parent_id && canDeleteComment(comment, who) && (
              <button type="button" aria-label="Delete reply" disabled={busyId === comment.id} onClick={() => remove(comment.id)} className="p-1 rounded-sm text-[var(--ink-faint)] hover:text-[var(--status-red)] hover:bg-[var(--bg-hover)] cursor-pointer">
                <Trash2 className="w-3 h-3" aria-hidden="true" />
              </button>
            )}
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-4" hidden={hidden}>
      {error && (
        <div role="alert" className="p-2.5 rounded-sm text-2xs bg-[var(--status-red-bg)] text-[var(--status-red)] border border-[var(--status-red-border)]">
          {error}
        </div>
      )}

      {canWrite && (
        <form
          onSubmit={startThread}
          className="p-3 rounded-lg bg-[var(--bg-card)] border border-[var(--border-subtle)] space-y-2.5"
        >
          {quote && (
            <div className="flex items-start gap-1.5">
              <blockquote className="flex-1 min-w-0 pl-2 border-l-2 border-[var(--accent)] text-xs text-[var(--ink-secondary)] line-clamp-3 break-words">
                {quote.text}
              </blockquote>
              <button
                type="button"
                onClick={() => onQuoteChange?.(null)}
                aria-label="Remove the quoted words"
                className="shrink-0 p-1 -mt-0.5 rounded-sm text-[var(--ink-muted)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
              >
                <X className="w-3 h-3" aria-hidden="true" />
              </button>
            </div>
          )}
          {!quote && headings.length > 0 && (
            <select
              aria-label="Target section"
              value={sectionAnchor}
              onChange={(e) => setSectionAnchor(e.target.value)}
              className="w-full px-2 py-1 text-2xs rounded-sm bg-[var(--bg-card)] border border-[var(--border-subtle)] text-[var(--ink-secondary)] focus:outline-none"
            >
              <option value="">Whole page</option>
              {headings.map((h) => (
                <option key={h.id} value={h.text}>
                  Section: {h.text}
                </option>
              ))}
            </select>
          )}
          <MentionTextarea
            id="new-comment"
            aria-label="New comment"
            value={body}
            onValueChange={setBody}
            targets={people}
            placeholder="Ask a question or suggest a change. Type @ to mention someone…"
            rows={3}
            required
            className={inputClass}
          />
          {showSuggestionBox && (
            <textarea
              aria-label="Suggested text"
              value={suggestedMd}
              onChange={(e) => setSuggestedMd(e.target.value)}
              placeholder="Markdown to merge into the page with one click…"
              rows={3}
              className={`${inputClass} font-mono text-2xs`}
            />
          )}
          <div className="flex items-center justify-between gap-2">
            <button type="button" onClick={() => setShowSuggestionBox((s) => !s)} className="text-2xs font-medium text-[var(--accent)] hover:underline cursor-pointer">
              {showSuggestionBox ? 'Remove suggested text' : '+ Suggest text'}
            </button>
            <button
              type="submit"
              disabled={posting || !body.trim()}
              className="px-3 py-1 rounded-sm text-xs font-medium btn-lit disabled:opacity-50 cursor-pointer"
            >
              {posting ? 'Posting…' : 'Comment'}
            </button>
          </div>
        </form>
      )}

      {loading && threads.length === 0 ? (
        <div className="text-center py-4 text-[var(--ink-muted)]">Loading comments…</div>
      ) : open.length === 0 ? (
        <div className="py-4 text-center text-xs text-[var(--ink-muted)]">No open comments on this page.</div>
      ) : (
        <div className="space-y-3">
          {open.map((thread) => (
            <article
              key={thread.id}
              id={`comment-thread-${thread.id}`}
              aria-label={`Comment thread by ${commentAuthorLabel(thread).name}`}
              className={`rounded-lg border bg-[var(--bg-card)] overflow-hidden transition-colors ${
                flashId === thread.id ? 'border-[var(--accent)] ring-2 ring-[var(--accent-soft)]' : 'border-[var(--border-subtle)]'
              }`}
            >
              <div className="p-3 space-y-2">
                <AuthorLine comment={thread} />
                {thread.section_heading && (
                  <div className="text-2xs text-[var(--ink-muted)] truncate">
                    On <span className="font-medium text-[var(--ink-secondary)]">{thread.section_heading}</span>
                  </div>
                )}
                {thread.quote_text && (
                  <blockquote className="border-l-2 border-[var(--accent)]">
                    <button
                      type="button"
                      onClick={() => onShowQuote?.(thread.id)}
                      title="Show these words on the page"
                      className="block w-full pl-2 text-left text-xs text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] cursor-pointer"
                    >
                      <span className="line-clamp-3 break-words">{thread.quote_text}</span>
                    </button>
                  </blockquote>
                )}
                {renderBody(thread, thread)}
                {thread.suggested_markdown && (
                  <div className="rounded-sm bg-[var(--status-green-bg)] px-2.5 py-2">
                    <div className="text-2xs font-medium text-[var(--status-green)]">Suggested text</div>
                    <pre className="mt-1 text-2xs font-mono text-[var(--ink-primary)] whitespace-pre-wrap break-words">
                      {thread.suggested_markdown}
                    </pre>
                  </div>
                )}
              </div>

              {thread.replies.length > 0 && (
                <ol aria-label="Replies" className="px-3 pb-2 space-y-2.5">
                  {thread.replies.map((reply) => (
                    <li key={reply.id} className="pl-3 border-l border-[var(--border-subtle)] space-y-1">
                      <AuthorLine comment={reply} small />
                      {renderBody(reply, thread)}
                    </li>
                  ))}
                </ol>
              )}

              {canWrite && replyingTo === thread.id && (
                <form onSubmit={(e) => sendReply(e, thread.id)} className="px-3 pb-3 space-y-1.5">
                  <MentionTextarea
                    id={`reply-${thread.id}`}
                    aria-label="Reply"
                    value={replyBody}
                    onValueChange={setReplyBody}
                    targets={people}
                    placeholder="Reply…"
                    rows={2}
                    autoFocus
                    className={inputClass}
                  />
                  <div className="flex justify-end gap-1">
                    <button type="button" onClick={() => setReplyingTo(null)} className={quietButton}>
                      Cancel
                    </button>
                    <button
                      type="submit"
                      disabled={busyId === thread.id || !replyBody.trim()}
                      className="px-2.5 py-1 rounded-sm text-2xs font-medium btn-lit disabled:opacity-50 cursor-pointer"
                    >
                      Reply
                    </button>
                  </div>
                </form>
              )}

              {canWrite && (
                <div className="px-1.5 py-1.5 flex flex-wrap items-center gap-0.5 border-t border-[var(--border-subtle)] bg-[var(--bg-sidebar)]">
                  {replyingTo !== thread.id && (
                    <button
                      type="button"
                      onClick={() => {
                        setReplyingTo(thread.id);
                        setReplyBody('');
                      }}
                      className={quietButton}
                    >
                      <CornerDownRight className="w-3 h-3" aria-hidden="true" />
                      <span>Reply</span>
                    </button>
                  )}
                  <button type="button" disabled={busyId === thread.id} onClick={() => resolve(thread.id, 'resolve')} className={quietButton}>
                    <Check className="w-3 h-3" aria-hidden="true" />
                    <span>Resolve</span>
                  </button>
                  {/* Filled only when there is suggested text; otherwise merging adds the comment itself. */}
                  <button
                    type="button"
                    disabled={busyId === thread.id}
                    onClick={() => resolve(thread.id, 'merge')}
                    className={
                      thread.suggested_markdown
                        ? 'inline-flex items-center gap-1 whitespace-nowrap px-1.5 py-1 rounded-sm text-2xs font-medium btn-lit disabled:opacity-50 transition cursor-pointer'
                        : quietButton
                    }
                  >
                    <GitMerge className="w-3 h-3" aria-hidden="true" />
                    <span title="Merge into the page">Merge</span>
                  </button>
                  {canDeleteComment(thread, who) && (
                    <button
                      type="button"
                      disabled={busyId === thread.id}
                      onClick={() => remove(thread.id)}
                      aria-label="Delete thread"
                      className="ml-auto p-1.5 rounded-sm text-[var(--ink-faint)] hover:text-[var(--status-red)] hover:bg-[var(--bg-hover)] cursor-pointer"
                    >
                      <Trash2 className="w-3 h-3" aria-hidden="true" />
                    </button>
                  )}
                </div>
              )}
            </article>
          ))}
        </div>
      )}

      {closed.length > 0 && (
        <details
          className="pt-3 border-t border-[var(--border-subtle)] group"
          open={closed.some((t) => t.id === focusThreadId) || undefined}
        >
          <summary className="list-none flex items-center justify-between cursor-pointer text-2xs font-medium text-[var(--ink-muted)] hover:text-[var(--ink-primary)]">
            <span>Resolved &amp; merged ({closed.length})</span>
            <ChevronRight className="w-3.5 h-3.5 transition-transform group-open:rotate-90" aria-hidden="true" />
          </summary>
          <div className="mt-2.5 space-y-2">
            {closed.map((thread) => (
              <div
                key={thread.id}
                id={`comment-thread-${thread.id}`}
                className={`p-2.5 rounded-sm border bg-[var(--bg-subtle)]/50 space-y-1.5 text-2xs ${
                  flashId === thread.id ? 'border-[var(--accent)]' : 'border-[var(--border-subtle)]'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span
                    className={`px-1.5 py-0.2 rounded-full text-2xs font-medium ${
                      thread.status === 'merged'
                        ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                        : 'bg-[var(--status-green-bg)] text-[var(--status-green)]'
                    }`}
                  >
                    {thread.status === 'merged'
                      ? developerMode && thread.merged_revision
                        ? `Merged ${thread.merged_revision.slice(0, 7)}`
                        : 'Merged'
                      : 'Resolved'}
                  </span>
                  {canWrite && thread.status === 'resolved' && (
                    <button
                      type="button"
                      onClick={() => resolve(thread.id, 'reopen')}
                      className="inline-flex items-center gap-1 text-2xs text-[var(--ink-muted)] hover:text-[var(--ink-primary)] cursor-pointer"
                    >
                      <RotateCcw className="w-3 h-3" aria-hidden="true" />
                      <span>Reopen</span>
                    </button>
                  )}
                </div>
                <div className="text-[var(--ink-secondary)] line-clamp-2">
                  <span className="font-medium text-[var(--ink-primary)]">{commentAuthorLabel(thread).name}:</span> {thread.body}
                </div>
                {thread.replies.length > 0 && (
                  <div className="text-[var(--ink-muted)]">
                    {thread.replies.length} {thread.replies.length === 1 ? 'reply' : 'replies'}
                  </div>
                )}
              </div>
            ))}
          </div>
        </details>
      )}
    </div>
  );
}
