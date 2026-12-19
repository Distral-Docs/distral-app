/**
 * A bounded undo/redo history for the Visual editor. Structural changes (split, merge, move,
 * insert, delete, convert) are recorded at once; typing in one field is folded into a single
 * step until the typist pauses or moves to another field.
 *
 * Pure and generic, so the canvas stores block arrays in it and tests can drive the clock.
 */
export const HISTORY_LIMIT = 100;
/** Keystrokes closer together than this, in the same field, make one undo step. */
export const TYPING_COALESCE_MS = 1000;

export interface History<T> {
  past: T[];
  present: T;
  future: T[];
  /** Field the last step came from, when it was typing; null after a structural change. */
  lastKey: string | null;
  lastAt: number;
}

export function createHistory<T>(initial: T): History<T> {
  return { past: [], present: initial, future: [], lastKey: null, lastAt: 0 };
}

/**
 * Records a new state. Pass `coalesceKey` for typing (for example `text:<blockId>`) so a
 * burst of keystrokes in that field becomes one step; leave it out for structural changes.
 */
export function recordHistory<T>(
  h: History<T>,
  next: T,
  opts: { coalesceKey?: string; now?: number; limit?: number } = {},
): History<T> {
  const now = opts.now ?? Date.now();
  const limit = opts.limit ?? HISTORY_LIMIT;
  const key = opts.coalesceKey ?? null;
  if (key !== null && key === h.lastKey && now - h.lastAt < TYPING_COALESCE_MS) {
    return { ...h, present: next, future: [], lastAt: now };
  }
  const past = [...h.past, h.present];
  if (past.length > limit) past.splice(0, past.length - limit);
  return { past, present: next, future: [], lastKey: key, lastAt: now };
}

export function canUndo<T>(h: History<T>): boolean {
  return h.past.length > 0;
}

export function canRedo<T>(h: History<T>): boolean {
  return h.future.length > 0;
}

export function undoHistory<T>(h: History<T>): History<T> {
  if (h.past.length === 0) return h;
  const past = h.past.slice(0, -1);
  return {
    past,
    present: h.past[h.past.length - 1]!,
    future: [h.present, ...h.future],
    lastKey: null,
    lastAt: 0,
  };
}

export function redoHistory<T>(h: History<T>): History<T> {
  if (h.future.length === 0) return h;
  const [present, ...future] = h.future;
  return { past: [...h.past, h.present], present: present!, future, lastKey: null, lastAt: 0 };
}

/** Which history action a key press asks for: ⌘Z / Ctrl+Z, ⌘⇧Z / Ctrl+Shift+Z, Ctrl+Y. */
export function historyActionForKey(e: {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
}): 'undo' | 'redo' | null {
  if (e.altKey || !(e.metaKey || e.ctrlKey)) return null;
  const k = e.key.toLowerCase();
  if (k === 'z') return e.shiftKey ? 'redo' : 'undo';
  if (k === 'y' && e.ctrlKey && !e.metaKey && !e.shiftKey) return 'redo';
  return null;
}
