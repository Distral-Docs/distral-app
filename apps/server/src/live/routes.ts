import { Hono, type Context } from 'hono';
import { streamSSE } from 'hono/streaming';
import { z } from 'zod';
import { DistralError, type AuthPrincipal } from '@distral/shared';
import type { KnowledgeService } from '@distral/core';
import type { PageChangeEvent, PageEventBus } from './events.js';
import { PresenceHub, PresenceLimitError, colorFor, userKey, type PresenceState } from './presence.js';
import { LiveDocError, type LiveDocRegistry } from './doc-room.js';

/** SSE comment cadence; well under the idle timeouts of common proxies and Cloud's router. */
export const LIVE_KEEPALIVE_MS = 25_000;
const WEB_CLIENT = 'distral-web-ui';

export interface LiveDeps {
  knowledge: KnowledgeService;
  presence: PresenceHub;
  events: PageEventBus;
  getPrincipal(c: Context): AuthPrincipal;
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
    page_paths: event.changed_files.filter((f) => f.startsWith('wiki/') && f.endsWith('.md')),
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
 *        events: hello, presence, page_changed; with doc=1 also doc_init, sync, awareness, doc_closed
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
    if (state === 'editing' && !principal.scopes.includes('knowledge:write')) state = 'viewing';
    // Live edits are people's. Agents write through MCP, where human locks are enforced.
    const canEditLive = principal.scopes.includes('knowledge:write') && principal.actorType !== 'agent' && canWriteWorkspace(deps, principal, workspace);
    const wantsDoc = c.req.query('doc') === '1' && Boolean(deps.docs);

    let me;
    try {
      me = deps.presence.join(pageId, {
        subject: principal.subject,
        name: deps.displayName(principal.subject) ?? shortName(principal.subject),
        kind: principal.actorType === 'agent' ? 'agent' : 'human',
        state,
      });
    } catch (err) {
      return errorResponse(c, err);
    }
    const connId = me.conn_id;
    const room = wantsDoc ? await deps.docs!.open(pageId).catch(() => null) : null;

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
      const keepalive = setInterval(() => {
        if (!closed) void stream.write(': keepalive\n\n').catch(() => undefined);
      }, keepaliveMs);

      send('hello', { conn_id: connId, you: me, keepalive_ms: keepaliveMs });
      send('presence', { members: deps.presence.list(pageId) });
      if (room) {
        const messages = room.join(connId, { canWrite: canEditLive, send: (event, data) => send(event, data) });
        send('doc_init', { epoch: room.epoch, base_revision: room.base.revision, can_edit: canEditLive, messages });
      }

      await new Promise<void>((resolve) => stream.onAbort(resolve));
      closed = true;
      clearInterval(keepalive);
      stopPresence();
      stopEvents();
      room?.leave(connId);
      deps.presence.leave(pageId, connId);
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
      return c.json({ messages: room.receive(parsed.data.conn_id, parsed.data.messages) });
    } catch (err) {
      if (err instanceof LiveDocError) {
        const status = err.code === 'READ_ONLY' ? 403 : err.code === 'TOO_LARGE' ? 413 : err.code === 'NOT_JOINED' ? 404 : 400;
        return c.json({ code: err.code, message: err.message }, status);
      }
      throw err;
    }
  });

  return app;
}

function canWriteWorkspace(deps: LiveDeps, principal: AuthPrincipal, workspace: string): boolean {
  try {
    deps.knowledge.policy.assertWorkspaceWrite(principal, workspace);
    return true;
  } catch {
    return false;
  }
}
