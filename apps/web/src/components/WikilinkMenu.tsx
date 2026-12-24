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
import { Bold, Code, FileText, Italic, Link2 } from 'lucide-react';
import {
  applyWikilink,
  findWikilinkQuery,
  rankPages,
  toggleWrap,
  type LinkablePage,
  type WikilinkQuery,
} from '../ui/editor-logic';

/** Pixel position of a caret inside a textarea, measured with an off-screen mirror. */
export function caretCoordinates(el: HTMLTextAreaElement, pos: number): { top: number; left: number } {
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

/** True when the caret sits on the textarea's first visual line, wrapped lines included. */
export function isCaretOnFirstLine(el: HTMLTextAreaElement, caret: number): boolean {
  return caretCoordinates(el, caret).top <= caretCoordinates(el, 0).top + 1;
}

/** True when the caret sits on the textarea's last visual line, wrapped lines included. */
export function isCaretOnLastLine(el: HTMLTextAreaElement, caret: number): boolean {
  return caretCoordinates(el, caret).top >= caretCoordinates(el, el.value.length).top - 1;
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
      className="absolute z-30 w-[280px] max-h-64 overflow-auto app-scroll rounded-lg border border-[var(--border-default)] bg-[var(--bg-card)] shadow-[var(--shadow-dialog)] p-1"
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
          className={`flex items-start gap-2 px-2.5 py-2 rounded-sm cursor-pointer ${
            i === active ? 'bg-[var(--accent-soft)]' : ''
          }`}
        >
          <FileText className="w-3.5 h-3.5 mt-0.5 shrink-0 text-[var(--ink-muted)]" aria-hidden="true" />
          <span className="min-w-0">
            <span className="block text-sm font-medium text-[var(--ink-primary)] truncate">
              {page.title}
            </span>
            <span className="block text-2xs font-mono text-[var(--ink-muted)] truncate">
              {page.path}
            </span>
          </span>
        </li>
      ))}
    </ul>
  ) : null;

  return { refresh, handleKeyDown, comboboxProps, menu, open };
}

const IS_APPLE =
  typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/.test(navigator.userAgent);
const MOD = IS_APPLE ? '⌘' : 'Ctrl+';

/**
 * A textarea that offers page links when `[[` is typed. Other props pass through.
 *
 * With `richFormatting`, ⌘B / ⌘I / ⌘E wrap the selection in bold, italic or code, ⌘K with a
 * selection starts a page link from it, and a small toolbar floats above selected text.
 */
export function LinkableTextarea({
  value,
  onValueChange,
  pages,
  onKeyDown,
  richFormatting = false,
  commandMenu,
  ...rest
}: Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, 'value' | 'onChange' | 'role'> & {
  value: string;
  onValueChange: (next: string) => void;
  pages: LinkablePage[];
  richFormatting?: boolean;
  /**
   * Another popup this field drives, such as the `/` block menu. While it is open the field
   * says so to screen readers the same way the page-link menu does.
   */
  commandMenu?: { open: boolean; listId: string; activeId?: string };
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const menu = useWikilinkMenu({ pages, textareaRef: ref, value, onValueChange });
  const [toolbarAt, setToolbarAt] = useState<{ top: number; left: number } | null>(null);

  const updateToolbar = useCallback(() => {
    const el = ref.current;
    if (!richFormatting || !el || el.ownerDocument.activeElement !== el) {
      setToolbarAt(null);
      return;
    }
    const start = el.selectionStart ?? 0;
    const end = el.selectionEnd ?? 0;
    if (start === end) {
      setToolbarAt(null);
      return;
    }
    const style = window.getComputedStyle(el);
    const lineHeight = Number.parseFloat(style.lineHeight) || Number.parseFloat(style.fontSize) * 1.4;
    const at = caretCoordinates(el, start);
    setToolbarAt({ top: at.top - lineHeight - 38, left: at.left });
  }, [richFormatting]);

  const applyChange = useCallback(
    (next: string, selStart: number, selEnd: number) => {
      const el = ref.current;
      onValueChange(next);
      requestAnimationFrame(() => {
        if (!el) return;
        el.focus();
        el.setSelectionRange(selStart, selEnd);
        menu.refresh();
        updateToolbar();
      });
    },
    [menu, onValueChange, updateToolbar],
  );

  const wrap = useCallback(
    (marker: string, placeholder: string) => {
      const el = ref.current;
      if (!el) return;
      const r = toggleWrap(value, el.selectionStart ?? 0, el.selectionEnd ?? 0, marker, placeholder);
      applyChange(r.text, r.selStart, r.selEnd);
    },
    [applyChange, value],
  );

  const startLink = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    const start = el.selectionStart ?? value.length;
    const end = el.selectionEnd ?? value.length;
    const label = value.slice(start, end);
    const caret = start + 2 + label.length;
    applyChange(`${value.slice(0, start)}[[${label}${value.slice(end)}`, caret, caret);
  }, [applyChange, value]);

  const handleFormattingKey = (e: KeyboardEvent<HTMLTextAreaElement>): boolean => {
    if (!richFormatting || e.altKey || !(e.metaKey || e.ctrlKey) || e.shiftKey) return false;
    const k = e.key.toLowerCase();
    if (k === 'b') wrap('**', 'bold text');
    else if (k === 'i') wrap('*', 'italic text');
    else if (k === 'e') wrap('`', 'code');
    else if (k === 'k') {
      // Without a selection ⌘K falls through to the app and opens search, as in the Markdown view.
      const el = e.currentTarget;
      if (el.selectionStart === el.selectionEnd) return false;
      e.stopPropagation();
      startLink();
    } else return false;
    e.preventDefault();
    return true;
  };

  const toolbarButton = (label: string, shortcut: string, onPress: () => void, Icon: typeof Bold) => (
    <button
      type="button"
      tabIndex={-1}
      aria-label={`${label} (${shortcut})`}
      title={`${label} · ${shortcut}`}
      onMouseDown={(e) => {
        e.preventDefault(); // keep the selection in the textarea
        onPress();
      }}
      className="p-1.5 rounded-sm text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
    >
      <Icon className="w-3.5 h-3.5" aria-hidden="true" />
    </button>
  );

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
          if (handleFormattingKey(e)) return;
          onKeyDown?.(e);
        }}
        onSelect={(e) => {
          updateToolbar();
          rest.onSelect?.(e);
        }}
        onBlur={(e) => {
          window.setTimeout(() => menu.refresh(), 0);
          setToolbarAt(null);
          rest.onBlur?.(e);
        }}
        {...(commandMenu?.open && !menu.open
          ? {
              role: 'combobox' as const,
              'aria-autocomplete': 'list' as const,
              'aria-expanded': true,
              'aria-controls': commandMenu.listId,
              'aria-activedescendant': commandMenu.activeId,
            }
          : pages.length > 0
            ? menu.comboboxProps
            : {})}
      />
      {toolbarAt && !menu.open && (
        <div
          role="toolbar"
          aria-label="Format selection"
          style={{ top: toolbarAt.top, left: toolbarAt.left }}
          className="absolute z-30 inline-flex items-center gap-0.5 p-0.5 rounded-lg border border-[var(--border-default)] bg-[var(--bg-card)] shadow-[var(--shadow-dialog)]"
        >
          {toolbarButton('Bold', `${MOD}B`, () => wrap('**', 'bold text'), Bold)}
          {toolbarButton('Italic', `${MOD}I`, () => wrap('*', 'italic text'), Italic)}
          {toolbarButton('Inline code', `${MOD}E`, () => wrap('`', 'code'), Code)}
          {toolbarButton('Link to a page', `${MOD}K`, startLink, Link2)}
        </div>
      )}
      {menu.menu}
    </div>
  );
}
