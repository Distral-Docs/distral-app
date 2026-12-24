import * as Y from 'yjs';
import * as syncProtocol from 'y-protocols/sync';
import * as awarenessProtocol from 'y-protocols/awareness';
import * as encoding from 'lib0/encoding';
import * as decoding from 'lib0/decoding';
import type { DocInit, LivePageConnection } from './connection';

const MESSAGE_SYNC = 0;
const MESSAGE_AWARENESS = 1;
const REMOTE = Symbol('remote');
/** Origin of edits that came from the server. Anything else is this editor's own. */
export const REMOTE_ORIGIN = REMOTE;

function toB64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

function fromB64(text: string): Uint8Array {
  const bin = atob(text);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** The smallest single splice that turns `from` into `to`, never splitting a surrogate pair. */
export function textSplice(from: string, to: string): { index: number; remove: number; insert: string } | null {
  if (from === to) return null;
  let start = 0;
  const max = Math.min(from.length, to.length);
  while (start < max && from.charCodeAt(start) === to.charCodeAt(start)) start++;
  if (start > 0 && start < from.length && isLow(from.charCodeAt(start))) start--;
  let endFrom = from.length;
  let endTo = to.length;
  while (endFrom > start && endTo > start && from.charCodeAt(endFrom - 1) === to.charCodeAt(endTo - 1)) {
    endFrom--;
    endTo--;
  }
  if (endFrom < from.length && isLow(from.charCodeAt(endFrom))) {
    endFrom++;
    endTo++;
  }
  return { index: start, remove: endFrom - start, insert: to.slice(start, endTo) };
}

function isLow(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}

export interface LiveDocEvents {
  /** The document is in step with the server (first time, and after every reconnect). */
  synced: { canEdit: boolean; baseRevision: string };
  /**
   * The server's copy has another lineage (it lost unsaved state). `doc` is a fresh document; the
   * editor rebinds to it. Unsent local text was carried over as one edit.
   */
  replaced: { doc: Y.Doc };
  closed: { reason: string };
  /** The Git revision the live text stands on changed. */
  base: { revision: string };
  /** A commit from elsewhere couldn't be merged into the live text. */
  conflict: { revision: string };
}

/**
 * The browser's copy of a page's live document, kept in step through a LivePageConnection.
 * Local edits (anything not applied from the server) are sent up; the server's are applied here.
 */
export class LiveDocSync {
  doc: Y.Doc;
  awareness: awarenessProtocol.Awareness;
  epoch: string | null = null;
  canEdit = false;
  synced = false;
  /**
   * Called just before a change from the server is applied, so the editor can first write in any
   * typing it hasn't pushed yet. Otherwise that typing could be overwritten by the server's text.
   */
  beforeRemote: (() => void) | null = null;
  private readonly stops: Array<() => void> = [];
  private readonly listeners = new Map<keyof LiveDocEvents, Set<(e: never) => void>>();

  constructor(private readonly conn: LivePageConnection) {
    this.doc = new Y.Doc();
    this.awareness = new awarenessProtocol.Awareness(this.doc);
    this.attach();
    this.stops.push(
      conn.on('doc_init', (init) => this.onInit(init)),
      conn.on('sync', (m) => this.receive(m, true)),
      conn.on('awareness', (m) => this.receive(m)),
      conn.on('doc_closed', ({ reason }) => this.emit('closed', { reason })),
      conn.on('doc_base', ({ revision }) => this.emit('base', { revision })),
      conn.on('doc_conflict', ({ revision }) => this.emit('conflict', { revision })),
      conn.on('status', ({ connected }) => {
        if (!connected) this.synced = false;
      }),
    );
  }

  on<K extends keyof LiveDocEvents>(event: K, fn: (e: LiveDocEvents[K]) => void): () => void {
    const set = this.listeners.get(event) ?? new Set<(e: never) => void>();
    set.add(fn as (e: never) => void);
    this.listeners.set(event, set);
    return () => set.delete(fn as (e: never) => void);
  }

  get text(): Y.Text {
    return this.doc.getText('body');
  }

  get meta(): Y.Map<unknown> {
    return this.doc.getMap('meta');
  }

  /** Sets what others see of this editor (name, colour, selection). */
  setLocalPresence(state: Record<string, unknown> | null): void {
    this.awareness.setLocalState(state);
  }

  destroy(): void {
    for (const stop of this.stops.splice(0)) stop();
    awarenessProtocol.removeAwarenessStates(this.awareness, [this.doc.clientID], 'local');
    this.awareness.destroy();
    this.doc.destroy();
  }

  private attach(): void {
    this.doc.on('update', (update: Uint8Array, origin: unknown) => {
      if (origin === REMOTE) return;
      const enc = encoding.createEncoder();
      encoding.writeVarUint(enc, MESSAGE_SYNC);
      syncProtocol.writeUpdate(enc, update);
      this.conn.sendDoc([toB64(encoding.toUint8Array(enc))]);
    });
    this.awareness.on('update', ({ added, updated, removed }: { added: number[]; updated: number[]; removed: number[] }, origin: unknown) => {
      if (origin === REMOTE) return;
      const mine = [...added, ...updated, ...removed].filter((id) => id === this.doc.clientID);
      if (mine.length === 0) return;
      this.conn.sendDoc([this.awarenessMessage()]);
    });
  }

  private awarenessMessage(): string {
    const enc = encoding.createEncoder();
    encoding.writeVarUint(enc, MESSAGE_AWARENESS);
    encoding.writeVarUint8Array(enc, awarenessProtocol.encodeAwarenessUpdate(this.awareness, [this.doc.clientID]));
    return toB64(encoding.toUint8Array(enc));
  }

  private onInit(init: DocInit): void {
    this.canEdit = init.can_edit;
    if (this.epoch !== null && this.epoch !== init.epoch) {
      // Another lineage: start a fresh copy so Yjs doesn't merge two copies of the same text.
      const unsent = this.conn.pending ? this.text.toString() : null;
      const local = this.awareness.getLocalState();
      this.awareness.destroy();
      this.doc.destroy();
      this.doc = new Y.Doc();
      this.awareness = new awarenessProtocol.Awareness(this.doc);
      this.attach();
      this.epoch = init.epoch;
      for (const m of init.messages) this.receive(m);
      if (unsent !== null && init.can_edit) {
        const splice = textSplice(this.text.toString(), unsent);
        if (splice) {
          this.doc.transact(() => {
            if (splice.remove) this.text.delete(splice.index, splice.remove);
            if (splice.insert) this.text.insert(splice.index, splice.insert);
          });
        }
      }
      if (local) this.awareness.setLocalState(local);
      this.emit('replaced', { doc: this.doc });
    } else {
      this.epoch = init.epoch;
      for (const m of init.messages) this.receive(m);
      // Our own step 1, so the server sends whatever we're missing, and our cursor again.
      const enc = encoding.createEncoder();
      encoding.writeVarUint(enc, MESSAGE_SYNC);
      syncProtocol.writeSyncStep1(enc, this.doc);
      const out = [toB64(encoding.toUint8Array(enc))];
      if (this.awareness.getLocalState()) out.push(this.awarenessMessage());
      this.conn.sendDoc(out);
    }
    this.synced = true;
    this.emit('synced', { canEdit: init.can_edit, baseRevision: init.base_revision });
  }

  /** `live` is true for changes as they happen, false for the catch-up a (re)connect sends. */
  private receive(message: string, live = false): void {
    const decoder = decoding.createDecoder(fromB64(message));
    const type = decoding.readVarUint(decoder);
    if (type === MESSAGE_SYNC) {
      if (live && this.synced) this.beforeRemote?.();
      const enc = encoding.createEncoder();
      encoding.writeVarUint(enc, MESSAGE_SYNC);
      syncProtocol.readSyncMessage(decoder, enc, this.doc, REMOTE);
      // A viewer answers the server's step 1 with nothing to add; only editors send step 2.
      if (encoding.length(enc) > 1 && this.canEdit) this.conn.sendDoc([toB64(encoding.toUint8Array(enc))]);
    } else if (type === MESSAGE_AWARENESS) {
      awarenessProtocol.applyAwarenessUpdate(this.awareness, decoding.readVarUint8Array(decoder), REMOTE);
    }
  }

  private emit<K extends keyof LiveDocEvents>(event: K, data: LiveDocEvents[K]): void {
    for (const fn of [...(this.listeners.get(event) ?? [])]) fn(data as never);
  }
}
