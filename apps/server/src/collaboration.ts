import {
  clientRecipient,
  userRecipient,
  type AuditRecord,
  type AuditStore,
  type CommentEvent,
  type CommentService,
  type NotificationStore,
  type PageComment,
  type PolicyEngine,
  type ProposalService,
  type ReviewStore,
  type RuleReader,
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
  /** Who this is to the access checks: the spaces they can read, and what page rules go by. */
  reader: RuleReader;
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
      reader: {
        subject: u.subject!,
        clientId: 'distral-web-ui',
        actorType: 'human',
        role: u.role,
        workspaces: userWorkspaces(u).read,
      },
    });
  }

  const taken = new Set(targets.map((t) => t.handle));
  const addAgent = (name: string, clientId: string, reader: Omit<RuleReader, 'clientId' | 'actorType'>) => {
    let handle = slugHandle(name) || slugHandle(clientId);
    if (!handle) return;
    if (taken.has(handle)) handle = `${handle}-agent`;
    if (taken.has(handle)) return;
    taken.add(handle);
    targets.push({ kind: 'agent', handle, name, recipient: clientRecipient(clientId), reader: { ...reader, clientId, actorType: 'agent' } });
  };
  for (const pat of authStore.listPats()) {
    if (pat.actor_type !== 'agent' || !isPatActive(pat)) continue;
    // The token can't read more than the person it belongs to.
    const owner = authStore.users.findBySubject(pat.subject);
    if (owner && owner.status !== 'active') continue;
    const ownerRead = owner ? userWorkspaces(owner).read : ['*'];
    const read = pat.workspaces.includes('*') ? ownerRead : ownerRead.includes('*') ? pat.workspaces : pat.workspaces.filter((w) => ownerRead.includes(w));
    addAgent(pat.label, pat.client_id, { subject: pat.subject, workspaces: read, ...(owner ? { role: owner.role } : {}) });
  }
  for (const app of authStore.listClients(ADMIN_CLIENT_PREFIX)) {
    addAgent(app.client_name, app.client_id, { subject: app.client_id, workspaces: ['*'] });
  }
  return targets;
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
/** A check, for one page, of whether a recipient may read it right now. */
function readableIn(authStore: AuthStore, policy: PolicyEngine, workspace: string, pagePath: string): (recipient: string) => boolean {
  const directory = mentionDirectory(authStore);
  const byRecipient = new Map(directory.map((t) => [t.recipient, t]));
  return (recipient: string) => {
    const target = byRecipient.get(recipient);
    // Thread participants who are agents of a chatbot sign-in aren't in the directory; their
    // own token decides what they can read when they list notifications.
    if (!target) return recipient.startsWith('client:');
    return policy.opensPath(target.reader, workspace, pagePath);
  };
}

export function wireCommentNotifications(deps: {
  comments: CommentService;
  notifications: NotificationStore;
  authStore: AuthStore;
  policy: PolicyEngine;
  /** When given, people who comment start watching the page, and its watchers hear of new threads. */
  watches?: WatchStore;
  /** When given, a thread on a proposed change tells its author and reviewers. */
  reviews?: ReviewStore;
}): void {
  const { comments, notifications, authStore, policy, watches, reviews } = deps;

  const send = (
    event: Exclude<CommentEvent, { type: 'deleted' }>,
    kind: 'mention' | 'reply' | 'thread_resolved' | 'page_comment' | 'proposal_comment',
    recipients: Iterable<string>,
    excerpt: string,
  ) => {
    const actor = recipientFor(event.principal);
    const allowed = readableIn(authStore, policy, event.thread.workspace, event.thread.page_path);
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
      proposal_id: event.thread.proposal_id,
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
        } else if (event.comment.proposal_id && reviews) {
          const author = reviews.author(event.comment.proposal_id);
          send(
            event,
            'proposal_comment',
            [
              ...(author ? [author.recipient] : []),
              ...reviews.reviewers(event.comment.proposal_id).map((r) => r.recipient),
            ].filter((r) => !told.has(r)),
            event.comment.body,
          );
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

/** The line a change is recorded under when nobody wrote one. It only repeats the page's address. */
const GENERATED_SUMMARY = /^(Create|Update|Move|Delete|Restore|Rename) wiki\/\S/;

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
  policy: PolicyEngine;
}): void {
  const { audit, watches, notifications, authStore, policy } = deps;
  audit.onRecord((record: AuditRecord) => {
    if (record.outcome !== 'committed') return;
    const verb = WATCHED_OPERATIONS[record.operation];
    if (!verb) return;
    const byWebUi = record.client === 'distral-web-ui';
    const actor = userRecipient(record.subject);
    // The page itself comes first (for a move, its new path; watches have already moved there).
    const pages = record.pagePaths.slice(0, 1);
    for (const page of pages) {
      if (!page.startsWith('wiki/') || !page.endsWith('.md')) continue;
      if (record.operation === 'create' || record.operation === 'update') {
        if (byWebUi) watches.autoWatch(actor, page, record.workspace, record.operation === 'create' ? 'created' : 'edited');
      }
      if (record.operation === 'create') continue;
      const allowed = readableIn(authStore, policy, record.workspace, page);
      for (const recipient of watches.watchers(page)) {
        if (recipient === actor || !allowed(recipient)) continue;
        notifications.addOrRefresh(recipient, {
          kind: 'page_updated',
          actor: record.subject,
          actor_type: byWebUi ? 'human' : 'agent',
          actor_client: byWebUi ? null : record.client,
          workspace: record.workspace,
          page_path: page,
          excerpt: record.summary && !GENERATED_SUMMARY.test(record.summary) ? `${verb}: ${record.summary}` : verb,
        });
      }
    }
  });
}

/** Resolves @handles (with or without the @) to recipients, people and agents alike. */
export function recipientsForHandles(authStore: AuthStore, handles: string[]): { found: MentionTarget[]; unknown: string[] } {
  const wanted = handles.map((h) => h.trim().replace(/^@/, '').toLowerCase()).filter(Boolean);
  const directory = mentionDirectory(authStore);
  const byHandle = new Map(directory.map((t) => [t.handle.toLowerCase(), t]));
  const found: MentionTarget[] = [];
  const unknown: string[] = [];
  for (const h of new Set(wanted)) {
    const t = byHandle.get(h);
    if (t) found.push(t);
    else unknown.push(h);
  }
  return { found, unknown };
}

/** Owners and admins: who hears of a proposal nobody else would, if they can read its page. */
function admins(authStore: AuthStore): string[] {
  return authStore.users
    .list()
    .filter((u) => u.status === 'active' && u.subject && (u.role === 'owner' || u.role === 'admin'))
    .map((u) => userRecipient(u.subject!));
}

/**
 * Review flow for proposed changes:
 * - a new proposal tells the reviewers it names; with none, the page's watchers; with no
 *   watchers either, the workspace's owners and admins, so a proposal never waits unseen;
 * - approving or rejecting it tells the proposer and its reviewers, with the reviewer's note.
 */
export function wireProposalReviews(deps: {
  proposals: ProposalService;
  reviews: ReviewStore;
  watches: WatchStore;
  notifications: NotificationStore;
  authStore: AuthStore;
  policy: PolicyEngine;
}): void {
  const { proposals, reviews, watches, notifications, authStore, policy } = deps;
  proposals.onEvent((event) => {
    const { proposal, principal } = event;
    const actor = recipientFor(principal);
    const allowed = readableIn(authStore, policy, proposal.workspace, proposal.target_path);
    const base = {
      actor: principal.subject,
      actor_type: principal.actorType === 'agent' ? ('agent' as const) : ('human' as const),
      actor_client: principal.actorType === 'agent' ? principal.clientId : null,
      workspace: proposal.workspace,
      page_path: proposal.target_path,
      proposal_id: proposal.id,
    };
    const to = (list: string[]) => [...new Set(list)].filter((r) => r !== actor && allowed(r));

    if (event.type === 'created') {
      reviews.recordAuthor({
        proposal_id: proposal.id,
        recipient: actor,
        subject: principal.subject,
        actor_type: base.actor_type,
        client_id: base.actor_client,
      });
      const asked = to(recipientsForHandles(authStore, event.reviewers).found.map((t) => t.recipient));
      const excerpt = proposal.proposed_title;
      if (asked.length > 0) {
        reviews.request(proposal.id, asked, actor);
        notifications.add(asked, { ...base, kind: 'review_requested', excerpt });
        return;
      }
      const watchers = to(watches.watchers(proposal.target_path));
      const fallback = watchers.length > 0 ? watchers : to(admins(authStore));
      notifications.add(fallback, { ...base, kind: 'proposal_created', excerpt });
      return;
    }

    const author = reviews.author(proposal.id);
    const outcome = proposal.status === 'approved' ? 'Approved' : 'Rejected';
    const note = proposal.resolution_note && proposal.resolution_note !== 'Rejected during review' ? `: ${proposal.resolution_note}` : '';
    notifications.add(
      to([...(author ? [author.recipient] : []), ...reviews.reviewers(proposal.id).map((r) => r.recipient)]),
      { ...base, kind: 'proposal_resolved', excerpt: `${outcome}${note} (${proposal.proposed_title})` },
    );
  });
}

/** Asks more people or agents to review a proposal and tells them. Returns who was newly asked. */
export function requestReviewers(deps: {
  reviews: ReviewStore;
  notifications: NotificationStore;
  authStore: AuthStore;
  policy: PolicyEngine;
  principal: AuthPrincipal;
  proposal: { id: string; workspace: string; target_path: string; proposed_title: string };
  handles: string[];
}): { added: MentionTarget[]; unknown: string[]; cannot_read: string[] } {
  const { reviews, notifications, authStore, policy, principal, proposal } = deps;
  const { found, unknown } = recipientsForHandles(authStore, deps.handles);
  const canRead = (t: MentionTarget) => policy.opensPath(t.reader, proposal.workspace, proposal.target_path);
  const readable = found.filter(canRead);
  const cannotRead = found.filter((t) => !canRead(t)).map((t) => t.handle);
  const actor = recipientFor(principal);
  const newly = new Set(reviews.request(proposal.id, readable.map((t) => t.recipient), actor));
  const added = readable.filter((t) => newly.has(t.recipient));
  notifications.add(
    added.map((t) => t.recipient).filter((r) => r !== actor),
    {
      kind: 'review_requested',
      actor: principal.subject,
      actor_type: principal.actorType === 'agent' ? 'agent' : 'human',
      actor_client: principal.actorType === 'agent' ? principal.clientId : null,
      workspace: proposal.workspace,
      page_path: proposal.target_path,
      proposal_id: proposal.id,
      excerpt: proposal.proposed_title,
    },
  );
  return { added, unknown, cannot_read: cannotRead };
}
