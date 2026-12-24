import type { CommentThread, PageComment } from '../api';

/** Who is looking at the comments, for deciding which actions to show. */
export interface CommentViewer {
  subject: string | null;
  isAdmin: boolean;
  canWrite: boolean;
}

/** Only the author edits a comment, and nobody edits one that was merged into the page. */
export function canEditComment(comment: PageComment, thread: PageComment, viewer: CommentViewer): boolean {
  return viewer.canWrite && viewer.subject !== null && comment.author === viewer.subject && thread.status !== 'merged';
}

/** The author, or an admin, may delete a comment. */
export function canDeleteComment(comment: PageComment, viewer: CommentViewer): boolean {
  return viewer.canWrite && (viewer.isAdmin || (viewer.subject !== null && comment.author === viewer.subject));
}

/** "Atreya", or "Claude Code for Atreya" when an agent wrote it. */
export function commentAuthorLabel(comment: Pick<PageComment, 'author_name' | 'author_type' | 'author_client_name'>): {
  name: string;
  agent: string | null;
} {
  if (comment.author_type === 'agent') {
    return { name: comment.author_client_name ?? 'Agent', agent: comment.author_name };
  }
  return { name: comment.author_name, agent: null };
}

/** One or two letters for an avatar. */
export function initials(name: string): string {
  const words = name
    .replace(/@.*$/, '')
    .split(/[\s._-]+/)
    .filter(Boolean);
  if (words.length === 0) return '?';
  if (words.length === 1) return words[0]!.charAt(0).toUpperCase();
  return (words[0]!.charAt(0) + words[words.length - 1]!.charAt(0)).toUpperCase();
}

/** "just now", "5m", "3h", "2d", or a short date after a week. */
export function formatCommentTime(iso: string, now: Date = new Date()): string {
  const t = new Date(iso);
  if (Number.isNaN(t.getTime())) return iso;
  const seconds = Math.max(0, Math.round((now.getTime() - t.getTime()) / 1000));
  if (seconds < 60) return 'just now';
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d`;
  return t.toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    ...(t.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }),
  });
}

/** Applies an edited or newly added comment to the thread list the panel holds. */
export function applyCommentChange(threads: CommentThread[], changed: PageComment): CommentThread[] {
  if (!changed.parent_id) {
    const exists = threads.some((t) => t.id === changed.id);
    if (!exists) return [{ ...changed, replies: [] }, ...threads];
    return threads.map((t) => (t.id === changed.id ? { ...t, ...changed, replies: t.replies } : t));
  }
  return threads.map((t) => {
    if (t.id !== changed.parent_id) return t;
    const has = t.replies.some((r) => r.id === changed.id);
    const replies = has ? t.replies.map((r) => (r.id === changed.id ? changed : r)) : [...t.replies, changed];
    // A reply to a resolved thread opens it again on the server; mirror that.
    const status = !has && t.status === 'resolved' ? 'open' : t.status;
    return { ...t, status, replies };
  });
}

/** Removes a comment, or a whole thread when the comment starts it. */
export function removeComment(threads: CommentThread[], id: string): CommentThread[] {
  return threads
    .filter((t) => t.id !== id)
    .map((t) => (t.replies.some((r) => r.id === id) ? { ...t, replies: t.replies.filter((r) => r.id !== id) } : t));
}
