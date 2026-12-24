import { randomUUID } from 'node:crypto';
import type { AuditRecord, AuditStore, CommentEvent, CommentService, ProposalEvent, ProposalService } from '@distral/core';
import { EXTENSION_API_VERSION, type AuthPrincipal, type ExtensionEvent, type ExtensionEventType } from '@distral/shared';
import { logger } from '../observability/logger.js';

/**
 * One stream of what happens in Distral, in the extension event format (`ExtensionEvent` from
 * @distral/shared), for anything that sends events out: outgoing webhooks and Slack today, and
 * extension runtimes. Page events come from committed audit records; comment and proposal events
 * from their services. Events carry titles, paths and who acted, never page Markdown.
 */

const PAGE_EVENTS: Record<string, ExtensionEventType> = {
  create: 'page.created',
  update: 'page.updated',
  link: 'page.linked',
  supersede: 'page.linked',
  move: 'page.moved',
  delete: 'page.deleted',
  restore: 'page.restored',
  verify: 'page.verified',
};

const WEB_UI_CLIENT = 'distral-web-ui';

export type EventListener = (event: ExtensionEvent) => void;

function actorOfPrincipal(p: AuthPrincipal): ExtensionEvent['actor'] {
  return { subject: p.subject, client: p.clientId, type: p.actorType === 'agent' ? 'agent' : 'human' };
}

/** Turns a committed audit record about a page into an event, or null when it isn't one. */
export function auditRecordToEvent(record: AuditRecord, title?: string): ExtensionEvent | null {
  if (record.outcome !== 'committed') return null;
  const type = PAGE_EVENTS[record.operation];
  if (!type) return null;
  const pagePath = record.pagePaths[0];
  if (!pagePath) return null;
  return {
    api_version: EXTENSION_API_VERSION,
    id: `evt_${record.id}`,
    type,
    occurred_at: record.timestamp,
    workspace: record.workspace,
    actor: {
      subject: record.subject,
      client: record.client,
      type: record.client === WEB_UI_CLIENT ? 'human' : record.client === 'system' ? 'system' : 'agent',
    },
    data: {
      ...(record.pageIds[0] ? { page_id: record.pageIds[0] } : {}),
      page_path: pagePath,
      ...(title ? { title } : {}),
      ...(record.commitSha ? { commit_sha: record.commitSha } : {}),
      ...(type === 'page.moved' && record.pagePaths[1] ? { previous_path: record.pagePaths[1] } : {}),
      ...(record.summary ? { summary: record.summary.slice(0, 500) } : {}),
    },
  };
}

/** Turns a comment event into `comment.created` or `comment.resolved`; edits and deletes aren't sent. */
export function commentEventToEvent(e: CommentEvent, at = new Date()): ExtensionEvent | null {
  const type: ExtensionEventType | null = e.type === 'created' ? 'comment.created' : e.type === 'resolved' || e.type === 'merged' ? 'comment.resolved' : null;
  if (!type) return null;
  const c = e.comment;
  return {
    api_version: EXTENSION_API_VERSION,
    id: `evt_${randomUUID()}`,
    type,
    occurred_at: at.toISOString(),
    workspace: c.workspace,
    actor: actorOfPrincipal(e.principal),
    data: {
      page_path: c.page_path,
      comment_id: c.id,
      ...(c.proposal_id ? { proposal_id: c.proposal_id } : {}),
      summary: type === 'comment.created' ? c.body.slice(0, 280) : e.type === 'merged' ? 'merged into the page' : 'resolved',
    },
  };
}

export function proposalEventToEvent(e: ProposalEvent, at = new Date()): ExtensionEvent {
  const p = e.proposal;
  return {
    api_version: EXTENSION_API_VERSION,
    id: `evt_${randomUUID()}`,
    type: e.type === 'created' ? 'proposal.created' : 'proposal.resolved',
    occurred_at: at.toISOString(),
    workspace: p.workspace,
    actor: actorOfPrincipal(e.principal),
    data: {
      page_path: p.target_path,
      title: p.proposed_title,
      proposal_id: p.id,
      proposal_status: p.status,
      ...(p.committed_revision ? { commit_sha: p.committed_revision } : {}),
      ...(e.type === 'resolved' && p.resolution_note ? { summary: p.resolution_note.slice(0, 280) } : {}),
    },
  };
}

export class EventSource {
  private readonly listeners = new Set<EventListener>();

  constructor(
    private readonly deps: {
      audit: AuditStore;
      comments: CommentService;
      proposals: ProposalService;
      /** Looks up a page's title, for page events; null when it isn't there (deleted). */
      pageTitle?: (path: string) => Promise<string | null>;
    },
  ) {
    deps.audit.onRecord((record) => {
      if (this.listeners.size === 0 || !PAGE_EVENTS[record.operation] || record.outcome !== 'committed') return;
      const path = record.pagePaths[0];
      const lookup = path && record.operation !== 'delete' && deps.pageTitle ? deps.pageTitle(path).catch(() => null) : Promise.resolve(null);
      void lookup.then((title) => {
        const event = auditRecordToEvent(record, title ?? undefined);
        if (event) this.emit(event);
      });
    });
    deps.comments.onEvent((e) => {
      if (this.listeners.size === 0) return;
      const event = commentEventToEvent(e);
      if (event) this.emit(event);
    });
    deps.proposals.onEvent((e) => {
      if (this.listeners.size === 0) return;
      this.emit(proposalEventToEvent(e));
    });
  }

  subscribe(listener: EventListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** Sends an event to every listener. One that throws is logged; the rest still run. */
  emit(event: ExtensionEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch (err) {
        logger.warn('event listener failed', { type: event.type, error: (err as Error).message });
      }
    }
  }
}
