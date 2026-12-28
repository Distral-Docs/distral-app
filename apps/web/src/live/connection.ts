import { withBase } from '../ui/base-path';
import type { PageChangedMessage, PresenceMember, PresenceState } from './presence-logic';

/** Matches the server's 45s expiry with room to spare. */
export const HEARTBEAT_MS = 20_000;
/**
 * Edits typed within this window go up in one request. Distral Cloud allows 25 requests a second
 * per workspace, so a handful of people typing stay well inside it.
 */
export const SEND_BATCH_MS = 150;

/** Live edits not yet saved to Git (like Confluence's unpublished changes). */
export interface DraftInfo {
  editors: string[];
  edited_at: string;
}

export interface DocInit {
  epoch: string;
  base_revision: string;
  can_edit: boolean;
  messages: string[];
}

export interface LiveEvents {
  hello: { conn_id: string; you: PresenceMember; draft?: DraftInfo | null };
  presence: { members: PresenceMember[] };
  page_changed: PageChangedMessage;
  /** Someone wrote, edited, resolved or deleted a comment on the page. */
  comments_changed: { page_id: string; thread_id: string; at: string };
  doc_init: DocInit;
  sync: string;
  awareness: string;
  doc_closed: { reason: string };
  /** The Git revision the live text now stands on (a save landed, or the page followed Git). */
  doc_base: { revision: string };
  /** A commit from elsewhere touched the same lines as unsaved live edits; it wasn't merged. */
  doc_conflict: { revision: string };
  /** Connection state changes: open (hello received), or closed/retrying. */
  status: { connected: boolean };
  /** The server refused live edits from this connection. */
  doc_error: { status: number; code?: string; message?: string };
}

type Listener<K extends keyof LiveEvents> = (data: LiveEvents[K]) => void;

/** What the connection needs from the browser; tests swap it. */
export interface LiveTransport {
  open(url: string, onEvent: (event: string, data: string) => void, onError: () => void): { close(): void };
  post(url: string, body: unknown): Promise<{ status: number; json(): Promise<any> }>;
}

export const browserTransport: LiveTransport = {
  open(url, onEvent, onError) {
    const source = new EventSource(withBase(url), { withCredentials: true });
    for (const name of ['hello', 'presence', 'page_changed', 'comments_changed', 'doc_init', 'sync', 'awareness', 'doc_closed', 'doc_base', 'doc_conflict']) {
      source.addEventListener(name, (e) => onEvent(name, (e as MessageEvent).data as string));
    }
    source.onerror = onError;
    return { close: () => source.close() };
  },
  async post(url, body) {
    const res = await fetch(withBase(url), {
      method: 'POST',
      credentials: 'include',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    return { status: res.status, json: () => res.json() };
  },
};

/**
 * One page's live connection: a single Server-Sent Events stream (presence, page changes and, for
 * editors, the live document) plus batched POSTs up. Presence and the editor share it, so a tab
 * holds one long-lived connection per page.
 */
export class LivePageConnection {
  private readonly listeners = new Map<keyof LiveEvents, Set<Listener<any>>>();
  private stream: { close(): void } | null = null;
  private connId: string | null = null;
  private outbox: string[] = [];
  private sendTimer: ReturnType<typeof setTimeout> | null = null;
  private inFlight: Promise<void> | null = null;
  private heartbeat: ReturnType<typeof setInterval> | null = null;
  private closed = false;
  private state: PresenceState;
  /** Wait before the next send after the server said "too many requests"; doubles up to 8s. */
  private backoffMs = 0;
  private readonly transport: LiveTransport;
  private readonly withDoc: boolean;

  constructor(
    readonly pageId: string,
    opts: { state: PresenceState; doc?: boolean; transport?: LiveTransport },
  ) {
    this.state = opts.state;
    this.transport = opts.transport ?? browserTransport;
    this.withDoc = Boolean(opts.doc);
  }

  get connectionId(): string | null {
    return this.connId;
  }

  on<K extends keyof LiveEvents>(event: K, listener: Listener<K>): () => void {
    const set = this.listeners.get(event) ?? new Set();
    set.add(listener);
    this.listeners.set(event, set);
    return () => set.delete(listener);
  }

  open(): this {
    if (this.closed || this.stream) return this;
    const path = `/api/live/pages/${encodeURIComponent(this.pageId)}/stream?state=${this.state}${this.withDoc ? '&doc=1' : ''}`;
    this.stream = this.transport.open(
      path,
      (event, raw) => this.dispatch(event, raw),
      () => {
        // EventSource retries by itself; a new hello brings a new connection id.
        this.connId = null;
        this.emit('status', { connected: false });
      },
    );
    this.heartbeat = setInterval(() => void this.beat(), HEARTBEAT_MS);
    return this;
  }

  /** Starts over with a fresh stream, e.g. after the server forgot this connection. */
  reconnect(): void {
    if (this.closed) return;
    this.stream?.close();
    this.stream = null;
    if (this.heartbeat) clearInterval(this.heartbeat);
    this.heartbeat = null;
    this.connId = null;
    this.emit('status', { connected: false });
    this.open();
  }

  close(): void {
    this.closed = true;
    this.stream?.close();
    this.stream = null;
    if (this.heartbeat) clearInterval(this.heartbeat);
    if (this.sendTimer) clearTimeout(this.sendTimer);
    this.heartbeat = null;
    this.sendTimer = null;
    this.listeners.clear();
  }

  setState(state: PresenceState): void {
    if (state === this.state) return;
    this.state = state;
    void this.beat(state);
  }

  /** Queues Yjs messages (base64); they go up together within SEND_BATCH_MS. */
  sendDoc(messages: string[]): void {
    if (messages.length === 0 || this.closed) return;
    this.outbox.push(...messages);
    if (!this.sendTimer) this.sendTimer = setTimeout(() => void this.flush(), SEND_BATCH_MS + this.backoffMs);
  }

  /** Whether some edits haven't been accepted by the server yet. */
  get pending(): boolean {
    return this.outbox.length > 0 || this.inFlight !== null;
  }

  /** Sends what's queued now. Resolves once the server has answered. */
  async flush(): Promise<void> {
    if (this.sendTimer) clearTimeout(this.sendTimer);
    this.sendTimer = null;
    if (this.inFlight) {
      await this.inFlight;
      if (this.outbox.length > 0) return this.flush();
      return;
    }
    if (!this.connId || this.outbox.length === 0) return;
    const messages = this.outbox.splice(0, 200);
    const connId = this.connId;
    this.inFlight = (async () => {
      try {
        const res = await this.transport.post(`/api/live/pages/${encodeURIComponent(this.pageId)}/doc`, {
          conn_id: connId,
          messages,
        });
        if (res.status === 200) {
          this.backoffMs = 0;
          const body = (await res.json()) as { messages?: string[] };
          for (const m of body.messages ?? []) this.emit('sync', m);
        } else if (res.status === 429 || res.status === 502 || res.status === 503) {
          // Busy (Cloud's per-workspace limit) or briefly unavailable: keep the edits, send later.
          this.outbox.unshift(...messages);
          this.backoffMs = Math.min(this.backoffMs ? this.backoffMs * 2 : 500, 8_000);
        } else if (res.status === 404) {
          // The server forgot this connection; a fresh stream resyncs everything we hold.
          this.reconnect();
        } else {
          const body = await res.json().catch(() => ({}));
          this.emit('doc_error', { status: res.status, code: body?.code, message: body?.message });
        }
      } catch {
        // Offline: put the messages back; they go with the next batch.
        this.outbox.unshift(...messages);
      } finally {
        this.inFlight = null;
      }
    })();
    await this.inFlight;
    if (this.outbox.length > 0 && this.connId && !this.sendTimer) {
      this.sendTimer = setTimeout(() => void this.flush(), SEND_BATCH_MS + this.backoffMs);
    }
  }

  /**
   * A one-off action on this page's live document (`save`, `discard`), sent after any queued
   * edits so the server acts on everything typed here.
   */
  async action(route: 'save' | 'discard', body: Record<string, unknown> = {}): Promise<{ status: number; body: any }> {
    // Every edit typed here must be on the server first, even if it's busy for a moment.
    for (let attempt = 0; attempt < 6; attempt++) {
      await this.flush();
      if (this.outbox.length === 0) break;
      await new Promise((r) => setTimeout(r, this.backoffMs || 300));
    }
    if (this.outbox.length > 0) {
      return { status: 503, body: { code: 'BUSY', message: 'Your latest edits haven’t reached the server yet. Try again in a moment.' } };
    }
    if (!this.connId) return { status: 0, body: { code: 'OFFLINE', message: 'Not connected to the live page.' } };
    const res = await this.transport.post(`/api/live/pages/${encodeURIComponent(this.pageId)}/${route}`, {
      conn_id: this.connId,
      ...body,
    });
    const parsed = res.status === 204 ? {} : await res.json().catch(() => ({}));
    return { status: res.status, body: parsed };
  }

  private async beat(state?: PresenceState): Promise<void> {
    if (!this.connId) return;
    try {
      const res = await this.transport.post(`/api/live/pages/${encodeURIComponent(this.pageId)}/presence`, {
        conn_id: this.connId,
        ...(state ? { state } : {}),
      });
      if (res.status === 404) this.reconnect();
    } catch {
      // Offline for a moment.
    }
  }

  private dispatch(event: string, raw: string): void {
    let data: unknown;
    try {
      data = JSON.parse(raw);
    } catch {
      return;
    }
    if (event === 'hello') {
      const hello = data as LiveEvents['hello'];
      this.connId = hello.conn_id;
      // A reconnect opens with the state the page started with; restate the current one.
      if (hello.you?.state !== this.state) void this.beat(this.state);
      this.emit('status', { connected: true });
      if (this.outbox.length > 0 && !this.sendTimer) this.sendTimer = setTimeout(() => void this.flush(), SEND_BATCH_MS);
    }
    this.emit(event as keyof LiveEvents, data as never);
  }

  private emit<K extends keyof LiveEvents>(event: K, data: LiveEvents[K]): void {
    for (const listener of [...(this.listeners.get(event) ?? [])]) {
      try {
        listener(data);
      } catch (err) {
        console.error('live listener failed', err);
      }
    }
  }
}
