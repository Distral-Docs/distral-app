import { withBase } from '../ui/base-path';
import type { PageChangedMessage, PresenceMember, PresenceState } from './presence-logic';

/** Matches the server's 45s expiry with room to spare. */
export const HEARTBEAT_MS = 20_000;
/**
 * Edits typed within this window go up in one request. Distral Cloud allows 25 requests a second
 * per workspace, so a handful of people typing stay well inside it.
 */
export const SEND_BATCH_MS = 150;
/** Waits between tries to open the stream again after the browser gave up on it. */
export const RETRY_MS = [1_000, 2_000, 4_000, 8_000, 15_000] as const;
/** How long a save waits for a lost connection to come back (a sleeping workspace takes a few seconds). */
export const RECONNECT_WAIT_MS = 15_000;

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
  /** `onError(true)` means the stream is over; otherwise it retries by itself. */
  open(url: string, onEvent: (event: string, data: string) => void, onError: (ended?: boolean) => void): { close(): void };
  post(url: string, body: unknown): Promise<{ status: number; json(): Promise<any> }>;
}

export const browserTransport: LiveTransport = {
  open(url, onEvent, onError) {
    const source = new EventSource(withBase(url), { withCredentials: true });
    for (const name of ['hello', 'presence', 'page_changed', 'comments_changed', 'doc_init', 'sync', 'awareness', 'doc_closed', 'doc_base', 'doc_conflict']) {
      source.addEventListener(name, (e) => onEvent(name, (e as MessageEvent).data as string));
    }
    // The browser retries a dropped stream, but gives up for good when the answer is an error, as
    // while a Cloud workspace wakes up or the server restarts.
    source.onerror = () => onError(source.readyState === EventSource.CLOSED);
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
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private retries = 0;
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
      (ended) => {
        // A new hello brings a new connection id.
        this.connId = null;
        this.emit('status', { connected: false });
        if (ended) this.retryLater();
      },
    );
    this.heartbeat = setInterval(() => void this.beat(), HEARTBEAT_MS);
    return this;
  }

  private retryLater(): void {
    if (this.closed || this.retryTimer) return;
    const wait = RETRY_MS[Math.min(this.retries, RETRY_MS.length - 1)]!;
    this.retries++;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      // A tab nobody is looking at waits, so it doesn't keep a sleeping workspace awake.
      if (typeof document === 'undefined' || !document.hidden) return this.reconnect();
      document.addEventListener('visibilitychange', () => this.reconnect(), { once: true });
    }, wait);
  }

  /** Starts over with a fresh stream, e.g. after the server forgot this connection. */
  reconnect(): void {
    if (this.closed) return;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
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
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.heartbeat = null;
    this.sendTimer = null;
    this.retryTimer = null;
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

  /** Forgets queued edits. They only make sense against a copy of the document the server no longer has. */
  dropQueued(): void {
    this.outbox = [];
  }

  /** Waits for the connection, trying again right away if it was lost. False when it doesn't come back in time. */
  private async connected(ms = RECONNECT_WAIT_MS): Promise<boolean> {
    const deadline = Date.now() + ms;
    if (!this.connId && this.retryTimer) this.reconnect();
    while (!this.connId && !this.closed && Date.now() < deadline) await new Promise((r) => setTimeout(r, 100));
    return this.connId !== null;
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
          // The server forgot this connection. A fresh stream resyncs everything we hold; until then
          // these count as unsent, so nothing typed here is taken for saved.
          this.outbox.unshift(...messages);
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
    if (!(await this.connected())) {
      return { status: 503, body: { code: 'OFFLINE', message: 'Distral can’t be reached right now. Your text is still here; try again in a moment.' } };
    }
    // Every edit typed here must be on the server first, even if it's busy for a moment.
    for (let attempt = 0; attempt < 6; attempt++) {
      await this.flush();
      if (this.outbox.length === 0) break;
      await new Promise((r) => setTimeout(r, this.backoffMs || 300));
    }
    if (this.outbox.length > 0) {
      return { status: 503, body: { code: 'BUSY', message: 'Your latest edits haven’t reached the server yet. Try again in a moment.' } };
    }
    if (!(await this.connected())) {
      return { status: 503, body: { code: 'OFFLINE', message: 'Distral can’t be reached right now. Your text is still here; try again in a moment.' } };
    }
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
      this.retries = 0;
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
