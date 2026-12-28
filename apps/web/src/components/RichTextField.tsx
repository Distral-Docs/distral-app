import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Bold, Code, FileText, Italic, Link2, Link2Off, Strikethrough } from 'lucide-react';
import { EditorState, TextSelection, type Command, type Transaction } from 'prosemirror-state';
import { EditorView } from 'prosemirror-view';
import { keymap } from 'prosemirror-keymap';
import { toggleMark } from 'prosemirror-commands';
import { InputRule, inputRules } from 'prosemirror-inputrules';
import { Slice, type Mark, type MarkType, type Node as PMNode } from 'prosemirror-model';
import { inlineSchema, parseInline, serializeInline } from '../ui/inline-markdown';
import { describeWikiTarget } from '../ui/markdown-render';
import { rankPages, type LinkablePage } from '../ui/editor-logic';

const S = inlineSchema;

const IS_APPLE = typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/.test(navigator.userAgent);
const MOD = IS_APPLE ? '⌘' : 'Ctrl+';

/** What a block's key handler is told about the caret, in Markdown terms. */
export interface RichKeyInfo {
  /** Caret at the very start, nothing selected. */
  atStart: boolean;
  atEnd: boolean;
  empty: boolean;
  selectionEmpty: boolean;
  /** The caret is on the field's first (or last) visual line. */
  atTopEdge: boolean;
  atBottomEdge: boolean;
  /** The Markdown before the selection and after it, for splitting the block. */
  split: () => { before: string; after: string };
}

export interface RichPasteInfo {
  split: () => { before: string; after: string };
  selectionEmpty: boolean;
  /** Puts inline Markdown in place of the selection, formatted. */
  insertMarkdown: (markdown: string) => void;
  /** Links the selected text to an address. */
  linkSelection: (href: string) => void;
}

/** The field's element carries this, so the canvas can put the caret in it by Markdown offset. */
export interface RichFocusTarget extends HTMLElement {
  __richFocus?: (offset: number | 'end') => void;
  /** The field's Markdown and the caret's offset in it, for showing others where you are. */
  __richCaret?: () => { value: string; caret: number };
  /** The field's Markdown, and where on screen an offset in it is. */
  __richPlace?: (offset: number) => { value: string; top: number; bottom: number; left: number };
}

/**
 * The Markdown offset of a document position. Cutting inside formatting closes it early
 * (`**bo**` for a caret in `**bold**`), so the offset is where the cut Markdown stops
 * matching the whole field's.
 */
export function markdownOffsetAt(doc: PMNode, pos: number): { value: string; caret: number } {
  const value = serializeInline(doc);
  const before = serializeInline(doc.cut(0, Math.max(1, Math.min(pos, doc.content.size))));
  let i = 0;
  while (i < before.length && i < value.length && before[i] === value[i]) i += 1;
  return { value, caret: i };
}

/** Document position at (or just after) a Markdown offset in the field's text. */
function posForMarkdownOffset(doc: PMNode, offset: number): number {
  const para = doc.firstChild!;
  const start = 1;
  const end = start + para.content.size;
  if (offset <= 0) return start;
  for (let pos = start; pos <= end; pos += 1) {
    const md = serializeInline(doc.cut(0, pos));
    if (md.length >= offset) return pos;
  }
  return end;
}

function markActive(state: EditorState, type: MarkType): boolean {
  const { from, $from, to, empty } = state.selection;
  if (empty) return Boolean(type.isInSet(state.storedMarks ?? $from.marks()));
  return state.doc.rangeHasMark(from, to, type);
}

/** `**text**`, `*text*`, `` `text` `` and `~~text~~` typed as they are become formatting. */
function markRule(pattern: RegExp, type: MarkType, attrs: Record<string, unknown> = {}): InputRule {
  return new InputRule(pattern, (state, match, start, end) => {
    const inner = match[2];
    if (!inner) return null;
    const lead = match[1] ?? '';
    const textStart = start + lead.length;
    const tr = state.tr.replaceWith(textStart, end, S.text(inner, [type.create(attrs)]));
    tr.removeStoredMark(type);
    return tr;
  });
}

const RULES = inputRules({
  rules: [
    markRule(/(^|[^*])\*\*([^*]+)\*\*$/, S.marks.strong!, { delim: '**' }),
    markRule(/(^|[^*\w])\*([^*\s][^*]*)\*$/, S.marks.em!, { delim: '*' }),
    markRule(/(^|[^_\w])_([^_\s][^_]*)_$/, S.marks.em!, { delim: '_' }),
    markRule(/(^|[^`])`([^`]+)`$/, S.marks.code!),
    markRule(/(^|[^~])~~([^~]+)~~$/, S.marks.strike!, { delim: '~~' }),
    markRule(/(^|[^\w=])==([^\s=](?:[^=]*[^\s=])?)==$/, S.marks.highlight!),
    // `[text](address)` typed out becomes a link once the bracket closes.
    new InputRule(/(^|[^!\\\]])\[([^[\]]+)\]\((https?:\/\/[^\s()]+|mailto:[^\s()]+|[/#][^\s()]*)\)$/, (state, match, start, end) => {
      const link = S.marks.link!.create({ href: match[3]!, form: 'inline' });
      return state.tr
        .replaceWith(start + match[1]!.length, end, S.text(match[2]!, [link]))
        .removeStoredMark(S.marks.link!);
    }),
  ],
});

/** The `[[` being typed before the caret, if any. */
function wikilinkQuery(state: EditorState): { from: number; query: string } | null {
  const { $from, empty } = state.selection;
  if (!empty) return null;
  const before = $from.parent.textBetween(0, $from.parentOffset, '\n', '\ufffc');
  const open = before.lastIndexOf('[[');
  if (open === -1) return null;
  const query = before.slice(open + 2);
  if (/[\]\n\ufffc]/.test(query) || query.length > 60) return null;
  return { from: $from.start() + open, query };
}

/**
 * A transaction that turns the field's document into `next` by replacing only the range
 * where they differ, or null when they're the same. Selection maps through it, so a caret
 * before or after the change keeps its place, and one right where text is added stays before it.
 */
export function replaceChangedRange(state: EditorState, next: PMNode): Transaction | null {
  const cur = state.doc;
  const start = cur.content.findDiffStart(next.content);
  if (start === null) return null;
  const end = cur.content.findDiffEnd(next.content);
  let endA = end?.a ?? cur.content.size;
  let endB = end?.b ?? next.content.size;
  // When the change is a repeat of text next to it, findDiffEnd can overlap the start.
  const overlap = start - Math.min(endA, endB);
  if (overlap > 0) {
    endA += overlap;
    endB += overlap;
  }
  const tr = state.tr.replace(start, endA, next.slice(start, endB));
  // Text added exactly at the caret goes after it. Moving the caret along instead would put two
  // people typing at the same spot after each other's every letter, mixing their words together.
  if (start === endA && state.selection instanceof TextSelection) {
    const { from, to, empty, anchor, head } = state.selection;
    if (to === start && (empty || from < to)) {
      tr.setSelection(TextSelection.create(tr.doc, anchor, head));
    }
  }
  return tr;
}

/** Shows a page link by the page's title, as the reader does. */
function nameWikiLink(link: HTMLElement, pages: readonly LinkablePage[]): void {
  const target = link.dataset.wikiTarget ?? '';
  const { path, text } = describeWikiTarget(target, titlesOf(pages));
  link.textContent = text;
  link.title = path ?? target;
}

const titleMaps = new WeakMap<readonly LinkablePage[], ReadonlyMap<string, string>>();
function titlesOf(pages: readonly LinkablePage[]): ReadonlyMap<string, string> {
  let titles = titleMaps.get(pages);
  if (!titles) titleMaps.set(pages, (titles = new Map(pages.map((p) => [p.path, p.title]))));
  return titles;
}

export function RichTextField({
  value,
  onChange,
  singleLine = false,
  placeholder,
  ariaLabel,
  className = '',
  dataAttrs = {},
  pages = [],
  onKey,
  onPaste,
  onFocus,
  onBlur,
}: {
  value: string;
  onChange: (markdown: string) => void;
  singleLine?: boolean;
  placeholder?: string;
  ariaLabel: string;
  className?: string;
  /** Extra data-* attributes for the editable element (cell positions, field roles). */
  dataAttrs?: Record<string, string>;
  pages?: LinkablePage[];
  /** Block-level keys (Enter, Backspace at the start, arrows at an edge). Return true when used. */
  onKey?: (e: KeyboardEvent, info: RichKeyInfo) => boolean;
  /** Paste with the clipboard data. Return true when handled; otherwise text goes in as typed. */
  onPaste?: (e: ClipboardEvent, info: RichPasteInfo) => boolean;
  onFocus?: () => void;
  onBlur?: () => void;
}) {
  const mountRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const lastEmitted = useRef(value);
  const listId = useId();
  const [focused, setFocused] = useState(false);
  const [selectionBox, setSelectionBox] = useState<{ top: number; left: number } | null>(null);
  const [wiki, setWiki] = useState<{ from: number; query: string; top: number; left: number } | null>(null);
  const [wikiIndex, setWikiIndex] = useState(0);
  const [linkEditor, setLinkEditor] = useState<{ top: number; left: number; text: string } | null>(null);
  const [linkQuery, setLinkQuery] = useState('');
  const [, force] = useState(0);

  // Callbacks change every render; the view reads them through refs.
  const props = useRef({ onChange, onKey, onPaste, onFocus, onBlur, singleLine, pages });
  props.current = { onChange, onKey, onPaste, onFocus, onBlur, singleLine, pages };
  const attrs = useRef({ ariaLabel, placeholder, className, dataAttrs, singleLine });
  attrs.current = { ariaLabel, placeholder, className, dataAttrs, singleLine };
  const wikiRef = useRef(wiki);
  wikiRef.current = wiki;
  const wikiIndexRef = useRef(wikiIndex);
  wikiIndexRef.current = wikiIndex;

  const wikiResults = useMemo(() => (wiki ? rankPages(pages, wiki.query) : []), [wiki, pages]);
  const wikiResultsRef = useRef(wikiResults);
  wikiResultsRef.current = wikiResults;

  const relativeCoords = useCallback((pos: number) => {
    const view = viewRef.current;
    const box = mountRef.current?.getBoundingClientRect();
    if (!view || !box) return { top: 0, left: 0 };
    const c = view.coordsAtPos(pos);
    return { top: c.bottom - box.top + 4, left: Math.max(0, Math.min(c.left - box.left, box.width - 280)) };
  }, []);

  const refreshPopups = useCallback(
    (state: EditorState) => {
      const view = viewRef.current;
      if (!view) return;
      const hasFocus = view.hasFocus();
      const q = hasFocus ? wikilinkQuery(state) : null;
      if (q) {
        setWiki((prev) => {
          if (!prev || prev.from !== q.from || prev.query !== q.query) setWikiIndex(0);
          return { ...q, ...relativeCoords(q.from) };
        });
      } else setWiki(null);
      if (hasFocus && !state.selection.empty) {
        const box = mountRef.current!.getBoundingClientRect();
        const c = view.coordsAtPos(state.selection.from);
        setSelectionBox({ top: c.top - box.top - 40, left: Math.max(0, c.left - box.left) });
      } else setSelectionBox(null);
    },
    [relativeCoords],
  );

  const keyInfo = (view: EditorView): RichKeyInfo => {
    const { state } = view;
    const { from, to, empty } = state.selection;
    const start = 1;
    const end = 1 + state.doc.firstChild!.content.size;
    return {
      atStart: empty && from === start,
      atEnd: empty && to === end,
      empty: state.doc.firstChild!.content.size === 0,
      selectionEmpty: empty,
      atTopEdge: empty && view.endOfTextblock('up'),
      atBottomEdge: empty && view.endOfTextblock('down'),
      split: () => ({
        before: serializeInline(state.doc.cut(0, from)),
        after: serializeInline(state.doc.cut(to)),
      }),
    };
  };

  const insertMarkdown = (view: EditorView, markdown: string) => {
    const para = parseInline(props.current.singleLine ? markdown.replace(/\s*\n+\s*/g, ' ') : markdown).firstChild!;
    view.dispatch(view.state.tr.replaceSelection(new Slice(para.content, 0, 0)).scrollIntoView());
  };

  const openLinkEditor = (view: EditorView) => {
    const { from, to } = view.state.selection;
    if (from === to) return false;
    const box = mountRef.current!.getBoundingClientRect();
    const c = view.coordsAtPos(to);
    setLinkQuery('');
    setLinkEditor({ top: c.bottom - box.top + 6, left: Math.max(0, Math.min(c.left - box.left - 140, box.width - 300)), text: view.state.doc.textBetween(from, to) });
    return true;
  };

  const applyLink = (attrs: { href: string; form: 'inline' | 'wiki' }) => {
    const view = viewRef.current;
    if (!view) return;
    const { from, to } = view.state.selection;
    const type = S.marks.link!;
    const tr = view.state.tr.removeMark(from, to, type).addMark(from, to, type.create(attrs));
    view.dispatch(tr);
    setLinkEditor(null);
    view.focus();
  };

  const removeLink = () => {
    const view = viewRef.current;
    if (!view) return;
    const { from, to } = view.state.selection;
    view.dispatch(view.state.tr.removeMark(from, to, S.marks.link!));
    setLinkEditor(null);
    view.focus();
  };

  const pickPage = (page: LinkablePage) => {
    const view = viewRef.current;
    const w = wikiRef.current;
    if (!view || !w) return;
    const { to } = view.state.selection;
    let end = to;
    if (view.state.doc.textBetween(to, Math.min(to + 2, view.state.doc.content.size - 1)) === ']]') end = to + 2;
    const mark = S.marks.link!.create({ href: page.path, form: 'wiki' });
    const tr = view.state.tr.replaceWith(w.from, end, S.text(page.title, [mark]));
    tr.removeStoredMark(S.marks.link!);
    view.dispatch(tr.scrollIntoView());
    setWiki(null);
    view.focus();
  };

  // Create the view once.
  useLayoutEffect(() => {
    const mount = mountRef.current!;
    const toggle = (type: MarkType, attrs?: Record<string, unknown>): Command => toggleMark(type, attrs);
    const view: EditorView = new EditorView(mount, {
      state: EditorState.create({
        doc: parseInline(value),
        plugins: [
          RULES,
          keymap({
            'Mod-b': toggle(S.marks.strong!),
            'Mod-i': toggle(S.marks.em!),
            'Mod-e': toggle(S.marks.code!),
            'Mod-Shift-x': toggle(S.marks.strike!),
            'Shift-Enter': (state, dispatch) => {
              if (props.current.singleLine) return true;
              dispatch?.(state.tr.replaceSelectionWith(S.nodes.hard_break!.create({ raw: '\n' })).scrollIntoView());
              return true;
            },
          }),
        ],
      }),
      // Phones keep the block's buttons along the bottom edge; keep the caret clear of them.
      scrollMargin: window.matchMedia('(pointer: coarse) and (max-width: 639px)').matches
        ? { top: 5, right: 5, bottom: 64, left: 5 }
        : 5,
      nodeViews: {
        // A link to a page reads as the page's title here too; its address is on hover.
        wikilink: (node) => {
          const dom = document.createElement('a');
          dom.className = 'rt-wikilink';
          dom.dataset.wikiTarget = node.attrs.target as string;
          nameWikiLink(dom, props.current.pages);
          return { dom };
        },
      },
      attributes: () => ({
        role: 'textbox',
        'aria-label': attrs.current.ariaLabel,
        'aria-multiline': attrs.current.singleLine ? 'false' : 'true',
        class: `rt-field ${attrs.current.className}`,
        'data-rich-field': '',
        'data-paste': 'rich',
        'data-placeholder': attrs.current.placeholder ?? '',
        spellcheck: 'true',
        ...attrs.current.dataAttrs,
      }),
      dispatchTransaction(tr: Transaction) {
        const next = view.state.apply(tr);
        view.updateState(next);
        if (tr.docChanged && !tr.getMeta('fromOutside')) {
          const md = serializeInline(next.doc);
          if (md !== lastEmitted.current) {
            lastEmitted.current = md;
            props.current.onChange(md);
          }
        }
        mount.classList.toggle('rt-empty', next.doc.firstChild!.content.size === 0);
        refreshPopups(next);
        force((n) => n + 1);
      },
      handleKeyDown(v, event) {
        const w = wikiRef.current;
        const results = wikiResultsRef.current;
        if (w && results.length > 0) {
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            const d = event.key === 'ArrowDown' ? 1 : -1;
            setWikiIndex((i) => (i + d + results.length) % results.length);
            return true;
          }
          if (event.key === 'Enter' || event.key === 'Tab') {
            const page = results[wikiIndexRef.current];
            if (page) pickPage(page);
            return true;
          }
          if (event.key === 'Escape') {
            setWiki(null);
            return true;
          }
        }
        if (event.isComposing) return false;
        if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'k') {
          // With text selected, ⌘K links it; the app's search shortcut must not see the key.
          if (v.state.selection.empty) return false;
          event.stopPropagation();
          return openLinkEditor(v);
        }
        if (props.current.onKey?.(event, keyInfo(v))) return true;
        if (props.current.singleLine && event.key === 'Enter') return true;
        if (event.key === 'Enter' && !event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey) {
          // Without a block handler, Enter adds a line break.
          v.dispatch(v.state.tr.replaceSelectionWith(S.nodes.hard_break!.create({ raw: '\n' })).scrollIntoView());
          return true;
        }
        return false;
      },
      handlePaste(v, event) {
        const handled = props.current.onPaste?.(event, {
          split: keyInfo(v).split,
          selectionEmpty: v.state.selection.empty,
          insertMarkdown: (md) => insertMarkdown(v, md),
          linkSelection: (href) => {
            const { from, to } = v.state.selection;
            v.dispatch(v.state.tr.addMark(from, to, S.marks.link!.create({ href, form: 'inline' })));
          },
        });
        if (handled) return true;
        // Text goes in as typed: one line in single-line fields, line breaks elsewhere.
        const text = event.clipboardData?.getData('text/plain') ?? '';
        if (!text) return false;
        const clean = text.replace(/\r\n?/g, '\n');
        const nodes: PMNode[] = [];
        (props.current.singleLine ? [clean.replace(/\s*\n+\s*/g, ' ')] : clean.split('\n')).forEach((line, i) => {
          if (i > 0) nodes.push(S.nodes.hard_break!.create({ raw: '\n' }));
          if (line) nodes.push(S.text(line));
        });
        v.dispatch(v.state.tr.replaceSelection(new Slice(S.nodes.paragraph!.create(null, nodes).content, 0, 0)).scrollIntoView());
        return true;
      },
      handleDOMEvents: {
        focus: () => {
          setFocused(true);
          props.current.onFocus?.();
          return false;
        },
        blur: (v) => {
          setFocused(false);
          window.setTimeout(() => {
            if (!v.hasFocus()) {
              setWiki(null);
              setSelectionBox(null);
            }
          }, 120);
          props.current.onBlur?.();
          return false;
        },
        click: (_v, event) => {
          // ⌘/Ctrl-click opens a link, as in the reader; a plain click edits.
          const a = (event.target as HTMLElement).closest('a');
          if (a && (event.metaKey || event.ctrlKey) && a.classList.contains('rt-link')) {
            window.open(a.getAttribute('href') ?? '', '_blank', 'noopener');
            return true;
          }
          if (a) event.preventDefault();
          return false;
        },
      },
    });
    viewRef.current = view;
    mount.classList.toggle('rt-empty', view.state.doc.firstChild!.content.size === 0);
    (view.dom as RichFocusTarget).__richFocus = (offset) => {
      view.focus();
      const doc = view.state.doc;
      const pos = offset === 'end' ? 1 + doc.firstChild!.content.size : posForMarkdownOffset(doc, offset);
      view.dispatch(view.state.tr.setSelection(TextSelection.create(doc, pos)).scrollIntoView());
    };
    (view.dom as RichFocusTarget).__richPlace = (offset) => {
      const { top, bottom, left } = view.coordsAtPos(posForMarkdownOffset(view.state.doc, offset));
      return { value: serializeInline(view.state.doc), top, bottom, left };
    };
    (view.dom as RichFocusTarget).__richCaret = () => markdownOffsetAt(view.state.doc, view.state.selection.head);
    return () => {
      view.destroy();
      viewRef.current = null;
    };
    // The view is made once; later prop changes reach it through refs and the effect below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // A value from outside (undo, a paste handled by the canvas, a draft restored, someone
  // else typing in the same field) replaces only the part that changed, so the caret and
  // selection stay where they were in the text around it. A layout effect, so it lands before
  // the next keystroke is handled.
  useLayoutEffect(() => {
    const view = viewRef.current;
    if (!view || value === lastEmitted.current) return;
    lastEmitted.current = value;
    const doc = parseInline(value);
    const tr = replaceChangedRange(view.state, doc);
    if (tr) view.dispatch(tr.setMeta('fromOutside', true).setMeta('addToHistory', false));
    mountRef.current?.classList.toggle('rt-empty', doc.firstChild!.content.size === 0);
  }, [value]);

  // Titles arrive after the editor does, and change when a page is renamed.
  useEffect(() => {
    mountRef.current?.querySelectorAll<HTMLElement>('a[data-wiki-target]').forEach((a) => nameWikiLink(a, pages));
  }, [pages]);

  // Attributes that depend on props (label, placeholder, cell position) follow them.
  const dataKey = JSON.stringify(dataAttrs);
  useEffect(() => {
    viewRef.current?.setProps({});
  }, [ariaLabel, placeholder, className, dataKey, singleLine]);

  const view = viewRef.current;
  const state = view?.state;
  const toolbarButton = (label: string, shortcut: string, active: boolean, run: () => void, Icon: typeof Bold) => (
    <button
      type="button"
      tabIndex={-1}
      aria-label={`${label} (${shortcut})`}
      aria-pressed={active}
      title={`${label} · ${shortcut}`}
      onMouseDown={(e) => {
        e.preventDefault();
        run();
      }}
      className={`p-1.5 rounded-sm cursor-pointer ${
        active ? 'text-[var(--ink-primary)] bg-[var(--bg-active)]' : 'text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-hover)]'
      }`}
    >
      <Icon className="w-3.5 h-3.5" aria-hidden="true" />
    </button>
  );
  const run = (type: MarkType) => () => {
    if (!view) return;
    toggleMark(type)(view.state, view.dispatch);
    view.focus();
  };
  const linkHere = state ? markActive(state, S.marks.link!) : false;
  const linkResults = linkEditor ? rankPages(pages, linkQuery || linkEditor.text, 6) : [];
  const looksLikeUrl = /^(https?:\/\/|mailto:|\/|#)\S*$/i.test(linkQuery.trim()) || /^[\w-]+(\.[\w-]+)+(\/\S*)?$/.test(linkQuery.trim());

  return (
    <div className="relative">
      <div ref={mountRef} className={`rt-mount ${focused ? 'rt-focused' : ''}`} />
      {selectionBox && state && !wiki && !linkEditor && (
        <div
          role="toolbar"
          aria-label="Format selection"
          style={{ top: selectionBox.top, left: selectionBox.left }}
          className="absolute z-30 inline-flex items-center gap-0.5 p-0.5 rounded-lg border border-[var(--border-default)] bg-[var(--bg-card)] shadow-[var(--shadow-dialog)]"
        >
          {toolbarButton('Bold', `${MOD}B`, markActive(state, S.marks.strong!), run(S.marks.strong!), Bold)}
          {toolbarButton('Italic', `${MOD}I`, markActive(state, S.marks.em!), run(S.marks.em!), Italic)}
          {toolbarButton('Strikethrough', `${MOD}⇧X`, markActive(state, S.marks.strike!), run(S.marks.strike!), Strikethrough)}
          {toolbarButton('Inline code', `${MOD}E`, markActive(state, S.marks.code!), run(S.marks.code!), Code)}
          {toolbarButton('Link', `${MOD}K`, linkHere, () => view && openLinkEditor(view), Link2)}
        </div>
      )}
      {linkEditor && (
        <div
          role="dialog"
          aria-label="Add a link"
          style={{ top: linkEditor.top, left: linkEditor.left }}
          className="absolute z-40 w-[300px] rounded-lg border border-[var(--border-default)] bg-[var(--bg-card)] shadow-[var(--shadow-dialog)] p-1.5"
        >
          <input
            autoFocus
            type="text"
            value={linkQuery}
            placeholder="Paste a link or search pages"
            aria-label="Link address or page"
            onChange={(e) => setLinkQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault();
                setLinkEditor(null);
                viewRef.current?.focus();
              } else if (e.key === 'Enter') {
                e.preventDefault();
                const q = linkQuery.trim();
                if (q && looksLikeUrl) applyLink({ href: /^[\w-]+(\.[\w-]+)+/.test(q) && !/^\w+:/.test(q) ? `https://${q}` : q, form: 'inline' });
                else if (linkResults[0]) applyLink({ href: linkResults[0].path, form: 'wiki' });
              }
            }}
            className="w-full px-2.5 py-1.5 rounded-sm bg-[var(--bg-subtle)] border border-[var(--border-subtle)] text-sm text-[var(--ink-primary)] focus:outline-none focus:border-[var(--accent)]"
          />
          <ul className="mt-1 max-h-56 overflow-auto app-scroll">
            {linkQuery.trim() && looksLikeUrl && (
              <li>
                <button
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => applyLink({ href: linkQuery.trim(), form: 'inline' })}
                  className="w-full text-left px-2.5 py-1.5 rounded-sm text-sm hover:bg-[var(--bg-hover)] cursor-pointer flex items-center gap-2"
                >
                  <Link2 className="w-3.5 h-3.5 text-[var(--ink-muted)]" aria-hidden="true" />
                  <span className="truncate">Link to {linkQuery.trim()}</span>
                </button>
              </li>
            )}
            {!looksLikeUrl &&
              linkResults.map((page) => (
                <li key={page.path}>
                  <button
                    type="button"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => applyLink({ href: page.path, form: 'wiki' })}
                    className="w-full text-left px-2.5 py-1.5 rounded-sm hover:bg-[var(--bg-hover)] cursor-pointer flex items-start gap-2"
                  >
                    <FileText className="w-3.5 h-3.5 mt-0.5 text-[var(--ink-muted)] shrink-0" aria-hidden="true" />
                    <span className="min-w-0">
                      <span className="block text-sm text-[var(--ink-primary)] truncate">{page.title}</span>
                      <span className="block text-2xs font-mono text-[var(--ink-muted)] truncate">{page.path}</span>
                    </span>
                  </button>
                </li>
              ))}
            {linkHere && (
              <li>
                <button
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={removeLink}
                  className="w-full text-left px-2.5 py-1.5 rounded-sm text-sm text-[var(--status-red)] hover:bg-[var(--status-red-bg)] cursor-pointer flex items-center gap-2"
                >
                  <Link2Off className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Remove link</span>
                </button>
              </li>
            )}
          </ul>
        </div>
      )}
      {wiki && wikiResults.length > 0 && (
        <ul
          id={listId}
          role="listbox"
          aria-label="Link to a page"
          style={{ top: wiki.top, left: wiki.left }}
          className="absolute z-30 w-[280px] max-h-64 overflow-auto app-scroll rounded-lg border border-[var(--border-default)] bg-[var(--bg-card)] shadow-[var(--shadow-dialog)] p-1"
        >
          {wikiResults.map((page, i) => (
            <li
              key={page.path}
              role="option"
              aria-selected={i === wikiIndex}
              onMouseDown={(e) => {
                e.preventDefault();
                pickPage(page);
              }}
              onMouseEnter={() => setWikiIndex(i)}
              className={`flex items-start gap-2 px-2.5 py-2 rounded-sm cursor-pointer ${i === wikiIndex ? 'bg-[var(--bg-active)]' : ''}`}
            >
              <FileText className="w-3.5 h-3.5 mt-0.5 shrink-0 text-[var(--ink-muted)]" aria-hidden="true" />
              <span className="min-w-0">
                <span className="block text-sm font-medium text-[var(--ink-primary)] truncate">{page.title}</span>
                <span className="block text-2xs font-mono text-[var(--ink-muted)] truncate">{page.path}</span>
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export type { Mark };
