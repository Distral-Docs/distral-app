import { Hono, type Context } from 'hono';
import { streamSSE } from 'hono/streaming';
import { z } from 'zod';
import { DistralError, isPagePath, type AuthPrincipal } from '@distral/shared';
import type { KnowledgeService } from '@distral/core';
import type { PageChangeEvent, PageEventBus } from './events.js';
import { PresenceHub, PresenceLimitError, colorFor, userKey, type PresenceState } from './presence.js';
import { LiveDocError, type LiveDocRegistry } from './doc-room.js';
import { markdownOf, snapshotFromPage } from './doc-model.js';
import { ConflictError, DevDocsMetadataSchema, PageStatusSchema, PageTypeSchema, PageVisibilitySchema, PropertyValueSchema, TypedRelationSchema } from '@distral/shared';

/** SSE comment cadence; well under the idle timeouts of common proxies and Cloud's router. */
export const LIVE_KEEPALIVE_MS = 25_000;
const WEB_CLIENT = 'distral-web-ui';

export interface LiveDeps {
  knowledge: KnowledgeService;
  presence: PresenceHub;
  events: PageEventBus;
  getPrincipal(c: Context): AuthPrincipal;
  /** Who the request acts as now, or null when their access has ended since it was opened. */
  currentPrincipal(c: Context): Promise<AuthPrincipal | null>;
  /** A person's display name, from the users table. */
  displayName(subject: string): string | null;
  /** Live documents. Without it, streams carry presence only. */
  docs?: LiveDocRegistry;
  keepaliveMs?: number;
}

const StateSchema = z.enum(['viewing', 'editing']);

/** What a connection hears when a page it has open was committed. */
export interface PageChangedMessage {
  page_id: string;
  operation: string;
  revision: string;
  at: string;
  /** wiki/... files the commit touched, so a moved page's new path is known. */
  page_paths: string[];
  by: { name: string; user_key: string; kind: 'human' | 'agent'; color: number; via?: string };
  /** The same person made the change (another tab, or this one saving). */
  by_you: boolean;
}

function shortName(subject: string): string {
  const at = subject.indexOf('@');
  return at > 0 ? subject.slice(0, at) : subject;
}

export function describeChange(
  event: PageChangeEvent,
  pageId: string,
  viewerSubject: string,
  displayName: (subject: string) => string | null,
): PageChangedMessage {
  const who = event.subject ?? event.actor;
  const key = userKey(who);
  const human = event.client === WEB_CLIENT;
  return {
    page_id: pageId,
    operation: event.operation,
    revision: event.revision,
    at: event.at,
    page_paths: event.changed_files.filter(isPagePath),
    by: {
      name: displayName(who) ?? shortName(event.actor),
      user_key: key,
      kind: human ? 'human' : 'agent',
      color: colorFor(key),
      ...(human ? {} : { via: event.client }),
    },
    by_you: who === viewerSubject,
  };
}

/**
 * /api/live: who has a page open, and word the moment it changes.
 *
 * Plain Server-Sent Events down and small POSTs up, rather than WebSockets, so it passes through
 * Distral Cloud's router, the gateway and ordinary reverse proxies with no extra setup.
 *
 *   GET  /pages/:pageId/stream?state=viewing|editing[&doc=1]
 *        events: hello, presence, page_changed, comments_changed; with doc=1 also doc_init, sync, awareness, doc_closed
 *   POST /pages/:pageId/presence {conn_id, state?}     heartbeat, and the viewing/editing switch
 *   POST /pages/:pageId/doc {conn_id, messages[]}      Yjs sync and awareness messages (base64);
 *        answers {messages[]} meant for this connection alone. Counts as a heartbeat.
 *
 * One stream per page carries everything, so a browser tab never holds more than one long-lived
 * connection per page (HTTP/1.1 allows only six per host).
 */
export function createLiveRoutes(deps: LiveDeps): Hono {
  const app = new Hono();
  const keepaliveMs = deps.keepaliveMs ?? LIVE_KEEPALIVE_MS;

  /** The workspace each open connection's page was in when it joined. */
  const workspaces = new Map<string, string>();

  // Live edits are people's. Agents write through MCP, where human locks are enforced.
  const canEditIn = (principal: AuthPrincipal, pageId: string, workspace: string) =>
    principal.scopes.includes('knowledge:write') &&
    principal.actorType !== 'agent' &&
    canWritePage(deps, principal, pageId, workspace);

  /** Whether this request may change the live text: its connection may, and the person still may. */
  const mayWrite = (principal: AuthPrincipal, pageId: string, connId: string, room: { canWrite(connId: string): boolean }) =>
    room.canWrite(connId) && canEditIn(principal, pageId, workspaces.get(connId) ?? '');

  const errorResponse = (c: Context, err: unknown) => {
    if (err instanceof DistralError) return c.json(err.toJSON(), err.httpStatus as 400);
    if (err instanceof PresenceLimitError) return c.json({ code: 'TOO_MANY_CONNECTIONS', message: err.message }, 429);
    throw err;
  };

  app.get('/pages/:pageId/stream', async (c) => {
    const principal = deps.getPrincipal(c);
    const pageId = c.req.param('pageId');
    const stateParam = StateSchema.safeParse(c.req.query('state') ?? 'viewing');
    let state: PresenceState = stateParam.success ? stateParam.data : 'viewing';
    // Opening a page here needs the same rights as reading it. Editing presence needs write.
    let workspace: string;
    try {
      const page = await deps.knowledge.readPage(principal, { page_id: pageId });
      workspace = page.frontmatter.workspace;
    } catch (err) {
      return errorResponse(c, err);
    }
    const canEditLive = canEditIn(principal, pageId, workspace);
    if (state === 'editing' && !canEditLive) state = 'viewing';
    const wantsDoc = c.req.query('doc') === '1' && Boolean(deps.docs);

    let me;
    try {
      me = deps.presence.join(pageId, {
        subject: principal.subject,
        name: deps.displayName(principal.subject) ?? shortName(principal.subject),
        kind: principal.actorType === 'agent' ? 'agent' : 'human',
        state,
        canEdit: canEditLive,
      });
    } catch (err) {
      return errorResponse(c, err);
    }
    const connId = me.conn_id;
    workspaces.set(connId, workspace);
    const room = wantsDoc ? await deps.docs!.open(pageId).catch(() => null) : null;
    // Like Confluence's unpublished changes: readers see that a shared draft is waiting.
    const draft = deps.docs ? await deps.docs.draftInfo(pageId).catch(() => null) : null;

    c.header('Cache-Control', 'no-cache, no-transform');
    c.header('X-Accel-Buffering', 'no');
    return streamSSE(c, async (stream) => {
      let closed = false;
      const send = (event: string, data: unknown) => {
        if (closed) return;
        void stream.writeSSE({ event, data: JSON.stringify(data) }).catch(() => undefined);
      };
      const stopPresence = deps.presence.subscribe(pageId, (members) => send('presence', { members }));
      const stopEvents = deps.events.subscribe((event) => {
        if (!event.page_ids.includes(pageId)) return;
        send('page_changed', describeChange(event, pageId, principal.subject, deps.displayName));
      });
      const stopComments = deps.events.subscribeComments((event) => {
        if (event.page_id === pageId) send('comments_changed', event);
      });
      let end: () => void = () => {};
      const ended = new Promise<void>((resolve) => {
        end = resolve;
      });
      // A stream outlives the request that was checked, so check again: someone removed, signed out
      // or given other access is disconnected, and reconnecting gives them what they may have now.
      const stillAllowed = async () => {
        const now = await deps.currentPrincipal(c);
        if (!now || now.subject !== principal.subject) return false;
        const page = await deps.knowledge.readPage(now, { page_id: pageId });
        return page.frontmatter.workspace === workspace && canEditIn(now, pageId, workspace) === canEditLive;
      };
      const keepalive = setInterval(() => {
        if (closed) return;
        void stream.write(': keepalive\n\n').catch(() => undefined);
        void stillAllowed().then(
          (ok) => ok || end(),
          (err) => {
            // No longer readable (or gone). Anything else is a hiccup; the next check decides.
            if (err instanceof DistralError) end();
          },
        );
      }, keepaliveMs);

      send('hello', { conn_id: connId, you: me, keepalive_ms: keepaliveMs, draft });
      send('presence', { members: deps.presence.list(pageId) });
      if (room) {
        const messages = room.join(connId, {
          canWrite: canEditLive,
          name: me.name,
          send: (event, data) => send(event, data),
        });
        send('doc_init', { epoch: room.epoch, base_revision: room.base.revision, can_edit: canEditLive, messages });
      }

      stream.onAbort(end);
      await ended;
      closed = true;
      clearInterval(keepalive);
      stopPresence();
      stopEvents();
      stopComments();
      room?.leave(connId);
      deps.presence.leave(pageId, connId);
      workspaces.delete(connId);
    });
  });

  app.post('/pages/:pageId/presence', async (c) => {
    const principal = deps.getPrincipal(c);
    const parsed = z
      .object({ conn_id: z.string().min(1).max(64), state: StateSchema.optional() })
      .safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ code: 'VALIDATION_ERROR', message: 'Invalid request' }, 400);
    let state = parsed.data.state;
    if (state === 'editing' && !principal.scopes.includes('knowledge:write')) state = 'viewing';
    const ok = deps.presence.touch(c.req.param('pageId'), parsed.data.conn_id, principal.subject, state);
    // Unknown (expired, or the server restarted): the client opens a new stream.
    if (!ok) return c.json({ code: 'NOT_FOUND', message: 'This live connection has ended.' }, 404);
    return c.body(null, 204);
  });

  app.post('/pages/:pageId/doc', async (c) => {
    const principal = deps.getPrincipal(c);
    const pageId = c.req.param('pageId');
    const parsed = z
      .object({
        conn_id: z.string().min(1).max(64),
        messages: z.array(z.string().max(4 * 1024 * 1024)).min(1).max(200),
      })
      .safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ code: 'VALIDATION_ERROR', message: 'Invalid request' }, 400);
    // The connection must be this person's own; posting also keeps it alive.
    if (!deps.presence.touch(pageId, parsed.data.conn_id, principal.subject)) {
      return c.json({ code: 'NOT_FOUND', message: 'This live connection has ended.' }, 404);
    }
    const room = deps.docs?.get(pageId);
    if (!room) return c.json({ code: 'NOT_FOUND', message: 'This page is not open for live editing.' }, 404);
    try {
      return c.json({ messages: room.receive(parsed.data.conn_id, parsed.data.messages, mayWrite(principal, pageId, parsed.data.conn_id, room)) });
    } catch (err) {
      if (err instanceof LiveDocError) {
        const status = err.code === 'READ_ONLY' ? 403 : err.code === 'TOO_LARGE' ? 413 : err.code === 'NOT_JOINED' ? 404 : 400;
        return c.json({ code: err.code, message: err.message }, status);
      }
      throw err;
    }
  });

  /**
   * Saves the live text to Git. The snapshot is taken here, on the server, so what's committed is
   * exactly one moment of the shared text, and edits made while it saves stay live on top of it.
   * Fields that aren't shared live (properties, relations, review interval) come from the saver.
   */
  app.post('/pages/:pageId/save', async (c) => {
    const principal = deps.getPrincipal(c);
    const pageId = c.req.param('pageId');
    const parsed = z
      .object({
        conn_id: z.string().min(1).max(64),
        change_summary: z.string().max(500).optional(),
        properties: z.record(z.string(), PropertyValueSchema).optional(),
        relations: z.array(TypedRelationSchema).max(200).optional(),
        code_paths: z.array(z.string().min(1).max(260)).max(100).optional(),
        review_interval_days: z.number().int().min(1).max(3650).nullable().optional(),
        visibility: PageVisibilitySchema.optional(),
        dev_docs: DevDocsMetadataSchema.nullable().optional(),
      })
      .safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ code: 'VALIDATION_ERROR', message: 'Invalid request' }, 400);
    if (!deps.presence.touch(pageId, parsed.data.conn_id, principal.subject)) {
      return c.json({ code: 'NOT_FOUND', message: 'This live connection has ended.' }, 404);
    }
    const room = deps.docs?.get(pageId);
    if (!room) return c.json({ code: 'NOT_FOUND', message: 'This page is not open for live editing.' }, 404);
    if (!mayWrite(principal, pageId, parsed.data.conn_id, room)) {
      return c.json({ code: 'READ_ONLY', message: 'You can read this page but not edit it.' }, 403);
    }
    const snapshot = room.snapshot();
    const pageType = PageTypeSchema.safeParse(snapshot.meta.page_type);
    const status = PageStatusSchema.safeParse(snapshot.meta.status);
    if (!pageType.success || !status.success || !snapshot.meta.title.trim()) {
      return c.json({ code: 'VALIDATION_ERROR', message: 'The live page has a missing title or an unknown type or status.' }, 400);
    }
    const others = [...room.editorsSinceBase].filter((n) => n !== deps.displayName(principal.subject));
    const summary =
      parsed.data.change_summary?.trim() ||
      (others.length > 0 ? `Edited live with ${others.join(', ')}` : 'Edited live in the web editor');
    if (room.saving) {
      return c.json(
        { code: 'CONFLICT', message: 'Another editor is already saving this page. Try again in a moment.' },
        409,
      );
    }
    room.saving = snapshot;
    try {
      const page = await deps.knowledge.readPage(principal, { page_id: pageId });
      const res = await deps.knowledge.updatePage(principal, {
        page_path: page.page_path,
        expected_revision: room.base.revision,
        title: snapshot.meta.title,
        page_type: pageType.data,
        status: status.data,
        tags: snapshot.meta.tags,
        content_markdown: markdownOf(snapshot),
        change_summary: summary,
        ...(parsed.data.properties ? { properties: parsed.data.properties } : {}),
        ...(parsed.data.relations ? { relations: parsed.data.relations } : {}),
        ...(parsed.data.code_paths !== undefined ? { code_paths: parsed.data.code_paths } : {}),
        ...(parsed.data.review_interval_days !== undefined ? { review_interval_days: parsed.data.review_interval_days } : {}),
        ...(parsed.data.visibility !== undefined ? { visibility: parsed.data.visibility } : {}),
        ...(parsed.data.dev_docs !== undefined ? { dev_docs: parsed.data.dev_docs } : {}),
        actor: principal.subject,
        client: 'distral-web-ui',
        authorization_basis: { mode: 'user_directed', user_intent_summary: summary },
      });
      // The live text now stands on this commit; anything typed during the save stays live.
      const saved = await deps.knowledge.readPage(principal, { page_id: pageId });
      const ours = saved.revision === res.revision;
      room.setBase(res.revision, ours ? snapshotFromPage(saved) : snapshot);
      await room.flush();
      if (!ours) {
        // Someone committed right behind this save, while the room was ignoring commits.
        room.saving = null;
        await deps.docs!.onPageCommitted(pageId, 'update');
      }
      return c.json(res);
    } catch (err) {
      if (err instanceof ConflictError) {
        return c.json(err.toJSON(), 409);
      }
      return errorResponse(c, err);
    } finally {
      if (room.saving === snapshot) room.saving = null;
    }
  });

  /**
   * Discards the shared draft: the live text goes back to the saved page, for everyone editing it
   * (as Confluence's "revert to last published"). The editor asks first, naming who else typed.
   */
  app.post('/pages/:pageId/discard', async (c) => {
    const principal = deps.getPrincipal(c);
    const pageId = c.req.param('pageId');
    const parsed = z.object({ conn_id: z.string().min(1).max(64) }).safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ code: 'VALIDATION_ERROR', message: 'Invalid request' }, 400);
    if (!deps.presence.touch(pageId, parsed.data.conn_id, principal.subject)) {
      return c.json({ code: 'NOT_FOUND', message: 'This live connection has ended.' }, 404);
    }
    const room = deps.docs?.get(pageId);
    if (!room) return c.body(null, 204);
    if (!mayWrite(principal, pageId, parsed.data.conn_id, room)) {
      return c.json({ code: 'READ_ONLY', message: 'You can read this page but not edit it.' }, 403);
    }
    try {
      const page = await deps.knowledge.readPage(principal, { page_id: pageId });
      room.resetTo(page.revision, snapshotFromPage(page));
      await room.flush();
      return c.body(null, 204);
    } catch (err) {
      return errorResponse(c, err);
    }
  });

  return app;
}

function canWritePage(deps: LiveDeps, principal: AuthPrincipal, pageId: string, workspace: string): boolean {
  const page = deps.knowledge.index.findPageById(pageId);
  if (!page) return false;
  try {
    deps.knowledge.policy.assertWorkspaceWrite(principal, workspace, { page });
    return true;
  } catch {
    return false;
  }
}
