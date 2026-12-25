import { randomUUID } from 'node:crypto';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import * as Y from 'yjs';
import * as syncProtocol from 'y-protocols/sync';
import * as awarenessProtocol from 'y-protocols/awareness';
import * as encoding from 'lib0/encoding';
import * as decoding from 'lib0/decoding';
import { logger } from '../observability/logger.js';
import { reconcileMarkdownThreeWay } from '@distral/core';
import { applySnapshot, readSnapshot, sameSnapshot, snapshotFromPage, type LiveMeta, type LiveSnapshot } from './doc-model.js';

/** Message framing, the same as y-websocket's, so standard Yjs providers' logic carries over. */
export const MESSAGE_SYNC = 0;
export const MESSAGE_AWARENESS = 1;

/** A live body larger than this stops taking edits (about 30 times the largest page in tests). */
export const MAX_LIVE_BODY_CHARS = 2_000_000;
/** A room nobody has open is saved and let go after this long. */
export const ROOM_IDLE_MS = 60_000;
/** Live state is written to disk this long after the last edit. */
export const PERSIST_DEBOUNCE_MS = 1_500;

const PAGE_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;

export class LiveDocError extends Error {
  constructor(
    readonly code: 'READ_ONLY' | 'TOO_LARGE' | 'BAD_MESSAGE' | 'NOT_JOINED',
    message: string,
  ) {
    super(message);
  }
}

export interface LoadedPage {
  revision: string;
  page_path: string;
  workspace: string;
  content_markdown: string;
  frontmatter: { title: string; page_type: string; status: string; tags: string[] };
}

export interface PageLoader {
  /** The page as Git has it now, or null when it's gone. */
  load(pageId: string): Promise<LoadedPage | null>;
}

interface Member {
  canWrite: boolean;
  /** The person behind the connection, credited when the live text is saved. */
  name?: string;
  send: (event: 'sync' | 'awareness' | 'doc_closed' | 'doc_base' | 'doc_conflict', data: unknown) => void;
  /** Yjs client ids this connection has announced in awareness. */
  clientIds: Set<number>;
}

interface Base {
  revision: string;
  snapshot: LiveSnapshot;
}

interface Saved {
  update: Uint8Array;
  base: Base;
  epoch: string;
  editors: string[];
  editedAt: number;
}

/** What a page's shared draft looks like from outside the editor. */
export interface DraftInfo {
  /** People who typed into it since the page was last saved. */
  editors: string[];
  edited_at: string;
}

function savedBase(room: LiveDocRoom) {
  return { ...room.base, epoch: room.epoch, editors: [...room.editorsSinceBase], edited_at: room.lastEditAt };
}

const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64');

/**
 * One page's live document. Edits arrive as Yjs messages from connections, are applied once and
 * fanned out to everyone else on the page. `base` is the Git revision the live document grew from;
 * the document is dirty while it differs from that revision's text.
 */
export class LiveDocRoom {
  readonly doc = new Y.Doc({ gc: true });
  readonly awareness = new awarenessProtocol.Awareness(this.doc);
  private readonly members = new Map<string, Member>();
  private persistTimer: ReturnType<typeof setTimeout> | null = null;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  tooLarge = false;
  /** The snapshot a live save is committing right now; its own commit isn't news to merge. */
  saving: LiveSnapshot | null = null;
  private disposed = false;
  /** Who has typed into the live text since it last reached Git. */
  readonly editorsSinceBase = new Set<string>();
  /** When the live text last changed. */
  lastEditAt = Date.now();

  constructor(
    readonly pageId: string,
    public base: Base,
    /**
     * Identifies this document's lineage. A client holding a copy from another lineage (say the
     * server lost unsaved state) must start a fresh copy, or Yjs would merge two unrelated copies of
     * the same text into duplicates.
     */
    public epoch: string,
    private readonly hooks: { persist(room: LiveDocRoom): Promise<void>; idle(room: LiveDocRoom): void },
  ) {
    // The server's own awareness state is never shown.
    this.awareness.setLocalState(null);
    this.doc.on('update', (update: Uint8Array, origin: unknown) => {
      const encoder = encoding.createEncoder();
      encoding.writeVarUint(encoder, MESSAGE_SYNC);
      syncProtocol.writeUpdate(encoder, update);
      this.broadcast('sync', b64(encoding.toUint8Array(encoder)), origin);
      this.lastEditAt = Date.now();
      this.schedulePersist();
    });
    this.awareness.on(
      'update',
      ({ added, updated, removed }: { added: number[]; updated: number[]; removed: number[] }, origin: unknown) => {
        const member = typeof origin === 'string' ? this.members.get(origin) : undefined;
        if (member) {
          for (const id of added) member.clientIds.add(id);
          for (const id of removed) member.clientIds.delete(id);
        }
        const changed = [...added, ...updated, ...removed];
        if (changed.length === 0) return;
        const encoder = encoding.createEncoder();
        encoding.writeVarUint(encoder, MESSAGE_AWARENESS);
        encoding.writeVarUint8Array(encoder, awarenessProtocol.encodeAwarenessUpdate(this.awareness, changed));
        this.broadcast('awareness', b64(encoding.toUint8Array(encoder)), origin);
      },
    );
  }

  get memberCount(): number {
    return this.members.size;
  }

  get isDisposed(): boolean {
    return this.disposed;
  }

  /** Whether this connection may change the live text. */
  canWrite(connId: string): boolean {
    return this.members.get(connId)?.canWrite === true;
  }

  /** Whether anyone besides this connection has the live document open. */
  hasOthers(connId: string): boolean {
    for (const id of this.members.keys()) if (id !== connId) return true;
    return false;
  }

  snapshot(): LiveSnapshot {
    return readSnapshot(this.doc);
  }

  isDirty(): boolean {
    return !sameSnapshot(this.snapshot(), this.base.snapshot);
  }

  /** Adds a connection and returns the messages that bring a fresh client up to date. */
  join(connId: string, member: Omit<Member, 'clientIds'>): string[] {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
    this.members.set(connId, { ...member, clientIds: new Set() });
    const step1 = encoding.createEncoder();
    encoding.writeVarUint(step1, MESSAGE_SYNC);
    syncProtocol.writeSyncStep1(step1, this.doc);
    const step2 = encoding.createEncoder();
    encoding.writeVarUint(step2, MESSAGE_SYNC);
    syncProtocol.writeSyncStep2(step2, this.doc);
    const out = [b64(encoding.toUint8Array(step1)), b64(encoding.toUint8Array(step2))];
    const states = [...this.awareness.getStates().keys()];
    if (states.length > 0) {
      const aw = encoding.createEncoder();
      encoding.writeVarUint(aw, MESSAGE_AWARENESS);
      encoding.writeVarUint8Array(aw, awarenessProtocol.encodeAwarenessUpdate(this.awareness, states));
      out.push(b64(encoding.toUint8Array(aw)));
    }
    return out;
  }

  leave(connId: string): void {
    const member = this.members.get(connId);
    if (!member) return;
    this.members.delete(connId);
    if (member.clientIds.size > 0) {
      awarenessProtocol.removeAwarenessStates(this.awareness, [...member.clientIds], connId);
    }
    if (this.members.size === 0) {
      this.idleTimer = setTimeout(() => this.hooks.idle(this), ROOM_IDLE_MS);
      this.idleTimer.unref?.();
    }
  }

  /**
   * Applies a batch of messages from one connection; returns the replies for it alone. `mayWrite`
   * is the person's access now, which can have dropped since the connection joined.
   */
  receive(connId: string, messages: string[], mayWrite = true): string[] {
    const member = this.members.get(connId);
    if (!member) throw new LiveDocError('NOT_JOINED', 'This live connection has ended.');
    const replies: string[] = [];
    for (const raw of messages) {
      const bytes = new Uint8Array(Buffer.from(raw, 'base64'));
      const decoder = decoding.createDecoder(bytes);
      let type: number;
      try {
        type = decoding.readVarUint(decoder);
      } catch {
        throw new LiveDocError('BAD_MESSAGE', 'Unreadable live message.');
      }
      if (type === MESSAGE_SYNC) {
        const syncType = peekVarUint(bytes, decoder.pos);
        const writes = syncType === syncProtocol.messageYjsSyncStep2 || syncType === syncProtocol.messageYjsUpdate;
        if (writes && !(member.canWrite && mayWrite)) throw new LiveDocError('READ_ONLY', 'You can read this page but not edit it.');
        if (writes && this.tooLarge) throw new LiveDocError('TOO_LARGE', 'This page is too large to edit live.');
        const encoder = encoding.createEncoder();
        encoding.writeVarUint(encoder, MESSAGE_SYNC);
        try {
          syncProtocol.readSyncMessage(decoder, encoder, this.doc, connId);
        } catch (err) {
          throw new LiveDocError('BAD_MESSAGE', `Unreadable live edit: ${(err as Error).message}`);
        }
        if (encoding.length(encoder) > 1) replies.push(b64(encoding.toUint8Array(encoder)));
        if (writes && member.name && this.isDirty()) this.editorsSinceBase.add(member.name);
        if (writes && this.doc.getText('body').length > MAX_LIVE_BODY_CHARS) {
          this.tooLarge = true;
          logger.warn('live document over size limit; further edits refused', { page_id: this.pageId });
        }
      } else if (type === MESSAGE_AWARENESS) {
        try {
          awarenessProtocol.applyAwarenessUpdate(this.awareness, decoding.readVarUint8Array(decoder), connId);
        } catch {
          throw new LiveDocError('BAD_MESSAGE', 'Unreadable cursor update.');
        }
      } else {
        throw new LiveDocError('BAD_MESSAGE', `Unknown live message type ${type}.`);
      }
    }
    return replies;
  }

  /** Moves the live document to a new Git revision's text, as small edits. */
  resetTo(revision: string, snapshot: LiveSnapshot, origin: unknown = 'git'): void {
    applySnapshot(this.doc, snapshot, origin);
    this.tooLarge = false;
    this.setBase(revision, snapshot);
  }

  /** Records the Git revision the live text now stands on, and tells the editors. */
  setBase(revision: string, snapshot: LiveSnapshot): void {
    const changed = revision !== this.base.revision;
    this.base = { revision, snapshot };
    if (!this.isDirty()) this.editorsSinceBase.clear();
    if (changed) for (const member of this.members.values()) member.send('doc_base', { revision });
  }

  /** Tells the editors that a commit couldn't be combined with the live text. */
  notifyConflict(revision: string): void {
    for (const member of this.members.values()) member.send('doc_conflict', { revision });
  }

  close(reason: string): void {
    for (const member of this.members.values()) member.send('doc_closed', { reason });
    this.dispose();
  }

  dispose(): void {
    this.disposed = true;
    if (this.persistTimer) clearTimeout(this.persistTimer);
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.persistTimer = null;
    this.idleTimer = null;
    this.members.clear();
    this.awareness.destroy();
    this.doc.destroy();
  }

  async flush(): Promise<void> {
    if (this.persistTimer) {
      clearTimeout(this.persistTimer);
      this.persistTimer = null;
    }
    await this.hooks.persist(this);
  }

  private schedulePersist(): void {
    if (this.persistTimer) return;
    this.persistTimer = setTimeout(() => {
      this.persistTimer = null;
      void this.hooks.persist(this).catch((err) => logger.warn('live document save failed', { err, page_id: this.pageId }));
    }, PERSIST_DEBOUNCE_MS);
    this.persistTimer.unref?.();
  }

  private broadcast(event: 'sync' | 'awareness', data: string, origin: unknown): void {
    for (const [id, member] of this.members) {
      if (id !== origin) member.send(event, data);
    }
  }
}

function peekVarUint(bytes: Uint8Array, pos: number): number {
  const d = decoding.createDecoder(bytes);
  d.pos = pos;
  try {
    return decoding.readVarUint(d);
  } catch {
    return -1;
  }
}

/**
 * Every page's live document, loaded when someone opens it to edit and let go a minute after the
 * last person leaves. Live state is kept on disk under `dir`, so a restart never loses edits that
 * haven't reached Git yet.
 */
export class LiveDocRegistry {
  private readonly rooms = new Map<string, LiveDocRoom>();
  private readonly loading = new Map<string, Promise<LiveDocRoom | null>>();
  private readonly persistChains = new Map<string, Promise<void>>();

  constructor(
    private readonly dir: string,
    private readonly pages: PageLoader,
  ) {}

  get(pageId: string): LiveDocRoom | undefined {
    return this.rooms.get(pageId);
  }

  get roomCount(): number {
    return this.rooms.size;
  }

  /**
   * The page's shared draft: live edits not yet saved to Git, whether or not anyone has the editor
   * open. Null when there is none.
   */
  async draftInfo(pageId: string): Promise<DraftInfo | null> {
    if (!PAGE_ID.test(pageId)) return null;
    const room = this.rooms.get(pageId);
    if (room) {
      return room.isDirty()
        ? { editors: [...room.editorsSinceBase], edited_at: new Date(room.lastEditAt).toISOString() }
        : null;
    }
    const saved = await this.readSaved(pageId);
    if (!saved) return null;
    return { editors: saved.editors, edited_at: new Date(saved.editedAt).toISOString() };
  }

  /** The room for a page, loading it from disk or Git. Null when the page is gone. */
  async open(pageId: string): Promise<LiveDocRoom | null> {
    if (!PAGE_ID.test(pageId)) return null;
    const loaded = this.rooms.get(pageId);
    if (loaded) return loaded;
    const pending = this.loading.get(pageId);
    if (pending) return pending;
    const promise = this.load(pageId).finally(() => this.loading.delete(pageId));
    this.loading.set(pageId, promise);
    return promise;
  }

  /**
   * A commit touched this page. A room with no unsaved live edits follows Git at once (an agent's
   * write appears in everyone's editor). A room with live edits keeps them; combining the two is
   * the next milestone's job, and the editors already see the page-changed notice.
   */
  async onPageCommitted(pageId: string, operation: string): Promise<void> {
    const room = this.rooms.get(pageId);
    if (!room) return;
    if (operation === 'delete') {
      room.close('deleted');
      this.rooms.delete(pageId);
      await this.enqueuePersist(pageId, () => this.remove(pageId));
      return;
    }
    const page = await this.pages.load(pageId);
    if (!page) return;
    if (page.revision === room.base.revision) return;
    const committed = snapshotFromPage(page);
    if (room.saving) {
      // A live save is committing; its handler records the new base. Commits are serialized, so
      // a commit from elsewhere in between would have failed that save's revision check.
      return;
    }
    if (sameSnapshot(room.snapshot(), committed)) {
      // Someone saved exactly what's live (a co-editor's Save): the live text now stands on it.
      room.setBase(page.revision, committed);
      await room.flush();
    } else if (!room.isDirty()) {
      room.resetTo(page.revision, committed);
      await room.flush();
    } else {
      // Unsaved live edits and a commit from elsewhere (an agent over MCP, an import): combine
      // them, section by section, as proposals are. If they touch the same lines, the live text is
      // left as it is and the editors are told to compare when they save.
      if (this.mergeCommit(room, page)) await room.flush();
      else room.notifyConflict(page.revision);
    }
  }

  /** Brings a commit from elsewhere into a room with unsaved edits. False when they overlap. */
  private mergeCommit(room: LiveDocRoom, page: LoadedPage): boolean {
    const committed = snapshotFromPage(page);
    const merged = mergeIntoLive(room.base, room.snapshot(), committed, page.page_path, page.revision);
    if (!merged) return false;
    applySnapshot(room.doc, merged, 'git');
    room.setBase(page.revision, committed);
    return true;
  }

  /** Saves every room with unsaved live edits and lets them go. Synchronous, for shutdown. */
  closeAll(): void {
    for (const room of this.rooms.values()) {
      try {
        if (room.isDirty()) {
          const files = this.files(room.pageId);
          fsSync.mkdirSync(this.dir, { recursive: true });
          fsSync.writeFileSync(files.update, Buffer.from(Y.encodeStateAsUpdate(room.doc)));
          fsSync.writeFileSync(files.base, JSON.stringify(savedBase(room)));
        }
      } catch (err) {
        logger.warn('live document save failed at shutdown', { err, page_id: room.pageId });
      }
      room.dispose();
    }
    this.rooms.clear();
  }

  private async load(pageId: string): Promise<LiveDocRoom | null> {
    const page = await this.pages.load(pageId);
    if (!page) return null;
    const room = new LiveDocRoom(pageId, { revision: page.revision, snapshot: snapshotFromPage(page) }, randomUUID(), {
      persist: (r) => this.persist(r),
      idle: (r) => void this.unload(r),
    });
    const saved = await this.readSaved(pageId);
    if (saved) {
      try {
        Y.applyUpdate(room.doc, saved.update, 'disk');
        room.base = saved.base;
        room.epoch = saved.epoch;
        for (const name of saved.editors) room.editorsSinceBase.add(name);
        room.lastEditAt = saved.editedAt;
      } catch (err) {
        logger.warn('unreadable saved live document; starting from Git', { err, page_id: pageId });
      }
    }
    // Saved state that matches its own base has nothing unsaved: follow Git.
    if (!saved || !room.isDirty()) {
      room.resetTo(page.revision, snapshotFromPage(page), 'git');
    } else if (room.base.revision !== page.revision) {
      // The page was committed to while nobody had this draft open. If the two overlap, the draft
      // keeps its old base, and saving it asks the person to compare.
      this.mergeCommit(room, page);
    }
    this.rooms.set(pageId, room);
    return room;
  }

  private async unload(room: LiveDocRoom): Promise<void> {
    if (room.memberCount > 0 || this.rooms.get(room.pageId) !== room) return;
    this.rooms.delete(room.pageId);
    await room.flush().catch((err) => logger.warn('live document save failed', { err, page_id: room.pageId }));
    room.dispose();
  }

  private files(pageId: string) {
    return {
      update: path.join(this.dir, `${pageId}.ydoc`),
      base: path.join(this.dir, `${pageId}.base.json`),
    };
  }

  private enqueuePersist(pageId: string, task: () => Promise<void>): Promise<void> {
    const prev = this.persistChains.get(pageId) ?? Promise.resolve();
    const next = prev.catch(() => {}).then(task);
    const tracked = next.finally(() => {
      if (this.persistChains.get(pageId) === tracked) {
        this.persistChains.delete(pageId);
      }
    });
    this.persistChains.set(pageId, tracked);
    return next;
  }

  private async persist(room: LiveDocRoom): Promise<void> {
    await this.enqueuePersist(room.pageId, async () => {
      if (room.isDisposed) return;
      const files = this.files(room.pageId);
      if (!room.isDirty()) {
        await this.remove(room.pageId);
        return;
      }
      await fs.mkdir(this.dir, { recursive: true });
      await writeAtomic(files.update, Buffer.from(Y.encodeStateAsUpdate(room.doc)));
      await writeAtomic(files.base, Buffer.from(JSON.stringify(savedBase(room))));
    });
  }

  private async readSaved(pageId: string): Promise<Saved | null> {
    const files = this.files(pageId);
    try {
      const [update, base] = await Promise.all([fs.readFile(files.update), fs.readFile(files.base, 'utf8')]);
      const parsed = JSON.parse(base) as Base & { epoch?: string };
      if (typeof parsed?.revision !== 'string' || typeof parsed?.snapshot?.body !== 'string') return null;
      const extra = parsed as { editors?: unknown; edited_at?: unknown };
      return {
        update: new Uint8Array(update),
        base: { revision: parsed.revision, snapshot: parsed.snapshot },
        epoch: typeof parsed.epoch === 'string' ? parsed.epoch : randomUUID(),
        editors: Array.isArray(extra.editors) ? extra.editors.map(String).slice(0, 50) : [],
        editedAt: typeof extra.edited_at === 'number' ? extra.edited_at : Date.now(),
      };
    } catch {
      return null;
    }
  }

  private async remove(pageId: string): Promise<void> {
    const files = this.files(pageId);
    await Promise.all([fs.rm(files.update, { force: true }), fs.rm(files.base, { force: true })]);
  }
}

async function writeAtomic(file: string, data: Buffer): Promise<void> {
  const tmp = `${file}.${process.pid}.${randomUUID()}.tmp`;
  try {
    await fs.writeFile(tmp, data);
    await fs.rename(tmp, file);
  } catch (err) {
    await fs.rm(tmp, { force: true }).catch(() => {});
    throw err;
  }
}

/**
 * Combines a commit from elsewhere with unsaved live edits, both grown from `base`. Null when they
 * changed the same lines. Fields: the commit's value wins only where the live text left it alone.
 */
export function mergeIntoLive(
  base: { revision: string; snapshot: LiveSnapshot },
  live: LiveSnapshot,
  committed: LiveSnapshot,
  filePath: string,
  committedRevision: string,
): LiveSnapshot | null {
  const result = reconcileMarkdownThreeWay({
    baseBody: base.snapshot.body,
    currentBody: committed.body,
    incomingBody: live.body,
    filePath,
    baseRevision: base.revision,
    currentRevision: committedRevision,
  });
  if (result.status !== 'clean_merge') return null;
  const pick = <K extends keyof LiveMeta>(key: K): LiveMeta[K] => {
    const liveChanged = JSON.stringify(live.meta[key]) !== JSON.stringify(base.snapshot.meta[key]);
    return liveChanged ? live.meta[key] : committed.meta[key];
  };
  // The reconciler writes a trailing newline; keep the live text's own ending.
  const body = live.body.endsWith('\n') ? result.proposed_markdown : result.proposed_markdown.replace(/\n$/, '');
  return {
    body,
    meta: {
      title: pick('title'),
      has_title_heading: pick('has_title_heading'),
      page_type: pick('page_type'),
      status: pick('status'),
      tags: pick('tags'),
    },
  };
}
