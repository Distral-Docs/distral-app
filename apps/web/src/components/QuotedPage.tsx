import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { MessageSquarePlus } from 'lucide-react';
import type { CommentThread } from '../api';
import { quoteRange, selectedQuote, type CommentQuote } from '../ui/comment-quotes';
import { reducedMotion } from '../ui/platform';
import type { TocHeading } from './MarkdownRenderer';

const QUOTED = 'comment-quote';
const SHOWN = 'comment-quote-shown';
const CHOSEN = 'comment-quote-chosen';

/** Colours ranges without touching the page's markup. Browsers without it still show the quote in the thread. */
function paint(name: string, ranges: Range[]): void {
  if (typeof Highlight === 'undefined' || !CSS.highlights) return;
  if (ranges.length === 0) CSS.highlights.delete(name);
  else CSS.highlights.set(name, new Highlight(...ranges));
}

/**
 * The page as people discuss it: select some words to comment on them, and
 * words that have an open thread are underlined and open it when clicked.
 */
export function QuotedPage({
  threads,
  headings,
  canComment,
  shown,
  chosen,
  onComment,
  onOpenThread,
  children,
}: {
  threads: CommentThread[];
  headings: TocHeading[];
  canComment: boolean;
  /** Bring this thread's words into view. A new object asks again. */
  shown: { threadId: string } | null;
  /** The words a comment is being written about; they stay marked meanwhile. */
  chosen: CommentQuote | null;
  onComment: (quote: CommentQuote) => void;
  onOpenThread: (threadId: string) => void;
  children: ReactNode;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const rangesRef = useRef<Array<{ id: string; range: Range }>>([]);
  const [selected, setSelected] = useState<{ text: string; headingId: string | null; x: number; y: number } | null>(null);

  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const quoted = threads.filter((t) => t.status === 'open' && t.quote_text);
    const locate = () => {
      rangesRef.current = quoted.flatMap((t) => {
        const heading = headings.find((h) => h.text === t.section_heading);
        const range = quoteRange(root, { text: t.quote_text!, section: t.section_heading }, heading?.id);
        return range ? [{ id: t.id, range }] : [];
      });
      paint(QUOTED, rangesRef.current.map((r) => r.range));
    };
    locate();
    if (quoted.length === 0) return;
    // Diagrams and extension blocks draw themselves in later and can replace the text around them.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const observer = new MutationObserver(() => {
      clearTimeout(timer);
      timer = setTimeout(locate, 150);
    });
    observer.observe(root, { childList: true, subtree: true, characterData: true });
    return () => {
      clearTimeout(timer);
      observer.disconnect();
      paint(QUOTED, []);
    };
  }, [threads, headings]);

  useEffect(() => {
    const range = shown && rangesRef.current.find((r) => r.id === shown.threadId)?.range;
    if (!range) return;
    range.startContainer.parentElement?.scrollIntoView({ block: 'center', behavior: reducedMotion() ? 'instant' : 'smooth' });
    paint(SHOWN, [range]);
    const timer = setTimeout(() => paint(SHOWN, []), 1800);
    return () => {
      clearTimeout(timer);
      paint(SHOWN, []);
    };
  }, [shown]);

  useEffect(() => {
    const root = rootRef.current;
    if (!chosen || !root) return;
    const range = quoteRange(root, chosen, headings.find((h) => h.text === chosen.section)?.id);
    paint(CHOSEN, range ? [range] : []);
    return () => paint(CHOSEN, []);
  }, [chosen, headings]);

  const comment = useCallback(
    (words: { text: string; headingId: string | null }) => {
      setSelected(null);
      document.getSelection()?.removeAllRanges();
      onComment({ text: words.text, section: headings.find((h) => h.id === words.headingId)?.text ?? null });
    },
    [headings, onComment],
  );

  useEffect(() => {
    if (!canComment) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const look = () => {
      const found = rootRef.current && selectedQuote(rootRef.current);
      if (!found) return setSelected(null);
      const { rect } = found;
      // Phones put their own copy menu above the selection, so the button goes below it there.
      const below = matchMedia('(pointer: coarse)').matches || rect.top < 110;
      const x = Math.min(Math.max(rect.left + rect.width / 2, 64), window.innerWidth - 64);
      const y = below ? Math.min(rect.bottom + 10, window.innerHeight - 52) : rect.top - 42;
      setSelected({ text: found.text, headingId: found.headingId, x, y });
    };
    // Wait for the selection to settle, so the button doesn't chase the pointer.
    const later = () => {
      clearTimeout(timer);
      timer = setTimeout(look, 180);
    };
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || !e.altKey || e.code !== 'KeyM') return;
      const found = rootRef.current && selectedQuote(rootRef.current);
      if (!found) return;
      e.preventDefault();
      comment(found);
    };
    document.addEventListener('selectionchange', later);
    window.addEventListener('scroll', later, { capture: true, passive: true });
    window.addEventListener('resize', later);
    window.addEventListener('keydown', onKey);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('selectionchange', later);
      window.removeEventListener('scroll', later, { capture: true });
      window.removeEventListener('resize', later);
      window.removeEventListener('keydown', onKey);
    };
  }, [canComment, comment]);

  function openThreadAt(e: React.MouseEvent) {
    if (rangesRef.current.length === 0 || !document.getSelection()?.isCollapsed) return;
    if ((e.target as Element).closest('a, button, input, summary')) return;
    const hit = rangesRef.current.find(({ range }) =>
      [...range.getClientRects()].some(
        (r) => e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom,
      ),
    );
    if (hit) onOpenThread(hit.id);
  }

  return (
    <div ref={rootRef} onClick={openThreadAt}>
      {children}
      {selected &&
        createPortal(
          <button
            type="button"
            // Pressing the button must not clear the selection it is about.
            onPointerDown={(e) => e.preventDefault()}
            onClick={() => comment(selected)}
            aria-keyshortcuts="Control+Alt+M Meta+Alt+M"
            style={{ left: selected.x, top: selected.y }}
            className="no-print fixed z-40 -translate-x-1/2 inline-flex items-center gap-1.5 px-3 py-2 rounded-sm text-xs font-medium border border-[var(--border-default)] bg-[var(--bg-card)] text-[var(--ink-primary)] shadow-[var(--shadow-dialog)] hover:bg-[var(--bg-hover)] cursor-pointer"
          >
            <MessageSquarePlus className="w-3.5 h-3.5" aria-hidden="true" />
            Comment
          </button>,
          document.body,
        )}
    </div>
  );
}
