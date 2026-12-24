import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import * as Y from 'yjs';
import type { LivePageConnection } from './connection';
import { LiveDocSync, REMOTE_ORIGIN, textSplice } from './live-doc';
import { createCaretKeeper } from './caret';

/** The editor fields that are shared live. Everything else stays local until Save. */
export interface LiveFields {
  title: string;
  body: string;
  pageType: string;
  status: string;
  tags: string[];
}

export interface RemoteCursor {
  key: string;
  name: string;
  color: number;
  /** Character offsets into the live body. */
  anchor: number;
  head: number;
}

export interface LiveEditorState {
  /** Bound to the live document: others' edits appear as they type. */
  active: boolean;
  canEdit: boolean;
  /** Other editors' cursors, with offsets into the body. */
  cursors: RemoteCursor[];
  /** Tells others where this editor's caret is, as offsets into the body (null when not in it). */
  setCursor(range: { anchor: number; head: number } | null): void;
  /** A commit the server couldn't merge into the live text (someone changed the same lines). */
  conflictRevision: string | null;
}

const LOCAL = 'local-editor';

function readFields(doc: Y.Doc): LiveFields {
  const meta = doc.getMap<unknown>('meta');
  const tags = meta.get('tags');
  return {
    title: String(meta.get('title') ?? ''),
    body: doc.getText('body').toString(),
    pageType: String(meta.get('page_type') ?? 'note'),
    status: String(meta.get('status') ?? 'active'),
    tags: Array.isArray(tags) ? tags.map(String) : [],
  };
}

function absolute(doc: Y.Doc, json: unknown): number | null {
  if (!json || typeof json !== 'object') return null;
  try {
    const pos = Y.createAbsolutePositionFromRelativePosition(Y.createRelativePositionFromJSON(json), doc);
    return pos ? pos.index : null;
  } catch {
    return null;
  }
}

function sameTags(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((t, i) => t === b[i]);
}

/** Writes local field values into the live document as small edits. */
function pushLocal(doc: Y.Doc, local: LiveFields): void {
  const current = readFields(doc);
  doc.transact(() => {
    const splice = textSplice(current.body, local.body);
    if (splice) {
      const text = doc.getText('body');
      if (splice.remove) text.delete(splice.index, splice.remove);
      if (splice.insert) text.insert(splice.index, splice.insert);
    }
    const meta = doc.getMap<unknown>('meta');
    if (current.title !== local.title) meta.set('title', local.title);
    if (current.pageType !== local.pageType) meta.set('page_type', local.pageType);
    if (current.status !== local.status) meta.set('status', local.status);
    if (!sameTags(current.tags, local.tags)) meta.set('tags', [...local.tags]);
  }, LOCAL);
}

/**
 * Binds the editor's fields to the page's live document. Remote edits arrive through `onRemote`
 * (the editor sets its state from them); local edits are pushed whenever `local` changes.
 */
export function useLiveEditor(
  connection: LivePageConnection | null,
  local: LiveFields,
  opts: {
    /** True while the editor still shows exactly what it loaded (nothing typed, no draft restored). */
    pristine: boolean;
    onRemote(next: LiveFields): void;
    onBase(revision: string): void;
    me: { name: string; color: number; key: string } | null;
  },
): LiveEditorState {
  const [sync, setSync] = useState<LiveDocSync | null>(null);
  const [active, setActive] = useState(false);
  const [canEdit, setCanEdit] = useState(false);
  const [cursors, setCursors] = useState<RemoteCursor[]>([]);
  const [conflictRevision, setConflictRevision] = useState<string | null>(null);
  const optsRef = useRef(opts);
  optsRef.current = opts;
  const localRef = useRef(local);
  localRef.current = local;
  // Renders so far, and the render at which the server's text was last handed to the editor.
  // Until the editor renders again, `local` is older than that text and mustn't be pushed.
  const renders = useRef(0);
  renders.current += 1;
  const remoteAt = useRef(-1);
  const caretKeeper = useRef(createCaretKeeper());

  useEffect(() => {
    if (!connection) return;
    const live = new LiveDocSync(connection);
    setSync(live);
    let unobserve: (() => void) | null = null;

    const bind = (doc: Y.Doc) => {
      unobserve?.();
      const onChange = (_events: unknown, txn: Y.Transaction) => {
        if (txn.origin === LOCAL) return;
        if (!live.synced) return;
        caretKeeper.current.capture();
        remoteAt.current = renders.current;
        // Render the new text now, before another keystroke can be typed against the old text.
        const fields = readFields(doc);
        flushSync(() => optsRef.current.onRemote(fields));
      };
      doc.getText('body').observeDeep(onChange);
      doc.getMap('meta').observeDeep(onChange);
      unobserve = () => {
        doc.getText('body').unobserveDeep(onChange);
        doc.getMap('meta').unobserveDeep(onChange);
      };
    };
    bind(live.doc);
    // Typing that has rendered but not yet been pushed goes in before the server's change.
    live.beforeRemote = () => {
      if (!live.canEdit || remoteAt.current === renders.current) return;
      const shared = readFields(live.doc);
      const mine = localRef.current;
      if (
        shared.body !== mine.body ||
        shared.title !== mine.title ||
        shared.pageType !== mine.pageType ||
        shared.status !== mine.status ||
        !sameTags(shared.tags, mine.tags)
      ) {
        pushLocal(live.doc, mine);
      }
    };

    const readCursors = () => {
      const out: RemoteCursor[] = [];
      for (const [clientId, state] of live.awareness.getStates()) {
        if (clientId === live.doc.clientID) continue;
        const s = state as { user?: { name?: string; color?: number; key?: string }; cursor?: { anchor?: unknown; head?: unknown } | null };
        if (!s.user || !s.cursor) continue;
        const anchor = absolute(live.doc, s.cursor.anchor);
        const head = absolute(live.doc, s.cursor.head);
        if (anchor === null || head === null) continue;
        out.push({ key: `${s.user.key ?? clientId}:${clientId}`, name: String(s.user.name ?? 'Someone'), color: Number(s.user.color ?? 0), anchor, head });
      }
      setCursors(out);
    };
    // Cursors are kept as positions relative to the text, so they move as people type.
    const watchAwareness = () => {
      const doc = live.doc;
      live.awareness.on('change', readCursors);
      doc.on('update', readCursors);
      return () => {
        live.awareness.off('change', readCursors);
        doc.off('update', readCursors);
      };
    };
    let stopAwareness = watchAwareness();

    let first = true;
    const stops = [
      live.on('synced', ({ canEdit: editable }) => {
        setCanEdit(editable);
        setActive(true);
        const shared = readFields(live.doc);
        if (first) {
          first = false;
          // Join what's live unless this editor already holds edits of its own (a restored draft).
          if (optsRef.current.pristine || !editable) {
            caretKeeper.current.capture();
            remoteAt.current = renders.current;
            optsRef.current.onRemote(shared);
          } else {
            pushLocal(live.doc, localRef.current);
          }
        } else {
          caretKeeper.current.capture();
          remoteAt.current = renders.current;
          optsRef.current.onRemote(shared);
        }
      }),
      live.on('replaced', ({ doc }) => {
        bind(doc);
        stopAwareness();
        stopAwareness = watchAwareness();
      }),
      live.on('base', ({ revision }) => {
        setConflictRevision(null);
        optsRef.current.onBase(revision);
      }),
      live.on('conflict', ({ revision }) => setConflictRevision(revision)),
      live.on('closed', () => setActive(false)),
    ];
    return () => {
      for (const stop of stops) stop();
      stopAwareness();
      unobserve?.();
      caretKeeper.current.dispose();
      live.destroy();
      setSync(null);
      setActive(false);
      setCursors([]);
    };
  }, [connection]);

  // Local edits go live, before the browser paints, so a change from the server can't land
  // in between.
  useLayoutEffect(() => {
    if (!sync || !active || !canEdit) return;
    const shared = readFields(sync.doc);
    if (
      shared.body === local.body &&
      shared.title === local.title &&
      shared.pageType === local.pageType &&
      shared.status === local.status &&
      sameTags(shared.tags, local.tags)
    ) {
      return;
    }
    pushLocal(sync.doc, local);
  }, [sync, active, canEdit, local.body, local.title, local.pageType, local.status, local.tags]);

  const lastCursorKey = useRef('');
  const meRef = useRef(opts.me);
  meRef.current = opts.me;
  return {
    active,
    canEdit,
    cursors,
    conflictRevision,
    setCursor(range) {
      if (!sync || !meRef.current) return;
      const text = sync.doc.getText('body');
      const key = range ? `${range.anchor}:${range.head}:${text.length}` : 'none';
      if (key === lastCursorKey.current) return;
      lastCursorKey.current = key;
      const rel = (index: number) =>
        Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(text, Math.max(0, Math.min(index, text.length))));
      sync.setLocalPresence({
        user: meRef.current,
        cursor: range ? { anchor: rel(range.anchor), head: rel(range.head) } : null,
      });
    },
  };
}
