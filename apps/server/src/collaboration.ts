import {
  clientRecipient,
  userRecipient,
  type AuditRecord,
  type AuditStore,
  type CommentEvent,
  type CommentService,
  type NotificationStore,
  type PageComment,
  type WatchStore,
} from '@distral/core';
import type { AuthPrincipal } from '@distral/shared';
import { ADMIN_CLIENT_PREFIX, type AuthStore } from './auth/store.js';
import { isPatActive } from './auth/tokens.js';
import { userWorkspaces } from './auth/users.js';

/**
 * Who can be @mentioned, and who gets told about what.
 *
 * People are mentioned by a handle: the part of their email before the @ (or their username),
 * or their full email when two people would share a handle. Agents (access tokens and apps an
 * admin registered) are mentioned by their name made into a handle, e.g. `@claude-code`.
 * Mentions are plain text in the comment, so they read the same in Git exports, MCP and email.
 */

export interface MentionTarget {
  kind: 'person' | 'agent';
  handle: string;
  name: string;
  /** Notification recipient key (user:… or client:…). */
  recipient: string;
  /** Workspaces this target can read; `*` means all. */
  workspaces: string[];
}

/** Handle characters: letters, digits, dot, underscore, hyphen, plus an optional @domain. */
const MENTION_PATTERN = /(^|[^A-Za-z0-9._%+-])@([A-Za-z0-9][A-Za-z0-9._-]*(?:@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+)?)/g;

export function slugHandle(name: string): string {
  return name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^[-._]+|[-._]+$/g, '');
}

/** The handles written as @handle in a text, lowercased, without trailing punctuation. */
export function extractMentionHandles(text: string): string[] {
  const found = new Set<string>();
  for (const m of text.matchAll(MENTION_PATTERN)) {
    const handle = m[2]!.replace(/[._-]+$/, '').toLowerCase();
    if (handle) found.add(handle);
  }
  return [...found];
}

/** Everyone who can be mentioned on this server right now. */
export function mentionDirectory(authStore: AuthStore): MentionTarget[] {
  const targets: MentionTarget[] = [];
  const people = authStore.users.list().filter((u) => u.status === 'active' && u.subject);
  const localPart = (u: (typeof people)[number]) => slugHandle((u.email ?? u.subject!).split('@')[0]!);
  const counts = new Map<string, number>();
  for (const u of people) counts.set(localPart(u), (counts.get(localPart(u)) ?? 0) + 1);
  for (const u of people) {
    const short = localPart(u);
    const handle = short && counts.get(short) === 1 ? short : (u.email ?? u.subject!).toLowerCase();
    targets.push({
      kind: 'person',
      handle,
      name: u.display_name ?? u.email ?? u.subject!,
      recipient: userRecipient(u.subject!),
      workspaces: userWorkspaces(u).read,
    });
  }

  const taken = new Set(targets.map((t) => t.handle));
  const addAgent = (name: string, clientId: string, workspaces: string[]) => {
    let handle = slugHandle(name) || slugHandle(clientId);
    if (!handle) return;
    if (taken.has(handle)) handle = `${handle}-agent`;
    if (taken.has(handle)) return;
    taken.add(handle);
    targets.push({ kind: 'agent', handle, name, recipient: clientRecipient(clientId), workspaces });
  };
  for (const pat of authStore.listPats()) {
    if (pat.actor_type !== 'agent' || !isPatActive(pat)) continue;
    // The token can't read more than the person it belongs to.
    const owner = authStore.users.findBySubject(pat.subject);
    if (owner && owner.status !== 'active') continue;
    const ownerRead = owner ? userWorkspaces(owner).read : ['*'];
    const read = pat.workspaces.includes('*') ? ownerRead : ownerRead.includes('*') ? pat.workspaces : pat.workspaces.filter((w) => ownerRead.includes(w));
    addAgent(pat.label, pat.client_id, read);
  }
  for (const app of authStore.listClients(ADMIN_CLIENT_PREFIX)) {
    addAgent(app.client_name, app.client_id, ['*']);
  }
  return targets;
}

function canRead(workspaces: string[], workspace: string): boolean {
  return workspaces.includes('*') || workspaces.includes(workspace);
}

/** The recipient key for whoever made a request. */
export function recipientFor(principal: Pick<AuthPrincipal, 'subject' | 'clientId' | 'actorType'>): string {
  return principal.actorType === 'agent' ? clientRecipient(principal.clientId) : userRecipient(principal.subject);
}

/** The recipient key for whoever wrote a comment. */
export function authorRecipient(comment: Pick<PageComment, 'author' | 'author_type' | 'author_client'>): string {
  return comment.author_type === 'agent' && comment.author_client
    ? clientRecipient(comment.author_client)
    : userRecipient(comment.author);
}

/**
 * Turns comment events into notifications:
 * - @mentions in a new comment, or added by an edit, notify the people and agents mentioned;
 * - a reply notifies everyone who wrote in the thread;
 * - resolving or merging a thread notifies whoever started it.
 * Nobody is told about their own action, and nobody is told about a page they can't read.
 */
/** A check, for one workspace, of whether a recipient may read it right now. */
function readableIn(authStore: AuthStore, workspace: string): (recipient: string) => boolean {
  const directory = mentionDirectory(authStore);
  const byRecipient = new Map(directory.map((t) => [t.recipient, t]));
  return (recipient: string) => {
    const target = byRecipient.get(recipient);
    // Thread participants who are agents of a chatbot sign-in aren't in the directory; their
    // own token decides what they can read when they list notifications.
    if (!target) return recipient.startsWith('client:');
    return canRead(target.workspaces, workspace);
  };
}

export function wireCommentNotifications(deps: {
  comments: CommentService;
  notifications: NotificationStore;
  authStore: AuthStore;
  /** When given, people who comment start watching the page, and its watchers hear of new threads. */
  watches?: WatchStore;
}): void {
  const { comments, notifications, authStore, watches } = deps;
  const readable = (workspace: string) => readableIn(authStore, workspace);

  const send = (
    event: Exclude<CommentEvent, { type: 'deleted' }>,
    kind: 'mention' | 'reply' | 'thread_resolved' | 'page_comment',
    recipients: Iterable<string>,
    excerpt: string,
  ) => {
    const actor = recipientFor(event.principal);
    const allowed = readable(event.thread.workspace);
    const to = [...new Set(recipients)].filter((r) => r !== actor && allowed(r));
    notifications.add(to, {
      kind,
      actor: event.principal.subject,
      actor_type: event.principal.actorType === 'agent' ? 'agent' : 'human',
      actor_client: event.principal.actorType === 'agent' ? event.principal.clientId : null,
      workspace: event.thread.workspace,
      page_path: event.thread.page_path,
      comment_id: event.comment.id,
      thread_id: event.thread.id,
      excerpt,
    });
    return new Set(to);
  };

  const mentioned = (text: string): string[] => {
    const handles = new Set(extractMentionHandles(text));
    if (handles.size === 0) return [];
    return mentionDirectory(authStore)
      .filter((t) => handles.has(t.handle))
      .map((t) => t.recipient);
  };

  comments.onEvent((event) => {
    switch (event.type) {
      case 'created': {
        const told = send(event, 'mention', mentioned(event.comment.body), event.comment.body);
        if (event.comment.parent_id) {
          const participants = [event.thread, ...event.thread.replies].map(authorRecipient).filter((r) => !told.has(r));
          send(event, 'reply', participants, event.comment.body);
        } else if (watches) {
          send(
            event,
            'page_comment',
            watches.watchers(event.thread.page_path).filter((r) => !told.has(r)),
            event.comment.body,
          );
        }
        if (watches && event.principal.actorType !== 'agent') {
          watches.autoWatch(userRecipient(event.principal.subject), event.thread.page_path, event.thread.workspace, 'commented');
        }
        return;
      }
      case 'edited': {
        const before = new Set(mentioned(event.previous_body));
        send(
          event,
          'mention',
          mentioned(event.comment.body).filter((r) => !before.has(r)),
          event.comment.body,
        );
        return;
      }
      case 'resolved':
      case 'merged':
        send(event, 'thread_resolved', [authorRecipient(event.thread)], event.thread.body);
        return;
      case 'deleted':
        notifications.forgetComment(event.comment.id);
        return;
      default:
        return;
    }
  });
}

/** Page operations in the audit log that watchers hear about, with how to say them. */
const WATCHED_OPERATIONS: Record<string, string> = {
  create: 'created',
  update: 'edited',
  move: 'moved',
  delete: 'deleted',
  restore: 'restored',
};

/**
 * Page watching from the audit log: whoever creates or edits a page starts watching it, and
 * everyone watching a page hears when someone else changes it. Repeated saves by one person
 * fold into one unread notification. Agents don't start watching on their own.
 */
export function wirePageWatching(deps: {
  audit: AuditStore;
  watches: WatchStore;
  notifications: NotificationStore;
  authStore: AuthStore;
}): void {
  const { audit, watches, notifications, authStore } = deps;
  audit.onRecord((record: AuditRecord) => {
    if (record.outcome !== 'committed') return;
    const verb = WATCHED_OPERATIONS[record.operation];
    if (!verb) return;
    const byWebUi = record.client === 'distral-web-ui';
    const actor = userRecipient(record.subject);
    const allowed = readableIn(authStore, record.workspace);
    // The page itself comes first (for a move, its new path; watches have already moved there).
    const pages = record.pagePaths.slice(0, 1);
    for (const page of pages) {
      if (!page.startsWith('wiki/') || !page.endsWith('.md')) continue;
      if (record.operation === 'create' || record.operation === 'update') {
        if (byWebUi) watches.autoWatch(actor, page, record.workspace, record.operation === 'create' ? 'created' : 'edited');
      }
      if (record.operation === 'create') continue;
      for (const recipient of watches.watchers(page)) {
        if (recipient === actor || !allowed(recipient)) continue;
        notifications.addOrRefresh(recipient, {
          kind: 'page_updated',
          actor: record.subject,
          actor_type: byWebUi ? 'human' : 'agent',
          actor_client: byWebUi ? null : record.client,
          workspace: record.workspace,
          page_path: page,
          excerpt: record.summary ? `${verb}: ${record.summary}` : verb,
        });
      }
    }
  });
}
