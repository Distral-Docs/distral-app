import {
  useCallback,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type RefObject,
  type TextareaHTMLAttributes,
} from 'react';
import { FileText } from 'lucide-react';
import {
  applyWikilink,
  findWikilinkQuery,
  rankPages,
  type LinkablePage,
  type WikilinkQuery,
} from '../ui/editor-logic';

/** Pixel position of a caret inside a textarea, measured with an off-screen mirror. */
function caretCoordinates(el: HTMLTextAreaElement, pos: number): { top: number; left: number } {
  const mirror = document.createElement('div');
  const style = window.getComputedStyle(el);
  const props = [
    'boxSizing', 'width', 'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft',
    'borderTopWidth', 'borderRightWidth', 'borderBottomWidth', 'borderLeftWidth',
    'fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'letterSpacing', 'lineHeight',
    'textTransform', 'wordSpacing', 'tabSize',
  ] as const;
  for (const p of props) mirror.style[p] = style[p];
  mirror.style.position = 'absolute';
  mirror.style.visibility = 'hidden';
  mirror.style.whiteSpace = 'pre-wrap';
  mirror.style.overflowWrap = 'break-word';
  mirror.style.top = '0';
  mirror.style.left = '-9999px';
  mirror.textContent = el.value.slice(0, pos);
  const marker = document.createElement('span');
  marker.textContent = el.value.slice(pos) || '.';
  mirror.appendChild(marker);
  document.body.appendChild(mirror);
  const lineHeight = Number.parseFloat(style.lineHeight) || Number.parseFloat(style.fontSize) * 1.4;
  const top = marker.offsetTop - el.scrollTop + lineHeight;
  const left = Math.min(marker.offsetLeft - el.scrollLeft, el.clientWidth - 280);
  document.body.removeChild(mirror);
  return { top, left: Math.max(0, left) };
}

/**
 * Typing `[[` in a Markdown field opens a list of pages; picking one inserts
 * `[[path|Title]]`. Arrow keys move, Enter or Tab picks, Escape closes.
 */
export function useWikilinkMenu({
  pages,
  textareaRef,
  value,
  onValueChange,
}: {
  pages: LinkablePage[];
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  value: string;
  onValueChange: (next: string) => void;
}) {
  const listId = useId();
  const [match, setMatch] = useState<WikilinkQuery | null>(null);
  const [active, setActive] = useState(0);
  const [pos, setPos] = useState({ top: 0, left: 0 });
  const [dismissedAt, setDismissedAt] = useState<number | null>(null);

  const results = useMemo(
    () => (match ? rankPages(pages, match.query) : []),
    [match, pages],
  );
  const open = Boolean(match) && results.length > 0;

  /** Call after every change or caret move so the menu follows what's typed. */
  const refresh = useCallback(() => {
    const el = textareaRef.current;
    if (!el) return;
    const caret = el.selectionStart ?? 0;
    const found = el.selectionStart === el.selectionEnd ? findWikilinkQuery(el.value, caret) : null;
    if (!found || found.start === dismissedAt) {
      setMatch(null);
      return;
    }
    setMatch((prev) => {
      if (!prev || prev.start !== found.start || prev.query !== found.query) setActive(0);
      return found;
    });
    setPos(caretCoordinates(el, found.start));
  }, [dismissedAt, textareaRef]);

  const pick = useCallback(
    (page: LinkablePage) => {
      const el = textareaRef.current;
      if (!el || !match) return;
      const next = applyWikilink(value, el.selectionStart ?? value.length, match, page);
      onValueChange(next.text);
      setMatch(null);
      requestAnimationFrame(() => {
        el.focus();
        el.setSelectionRange(next.caret, next.caret);
      });
    },
    [match, onValueChange, textareaRef, value],
  );

  /** Returns true when the key was used by the menu. */
  const handleKeyDown = useCallback(
    (e: KeyboardEvent<HTMLTextAreaElement>): boolean => {
      if (!open) return false;
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setActive((i) => (i + 1) % results.length);
        return true;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setActive((i) => (i - 1 + results.length) % results.length);
        return true;
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault();
        const page = results[active];
        if (page) pick(page);
        return true;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setDismissedAt(match?.start ?? null);
        setMatch(null);
        return true;
      }
      return false;
    },
    [active, match, open, pick, results],
  );

  const optionId = (i: number) => `${listId}-opt-${i}`;

  const comboboxProps = {
    role: 'combobox' as const,
    'aria-autocomplete': 'list' as const,
    'aria-expanded': open,
    'aria-controls': open ? listId : undefined,
    'aria-activedescendant': open ? optionId(active) : undefined,
  };

  const menu = open ? (
    <ul
      id={listId}
      role="listbox"
      aria-label="Link to a page"
      style={{ top: pos.top, left: pos.left }}
      className="absolute z-30 w-[280px] max-h-64 overflow-auto app-scroll rounded-xl border border-[var(--border-default)] bg-[var(--bg-card)] shadow-[var(--shadow-dialog)] p-1"
    >
      {results.map((page, i) => (
        <li
          key={page.path}
          id={optionId(i)}
          role="option"
          aria-selected={i === active}
          onMouseDown={(e) => {
            e.preventDefault(); // keep focus in the textarea
            pick(page);
          }}
          onMouseEnter={() => setActive(i)}
          className={`flex items-start gap-2 px-2.5 py-2 rounded-lg cursor-pointer ${
            i === active ? 'bg-[var(--accent-soft)]' : ''
          }`}
        >
          <FileText className="w-3.5 h-3.5 mt-0.5 shrink-0 text-[var(--ink-muted)]" aria-hidden="true" />
          <span className="min-w-0">
            <span className="block text-[13px] font-medium text-[var(--ink-primary)] truncate">
              {page.title}
            </span>
            <span className="block text-[11px] font-mono text-[var(--ink-muted)] truncate">
              {page.path}
            </span>
          </span>
        </li>
      ))}
    </ul>
  ) : null;

  return { refresh, handleKeyDown, comboboxProps, menu, open };
}

/** A textarea that offers page links when `[[` is typed. Other props pass through. */
export function LinkableTextarea({
  value,
  onValueChange,
  pages,
  onKeyDown,
  ...rest
}: Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, 'value' | 'onChange' | 'role'> & {
  value: string;
  onValueChange: (next: string) => void;
  pages: LinkablePage[];
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const menu = useWikilinkMenu({ pages, textareaRef: ref, value, onValueChange });
  return (
    <div className="relative">
      <textarea
        {...rest}
        ref={ref}
        value={value}
        onChange={(e) => {
          onValueChange(e.target.value);
          menu.refresh();
        }}
        onKeyDown={(e) => {
          if (menu.handleKeyDown(e)) return;
          onKeyDown?.(e);
        }}
        onBlur={(e) => {
          window.setTimeout(() => menu.refresh(), 0);
          rest.onBlur?.(e);
        }}
        {...(pages.length > 0 ? menu.comboboxProps : {})}
      />
      {menu.menu}
    </div>
  );
}
