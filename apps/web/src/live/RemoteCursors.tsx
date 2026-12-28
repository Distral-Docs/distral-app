import { useEffect, useLayoutEffect, useMemo, useState, type RefObject } from 'react';
import { paletteFor } from './presence-logic';
import type { RichFocusTarget } from '../components/RichTextField';
import { blockIndexAt, blockRanges, caretCoordinates, caretInField, lineAt } from './cursor-geometry';
import type { RemoteCursor } from './useLiveEditor';

/** Others' carets drawn over the Markdown textarea, each with a name tag. */
export function MarkdownCursorOverlay({
  textareaRef,
  cursors,
  value,
}: {
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  cursors: RemoteCursor[];
  value: string;
}) {
  const [, setTick] = useState(0);
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    const bump = () => setTick((n) => n + 1);
    el.addEventListener('scroll', bump);
    window.addEventListener('resize', bump);
    return () => {
      el.removeEventListener('scroll', bump);
      window.removeEventListener('resize', bump);
    };
  }, [textareaRef]);
  const el = textareaRef.current;
  if (!el || cursors.length === 0) return null;
  return (
    <div aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-hidden" data-testid="remote-cursors">
      {cursors.map((c) => {
        const at = Math.min(c.head, value.length);
        const pos = caretCoordinates(el, at);
        const tone = paletteFor(c.color);
        if (pos.top < -pos.height || pos.top > el.clientHeight) return null;
        return (
          <div key={c.key} className="absolute" style={{ top: pos.top, left: pos.left }}>
            <div className="w-0.5 rounded-full" style={{ height: pos.height, backgroundColor: tone.bg }} />
            <div
              className="absolute -top-4 left-0 px-1 rounded-sm text-[10px] font-semibold leading-4 whitespace-nowrap"
              style={{ backgroundColor: tone.bg, color: tone.fg }}
            >
              {c.name}
            </div>
          </div>
        );
      })}
    </div>
  );
}

interface Marker {
  key: string;
  name: string;
  color: number;
  /** The caret itself, when the field it is in shows its text as written. */
  caret: { top: number; left: number; height: number } | null;
  /** The block it is in. */
  block: { top: number; height: number };
}

/** Where on screen an offset in a block's Markdown is, or null when no field shows that text as written. */
function caretBox(block: HTMLElement, range: { start: number; text: string }, head: number): DOMRect | null {
  const at = lineAt(range, head);
  const item = block.querySelector<HTMLElement>(`[data-item-index="${at.line}"]`);
  const field = (item ?? block).querySelector<HTMLElement>('.ProseMirror, textarea, input[type="text"]');
  if (!field) return null;
  const text = range.text.replace(/\n+$/, '');
  const inField = (value: string) =>
    item ? caretInField(at.text, value, at.column) : caretInField(text, value, head - range.start);
  if (field instanceof HTMLTextAreaElement || field instanceof HTMLInputElement) {
    const offset = inField(field.value);
    if (offset === null) return null;
    const box = field.getBoundingClientRect();
    const place = caretCoordinates(field, offset);
    return new DOMRect(box.left + place.left, box.top + place.top, 0, place.height);
  }
  const place = (field as RichFocusTarget).__richPlace;
  if (!place) return null;
  const offset = inField(place(0).value);
  if (offset === null) return null;
  const { top, bottom, left } = place(offset);
  return new DOMRect(left, top, 0, bottom - top);
}

/**
 * Shows where others are in the visual editor: a caret in their colour with a name tag, or a bar
 * beside the block when the block doesn't show its text as written (a table, a diagram). Works from
 * the outside (finding the canvas's fields in the DOM), so the canvas needs no props.
 */
export function CanvasCursorMarkers({
  containerRef,
  cursors,
  markdown,
}: {
  containerRef: RefObject<HTMLElement | null>;
  cursors: RemoteCursor[];
  markdown: string;
}) {
  const ranges = useMemo(() => blockRanges(markdown), [markdown]);
  const [markers, setMarkers] = useState<Marker[]>([]);

  useLayoutEffect(() => {
    const root = containerRef.current;
    if (!root || cursors.length === 0) {
      setMarkers([]);
      return;
    }
    const measure = () => {
      const blocks = [...root.querySelectorAll<HTMLElement>('[data-block-id]')];
      const from = root.getBoundingClientRect();
      const next: Marker[] = [];
      for (const c of cursors) {
        const index = blockIndexAt(ranges, c.head);
        const block = blocks[index];
        if (!block) continue;
        const rect = block.getBoundingClientRect();
        const caret = caretBox(block, ranges[index]!, c.head);
        next.push({
          key: c.key,
          name: c.name,
          color: c.color,
          caret: caret && { top: caret.top - from.top, left: caret.left - from.left, height: caret.height },
          block: { top: rect.top - from.top, height: rect.height },
        });
      }
      setMarkers(next);
    };
    measure();
    const frame = requestAnimationFrame(measure);
    window.addEventListener('resize', measure);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('resize', measure);
    };
  }, [containerRef, cursors, ranges]);

  if (markers.length === 0) return null;
  // Several people in one block stack their tags.
  const seen = new Map<number, number>();
  return (
    <div aria-hidden="true" className="pointer-events-none absolute inset-0" data-testid="remote-block-cursors">
      {markers.map((m) => {
        const tone = paletteFor(m.color);
        if (m.caret) {
          return (
            <div key={m.key} className="absolute z-10" style={{ top: m.caret.top, left: m.caret.left }} data-testid="remote-caret">
              <div className="w-0.5 -ml-px rounded-full" style={{ height: m.caret.height, backgroundColor: tone.bg }} />
              <span
                className="absolute bottom-full -left-px px-1 rounded-sm rounded-bl-none text-[10px] font-semibold leading-4 whitespace-nowrap"
                style={{ backgroundColor: tone.bg, color: tone.fg }}
              >
                {m.name}
              </span>
            </div>
          );
        }
        const nth = seen.get(m.block.top) ?? 0;
        seen.set(m.block.top, nth + 1);
        return (
          <div key={m.key}>
            {nth === 0 && (
              <div
                className="absolute -left-3.5 w-[3px] rounded-full"
                style={{ top: m.block.top + 4, height: Math.max(m.block.height - 8, 14), backgroundColor: tone.bg }}
              />
            )}
            <span
              className="absolute z-10 -left-3.5 px-1.5 rounded-sm rounded-bl-none text-[10px] font-semibold leading-4 whitespace-nowrap"
              style={{ top: m.block.top - 12 - nth * 17, backgroundColor: tone.bg, color: tone.fg }}
            >
              {m.name}
            </span>
          </div>
        );
      })}
    </div>
  );
}
