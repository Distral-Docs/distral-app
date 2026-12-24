import { createHash, randomUUID } from 'node:crypto';

export type PresenceState = 'viewing' | 'editing';

/** One open connection to a page, as other people on that page see it. */
export interface PresenceMember {
  conn_id: string;
  /** A stable, non-reversible key for the person, so several tabs collapse to one face. */
  user_key: string;
  name: string;
  kind: 'human' | 'agent';
  state: PresenceState;
  /** Index into the client's palette (0-7), the same for a person everywhere. */
  color: number;
  joined_at: string;
}

interface Connection extends PresenceMember {
  subject: string;
  lastSeen: number;
  canEdit: boolean;
}

export type PresenceListener = (members: PresenceMember[]) => void;

export const PRESENCE_COLORS = 8;
/** A connection that hasn't been heard from for this long is dropped. Clients beat every 20s. */
export const PRESENCE_TTL_MS = 45_000;
export const MAX_CONNECTIONS_PER_PAGE = 50;
export const MAX_CONNECTIONS_TOTAL = 5_000;

export class PresenceLimitError extends Error {}

export function userKey(subject: string): string {
  return createHash('sha256').update(`distral-presence:${subject}`).digest('hex').slice(0, 16);
}

export function colorFor(key: string): number {
  return Number.parseInt(key.slice(0, 8), 16) % PRESENCE_COLORS;
}

/**
 * Who has each page open, kept in memory. A Distral server is one process per wiki (one container
 * per Cloud workspace), so in-memory is the whole truth; after a restart clients reconnect and
 * rejoin on their own.
 */
export class PresenceHub {
  private readonly rooms = new Map<string, Map<string, Connection>>();
  private readonly listeners = new Map<string, Set<PresenceListener>>();
  private total = 0;
  private readonly ttlMs: number;
  private readonly now: () => number;
  private sweeper: ReturnType<typeof setInterval> | null = null;

  constructor(opts: { ttlMs?: number; now?: () => number; sweepEveryMs?: number } = {}) {
    this.ttlMs = opts.ttlMs ?? PRESENCE_TTL_MS;
    this.now = opts.now ?? Date.now;
    if (opts.sweepEveryMs !== 0) {
      this.sweeper = setInterval(() => this.sweep(), opts.sweepEveryMs ?? 15_000);
      this.sweeper.unref?.();
    }
  }

  join(
    pageId: string,
    who: { subject: string; name: string; kind: 'human' | 'agent'; state: PresenceState; canEdit?: boolean },
  ): PresenceMember {
    const room = this.rooms.get(pageId) ?? new Map<string, Connection>();
    if (room.size >= MAX_CONNECTIONS_PER_PAGE || this.total >= MAX_CONNECTIONS_TOTAL) {
      throw new PresenceLimitError('Too many people have this page open right now.');
    }
    const canEdit = who.canEdit ?? true;
    const key = userKey(who.subject);
    const conn: Connection = {
      conn_id: randomUUID(),
      user_key: key,
      name: who.name,
      kind: who.kind,
      state: who.state === 'editing' && !canEdit ? 'viewing' : who.state,
      color: colorFor(key),
      joined_at: new Date(this.now()).toISOString(),
      subject: who.subject,
      lastSeen: this.now(),
      canEdit,
    };
    room.set(conn.conn_id, conn);
    this.rooms.set(pageId, room);
    this.total++;
    this.notify(pageId);
    return publicMember(conn);
  }

  /** Refreshes a connection and optionally changes its state. Only its own subject may. */
  touch(pageId: string, connId: string, subject: string, state?: PresenceState): boolean {
    const conn = this.rooms.get(pageId)?.get(connId);
    if (!conn || conn.subject !== subject) return false;
    conn.lastSeen = this.now();
    const nextState = state === 'editing' && !conn.canEdit ? 'viewing' : state;
    if (nextState && nextState !== conn.state) {
      conn.state = nextState;
      this.notify(pageId);
    }
    return true;
  }

  leave(pageId: string, connId: string): void {
    const room = this.rooms.get(pageId);
    if (!room?.delete(connId)) return;
    this.total--;
    if (room.size === 0) this.rooms.delete(pageId);
    this.notify(pageId);
  }

  list(pageId: string): PresenceMember[] {
    return [...(this.rooms.get(pageId)?.values() ?? [])].map(publicMember);
  }

  subscribe(pageId: string, listener: PresenceListener): () => void {
    const set = this.listeners.get(pageId) ?? new Set<PresenceListener>();
    set.add(listener);
    this.listeners.set(pageId, set);
    return () => {
      set.delete(listener);
      if (set.size === 0) this.listeners.delete(pageId);
    };
  }

  /** Drops connections that stopped beating (a laptop closed mid-edit never says goodbye). */
  sweep(): void {
    const cutoff = this.now() - this.ttlMs;
    for (const [pageId, room] of this.rooms) {
      let changed = false;
      for (const [id, conn] of room) {
        if (conn.lastSeen < cutoff) {
          room.delete(id);
          this.total--;
          changed = true;
        }
      }
      if (room.size === 0) this.rooms.delete(pageId);
      if (changed) this.notify(pageId);
    }
  }

  get connectionCount(): number {
    return this.total;
  }

  close(): void {
    if (this.sweeper) clearInterval(this.sweeper);
    this.sweeper = null;
  }

  private notify(pageId: string): void {
    const set = this.listeners.get(pageId);
    if (!set) return;
    const members = this.list(pageId);
    for (const listener of [...set]) listener(members);
  }
}

function publicMember(conn: Connection): PresenceMember {
  const { subject: _subject, lastSeen: _lastSeen, canEdit: _canEdit, ...rest } = conn;
  return { ...rest };
}
