import { useEffect, useLayoutEffect, useMemo, useState, type RefObject } from 'react';
import { paletteFor } from './presence-logic';
import { blockIndexAt, blockRanges, caretCoordinates } from './cursor-geometry';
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

/**
 * Marks the blocks others are in, in the visual editor: a coloured bar beside the block and a name
 * tag. Works from the outside (finding the canvas's blocks in the DOM), so the canvas needs no props.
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
  const [boxes, setBoxes] = useState<Array<{ key: string; top: number; height: number; name: string; color: number }>>([]);

  useLayoutEffect(() => {
    const root = containerRef.current;
    if (!root || cursors.length === 0) {
      setBoxes([]);
      return;
    }
    const measure = () => {
      const blocks = [...root.querySelectorAll<HTMLElement>('[data-block-id]')];
      const rootTop = root.getBoundingClientRect().top;
      const next: typeof boxes = [];
      for (const c of cursors) {
        const index = blockIndexAt(ranges, c.head);
        const block = blocks[index];
        if (!block) continue;
        const rect = block.getBoundingClientRect();
        next.push({ key: c.key, top: rect.top - rootTop, height: rect.height, name: c.name, color: c.color });
      }
      setBoxes(next);
    };
    measure();
    const frame = requestAnimationFrame(measure);
    window.addEventListener('resize', measure);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('resize', measure);
    };
  }, [containerRef, cursors, ranges]);

  if (boxes.length === 0) return null;
  // Several people in one block stack their tags.
  const seen = new Map<number, number>();
  return (
    <div aria-hidden="true" className="pointer-events-none absolute inset-0" data-testid="remote-block-cursors">
      {boxes.map((b) => {
        const nth = seen.get(b.top) ?? 0;
        seen.set(b.top, nth + 1);
        const tone = paletteFor(b.color);
        return (
          <div key={b.key}>
            {nth === 0 && (
              <div
                className="absolute -left-3.5 w-[3px] rounded-full"
                style={{ top: b.top + 4, height: Math.max(b.height - 8, 14), backgroundColor: tone.bg }}
              />
            )}
            <span
              className="absolute z-10 -left-3.5 px-1.5 rounded-sm rounded-bl-none text-[10px] font-semibold leading-4 whitespace-nowrap"
              style={{ top: b.top - 12 - nth * 17, backgroundColor: tone.bg, color: tone.fg }}
            >
              {b.name}
            </span>
          </div>
        );
      })}
    </div>
  );
}
