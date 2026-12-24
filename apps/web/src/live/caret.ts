import { textSplice } from './live-doc';

type Field = HTMLTextAreaElement | HTMLInputElement;

interface Pending {
  el: Field;
  value: string;
  start: number;
  end: number;
  direction: 'forward' | 'backward' | 'none';
}

/** Where a caret at `pos` belongs after `from` became `to` around it. */
export function mapOffset(from: string, to: string, pos: number): number {
  const splice = textSplice(from, to);
  if (!splice) return pos;
  if (pos <= splice.index) return pos;
  if (pos >= splice.index + splice.remove) return pos - splice.remove + splice.insert.length;
  // Inside text someone else replaced: put it after their text.
  return splice.index + splice.insert.length;
}

function activeField(): Field | null {
  if (typeof document === 'undefined') return null;
  const el = document.activeElement;
  if (el instanceof HTMLTextAreaElement) return el;
  if (el instanceof HTMLInputElement && (el.type === 'text' || el.type === 'search' || el.type === '')) return el;
  return null;
}

/**
 * Keeps the caret where it was in the text while someone else's edit lands in the same field.
 * Call `capture()` just before applying a remote change; the caret is moved once the field shows
 * the new text (the editor may take a frame or two to re-render it).
 */
export function createCaretKeeper() {
  let pending: Pending | null = null;
  let frame = 0;
  let stopWatching: (() => void) | null = null;

  const finish = () => {
    pending = null;
    stopWatching?.();
    stopWatching = null;
  };

  const restore = (tries: number) => {
    const p = pending;
    if (!p) return;
    if (!p.el.isConnected) {
      finish();
      return;
    }
    if (p.el.value === p.value) {
      if (tries > 0) frame = requestAnimationFrame(() => restore(tries - 1));
      else finish();
      return;
    }
    finish();
    const next = p.el.value;
    try {
      p.el.setSelectionRange(mapOffset(p.value, next, p.start), mapOffset(p.value, next, p.end), p.direction);
    } catch {
      // Not every input takes a selection.
    }
  };

  return {
    capture(): void {
      const el = activeField();
      if (!el || el.selectionStart === null || el.selectionEnd === null) return;
      // Keep the oldest capture if several remote edits land before a render.
      if (pending && pending.el === el) return;
      pending = { el, value: el.value, start: el.selectionStart, end: el.selectionEnd, direction: el.selectionDirection ?? 'none' };
      // Typing here before the remote edit shows is the person's own: follow it, so only the
      // remote edit moves the caret.
      const follow = () => {
        if (!pending || pending.el !== el) return;
        pending.value = el.value;
        pending.start = el.selectionStart ?? pending.start;
        pending.end = el.selectionEnd ?? pending.end;
        pending.direction = el.selectionDirection ?? pending.direction;
      };
      stopWatching?.();
      el.addEventListener('input', follow);
      el.addEventListener('select', follow);
      stopWatching = () => {
        el.removeEventListener('input', follow);
        el.removeEventListener('select', follow);
      };
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => restore(6));
    },
    dispose(): void {
      cancelAnimationFrame(frame);
      finish();
    },
  };
}
