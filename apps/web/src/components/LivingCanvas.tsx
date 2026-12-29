import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ClipboardEvent, type KeyboardEvent } from 'react';
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  ArrowDown,
  ArrowUp,
  CheckSquare,
  ChevronDown,
  ChevronRight,
  Copy,
  CopyPlus,
  MoreHorizontal,
  Info,
  ListCollapse,
  ListOrdered,
  Code2,
  GitBranch,
  GripVertical,
  Heading1,
  Heading2,
  Heading3,
  ImagePlus,
  List,
  Lock,
  Minus,
  Pilcrow,
  Plus,
  Quote,
  Table2,
  Trash2,
  Upload,
  X,
  Puzzle,
} from 'lucide-react';
import { withBase } from '../ui/base-path';
import { copyText, type ThemeMode } from '../ui/platform';
import { useModeCopy } from './DeveloperMode';
import {
  CALLOUT_BLOCK_KINDS,
  clampIndent,
  createDefaultBlock,
  IMAGE_WIDTHS,
  listItemMarkers,
  nextTableAlign,
  parseMarkdownBlocks,
  serializeMarkdownBlocks,
  type DocBlock,
  type CalloutBlockKind,
  type DocBlockKind,
  type HeadingLevel,
  type TableAlign,
} from '../ui/markdown-blocks';
import {
  adjacentFocusTarget,
  appendTableColumn,
  appendTableRow,
  backspaceEmptyItem,
  clearBlockToParagraph,
  deleteTableColumn,
  deleteTableRow,
  detectIndentUnit,
  duplicateBlock,
  enterAtEndOfQuote,
  enterInItem,
  exitBlockBelow,
  indentCodeLines,
  insertPastedBlocks,
  insertTableColumn,
  insertTableRow,
  pasteIntoItems,
  pasteTableGrid,
  indentItem,
  mergeParagraphIntoPrevious,
  moveBlockBy,
  moveBlockTo,
  moveTableColumn,
  moveTableRow,
  newlineKeepingIndent,
  removeBlockFocusPrevious,
  setTableColumnAlign,
  splitItemTexts,
  splitParagraph,
  splitParagraphTexts,
  tableEnterTarget,
  tableTabTarget,
  TURN_INTO_SOURCES,
  turnBlockInto,
  type BlockOpResult,
  type TurnIntoTarget,
  type CellPos,
  type FocusTarget,
  type PastedItem,
  type TextEdit,
} from '../ui/block-ops';
import {
  canRedo,
  canUndo,
  createHistory,
  historyActionForKey,
  recordHistory,
  redoHistory,
  undoHistory,
  type History,
} from '../ui/editor-history';
import { MarkdownRenderer } from './MarkdownRenderer';
import { ExtensionBlockFrame } from './ExtensionBlockFrame';
import { findBlock, useExtensionBlocks } from '../ui/extension-blocks';
import type { RichFocusTarget, RichKeyInfo, RichPasteInfo, RichTextField as RichTextFieldType } from './RichTextField';
import { domToPasteTree, htmlHasStructure, parseTsv, pastedUrl, pasteTreeToBlocks } from '../ui/paste-html';
import { isCaretOnFirstLine, isCaretOnLastLine, LinkableTextarea } from './WikilinkMenu';
import type { LinkablePage } from '../ui/editor-logic';
import { useKeyboardHeight } from '../ui/keyboard-height';
import { reconcileBlocks } from '../live/block-reconcile';
import { filterSlashOptions } from '../ui/slash-filter';
import { SLASH_OPTIONS, type SlashOption } from '../ui/slash-options';

function SlashIcon({ option }: { option: SlashOption }) {
  switch (option.kind) {
    case 'heading':
      if (option.level === 1) return <Heading1 className="w-4 h-4" aria-hidden="true" />;
      if (option.level === 3) return <Heading3 className="w-4 h-4" aria-hidden="true" />;
      return <Heading2 className="w-4 h-4" aria-hidden="true" />;
    case 'checklist':
      return <CheckSquare className="w-4 h-4" aria-hidden="true" />;
    case 'table':
      return <Table2 className="w-4 h-4" aria-hidden="true" />;
    case 'list':
      return option.ordered ? <ListOrdered className="w-4 h-4" aria-hidden="true" /> : <List className="w-4 h-4" aria-hidden="true" />;
    case 'blockquote':
      return <Quote className="w-4 h-4" aria-hidden="true" />;
    case 'code':
      return <Code2 className="w-4 h-4" aria-hidden="true" />;
    case 'mermaid':
      return <GitBranch className="w-4 h-4" aria-hidden="true" />;
    case 'image':
      return <ImagePlus className="w-4 h-4" aria-hidden="true" />;
    case 'human_lock':
      return <Lock className="w-4 h-4 text-[var(--ink-muted)]" aria-hidden="true" />;
    case 'divider':
      return <Minus className="w-4 h-4" aria-hidden="true" />;
    case 'callout':
      return <Info className="w-4 h-4" aria-hidden="true" />;
    case 'toggle':
      return <ListCollapse className="w-4 h-4" aria-hidden="true" />;
    default:
      return <Pilcrow className="w-4 h-4" aria-hidden="true" />;
  }
}

/** Drag payload type for reordering blocks, kept apart from file drops. */
const BLOCK_DRAG_TYPE = 'application/x-distral-block';

interface CanvasSnapshot {
  blocks: DocBlock[];
  focus: FocusTarget | null;
}

type TextField = HTMLTextAreaElement | HTMLInputElement;

function isComposing(e: KeyboardEvent<TextField>): boolean {
  return e.nativeEvent.isComposing || e.keyCode === 229;
}

function noModifiers(e: KeyboardEvent<TextField>): boolean {
  return !e.metaKey && !e.ctrlKey && !e.altKey;
}

const IS_APPLE =
  typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/.test(navigator.userAgent);
const MOD_LABEL = IS_APPLE ? '⌘' : 'Ctrl+';

/**
 * Types text into a field at the caret, replacing the selection, the way the browser's own paste
 * would: through the field's input event, so React state and the field's undo both see it.
 */
function insertTextAtCaret(field: TextField, text: string): void {
  field.focus();
  if (typeof document.execCommand === 'function' && document.execCommand('insertText', false, text)) return;
  const start = field.selectionStart ?? field.value.length;
  const end = field.selectionEnd ?? start;
  const proto = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  setter?.call(field, field.value.slice(0, start) + text + field.value.slice(end));
  field.setSelectionRange(start + text.length, start + text.length);
  field.dispatchEvent(new Event('input', { bubbles: true }));
}

/**
 * Applies an edit to a text field as one native insertion, so the browser's own undo and
 * the canvas's onChange both see it, then restores the selection the edit asks for.
 */
function applyTextEdit(field: TextField, edit: TextEdit): void {
  const before = field.value;
  const after = edit.text;
  let start = 0;
  while (start < before.length && start < after.length && before[start] === after[start]) start += 1;
  let endBefore = before.length;
  let endAfter = after.length;
  while (endBefore > start && endAfter > start && before[endBefore - 1] === after[endAfter - 1]) {
    endBefore -= 1;
    endAfter -= 1;
  }
  field.setSelectionRange(start, endBefore);
  insertTextAtCaret(field, after.slice(start, endAfter));
  field.setSelectionRange(edit.selectionStart, edit.selectionEnd);
}

/** Languages the code block suggests; any other fence info string still works. */
const CODE_LANGUAGES = [
  'bash', 'c', 'cpp', 'csharp', 'css', 'diff', 'dockerfile', 'go', 'graphql', 'html', 'java',
  'javascript', 'json', 'jsx', 'kotlin', 'markdown', 'php', 'python', 'ruby', 'rust', 'shell',
  'sql', 'swift', 'toml', 'tsx', 'typescript', 'yaml',
];

/** The image size choices, plus the image's own width when it isn't one of them. */
function imageSizeOptions(width: number | undefined): { width: number | undefined; label: string }[] {
  const labels = ['Small', 'Medium', 'Large'];
  const options: { width: number | undefined; label: string }[] = IMAGE_WIDTHS.map((w, i) => ({
    width: w,
    label: labels[i] ?? `${w} px`,
  }));
  options.push({ width: undefined, label: 'Full width' });
  if (width && !options.some((o) => o.width === width)) options.push({ width, label: `${width} px` });
  return options;
}

interface MenuItem {
  label: string;
  onSelect: () => void;
  disabled?: boolean;
  danger?: boolean;
}

/**
 * A small button-and-menu for a table column or row. Opens on click, Enter or Space;
 * arrow keys move between items, Escape closes and returns focus to the button.
 */
function TableAxisMenu({ label, items, className }: { label: string; items: MenuItem[]; className?: string }) {
  const [open, setOpen] = useState(false);
  // The table scrolls sideways and clips what overflows it, so the menu is placed on the
  // page itself, under the button, and closes if the page scrolls.
  const [place, setPlace] = useState<{ top: number; right: number } | null>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const rect = buttonRef.current?.getBoundingClientRect();
    if (rect) setPlace({ top: rect.bottom + 4, right: Math.max(8, window.innerWidth - rect.right) });
    const onDown = (e: MouseEvent) => {
      if (!menuRef.current?.contains(e.target as Node) && !buttonRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onScroll = (e: Event) => {
      if (!menuRef.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', onScroll);
    return () => {
      document.removeEventListener('mousedown', onDown);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', onScroll);
    };
  }, [open]);
  useEffect(() => {
    if (open && place) menuRef.current?.querySelector<HTMLButtonElement>('[role="menuitem"]:not([disabled])')?.focus();
  }, [open, place]);
  const close = () => {
    setOpen(false);
    buttonRef.current?.focus();
  };
  const onMenuKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const enabled = Array.from(
      menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not([disabled])') ?? [],
    );
    const at = enabled.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close();
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const delta = e.key === 'ArrowDown' ? 1 : -1;
      enabled[(at + delta + enabled.length) % enabled.length]?.focus();
    } else if (e.key === 'Home' || e.key === 'End') {
      e.preventDefault();
      (e.key === 'Home' ? enabled[0] : enabled[enabled.length - 1])?.focus();
    } else if (e.key === 'Tab') {
      setOpen(false);
    }
  };
  return (
    <span className="relative inline-flex">
      <button
        ref={buttonRef}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={label}
        title={label}
        onClick={() => {
          setPlace(null);
          setOpen((v) => !v);
        }}
        className={`p-0.5 rounded-sm text-[var(--ink-faint)] hover:text-[var(--ink-primary)] cursor-pointer ${className ?? ''} ${open ? '!opacity-100' : ''}`}
      >
        <MoreHorizontal className="w-3.5 h-3.5" aria-hidden="true" />
      </button>
      {open && place && (
        <div
          ref={menuRef}
          role="menu"
          aria-label={label}
          onKeyDown={onMenuKey}
          style={{ position: 'fixed', top: place.top, right: place.right }}
          className="z-50 min-w-[168px] max-h-[60vh] overflow-y-auto py-1 rounded-sm border border-[var(--border-subtle)] bg-[var(--bg-card)] shadow-[var(--shadow-dialog)] text-xs font-normal text-left"
        >
          {items.map((item) => (
            <button
              key={item.label}
              type="button"
              role="menuitem"
              disabled={item.disabled}
              onClick={() => {
                setOpen(false);
                item.onSelect();
              }}
              className={`block w-full px-3 py-1.5 text-left cursor-pointer disabled:opacity-40 disabled:cursor-default hover:bg-[var(--bg-subtle)] focus:bg-[var(--bg-subtle)] focus:outline-none ${
                item.danger ? 'text-[var(--status-red)]' : 'text-[var(--ink-primary)]'
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>
      )}
    </span>
  );
}

/** ⌘Enter on a Mac, Ctrl+Enter elsewhere: leave a multi-line block for a new paragraph below. */
function isExitKey(e: KeyboardEvent<TextField>): boolean {
  return e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey;
}

const HEADING_PLACEHOLDERS: Record<HeadingLevel, string> = {
  1: 'Heading 1',
  2: 'Heading 2',
  3: 'Heading 3',
  4: 'Heading 4',
  5: 'Heading 5',
  6: 'Heading 6',
};

const HEADING_TEXT_CLASSES: Record<HeadingLevel, string> = {
  1: 'text-xl tracking-[-0.025em] leading-[1.25]',
  2: 'text-lg tracking-[-0.02em] leading-[1.3]',
  3: 'text-base tracking-[-0.01em] leading-[1.35]',
  4: 'text-base leading-[1.4]',
  5: 'text-sm leading-[1.45]',
  6: 'text-sm leading-[1.45] text-[var(--ink-secondary)]',
};

const CALLOUT_LABELS: Record<CalloutBlockKind, string> = {
  note: 'Note',
  tip: 'Tip',
  important: 'Important',
  warning: 'Warning',
  caution: 'Caution',
};

const TURN_INTO_OPTIONS: { value: string; label: string; target: TurnIntoTarget }[] = [
  { value: 'paragraph', label: 'Text', target: { kind: 'paragraph' } },
  { value: 'h1', label: 'Heading 1', target: { kind: 'heading', level: 1 } },
  { value: 'h2', label: 'Heading 2', target: { kind: 'heading', level: 2 } },
  { value: 'h3', label: 'Heading 3', target: { kind: 'heading', level: 3 } },
  { value: 'bullets', label: 'Bulleted list', target: { kind: 'list', ordered: false } },
  { value: 'numbers', label: 'Numbered list', target: { kind: 'list', ordered: true } },
  { value: 'tasks', label: 'To-do list', target: { kind: 'checklist' } },
  { value: 'quote', label: 'Quote', target: { kind: 'blockquote' } },
  { value: 'callout', label: 'Callout', target: { kind: 'callout' } },
  { value: 'toggle', label: 'Toggle', target: { kind: 'toggle' } },
  { value: 'code', label: 'Code', target: { kind: 'code' } },
];

/** What a block was turned into, for the screen reader announcement. */
function turnIntoLabel(target: TurnIntoTarget): string {
  if (target.kind === 'heading') return `Heading ${target.level}`;
  if (target.kind === 'list') return target.ordered ? 'Numbered list' : 'Bulleted list';
  return TURN_INTO_OPTIONS.find((o) => o.target.kind === target.kind)?.label ?? 'Text';
}

/** ⌘⌥0 to ⌘⌥3 (Ctrl+Alt elsewhere), as in Notion: text and headings 1 to 3. */
function turnIntoShortcut(e: { key: string; code: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean }): TurnIntoTarget | null {
  if (!(e.metaKey || e.ctrlKey) || !e.altKey || e.shiftKey) return null;
  // With Option held, Mac keyboards report a symbol as the key, so read the physical key.
  const digit = /^Digit([0-3])$/.exec(e.code)?.[1] ?? (/^[0-3]$/.test(e.key) ? e.key : null);
  if (digit === null) return null;
  if (digit === '0') return { kind: 'paragraph' };
  return { kind: 'heading', level: Number(digit) as 1 | 2 | 3 };
}

const ALIGN_LABELS: Record<'default' | 'left' | 'center' | 'right', string> = {
  default: 'Default alignment',
  left: 'Aligned left',
  center: 'Centered',
  right: 'Aligned right',
};

function alignClass(align: TableAlign | undefined): string {
  if (align === 'center') return 'text-center';
  if (align === 'right') return 'text-right';
  return 'text-left';
}

function AlignIcon({ align }: { align: TableAlign | undefined }) {
  if (align === 'center') return <AlignCenter className="w-3 h-3" aria-hidden="true" />;
  if (align === 'right') return <AlignRight className="w-3 h-3" aria-hidden="true" />;
  return <AlignLeft className={`w-3 h-3 ${align === 'left' ? '' : 'opacity-50'}`} aria-hidden="true" />;
}

export function LivingCanvas({
  markdown,
  theme,
  onChange,
  pages = [],
  onUploadImage,
  workspace,
}: {
  markdown: string;
  theme: ThemeMode;
  /** Workspace of the page, so only extension blocks allowed there are offered and shown. */
  workspace?: string;
  onChange: (nextMarkdown: string) => void;
  /** Pages offered when typing `[[` in prose blocks. */
  pages?: LinkablePage[];
  onUploadImage?: (file: File) => Promise<{ url: string; alt: string } | null>;
}) {
  const lockCopy = useModeCopy();
  useKeyboardHeight();
  // The formatted-text editor (ProseMirror) loads in its own chunk when the canvas opens; until it
  // arrives, a moment at most, fields show their Markdown as before.
  const [rich, setRich] = useState<{
    Field: typeof RichTextFieldType;
    isRichCompatible: (markdown: string) => boolean;
  } | null>(null);
  useEffect(() => {
    let alive = true;
    void Promise.all([import('./RichTextField'), import('../ui/inline-markdown')]).then(([field, md]) => {
      if (alive) setRich({ Field: field.RichTextField, isRichCompatible: md.isRichCompatible });
    });
    return () => {
      alive = false;
    };
  }, []);
  const RichTextField = rich?.Field ?? (() => null);
  const [blocks, setBlocks] = useState<DocBlock[]>(() => parseMarkdownBlocks(markdown));
  const extensionBlocks = useExtensionBlocks();
  const extensionSlashOptions = useMemo<SlashOption[]>(
    () =>
      (extensionBlocks ?? [])
        .filter((b) => !workspace || b.workspaces.includes('*') || b.workspaces.includes(workspace))
        .map((b) => ({
          id: b.info,
          kind: 'code' as const,
          label: b.title,
          description: b.description ?? `Block from ${b.extension_name}`,
          keywords: `extension block ${b.extension_name} ${b.name}`.toLowerCase(),
          preset: { language: b.info, code: b.initial_source },
        })),
    [extensionBlocks, workspace],
  );
  const lastEmittedRef = useRef<string>(markdown);
  const historyRef = useRef<History<CanvasSnapshot>>(createHistory({ blocks, focus: null }));

  // Slash menu state anchored to a specific block ID (`mode: 'replace' | 'insert_after'`)
  const [slashTarget, setSlashTarget] = useState<{
    blockId: string;
    mode: 'replace' | 'insert_after';
    filter: string;
  } | null>(null);
  const [slashIndex, setSlashIndex] = useState(0);
  const [editingMermaidId, setEditingMermaidId] = useState<string | null>(null);
  const [codeCopy, setCodeCopy] = useState<{ id: string; ok: boolean } | null>(null);
  // Spoken by screen readers after block changes that move focus or change the page's shape.
  const [announcement, setAnnouncement] = useState('');
  const say = (message: string) =>
    // A trailing non-breaking space makes the same message count as new when repeated.
    setAnnouncement((prev) => (prev === message ? `${message}\u00a0` : message));
  /** Set by Escape in a code block, so the next Tab leaves the field instead of indenting. */
  const codeTabReleased = useRef(false);
  const [uploadingBlockId, setUploadingBlockId] = useState<string | null>(null);
  const [isDragOver, setIsDragOver] = useState(false);
  // Prose blocks show rendered Markdown until they're focused (Obsidian's Live Preview).
  const [focusedBlockId, setFocusedBlockId] = useState<string | null>(null);
  const [focusTick, setFocusTick] = useState(0);
  const pendingFocusRef = useRef<FocusTarget | null>(null);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dropHint, setDropHint] = useState<{ id: string; position: 'before' | 'after' } | null>(null);

  const pageTitles = useMemo(() => new Map(pages.map((p) => [p.path, p.title])), [pages]);

  const BLOCK_KIND_LABELS: Record<DocBlockKind, string> = {
    heading: 'Heading',
    paragraph: 'Text',
    checklist: 'Tasks',
    list: 'List',
    table: 'Table',
    blockquote: 'Quote',
    code: 'Code',
    mermaid: 'Diagram',
    image: 'Image',
    human_lock: 'Locked',
    divider: 'Divider',
    callout: 'Callout',
    toggle: 'Toggle',
  };
  // Toggles open in the editor unless closed here; the saved page always starts closed.
  const [closedToggles, setClosedToggles] = useState<ReadonlySet<string>>(() => new Set());

  const requestFocus = (target: FocusTarget | null) => {
    if (!target) return;
    pendingFocusRef.current = target;
    setFocusedBlockId(target.blockId);
    setFocusTick((n) => n + 1);
  };

  /** Puts the caret where an edit left it. False while that field isn't on the page yet. */
  const focusNow = (target: FocusTarget): boolean => {
    const container = document.querySelector<HTMLElement>(`[data-block-id="${target.blockId}"]`);
    if (!container) return false;
    let el: HTMLElement | null = null;
    if (target.itemIndex !== undefined) {
      el = container.querySelector<HTMLElement>(`[data-item-index="${target.itemIndex}"] [data-field]`);
    } else if (target.cell) {
      el = container.querySelector<HTMLElement>(`[data-cell="${target.cell.row}:${target.cell.col}"]`);
    }
    el ??=
      container.querySelector<HTMLElement>('[data-primary-field]') ??
      container.querySelector<HTMLElement>('[data-rich-field]') ??
      container.querySelector<HTMLTextAreaElement>('textarea') ??
      container.querySelector<HTMLInputElement>('input[type="text"]');
    if (!el) return false;
    const rich = (el as RichFocusTarget).__richFocus;
    if (rich) {
      rich(target.offset === undefined ? 'end' : target.offset);
      return true;
    }
    if (!(el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement)) {
      el.focus();
      return true;
    }
    const field: TextField = el;
    field.focus();
    const len = field.value.length;
    const at = target.offset === undefined || target.offset === 'end' ? len : Math.min(target.offset, len);
    try {
      field.setSelectionRange(at, at);
    } catch {
      // Some inputs don't take a selection; focus alone is enough there.
    }
    return true;
  };

  // A layout effect, so the caret has moved before the next key arrives. A frame later, someone
  // typing on after Enter would have had their first letters put in the block they just left.
  useLayoutEffect(() => {
    const target = pendingFocusRef.current;
    if (!target) return;
    pendingFocusRef.current = null;
    if (!focusNow(target)) requestAnimationFrame(() => focusNow(target));
  }, [blocks, focusTick]);

  const handleImageFileForBlock = async (blockId: string | null, file: File) => {
    if (!onUploadImage) return;
    setUploadingBlockId(blockId ?? 'canvas');
    try {
      const uploaded = await onUploadImage(file);
      if (!uploaded) return;
      if (blockId) {
        updateBlock(
          blockId,
          (b) => (b.kind === 'image' ? { ...b, src: uploaded.url, alt: b.alt || uploaded.alt } : b),
          false,
        );
      } else {
        const created = createDefaultBlock('image');
        if (created.kind === 'image') {
          created.src = uploaded.url;
          created.alt = uploaded.alt;
        }
        commitBlocks([...blocks, created]);
      }
    } finally {
      setUploadingBlockId(null);
    }
  };

  // A layout effect, so text from outside (someone else typing) reaches the blocks before the
  // next keystroke can be handled against the old ones.
  useLayoutEffect(() => {
    if (markdown !== lastEmittedRef.current) {
      lastEmittedRef.current = markdown;
      // Keep the ids of blocks that survived (someone else typing), so the field in use stays put.
      const parsed = reconcileBlocks(blocks, parseMarkdownBlocks(markdown), (b) => serializeMarkdownBlocks([b]));
      historyRef.current = createHistory({ blocks: parsed, focus: null });
      setBlocks(parsed);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [markdown]);

  /**
   * Every change goes through here. `coalesceKey` folds a burst of typing in one field into a
   * single undo step; structural changes leave it out and get a step of their own.
   */
  const commitBlocks = (
    next: DocBlock[],
    opts: { coalesceKey?: string; focus?: FocusTarget | null } = {},
  ) => {
    const safe = next.length > 0 ? next : [createDefaultBlock('paragraph')];
    const serialized = serializeMarkdownBlocks(safe);
    lastEmittedRef.current = serialized;
    const focus =
      opts.focus ?? (focusedBlockId ? { blockId: focusedBlockId, offset: 'end' as const } : null);
    historyRef.current = recordHistory(
      historyRef.current,
      { blocks: safe, focus },
      opts.coalesceKey ? { coalesceKey: opts.coalesceKey } : {},
    );
    setBlocks(safe);
    if (opts.focus) requestFocus(opts.focus);
    onChange(serialized);
  };

  const applyResult = (result: BlockOpResult | null): boolean => {
    if (!result) return false;
    setSlashTarget(null);
    commitBlocks(result.blocks, { focus: result.focus });
    return true;
  };

  const restoreSnapshot = (snap: CanvasSnapshot) => {
    const serialized = serializeMarkdownBlocks(snap.blocks);
    lastEmittedRef.current = serialized;
    setSlashTarget(null);
    setBlocks(snap.blocks);
    onChange(serialized);
    const focusId = snap.focus?.blockId;
    if (focusId && snap.blocks.some((b) => b.id === focusId)) requestFocus({ blockId: focusId, offset: 'end' });
  };

  const undo = () => {
    const h = historyRef.current;
    if (!canUndo(h)) return;
    historyRef.current = undoHistory(h);
    restoreSnapshot(historyRef.current.present);
  };

  const redo = () => {
    const h = historyRef.current;
    if (!canRedo(h)) return;
    historyRef.current = redoHistory(h);
    restoreSnapshot(historyRef.current.present);
  };

  /** Edits a block's fields. Typing (`coalesce`) shares one undo step per pause. */
  const updateBlock = (id: string, patch: (b: DocBlock) => DocBlock, coalesce = true) => {
    commitBlocks(
      blocks.map((b) => (b.id === id ? { ...patch(b), dirty: true } : b)),
      coalesce ? { coalesceKey: `edit:${id}` } : {},
    );
  };

  const moveBlock = (id: string, delta: -1 | 1) => {
    const idx = blocks.findIndex((b) => b.id === id);
    const target = idx + delta;
    if (idx === -1 || target < 0 || target >= blocks.length) return;
    const copy = [...blocks];
    const [item] = copy.splice(idx, 1);
    copy.splice(target, 0, item!);
    commitBlocks(copy);
    say(`Moved ${delta < 0 ? 'up' : 'down'}, now ${target + 1} of ${blocks.length}`);
  };

  const removeBlock = (id: string, focusPrevious = false) => {
    const result = removeBlockFocusPrevious(blocks, id);
    commitBlocks(result.blocks, focusPrevious ? { focus: result.focus } : {});
    if (!focusPrevious) say('Block deleted');
  };

  const replaceBlockWith = (blockId: string, created: DocBlock) => {
    setSlashTarget(null);
    setSlashIndex(0);
    commitBlocks(
      blocks.map((b) => (b.id === blockId ? created : b)),
      { focus: { blockId: created.id, offset: 'end' } },
    );
  };

  const tryAutoConvertParagraph = (blockId: string, val: string): boolean => {
    const headingMatch = val.match(/^(#{1,6}) (.*)$/);
    if (headingMatch && !val.includes('\n')) {
      const level = headingMatch[1]!.length as HeadingLevel;
      const base = createDefaultBlock('heading');
      if (base.kind === 'heading') {
        replaceBlockWith(blockId, { ...base, level, text: headingMatch[2] ?? '' });
        return true;
      }
    }
    const bulletMatch = val.match(/^[-*] (.*)$/);
    if (bulletMatch && !val.includes('\n')) {
      const base = createDefaultBlock('list');
      if (base.kind === 'list') {
        replaceBlockWith(blockId, {
          ...base,
          ordered: false,
          items: [{ text: bulletMatch[1] ?? '', indent: 0 }],
        });
        return true;
      }
    }
    const orderedMatch = val.match(/^1\. (.*)$/);
    if (orderedMatch && !val.includes('\n')) {
      const base = createDefaultBlock('list');
      if (base.kind === 'list') {
        replaceBlockWith(blockId, {
          ...base,
          ordered: true,
          items: [{ text: orderedMatch[1] ?? '', indent: 0 }],
        });
        return true;
      }
    }
    const checkMatch = val.match(/^(?:- \[ \]|\[ ?\]) (.*)$/);
    if (checkMatch && !val.includes('\n')) {
      const base = createDefaultBlock('checklist');
      if (base.kind === 'checklist') {
        replaceBlockWith(blockId, {
          ...base,
          items: [{ checked: false, text: checkMatch[1] ?? '', indent: 0 }],
        });
        return true;
      }
    }
    const quoteMatch = val.match(/^> (.*)$/);
    if (quoteMatch && !val.includes('\n')) {
      const base = createDefaultBlock('blockquote');
      if (base.kind === 'blockquote') {
        replaceBlockWith(blockId, { ...base, text: quoteMatch[1] ?? '' });
        return true;
      }
    }
    const fenceMatch = val.match(/^(```|~~~)([^\s`]*)$/);
    if (fenceMatch && fenceMatch[2]!.length === 0) {
      const base = createDefaultBlock('code');
      if (base.kind === 'code') {
        replaceBlockWith(blockId, { ...base, ...(fenceMatch[1] === '~~~' ? { fence: '~~~' } : {}) });
        return true;
      }
    }
    if (val === '---') {
      const divBlock = createDefaultBlock('divider');
      const nextPara = createDefaultBlock('paragraph');
      const idx = blocks.findIndex((b) => b.id === blockId);
      const next = [...blocks];
      if (idx !== -1) {
        next.splice(idx, 1, divBlock, nextPara);
      } else {
        next.push(divBlock, nextPara);
      }
      commitBlocks(next, { focus: { blockId: nextPara.id, offset: 0 } });
      return true;
    }
    return false;
  };

  /** Where the caret goes in a block just added: its first item, its first header cell, or its text. */
  const focusForNewBlock = (created: DocBlock): FocusTarget => {
    if (created.kind === 'list' || created.kind === 'checklist') {
      return { blockId: created.id, itemIndex: 0, offset: 'end' };
    }
    if (created.kind === 'table') return { blockId: created.id, cell: { row: -1, col: 0 }, offset: 0 };
    return { blockId: created.id, offset: 'end' };
  };

  /**
   * Keys shared by multi-line blocks (quote, locked section, code): ⌘/Ctrl+Enter leaves for a
   * new paragraph, and Backspace in an empty block turns it into a paragraph. True when used.
   */
  /**
   * Code-editor keys in a code block: Tab and Shift+Tab indent and outdent (after Escape,
   * Tab moves focus on as usual, so keyboard users are never trapped), and Enter keeps the
   * line's indentation.
   */
  const handleCodeKey = (e: KeyboardEvent<HTMLTextAreaElement>): boolean => {
    if (isComposing(e)) return false;
    const el = e.currentTarget;
    if (e.key === 'Escape') {
      codeTabReleased.current = true;
      return false;
    }
    const released = codeTabReleased.current;
    codeTabReleased.current = false;
    if (e.key === 'Tab' && !e.altKey && !e.metaKey && !e.ctrlKey) {
      if (released) return true;
      e.preventDefault();
      const unit = detectIndentUnit(el.value);
      applyTextEdit(el, indentCodeLines(el.value, el.selectionStart, el.selectionEnd, unit, e.shiftKey));
      return true;
    }
    if (e.key === 'Enter' && noModifiers(e) && !e.shiftKey) {
      e.preventDefault();
      applyTextEdit(el, newlineKeepingIndent(el.value, el.selectionStart, el.selectionEnd));
      return true;
    }
    return false;
  };

  const handleMultilineBlockKey = (e: KeyboardEvent<TextField>, blockId: string): boolean => {
    if (isComposing(e)) return false;
    if (isExitKey(e)) {
      e.preventDefault();
      applyResult(exitBlockBelow(blocks, blockId));
      return true;
    }
    const el = e.currentTarget;
    if (e.key === 'Backspace' && noModifiers(e) && el.selectionStart === 0 && el.selectionEnd === 0) {
      if (applyResult(clearBlockToParagraph(blocks, blockId))) {
        e.preventDefault();
        return true;
      }
    }
    return false;
  };

  const insertBlockAt = (
    anchorId: string,
    kind: DocBlockKind,
    mode: 'replace' | 'insert_after',
    option?: Pick<SlashOption, 'preset' | 'level' | 'ordered'>,
  ) => {
    let created = createDefaultBlock(kind);
    if (created.kind === 'code' && option?.preset) {
      created = { ...created, language: option.preset.language, code: option.preset.code };
    } else if (created.kind === 'heading' && option?.level) {
      created = { ...created, level: option.level };
    } else if (created.kind === 'list' && option?.ordered) {
      created = { ...created, ordered: true };
    }
    const next = [...blocks];
    const idx = next.findIndex((b) => b.id === anchorId);
    const at = idx === -1 ? next.length : mode === 'replace' ? idx : idx + 1;
    next.splice(at, idx !== -1 && mode === 'replace' ? 1 : 0, created);
    let caretBlock = created;
    if (created.kind === 'divider') {
      // A divider takes no text, so the caret goes on to the paragraph after it.
      const after = next[at + 1];
      if (after?.kind === 'paragraph') {
        caretBlock = after;
      } else {
        caretBlock = createDefaultBlock('paragraph');
        next.splice(at + 1, 0, caretBlock);
      }
    }
    setSlashTarget(null);
    setSlashIndex(0);
    if (created.kind === 'mermaid') setEditingMermaidId(created.id);
    commitBlocks(next, {
      focus: created.kind === 'divider' ? { blockId: caretBlock.id, offset: 0 } : focusForNewBlock(created),
    });
  };

  /**
   * ArrowUp on a field's first line, or ArrowDown on its last, moves to the next block that
   * takes text. Returns true when it moved.
   */
  const handleArrowNav = (e: KeyboardEvent<TextField>, blockId: string): boolean => {
    if ((e.key !== 'ArrowUp' && e.key !== 'ArrowDown') || e.shiftKey || !noModifiers(e)) return false;
    const el = e.currentTarget;
    if (el.selectionStart !== el.selectionEnd) return false;
    const dir = e.key === 'ArrowUp' ? -1 : 1;
    if (el instanceof HTMLTextAreaElement) {
      const caret = el.selectionStart ?? 0;
      const atEdge = dir === -1 ? isCaretOnFirstLine(el, caret) : isCaretOnLastLine(el, caret);
      if (!atEdge) return false;
    }
    const target = adjacentFocusTarget(blocks, blockId, dir);
    if (!target) return false;
    e.preventDefault();
    requestFocus(target);
    return true;
  };

  /** Arrow keys inside a list or checklist: item to item, then out to the blocks around it. */
  const handleItemArrow = (e: KeyboardEvent<TextField>, blockId: string, itemIndex: number, count: number) => {
    if ((e.key !== 'ArrowUp' && e.key !== 'ArrowDown') || e.shiftKey || !noModifiers(e)) return;
    const dir = e.key === 'ArrowUp' ? -1 : 1;
    const nextIndex = itemIndex + dir;
    if (nextIndex >= 0 && nextIndex < count) {
      e.preventDefault();
      requestFocus({ blockId, itemIndex: nextIndex, offset: e.currentTarget.selectionStart ?? 'end' });
      return;
    }
    handleArrowNav(e, blockId);
  };

  const handleItemKeyDown = (
    e: KeyboardEvent<HTMLInputElement>,
    block: Extract<DocBlock, { kind: 'list' } | { kind: 'checklist' }>,
    itemIndex: number,
  ) => {
    if (isComposing(e)) return;
    const el = e.currentTarget;
    if (e.key === 'Enter' && noModifiers(e) && !e.shiftKey) {
      e.preventDefault();
      applyResult(enterInItem(blocks, block.id, itemIndex, el.selectionStart ?? el.value.length));
      return;
    }
    if (e.key === 'Backspace' && block.items[itemIndex]?.text === '' && noModifiers(e)) {
      e.preventDefault();
      applyResult(backspaceEmptyItem(blocks, block.id, itemIndex));
      return;
    }
    if (e.key === 'Tab' && noModifiers(e)) {
      // Keep Tab inside the list, even when the item can't move further.
      e.preventDefault();
      const next = indentItem(blocks, block.id, itemIndex, e.shiftKey ? -1 : 1);
      if (next) {
        commitBlocks(next, {
          focus: { blockId: block.id, itemIndex, offset: el.selectionStart ?? 'end' },
        });
      }
      return;
    }
    handleItemArrow(e, block.id, itemIndex, block.items.length);
  };

  const handleCellKeyDown = (
    e: KeyboardEvent<HTMLInputElement>,
    block: Extract<DocBlock, { kind: 'table' }>,
    pos: CellPos,
  ) => {
    if (isComposing(e) || !noModifiers(e)) return;
    const rowCount = block.rows.length;
    const goTo = (target: CellPos | 'append' | null) => {
      if (!target) return false;
      e.preventDefault();
      if (target === 'append') {
        const next = appendTableRow(blocks, block.id);
        if (next) {
          commitBlocks(next, {
            focus: { blockId: block.id, cell: { row: rowCount, col: e.key === 'Enter' ? pos.col : 0 }, offset: 0 },
          });
        }
      } else {
        requestFocus({ blockId: block.id, cell: target, offset: 'end' });
      }
      return true;
    };
    if (e.key === 'Tab') {
      goTo(tableTabTarget(rowCount, block.headers.length, pos, e.shiftKey ? 'prev' : 'next'));
      return;
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      goTo(tableEnterTarget(rowCount, pos));
      return;
    }
    if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && !e.shiftKey) {
      const row = pos.row + (e.key === 'ArrowUp' ? -1 : 1);
      if (row >= -1 && row < rowCount) {
        goTo({ row, col: pos.col });
      } else {
        handleArrowNav(e, block.id);
      }
    }
  };

  const onProseFocus = (id: string) => setFocusedBlockId(id);
  const onProseBlur = (id: string) => setFocusedBlockId((prev) => (prev === id ? null : prev));

  /** Rendered Markdown that stands in for an unfocused prose block; a click or Tab edits it. */
  const renderLivePreview = (block: DocBlock, text: string, label: string) => (
    <div
      role="button"
      tabIndex={0}
      aria-label={`Edit ${label}`}
      onFocus={() => requestFocus({ blockId: block.id, offset: 'end' })}
      onClickCapture={(e) => {
        const anchor = (e.target as HTMLElement).closest('a');
        // A plain click edits; ⌘/Ctrl-click still opens a link in a new tab.
        if (anchor && !(e.metaKey || e.ctrlKey)) e.preventDefault();
        if (!(e.metaKey || e.ctrlKey)) requestFocus({ blockId: block.id, offset: 'end' });
      }}
      className="live-preview cursor-text focus:outline-none"
    >
      <MarkdownRenderer markdown={text} theme={theme} pageTitles={pageTitles} />
    </div>
  );

  const showsPreview = (block: DocBlock, text: string) =>
    focusedBlockId !== block.id && text.trim() !== '' && slashTarget?.blockId !== block.id;

  const filteredSlashOptions = useMemo(() => {
    if (!slashTarget) return [];
    return filterSlashOptions([...SLASH_OPTIONS, ...extensionSlashOptions], slashTarget.filter);
  }, [slashTarget, extensionSlashOptions]);

  /** The menu option's element id, which the text field points at while the option is highlighted. */
  const slashOptionId = (blockId: string, opt: SlashOption) => `slash-${blockId}-${opt.id.replace(/[^a-z0-9-]/gi, '-')}`;

  // Arrow keys can move past the visible part of the menu; keep the highlighted option in view.
  const slashSelected = slashTarget && filteredSlashOptions[slashIndex];
  const slashSelectedId = slashSelected ? slashOptionId(slashTarget.blockId, slashSelected) : null;
  useEffect(() => {
    if (slashSelectedId) document.getElementById(slashSelectedId)?.scrollIntoView({ block: 'nearest' });
  }, [slashSelectedId]);

  const renderSlashMenu = (blockId: string) => {
    if (!slashTarget || slashTarget.blockId !== blockId) return null;
    const options = filteredSlashOptions;

    return (
      <div
        id={`slash-menu-${blockId}`}
        role="listbox"
        aria-label="Insert block"
        className="mt-2 w-72 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] shadow-[var(--shadow-dialog)] p-1.5 z-30"
      >
        <div className="px-2.5 py-1 text-2xs font-medium text-[var(--ink-muted)] flex items-center justify-between">
          <span>Insert block</span>
          <span className="font-mono text-2xs">↑↓ ↵ Esc</span>
        </div>
        {options.length === 0 ? (
          <div className="px-2.5 py-3 text-xs text-[var(--ink-muted)]">No matching block.</div>
        ) : (
          <div className="max-h-64 overflow-y-auto app-scroll space-y-0.5">
            {options.map((opt, idx) => {
              const selected = idx === slashIndex;
              return (
                <button
                  key={opt.id}
                  id={slashOptionId(blockId, opt)}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  tabIndex={-1}
                  onMouseDown={(e) => e.preventDefault()}
                  onMouseEnter={() => setSlashIndex(idx)}
                  onClick={() => insertBlockAt(blockId, opt.kind, slashTarget.mode, opt)}
                  className={`w-full text-left px-2.5 py-1.5 rounded-sm flex items-center gap-2.5 transition-colors cursor-pointer ${
                    selected ? 'bg-[var(--bg-active)]' : 'hover:bg-[var(--bg-hover)]'
                  }`}
                >
                  <span className="w-7 h-7 rounded-sm bg-[var(--bg-subtle)] text-[var(--ink-secondary)] flex items-center justify-center shrink-0">
                    {opt.preset ? <Puzzle className="w-4 h-4" aria-hidden="true" /> : <SlashIcon option={opt} />}
                  </span>
                  <div className="min-w-0">
                    <div className="text-xs font-medium text-[var(--ink-primary)] truncate">
                      {opt.label}
                    </div>
                    <div className="text-2xs text-[var(--ink-muted)] truncate">
                      {opt.description}
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </div>
    );
  };


  const appendBlock = (kind: DocBlockKind) => {
    const created = createDefaultBlock(kind);
    if (created.kind === 'mermaid') setEditingMermaidId(created.id);
    commitBlocks([...blocks, created], { focus: focusForNewBlock(created) });
  };

  const [pasteNote, setPasteNote] = useState<string | null>(null);
  useEffect(() => {
    if (!pasteNote) return;
    const t = window.setTimeout(() => setPasteNote(null), 6000);
    return () => window.clearTimeout(t);
  }, [pasteNote]);

  /**
   * Pasting into a text field: keeps headings, lists, tables, links and formatting from other
   * apps, splits pasted Markdown into blocks, links selected text to a pasted address, and fills
   * tables from spreadsheets. Code and other plain fields keep the browser's own paste.
   */
  const handleRichPaste = (e: ClipboardEvent<HTMLDivElement>, html: string, text: string) => {
    const field = (e.target as HTMLElement).closest<HTMLElement>('[data-paste="rich"]');
    if (!field || e.nativeEvent.defaultPrevented) return;
    // Formatted fields handle their own paste (`pasteIntoRich`).
    if (!(field instanceof HTMLTextAreaElement || field instanceof HTMLInputElement)) return;
    const blockId = field.closest<HTMLElement>('[data-block-id]')?.dataset.blockId;
    const block = blocks.find((b) => b.id === blockId);
    if (!block) return;
    const selStart = field.selectionStart ?? field.value.length;
    const selEnd = field.selectionEnd ?? selStart;
    const singleLine = field instanceof HTMLInputElement || block.kind === 'heading';

    // A web address pasted over selected text links that text.
    const url = pastedUrl(text);
    if (url && selStart !== selEnd) {
      e.preventDefault();
      const label = field.value.slice(Math.min(selStart, selEnd), Math.max(selStart, selEnd));
      insertTextAtCaret(field, `[${label}](${url})`);
      return;
    }

    let converted: DocBlock[] | null = null;
    let skippedImages = 0;
    if (html && typeof DOMParser !== 'undefined') {
      const tree = domToPasteTree(new DOMParser().parseFromString(html, 'text/html').body);
      if (htmlHasStructure(tree)) {
        const result = pasteTreeToBlocks(tree);
        converted = result.blocks;
        skippedImages = result.skippedImages;
      }
    }
    if (skippedImages > 0) {
      setPasteNote(
        skippedImages === 1
          ? "One picture on the clipboard couldn't come along. Drop or paste the image file itself to add it."
          : `${skippedImages} pictures on the clipboard couldn't come along. Drop or paste the image files themselves to add them.`,
      );
    }

    // Table cells: a grid fills the table from this cell; anything else goes in as one line.
    const cell = field.dataset.cell?.split(':').map(Number);
    if (block.kind === 'table' && cell && cell.length === 2) {
      const table = converted?.find((b) => b.kind === 'table');
      const grid =
        table && table.kind === 'table' ? [table.headers, ...table.rows] : (parseTsv(text) ?? null);
      if (grid && (grid.length > 1 || (grid[0]?.length ?? 0) > 1)) {
        e.preventDefault();
        applyResult(pasteTableGrid(blocks, block.id, { row: cell[0]!, col: cell[1]! }, grid));
        return;
      }
    }

    // List and to-do items: several lines become several items.
    const itemIndex = Number(field.closest<HTMLElement>('[data-item-index]')?.dataset.itemIndex);
    if ((block.kind === 'list' || block.kind === 'checklist') && Number.isInteger(itemIndex)) {
      const fromHtml = converted?.flatMap((b): PastedItem[] =>
        b.kind === 'list' || b.kind === 'checklist'
          ? b.items.map((it) => ({ text: it.text, indent: it.indent, ...('checked' in it ? { checked: it.checked } : {}) }))
          : b.kind === 'paragraph' || b.kind === 'heading'
            ? b.text.split('\n').map((t) => ({ text: t }))
            : [],
      );
      const lines =
        fromHtml && fromHtml.length > 0
          ? fromHtml
          : text
              .replace(/\r\n?/g, '\n')
              .split('\n')
              .filter((l) => l.trim() !== '')
              .map((l) => {
                const m = l.match(/^(\s*)(?:[-*+]|\d+[.)])\s+(?:\[([ xX])\]\s+)?(.*)$/);
                return m
                  ? { text: m[3]!, indent: Math.floor(m[1]!.replace(/\t/g, '  ').length / 2), ...(m[2] ? { checked: m[2] !== ' ' } : {}) }
                  : { text: l.trim() };
              });
      if (lines.length > 1) {
        e.preventDefault();
        applyResult(pasteIntoItems(blocks, block.id, itemIndex, selStart, selEnd, lines));
        return;
      }
      if (lines.length === 1 && converted) {
        e.preventDefault();
        insertTextAtCaret(field, lines[0]!.text);
      }
      return;
    }

    // Plain text that is Markdown with structure (a list, a heading, a table) becomes blocks.
    if (!converted && block.kind === 'paragraph' && /\n/.test(text.trim())) {
      const parsed = parseMarkdownBlocks(text.replace(/\r\n?/g, '\n'));
      if (parsed.length > 1 || (parsed[0] && parsed[0].kind !== 'paragraph')) converted = parsed;
    }
    if (!converted || converted.length === 0) return;

    const onlyText = converted.length === 1 && converted[0]!.kind === 'paragraph';
    if (onlyText || singleLine) {
      const flat = onlyText
        ? (converted[0] as Extract<DocBlock, { kind: 'paragraph' }>).text
        : serializeMarkdownBlocks(converted).trim();
      e.preventDefault();
      insertTextAtCaret(field, singleLine ? flat.replace(/\s*\n+\s*/g, ' ') : flat);
      return;
    }
    if (block.kind === 'paragraph') {
      e.preventDefault();
      applyResult(insertPastedBlocks(blocks, block.id, selStart, selEnd, converted));
      return;
    }
    // Quotes, callouts, toggles and locked sections hold Markdown: paste it as Markdown text.
    e.preventDefault();
    insertTextAtCaret(field, serializeMarkdownBlocks(converted).trim());
  };

  // Fields shown as formatted text stay that way for this edit, even if a keystroke makes their
  // Markdown unusual, so focus never jumps between two kinds of field mid-word.
  const richIds = useRef(new Set<string>());
  const useRich = (key: string, text: string): boolean => {
    if (!rich) return false;
    if (richIds.current.has(key)) return true;
    if (!rich.isRichCompatible(text)) return false;
    richIds.current.add(key);
    return true;
  };

  /** Arrow keys at a formatted field's top or bottom edge move to the block above or below. */
  const richArrow = (e: globalThis.KeyboardEvent, info: RichKeyInfo, blockId: string): boolean => {
    if ((e.key !== 'ArrowUp' && e.key !== 'ArrowDown') || e.shiftKey || e.metaKey || e.ctrlKey || e.altKey) return false;
    const up = e.key === 'ArrowUp';
    if (up ? !info.atTopEdge : !info.atBottomEdge) return false;
    const target = adjacentFocusTarget(blocks, blockId, up ? -1 : 1);
    if (!target) return false;
    requestFocus(target);
    return true;
  };

  const plainKey = (e: globalThis.KeyboardEvent) => !e.metaKey && !e.ctrlKey && !e.altKey;

  /** Keys in a formatted list or to-do item: the same behaviour as the plain item fields. */
  const richItemKey = (
    e: globalThis.KeyboardEvent,
    info: RichKeyInfo,
    block: Extract<DocBlock, { kind: 'list' } | { kind: 'checklist' }>,
    itemIdx: number,
  ): boolean => {
    if (!plainKey(e)) return false;
    if (e.key === 'Enter' && !e.shiftKey) {
      const { before, after } = info.split();
      return applyResult(splitItemTexts(blocks, block.id, itemIdx, before, after));
    }
    if (e.key === 'Backspace' && info.empty) return applyResult(backspaceEmptyItem(blocks, block.id, itemIdx));
    if (e.key === 'Tab') {
      const next = indentItem(blocks, block.id, itemIdx, e.shiftKey ? -1 : 1);
      if (next) commitBlocks(next);
      return true;
    }
    if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && !e.shiftKey) {
      const ni = itemIdx + (e.key === 'ArrowUp' ? -1 : 1);
      if (ni >= 0 && ni < block.items.length) {
        requestFocus({ blockId: block.id, itemIndex: ni, offset: 'end' });
        return true;
      }
      return richArrow(e, info, block.id);
    }
    return false;
  };

  /** Keys in a formatted table cell: Tab and Enter walk the cells, arrows move between rows. */
  const richCellKey = (
    e: globalThis.KeyboardEvent,
    info: RichKeyInfo,
    block: Extract<DocBlock, { kind: 'table' }>,
    pos: CellPos,
  ): boolean => {
    if (!plainKey(e)) return false;
    const rowCount = block.rows.length;
    const goTo = (target: CellPos | 'append' | null): boolean => {
      if (!target) return false;
      if (target === 'append') {
        const next = appendTableRow(blocks, block.id);
        if (next) {
          commitBlocks(next, {
            focus: { blockId: block.id, cell: { row: rowCount, col: e.key === 'Enter' ? pos.col : 0 }, offset: 0 },
          });
        }
      } else requestFocus({ blockId: block.id, cell: target, offset: 'end' });
      return true;
    };
    if (e.key === 'Tab') return goTo(tableTabTarget(rowCount, block.headers.length, pos, e.shiftKey ? 'prev' : 'next')) || true;
    if (e.key === 'Enter' && !e.shiftKey) return goTo(tableEnterTarget(rowCount, pos));
    if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && !e.shiftKey) {
      const row = pos.row + (e.key === 'ArrowUp' ? -1 : 1);
      if (row >= -1 && row < rowCount) return goTo({ row, col: pos.col });
      return richArrow(e, info, block.id);
    }
    return false;
  };

  /**
   * Paste into a formatted field: the same rules as the plain fields (links over a selection,
   * structure from other apps, Markdown as blocks, lists and spreadsheets), using the text
   * before and after the selection as Markdown.
   */
  const pasteIntoRich = (
    e: globalThis.ClipboardEvent,
    info: RichPasteInfo,
    block: DocBlock,
    where: { itemIndex?: number; cell?: CellPos } = {},
  ): boolean => {
    const data = e.clipboardData;
    if (!data) return false;
    const html = data.getData('text/html');
    const text = data.getData('text/plain');
    if (onUploadImage && !text.trim() && !/<table[\s>]/i.test(html)) {
      const file = Array.from(data.items ?? [])
        .find((it) => it.type.startsWith('image/'))
        ?.getAsFile();
      if (file) {
        void handleImageFileForBlock(null, file);
        return true;
      }
    }
    const url = pastedUrl(text);
    if (url && !info.selectionEmpty) {
      info.linkSelection(url);
      return true;
    }
    let converted: DocBlock[] | null = null;
    if (html && typeof DOMParser !== 'undefined') {
      const tree = domToPasteTree(new DOMParser().parseFromString(html, 'text/html').body);
      if (htmlHasStructure(tree)) {
        const result = pasteTreeToBlocks(tree);
        converted = result.blocks;
        if (result.skippedImages > 0) {
          setPasteNote(
            result.skippedImages === 1
              ? "One picture on the clipboard couldn't come along. Drop or paste the image file itself to add it."
              : `${result.skippedImages} pictures on the clipboard couldn't come along. Drop or paste the image files themselves to add them.`,
          );
        }
      }
    }
    if (block.kind === 'table' && where.cell) {
      const table = converted?.find((b) => b.kind === 'table');
      const grid = table && table.kind === 'table' ? [table.headers, ...table.rows] : parseTsv(text);
      if (grid && (grid.length > 1 || (grid[0]?.length ?? 0) > 1)) {
        applyResult(pasteTableGrid(blocks, block.id, where.cell, grid));
        return true;
      }
    }
    if ((block.kind === 'list' || block.kind === 'checklist') && where.itemIndex !== undefined) {
      const fromHtml = converted?.flatMap((b): PastedItem[] =>
        b.kind === 'list' || b.kind === 'checklist'
          ? b.items.map((it) => ({ text: it.text, indent: it.indent, ...('checked' in it ? { checked: it.checked } : {}) }))
          : b.kind === 'paragraph' || b.kind === 'heading'
            ? b.text.split('\n').map((t) => ({ text: t }))
            : [],
      );
      const lines =
        fromHtml && fromHtml.length > 0
          ? fromHtml
          : text
              .replace(/\r\n?/g, '\n')
              .split('\n')
              .filter((l) => l.trim() !== '')
              .map((l) => {
                const m = l.match(/^(\s*)(?:[-*+]|\d+[.)])\s+(?:\[([ xX])\]\s+)?(.*)$/);
                return m
                  ? { text: m[3]!, indent: Math.floor(m[1]!.replace(/\t/g, '  ').length / 2), ...(m[2] ? { checked: m[2] !== ' ' } : {}) }
                  : { text: l.trim() };
              });
      if (lines.length > 1) {
        const { before, after } = info.split();
        const temp = blocks.map((b) =>
          b.id === block.id && (b.kind === 'list' || b.kind === 'checklist')
            ? { ...b, items: b.items.map((it, i) => (i === where.itemIndex ? { ...it, text: before + after } : it)) }
            : b,
        ) as DocBlock[];
        applyResult(pasteIntoItems(temp, block.id, where.itemIndex, before.length, before.length, lines));
        return true;
      }
      if (lines.length === 1 && converted) {
        info.insertMarkdown(lines[0]!.text);
        return true;
      }
      return false;
    }
    if (!converted && block.kind === 'paragraph' && /\n/.test(text.trim())) {
      const parsed = parseMarkdownBlocks(text.replace(/\r\n?/g, '\n'));
      if (parsed.length > 1 || (parsed[0] && parsed[0].kind !== 'paragraph')) converted = parsed;
    }
    if (!converted || converted.length === 0) return false;
    const onlyText = converted.length === 1 && converted[0]!.kind === 'paragraph';
    if (onlyText) {
      info.insertMarkdown((converted[0] as Extract<DocBlock, { kind: 'paragraph' }>).text);
      return true;
    }
    if (block.kind !== 'paragraph') {
      info.insertMarkdown(serializeMarkdownBlocks(converted).trim().replace(/\s*\n+\s*/g, ' '));
      return true;
    }
    const { before, after } = info.split();
    const temp = blocks.map((b) => (b.id === block.id ? { ...b, text: before + after } : b)) as DocBlock[];
    applyResult(insertPastedBlocks(temp, block.id, before.length, before.length, converted));
    return true;
  };

  const focusOrAppendParagraph = () => {
    const last = blocks[blocks.length - 1];
    if (last?.kind === 'paragraph' && last.text.trim() === '') {
      requestFocus({ blockId: last.id, offset: 0 });
      return;
    }
    appendBlock('paragraph');
  };

  return (
    <div
      className={`min-w-0 max-w-full space-y-1 rounded-lg transition-colors ${
        isDragOver
          ? 'ring-2 ring-[var(--accent)] ring-dashed bg-[var(--accent-soft)]/40 p-2'
          : ''
      }`}
      onKeyDown={(e) => {
        const action = historyActionForKey(e);
        if (action) {
          e.preventDefault();
          if (action === 'undo') undo();
          else redo();
          return;
        }
        const blockId = (e.target as HTMLElement).closest<HTMLElement>('[data-block-id]')?.dataset.blockId;
        if (!blockId || e.nativeEvent.isComposing) return;
        const mod = e.metaKey || e.ctrlKey;
        if (mod && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'd') {
          // ⌘D / Ctrl+D duplicates the block, as in Notion.
          e.preventDefault();
          if (applyResult(duplicateBlock(blocks, blockId))) say('Block duplicated');
          return;
        }
        if (mod && e.shiftKey && !e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
          e.preventDefault();
          const next = moveBlockBy(blocks, blockId, e.key === 'ArrowUp' ? -1 : 1);
          if (next) {
            commitBlocks(next, { focus: { blockId, offset: 'end' } });
            const at = next.findIndex((b) => b.id === blockId);
            say(`Moved ${e.key === 'ArrowUp' ? 'up' : 'down'}, now ${at + 1} of ${next.length}`);
          }
          return;
        }
        const target = turnIntoShortcut(e);
        if (target) {
          e.preventDefault();
          if (applyResult(turnBlockInto(blocks, blockId, target))) say(`Turned into ${turnIntoLabel(target)}`);
        }
      }}
      onDragOver={(e) => {
        if (onUploadImage && e.dataTransfer.types.includes('Files')) {
          e.preventDefault();
          setIsDragOver(true);
        }
      }}
      onDragLeave={() => setIsDragOver(false)}
      onDrop={(e) => {
        setIsDragOver(false);
        if (!onUploadImage) return;
        const file = Array.from(e.dataTransfer.files).find((f) => f.type.startsWith('image/'));
        if (file) {
          e.preventDefault();
          void handleImageFileForBlock(null, file);
        }
      }}
      onPaste={(e) => {
        const data = e.clipboardData;
        if (!data) return;
        const html = data.getData('text/html');
        const text = data.getData('text/plain');
        // A copied picture comes alone; a spreadsheet adds a picture of its cells beside the text.
        if (onUploadImage && !text.trim() && !/<table[\s>]/i.test(html)) {
          const file = Array.from(data.items ?? [])
            .find((it) => it.type.startsWith('image/'))
            ?.getAsFile();
          if (file) {
            e.preventDefault();
            void handleImageFileForBlock(null, file);
            return;
          }
        }
        handleRichPaste(e, html, text);
      }}
    >
      {/* Whisper-Quiet Single-Row Insert Hairline */}
      <div
        role="toolbar"
        aria-label="Insert content block"
        onKeyDown={(e) => {
          if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
          const items = Array.from(
            e.currentTarget.querySelectorAll<HTMLElement>('button, input[type="file"]'),
          );
          const at = items.indexOf(document.activeElement as HTMLElement);
          if (at === -1) return;
          e.preventDefault();
          const next =
            e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1 : (at + (e.key === 'ArrowRight' ? 1 : -1) + items.length) % items.length;
          items[next]?.focus();
        }}
        className="flex flex-wrap items-center gap-0.5 py-1.5 mb-3 border-y border-[var(--border-subtle)] text-[var(--ink-secondary)] max-w-full"
      >
        {(
          [
            ['heading', 'Heading', Heading2],
            ['paragraph', 'Text', Pilcrow],
            ['list', 'List', List],
            ['checklist', 'Tasks', CheckSquare],
            ['table', 'Table', Table2],
            ['blockquote', 'Quote', Quote],
            ['code', 'Code', Code2],
            ['mermaid', 'Diagram', GitBranch],
            ['human_lock', lockCopy.mode === 'simple' ? lockCopy.lockLabel : 'Lock', Lock],
          ] as const
        ).map(([kind, label, Icon]) => (
          <button
            key={kind}
            type="button"
            onClick={() => appendBlock(kind)}
            title={`Add ${label}`}
            className="inline-flex items-center gap-1 px-1.5 py-1 rounded-sm text-2xs font-medium whitespace-nowrap text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] transition cursor-pointer shrink-0"
          >
            <Icon
              className={`w-3.5 h-3.5 ${kind === 'human_lock' ? 'text-[var(--status-amber)]' : 'text-[var(--ink-muted)]'}`}
              aria-hidden="true"
            />
            <span>{label}</span>
          </button>
        ))}
        {onUploadImage ? (
          <label
            title="Upload image (PNG, JPEG, WebP, GIF)"
            className="inline-flex items-center gap-1 px-1.5 py-1 rounded-sm text-2xs font-medium whitespace-nowrap text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] transition cursor-pointer shrink-0"
          >
            <ImagePlus className="w-3.5 h-3.5 text-[var(--ink-muted)]" aria-hidden="true" />
            <span>{uploadingBlockId ? 'Uploading…' : 'Image'}</span>
            <input
              type="file"
              accept="image/png,image/jpeg,image/webp,image/gif"
              className="sr-only"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void handleImageFileForBlock(null, f);
                e.target.value = '';
              }}
            />
          </label>
        ) : (
          <button
            type="button"
            onClick={() => appendBlock('image')}
            title="Add image block"
            className="inline-flex items-center gap-1 px-1.5 py-1 rounded-sm text-2xs font-medium whitespace-nowrap text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] transition cursor-pointer shrink-0"
          >
            <ImagePlus className="w-3.5 h-3.5 text-[var(--ink-muted)]" aria-hidden="true" />
            <span>Image</span>
          </button>
        )}
      </div>


      <div role="status" aria-live="polite" className="sr-only">
        {announcement}
      </div>

      {pasteNote && (
        <div role="status" className="mb-2 px-3 py-2 rounded-sm text-xs text-[var(--ink-secondary)] bg-[var(--status-amber-bg)] border border-[var(--status-amber-border)]">
          {pasteNote}
        </div>
      )}

      {blocks.map((block, idx) => (
        <div
          key={block.id}
          data-block-id={block.id}
          role="group"
          aria-label={`${block.kind === 'heading' ? `Heading ${block.level}` : BLOCK_KIND_LABELS[block.kind]}, block ${idx + 1} of ${blocks.length}`}
          onDragOver={(e) => {
            if (!draggingId || !e.dataTransfer.types.includes(BLOCK_DRAG_TYPE)) return;
            e.preventDefault();
            e.dataTransfer.dropEffect = 'move';
            const rect = e.currentTarget.getBoundingClientRect();
            const position = e.clientY < rect.top + rect.height / 2 ? 'before' : 'after';
            if (dropHint?.id !== block.id || dropHint.position !== position) {
              setDropHint({ id: block.id, position });
            }
          }}
          onDrop={(e) => {
            const dragged = e.dataTransfer.getData(BLOCK_DRAG_TYPE) || draggingId;
            if (!dragged) return;
            e.preventDefault();
            e.stopPropagation();
            const rect = e.currentTarget.getBoundingClientRect();
            const position = e.clientY < rect.top + rect.height / 2 ? 'before' : 'after';
            const next = moveBlockTo(blocks, dragged, block.id, position);
            setDraggingId(null);
            setDropHint(null);
            if (next) commitBlocks(next);
          }}
          className={`group relative flex items-start gap-1 sm:-ml-7 sm:pr-2 py-1.5 rounded-lg border border-transparent hover:border-[var(--border-subtle)] focus-within:border-[var(--border-default)] focus-within:bg-[var(--bg-card)] focus-within:shadow-[var(--shadow-xs)] transition-all max-w-full ${
            draggingId === block.id ? 'opacity-40' : ''
          }`}
        >
          {dropHint?.id === block.id && draggingId && draggingId !== block.id && (
            <div
              aria-hidden="true"
              className={`pointer-events-none absolute left-0 right-0 h-0.5 rounded-full bg-[var(--accent)] ${
                dropHint.position === 'before' ? '-top-px' : '-bottom-px'
              }`}
            />
          )}

          {/* Left gutter: drag handle and + insert */}
          <div className="w-6 shrink-0 pt-1 flex justify-center relative">
            <button
              type="button"
              draggable
              onDragStart={(e) => {
                e.dataTransfer.setData(BLOCK_DRAG_TYPE, block.id);
                e.dataTransfer.effectAllowed = 'move';
                const container = e.currentTarget.closest<HTMLElement>('[data-block-id]');
                if (container) e.dataTransfer.setDragImage(container, 16, 16);
                setDraggingId(block.id);
              }}
              onDragEnd={() => {
                setDraggingId(null);
                setDropHint(null);
              }}
              title="Drag to move (or use Move up / Move down)"
              aria-label="Drag to move block"
              className="hidden sm:block absolute -left-5 top-1 p-0.5 rounded-sm text-[var(--ink-faint)] opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 hover:text-[var(--ink-primary)] hover:bg-[var(--bg-subtle)] transition cursor-grab active:cursor-grabbing"
            >
              <GripVertical className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={() => {
                setSlashIndex(0);
                setSlashTarget((prev) =>
                  prev?.blockId === block.id
                    ? null
                    : { blockId: block.id, mode: 'insert_after', filter: '' },
                );
              }}
              title="Insert block below (/)"
              aria-label="Insert block below"
              className="p-0.5 rounded-sm text-[var(--ink-faint)] opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 hover:text-[var(--ink-primary)] hover:bg-[var(--bg-subtle)] transition cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          </div>

          <div className="flex-1 min-w-0">
            {/* Hover/focus controls sit above the block's top edge so they take no room in the flow */}
            <div
              onMouseDown={(e) => {
                // On a phone a press here would close the keyboard, and with it this bar.
                const onSelect = (e.target as HTMLElement).tagName === 'SELECT';
                if (!onSelect && window.matchMedia('(pointer: coarse)').matches) e.preventDefault();
              }}
              className="block-bar absolute -top-3.5 right-2 z-10 inline-flex items-center gap-0.5 px-1 py-0.5 rounded-sm bg-[var(--bg-subtle)] border border-[var(--border-subtle)] opacity-0 pointer-events-none group-hover:opacity-100 group-hover:pointer-events-auto focus-within:opacity-100 focus-within:pointer-events-auto group-focus-within:opacity-100 group-focus-within:pointer-events-auto transition-opacity">
              {block.kind === 'heading' ? (
                <div role="group" aria-label="Heading level" className="inline-flex items-center gap-0.5 mr-0.5">
                  {(block.level > 4 ? ([1, 2, 3, 4, block.level] as const) : ([1, 2, 3, 4] as const)).map((lvl) => (
                    <button
                      key={lvl}
                      type="button"
                      aria-pressed={block.level === lvl}
                      onClick={() =>
                        updateBlock(
                          block.id,
                          (b) => (b.kind === 'heading' ? { ...b, level: lvl as HeadingLevel } : b),
                          false,
                        )
                      }
                      className={`px-1.5 py-0.5 text-2xs font-mono rounded-sm transition cursor-pointer ${
                        block.level === lvl
                          ? 'bg-[var(--bg-card)] text-[var(--ink-primary)] font-semibold shadow-[var(--shadow-xs)]'
                          : 'text-[var(--ink-muted)] hover:text-[var(--ink-primary)]'
                      }`}
                    >
                      H{lvl}
                    </button>
                  ))}
                </div>
              ) : block.kind === 'list' ? (
                <div role="group" aria-label="List style" className="inline-flex items-center gap-0.5 mr-0.5">
                  {([[false, 'Bulleted list', List], [true, 'Numbered list', ListOrdered]] as const).map(([ordered, label, Icon]) => (
                    <button
                      key={label}
                      type="button"
                      aria-label={label}
                      aria-pressed={block.ordered === ordered}
                      title={`${label} · Tab and Shift+Tab nest an item`}
                      onClick={() => updateBlock(block.id, (b) => (b.kind === 'list' ? { ...b, ordered } : b), false)}
                      className={`p-1 rounded-sm transition cursor-pointer ${
                        block.ordered === ordered
                          ? 'bg-[var(--bg-card)] text-[var(--ink-primary)] shadow-[var(--shadow-xs)]'
                          : 'text-[var(--ink-muted)] hover:text-[var(--ink-primary)]'
                      }`}
                    >
                      <Icon className="w-3 h-3" aria-hidden="true" />
                    </button>
                  ))}
                </div>
              ) : (
                <span className="px-1.5 text-2xs font-mono text-[var(--ink-muted)] hidden sm:inline">
                  {BLOCK_KIND_LABELS[block.kind]}
                </span>
              )}
              {TURN_INTO_SOURCES.has(block.kind) && (
                <select
                  aria-label="Turn into"
                  title="Turn into another kind of block"
                  value=""
                  onChange={(e) => {
                    const opt = TURN_INTO_OPTIONS.find((o) => o.value === e.target.value);
                    if (opt && applyResult(turnBlockInto(blocks, block.id, opt.target))) say(`Turned into ${opt.label}`);
                  }}
                  className="max-w-[6.5rem] bg-transparent text-2xs text-[var(--ink-muted)] hover:text-[var(--ink-primary)] rounded-sm px-1 py-0.5 cursor-pointer focus:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]"
                >
                  <option value="" disabled>
                    Turn into…
                  </option>
                  {TURN_INTO_OPTIONS.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </select>
              )}
              <button
                type="button"
                onClick={() => {
                  if (applyResult(duplicateBlock(blocks, block.id))) say('Block duplicated');
                }}
                title={`Duplicate · ${MOD_LABEL}D`}
                aria-label="Duplicate block"
                className="p-1 rounded-sm text-[var(--ink-muted)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-card)] cursor-pointer"
              >
                <CopyPlus className="w-3 h-3" aria-hidden="true" />
              </button>
              <button
                type="button"
                disabled={idx === 0}
                onClick={() => moveBlock(block.id, -1)}
                title={`Move up · ${MOD_LABEL}⇧↑`}
                aria-label="Move block up"
                className="p-1 rounded-sm text-[var(--ink-muted)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-card)] disabled:opacity-25 cursor-pointer"
              >
                <ArrowUp className="w-3 h-3" aria-hidden="true" />
              </button>
              <button
                type="button"
                disabled={idx === blocks.length - 1}
                onClick={() => moveBlock(block.id, 1)}
                title={`Move down · ${MOD_LABEL}⇧↓`}
                aria-label="Move block down"
                className="p-1 rounded-sm text-[var(--ink-muted)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-card)] disabled:opacity-25 cursor-pointer"
              >
                <ArrowDown className="w-3 h-3" aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={() => removeBlock(block.id)}
                title="Delete block"
                aria-label="Delete block"
                className="p-1 rounded-sm text-[var(--ink-muted)] hover:text-[var(--status-red)] hover:bg-[var(--status-red-bg)] cursor-pointer"
              >
                <Trash2 className="w-3 h-3" aria-hidden="true" />
              </button>
            </div>

          {/* Block Body — pure uninterrupted typography */}
          {block.kind === 'heading' &&
            (useRich(block.id, block.text) ? (
              <RichTextField
                singleLine
                value={block.text}
                ariaLabel="Heading text"
                placeholder={HEADING_PLACEHOLDERS[block.level]}
                pages={pages}
                className={`text-[var(--ink-primary)] font-semibold ${HEADING_TEXT_CLASSES[block.level]}`}
                onChange={(val) =>
                  updateBlock(block.id, (b) => (b.kind === 'heading' ? { ...b, text: val } : b))
                }
                onPaste={(e, info) => pasteIntoRich(e, info, block)}
                onKey={(e, info) => {
                  if (e.key === 'Enter' && plainKey(e) && !e.shiftKey) {
                    insertBlockAt(block.id, 'paragraph', 'insert_after');
                    return true;
                  }
                  if (e.key === 'Backspace' && plainKey(e) && info.empty) {
                    return applyResult(clearBlockToParagraph(blocks, block.id));
                  }
                  return richArrow(e, info, block.id);
                }}
              />
            ) : (
            <textarea
              rows={1}
              data-paste="rich"
                  aria-label="Heading text"
              placeholder={HEADING_PLACEHOLDERS[block.level]}
              value={block.text}
              onChange={(e) =>
                updateBlock(block.id, (b) =>
                  b.kind === 'heading' ? { ...b, text: e.target.value.replace(/\r?\n/g, ' ') } : b,
                )
              }
              onKeyDown={(e) => {
                if (isComposing(e)) return;
                if (e.key === 'Enter') {
                  e.preventDefault();
                  insertBlockAt(block.id, 'paragraph', 'insert_after');
                } else if (e.key === 'Backspace' && !block.text && noModifiers(e)) {
                  // An empty heading becomes a paragraph first, as in Notion; Backspace again removes it.
                  e.preventDefault();
                  applyResult(clearBlockToParagraph(blocks, block.id));
                } else {
                  handleArrowNav(e, block.id);
                }
              }}
              className={`field-compact w-full bg-transparent text-[var(--ink-primary)] placeholder:text-[var(--ink-faint)] font-semibold focus:outline-none resize-none overflow-hidden ${HEADING_TEXT_CLASSES[block.level]}`}
            />
            ))}

          {block.kind === 'paragraph' &&
            (useRich(block.id, block.text) ? (
              <RichTextField
                value={block.text}
                ariaLabel="Paragraph"
                placeholder="Start writing, type '/' for blocks, or '[[' to link a page…"
                pages={pages}
                className="text-base leading-[1.72] text-[var(--ink-body)]"
                dataAttrs={
                  slashTarget?.blockId === block.id && filteredSlashOptions.length > 0
                    ? {
                        'aria-haspopup': 'listbox',
                        'aria-expanded': 'true',
                        'aria-controls': `slash-menu-${block.id}`,
                        'aria-activedescendant': filteredSlashOptions[slashIndex]
                          ? slashOptionId(block.id, filteredSlashOptions[slashIndex]!)
                          : '',
                      }
                    : {}
                }
                onFocus={() => onProseFocus(block.id)}
                onBlur={() => onProseBlur(block.id)}
                onChange={(val) => {
                  if (tryAutoConvertParagraph(block.id, val)) return;
                  updateBlock(block.id, (b) => (b.kind === 'paragraph' ? { ...b, text: val } : b));
                  if (val.startsWith('/')) {
                    setSlashIndex(0);
                    setSlashTarget({ blockId: block.id, mode: 'replace', filter: val.slice(1) });
                  } else if (slashTarget?.blockId === block.id && slashTarget.mode === 'replace') {
                    setSlashTarget(null);
                  }
                }}
                onPaste={(e, info) => pasteIntoRich(e, info, block)}
                onKey={(e, info) => {
                  if (slashTarget?.blockId === block.id && filteredSlashOptions.length > 0) {
                    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                      const d = e.key === 'ArrowDown' ? 1 : -1;
                      setSlashIndex((i) => (i + d + filteredSlashOptions.length) % filteredSlashOptions.length);
                      return true;
                    }
                    if (e.key === 'Enter') {
                      const chosen = filteredSlashOptions[slashIndex];
                      if (chosen) insertBlockAt(block.id, chosen.kind, slashTarget.mode, chosen);
                      return true;
                    }
                    if (e.key === 'Escape') {
                      setSlashTarget(null);
                      return true;
                    }
                  }
                  if (e.key === 'Enter' && !e.shiftKey && plainKey(e)) {
                    const { before, after } = info.split();
                    return applyResult(splitParagraphTexts(blocks, block.id, before, after));
                  }
                  if (e.key === 'Backspace' && plainKey(e) && info.atStart) {
                    if (applyResult(mergeParagraphIntoPrevious(blocks, block.id))) return true;
                    if (info.empty && blocks.length > 1) {
                      removeBlock(block.id, true);
                      return true;
                    }
                    return false;
                  }
                  return richArrow(e, info, block.id);
                }}
              />
            ) : showsPreview(block, block.text) ? (
              <div className="text-base leading-[1.72] text-[var(--ink-body)]">
                {renderLivePreview(block, block.text, 'paragraph')}
              </div>
            ) : (
              <div>
                <LinkableTextarea
                  pages={pages}
                  richFormatting
                  commandMenu={{
                    open: slashTarget?.blockId === block.id && filteredSlashOptions.length > 0,
                    listId: `slash-menu-${block.id}`,
                    activeId: filteredSlashOptions[slashIndex]
                      ? slashOptionId(block.id, filteredSlashOptions[slashIndex]!)
                      : undefined,
                  }}
                  data-paste="rich"
                  aria-label="Paragraph"
                  value={block.text}
                  placeholder="Start writing, type '/' for blocks, or '[[' to link a page…"
                  onFocus={() => onProseFocus(block.id)}
                  onBlur={() => onProseBlur(block.id)}
                  onValueChange={(val) => {
                    if (tryAutoConvertParagraph(block.id, val)) return;
                    updateBlock(block.id, (b) =>
                      b.kind === 'paragraph' ? { ...b, text: val } : b,
                    );
                    if (val.startsWith('/')) {
                      setSlashIndex(0);
                      setSlashTarget({
                        blockId: block.id,
                        mode: 'replace',
                        filter: val.slice(1),
                      });
                    } else if (slashTarget?.blockId === block.id && slashTarget.mode === 'replace') {
                      setSlashTarget(null);
                    }
                  }}
                  onKeyDown={(e) => {
                    if (slashTarget?.blockId === block.id && filteredSlashOptions.length > 0) {
                      if (e.key === 'ArrowDown') {
                        e.preventDefault();
                        setSlashIndex((i) => (i + 1) % filteredSlashOptions.length);
                        return;
                      }
                      if (e.key === 'ArrowUp') {
                        e.preventDefault();
                        setSlashIndex(
                          (i) => (i - 1 + filteredSlashOptions.length) % filteredSlashOptions.length,
                        );
                        return;
                      }
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        const chosen = filteredSlashOptions[slashIndex];
                        if (chosen) insertBlockAt(block.id, chosen.kind, slashTarget.mode, chosen);
                        return;
                      }
                      if (e.key === 'Escape') {
                        e.preventDefault();
                        setSlashTarget(null);
                        return;
                      }
                    }
                    if (isComposing(e)) return;
                    const el = e.currentTarget;
                    const start = el.selectionStart ?? 0;
                    const end = el.selectionEnd ?? 0;
                    if (e.key === 'Enter' && !e.shiftKey && noModifiers(e)) {
                      // Enter starts a new paragraph at the caret; Shift+Enter keeps a line break.
                      e.preventDefault();
                      applyResult(splitParagraph(blocks, block.id, start, end));
                      return;
                    }
                    if (e.key === 'Backspace' && start === 0 && end === 0 && noModifiers(e)) {
                      if (applyResult(mergeParagraphIntoPrevious(blocks, block.id))) {
                        e.preventDefault();
                        return;
                      }
                      if (!block.text && blocks.length > 1) {
                        e.preventDefault();
                        removeBlock(block.id, true);
                      }
                      return;
                    }
                    handleArrowNav(e, block.id);
                  }}
                  className="field-compact app-scroll bg-transparent text-base leading-[1.72] text-[var(--ink-body)] placeholder:text-[var(--ink-faint)] focus:outline-none resize-none"
                />
              </div>
            ))}

          {block.kind === 'checklist' && (
            <div className="space-y-1.5">
              {block.items.map((item, itemIdx) => (
                <div
                  key={itemIdx}
                  data-item-index={itemIdx}
                  className="flex items-center gap-2.5"
                  style={{ paddingInlineStart: `${clampIndent(item.indent) * 1.5}rem` }}
                >
                  <input
                    type="checkbox"
                    checked={item.checked}
                    aria-label={item.text ? `Done: ${item.text}` : 'Done'}
                    onChange={(e) =>
                      updateBlock(
                        block.id,
                        (b) => {
                          if (b.kind !== 'checklist') return b;
                          const items = b.items.map((it, i) =>
                            i === itemIdx ? { ...it, checked: e.target.checked } : it,
                          );
                          return { ...b, items };
                        },
                        false,
                      )
                    }
                    className="w-4 h-4 rounded-sm accent-[var(--accent)] cursor-pointer shrink-0"
                  />
                  {useRich(`${block.id}:i${itemIdx}`, item.text) ? (
                    <div className="flex-1 min-w-0">
                      <RichTextField
                        singleLine
                        value={item.text}
                        placeholder="To-do"
                        ariaLabel={`Task ${itemIdx + 1}`}
                        pages={pages}
                        dataAttrs={{ 'data-field': '' }}
                        className={`text-base ${item.checked ? 'line-through text-[var(--ink-muted)]' : 'text-[var(--ink-body)]'}`}
                        onChange={(val) =>
                          updateBlock(block.id, (b) => {
                            if (b.kind !== 'checklist') return b;
                            return { ...b, items: b.items.map((it, i) => (i === itemIdx ? { ...it, text: val } : it)) };
                          })
                        }
                        onPaste={(e, info) => pasteIntoRich(e, info, block, { itemIndex: itemIdx })}
                        onKey={(e, info) => richItemKey(e, info, block, itemIdx)}
                      />
                    </div>
                  ) : (
                  <input
                    type="text"
                    data-field
                    value={item.text}
                    placeholder="To-do"
                    data-paste="rich"
                  aria-label={`Task ${itemIdx + 1}`}
                    onChange={(e) =>
                      updateBlock(block.id, (b) => {
                        if (b.kind !== 'checklist') return b;
                        const items = b.items.map((it, i) =>
                          i === itemIdx ? { ...it, text: e.target.value } : it,
                        );
                        return { ...b, items };
                      })
                    }
                    onKeyDown={(e) => handleItemKeyDown(e, block, itemIdx)}
                    className={`w-full bg-transparent text-base focus:outline-none ${
                      item.checked ? 'line-through text-[var(--ink-muted)]' : 'text-[var(--ink-body)]'
                    } placeholder:text-[var(--ink-faint)]`}
                  />
                  )}
                </div>
              ))}
              <button
                type="button"
                onClick={() =>
                  commitBlocks(
                    blocks.map((b) =>
                      b.id === block.id && b.kind === 'checklist'
                        ? {
                            ...b,
                            items: [...b.items, { checked: false, text: '', indent: 0 }],
                            dirty: true,
                          }
                        : b,
                    ),
                    { focus: { blockId: block.id, itemIndex: block.items.length, offset: 0 } },
                  )
                }
                className="text-2xs text-[var(--ink-muted)] hover:text-[var(--accent)] pl-6 cursor-pointer"
              >
                + Add item
              </button>
            </div>
          )}

          {block.kind === 'list' && (
            <div className="space-y-1.5">
              {(() => {
                const markers = listItemMarkers(block.items, block.ordered, block.start);
                return block.items.map((item, itemIdx) => (
                  <div
                    key={itemIdx}
                    data-item-index={itemIdx}
                    className="flex items-baseline gap-2.5"
                    style={{ paddingInlineStart: `${clampIndent(item.indent) * 1.5}rem` }}
                  >
                    <span aria-hidden="true" className="text-base tabular text-[var(--ink-muted)] min-w-4 text-right shrink-0">
                      {markers[itemIdx]}
                    </span>
                    {useRich(`${block.id}:i${itemIdx}`, item.text) ? (
                      <div className="flex-1 min-w-0">
                        <RichTextField
                          singleLine
                          value={item.text}
                          placeholder="List item"
                          ariaLabel={`List item ${itemIdx + 1}`}
                          pages={pages}
                          dataAttrs={{ 'data-field': '' }}
                          className="text-base text-[var(--ink-body)]"
                          onChange={(val) =>
                            updateBlock(block.id, (b) => {
                              if (b.kind !== 'list') return b;
                              return { ...b, items: b.items.map((it, i) => (i === itemIdx ? { ...it, text: val } : it)) };
                            })
                          }
                          onPaste={(e, info) => pasteIntoRich(e, info, block, { itemIndex: itemIdx })}
                          onKey={(e, info) => richItemKey(e, info, block, itemIdx)}
                        />
                      </div>
                    ) : (
                    <input
                      type="text"
                      data-field
                      value={item.text}
                      placeholder="List item"
                      data-paste="rich"
                  aria-label={`List item ${itemIdx + 1}`}
                      onChange={(e) =>
                        updateBlock(block.id, (b) => {
                          if (b.kind !== 'list') return b;
                          const items = b.items.map((it, i) =>
                            i === itemIdx ? { ...it, text: e.target.value } : it,
                          );
                          return { ...b, items };
                        })
                      }
                      onKeyDown={(e) => handleItemKeyDown(e, block, itemIdx)}
                      className="w-full bg-transparent text-base text-[var(--ink-body)] placeholder:text-[var(--ink-faint)] focus:outline-none"
                    />
                    )}
                  </div>
                ));
              })()}
            </div>
          )}

          {block.kind === 'table' && (
            <div className="my-2 border border-[var(--border-subtle)] border-t-2 border-t-[var(--ink-primary)] rounded-lg overflow-hidden bg-[var(--bg-card)] clear-both">
              <div className="overflow-x-auto app-scroll">
                <table className="w-full min-w-[420px] border-collapse text-sm">
                  <thead className="bg-[var(--bg-subtle)]">
                    <tr>
                      {block.headers.map((head, colIdx) => (
                        <th key={colIdx} className="min-w-[120px] p-2 border-b border-[var(--border-subtle)]">
                          <div className="group/col flex items-center gap-1">
                            {useRich(`${block.id}:h${colIdx}`, head) ? (
                              <div className="flex-1 min-w-0">
                                <RichTextField
                                  singleLine
                                  value={head}
                                  placeholder={`Column ${colIdx + 1}`}
                                  ariaLabel={`Table header ${colIdx + 1}`}
                                  pages={pages}
                                  dataAttrs={{ 'data-cell': `-1:${colIdx}` }}
                                  className={`font-semibold text-[var(--ink-secondary)] ${alignClass(block.align?.[colIdx])}`}
                                  onChange={(val) =>
                                    updateBlock(block.id, (b) =>
                                      b.kind === 'table' ? { ...b, headers: b.headers.map((h, i) => (i === colIdx ? val : h)) } : b,
                                    )
                                  }
                                  onPaste={(e, info) => pasteIntoRich(e, info, block, { cell: { row: -1, col: colIdx } })}
                                  onKey={(e, info) => richCellKey(e, info, block, { row: -1, col: colIdx })}
                                />
                              </div>
                            ) : (
                            <input
                              type="text"
                              value={head}
                              data-cell={`-1:${colIdx}`}
                              placeholder={`Column ${colIdx + 1}`}
                              data-paste="rich"
                  aria-label={`Table header ${colIdx + 1}`}
                              onChange={(e) =>
                                updateBlock(block.id, (b) => {
                                  if (b.kind !== 'table') return b;
                                  const headers = b.headers.map((h, i) =>
                                    i === colIdx ? e.target.value : h,
                                  );
                                  return { ...b, headers };
                                })
                              }
                              onKeyDown={(e) => handleCellKeyDown(e, block, { row: -1, col: colIdx })}
                              className={`w-full bg-transparent font-semibold text-[var(--ink-secondary)] placeholder:text-[var(--ink-faint)] placeholder:font-normal focus:outline-none ${alignClass(block.align?.[colIdx])}`}
                            />
                            )}
                            <button
                              type="button"
                              onClick={() => {
                                const next = setTableColumnAlign(
                                  blocks,
                                  block.id,
                                  colIdx,
                                  nextTableAlign(block.align?.[colIdx]),
                                );
                                if (next) commitBlocks(next);
                              }}
                              title={`${ALIGN_LABELS[block.align?.[colIdx] ?? 'default']} · click to change`}
                              aria-label={`Column ${colIdx + 1} alignment: ${ALIGN_LABELS[block.align?.[colIdx] ?? 'default']}`}
                              className={`p-0.5 rounded-sm text-[var(--ink-faint)] hover:text-[var(--ink-primary)] cursor-pointer ${
                                block.align?.[colIdx] ? 'opacity-100' : 'opacity-0 group-hover/col:opacity-100 focus:opacity-100'
                              }`}
                            >
                              <AlignIcon align={block.align?.[colIdx]} />
                            </button>
                            <TableAxisMenu
                              label={`Column ${colIdx + 1} options${head ? ` (${head})` : ''}`}
                              className="touch-visible opacity-0 group-hover/col:opacity-100 focus:opacity-100"
                              items={[
                                {
                                  label: 'Insert column left',
                                  onSelect: () => {
                                    const next = insertTableColumn(blocks, block.id, colIdx);
                                    if (next) {
                                      commitBlocks(next, { focus: { blockId: block.id, cell: { row: -1, col: colIdx }, offset: 0 } });
                                      say('Column inserted');
                                    }
                                  },
                                },
                                {
                                  label: 'Insert column right',
                                  onSelect: () => {
                                    const next = insertTableColumn(blocks, block.id, colIdx + 1);
                                    if (next) {
                                      commitBlocks(next, { focus: { blockId: block.id, cell: { row: -1, col: colIdx + 1 }, offset: 0 } });
                                      say('Column inserted');
                                    }
                                  },
                                },
                                {
                                  label: 'Move column left',
                                  disabled: colIdx === 0,
                                  onSelect: () => {
                                    const next = moveTableColumn(blocks, block.id, colIdx, -1);
                                    if (next) {
                                      commitBlocks(next, { focus: { blockId: block.id, cell: { row: -1, col: colIdx - 1 }, offset: 'end' } });
                                      say('Column moved left');
                                    }
                                  },
                                },
                                {
                                  label: 'Move column right',
                                  disabled: colIdx === block.headers.length - 1,
                                  onSelect: () => {
                                    const next = moveTableColumn(blocks, block.id, colIdx, 1);
                                    if (next) {
                                      commitBlocks(next, { focus: { blockId: block.id, cell: { row: -1, col: colIdx + 1 }, offset: 'end' } });
                                      say('Column moved right');
                                    }
                                  },
                                },
                                {
                                  label: 'Delete column',
                                  danger: true,
                                  disabled: block.headers.length < 2,
                                  onSelect: () => {
                                    const next = deleteTableColumn(blocks, block.id, colIdx);
                                    if (next) {
                                      commitBlocks(next, { focus: { blockId: block.id, cell: { row: -1, col: Math.max(0, colIdx - 1) }, offset: 'end' } });
                                      say('Column deleted');
                                    }
                                  },
                                },
                              ]}
                            />
                          </div>
                        </th>
                      ))}
                      <th className="w-8 border-b border-[var(--border-subtle)]" />
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border-subtle)]">
                    {block.rows.map((row, rowIdx) => (
                      <tr key={rowIdx} className="group/row">
                        {block.headers.map((_, colIdx) => (
                          <td key={colIdx} className="min-w-[120px] p-2">
                            {useRich(`${block.id}:c${rowIdx}:${colIdx}`, row[colIdx] ?? '') ? (
                              <RichTextField
                                singleLine
                                value={row[colIdx] ?? ''}
                                ariaLabel={`Row ${rowIdx + 1} Column ${colIdx + 1}`}
                                pages={pages}
                                dataAttrs={{ 'data-cell': `${rowIdx}:${colIdx}` }}
                                className={`text-[var(--ink-body)] ${alignClass(block.align?.[colIdx])}`}
                                onChange={(val) =>
                                  updateBlock(block.id, (b) =>
                                    b.kind === 'table'
                                      ? {
                                          ...b,
                                          rows: b.rows.map((r, ri) =>
                                            ri === rowIdx ? r.map((c, ci) => (ci === colIdx ? val : c)) : r,
                                          ),
                                        }
                                      : b,
                                  )
                                }
                                onPaste={(e, info) => pasteIntoRich(e, info, block, { cell: { row: rowIdx, col: colIdx } })}
                                onKey={(e, info) => richCellKey(e, info, block, { row: rowIdx, col: colIdx })}
                              />
                            ) : (
                            <input
                              type="text"
                              value={row[colIdx] ?? ''}
                              data-cell={`${rowIdx}:${colIdx}`}
                              data-paste="rich"
                  aria-label={`Row ${rowIdx + 1} Column ${colIdx + 1}`}
                              onChange={(e) =>
                                updateBlock(block.id, (b) => {
                                  if (b.kind !== 'table') return b;
                                  const rows = b.rows.map((r, ri) =>
                                    ri === rowIdx
                                      ? r.map((c, ci) => (ci === colIdx ? e.target.value : c))
                                      : r,
                                  );
                                  return { ...b, rows };
                                })
                              }
                              onKeyDown={(e) => handleCellKeyDown(e, block, { row: rowIdx, col: colIdx })}
                              className={`w-full bg-transparent text-[var(--ink-body)] focus:outline-none ${alignClass(block.align?.[colIdx])}`}
                            />
                            )}
                          </td>
                        ))}
                        <td className="p-1 text-center">
                          <TableAxisMenu
                            label={`Row ${rowIdx + 1} options`}
                            className="touch-visible opacity-0 group-hover/row:opacity-100 focus:opacity-100"
                            items={[
                              {
                                label: 'Insert row above',
                                onSelect: () => {
                                  const next = insertTableRow(blocks, block.id, rowIdx);
                                  if (next) {
                                    commitBlocks(next, { focus: { blockId: block.id, cell: { row: rowIdx, col: 0 }, offset: 0 } });
                                    say('Row inserted');
                                  }
                                },
                              },
                              {
                                label: 'Insert row below',
                                onSelect: () => {
                                  const next = insertTableRow(blocks, block.id, rowIdx + 1);
                                  if (next) {
                                    commitBlocks(next, { focus: { blockId: block.id, cell: { row: rowIdx + 1, col: 0 }, offset: 0 } });
                                    say('Row inserted');
                                  }
                                },
                              },
                              {
                                label: 'Move row up',
                                disabled: rowIdx === 0,
                                onSelect: () => {
                                  const next = moveTableRow(blocks, block.id, rowIdx, -1);
                                  if (next) {
                                    commitBlocks(next, { focus: { blockId: block.id, cell: { row: rowIdx - 1, col: 0 }, offset: 'end' } });
                                    say('Row moved up');
                                  }
                                },
                              },
                              {
                                label: 'Move row down',
                                disabled: rowIdx === block.rows.length - 1,
                                onSelect: () => {
                                  const next = moveTableRow(blocks, block.id, rowIdx, 1);
                                  if (next) {
                                    commitBlocks(next, { focus: { blockId: block.id, cell: { row: rowIdx + 1, col: 0 }, offset: 'end' } });
                                    say('Row moved down');
                                  }
                                },
                              },
                              {
                                label: 'Delete row',
                                danger: true,
                                disabled: block.rows.length < 2,
                                onSelect: () => {
                                  const next = deleteTableRow(blocks, block.id, rowIdx);
                                  if (next) {
                                    commitBlocks(next, { focus: { blockId: block.id, cell: { row: Math.max(0, Math.min(rowIdx, block.rows.length - 2)), col: 0 }, offset: 'end' } });
                                    say('Row deleted');
                                  }
                                },
                              },
                            ]}
                          />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="px-3 py-1.5 bg-[var(--bg-subtle)]/50 border-t border-[var(--border-subtle)] flex items-center gap-3 text-2xs text-[var(--ink-muted)]">
                <button
                  type="button"
                  onClick={() => {
                    const next = appendTableRow(blocks, block.id);
                    if (next) commitBlocks(next);
                  }}
                  className="hover:text-[var(--accent)] cursor-pointer"
                >
                  + Add row
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const next = appendTableColumn(blocks, block.id);
                    if (next) {
                      commitBlocks(next, {
                        focus: { blockId: block.id, cell: { row: -1, col: block.headers.length }, offset: 0 },
                      });
                    }
                  }}
                  className="hover:text-[var(--accent)] cursor-pointer"
                >
                  + Add column
                </button>
                <span className="hidden sm:inline ml-auto">Tab next cell · Enter next row</span>
              </div>
            </div>
          )}

          {block.kind === 'blockquote' && (
            <div className="border-l-[3px] border-[var(--border-default)] bg-[var(--bg-subtle)] px-4 py-2.5 rounded-r-sm">
              {showsPreview(block, block.text) ? (
                <div className="text-base text-[var(--ink-secondary)]">
                  {renderLivePreview(block, block.text, 'quote')}
                </div>
              ) : (
                <LinkableTextarea
                  pages={pages}
                  richFormatting
                  data-paste="rich"
                  aria-label="Quote"
                  placeholder="Quote"
                  value={block.text}
                  onFocus={() => onProseFocus(block.id)}
                  onBlur={() => onProseBlur(block.id)}
                  onValueChange={(val) =>
                    updateBlock(block.id, (b) =>
                      b.kind === 'blockquote' ? { ...b, text: val } : b,
                    )
                  }
                  onKeyDown={(e) => {
                    if (handleMultilineBlockKey(e, block.id)) return;
                    if (e.key === 'Enter' && !e.shiftKey && noModifiers(e) && !isComposing(e)) {
                      // Enter on the empty last line leaves the quote; elsewhere it adds a line.
                      if (applyResult(enterAtEndOfQuote(blocks, block.id, e.currentTarget.selectionStart ?? 0))) {
                        e.preventDefault();
                        return;
                      }
                    }
                    handleArrowNav(e, block.id);
                  }}
                  className="field-compact app-scroll bg-transparent text-base text-[var(--ink-secondary)] focus:outline-none resize-none"
                />
              )}
            </div>
          )}

          {block.kind === 'callout' && (
            <div className={`doc-callout doc-callout-${block.callout} !my-0 !max-w-none`}>
              <div className="flex items-center gap-2 mb-1">
                <select
                  aria-label="Callout kind"
                  value={block.callout}
                  onChange={(e) =>
                    updateBlock(
                      block.id,
                      (b) => (b.kind === 'callout' ? { ...b, callout: e.target.value as CalloutBlockKind } : b),
                      false,
                    )
                  }
                  className="bg-transparent text-sm font-semibold text-[var(--callout-ink)] rounded-sm cursor-pointer focus:outline-none focus-visible:ring-1 focus-visible:ring-[var(--callout-ink)]"
                >
                  {CALLOUT_BLOCK_KINDS.map((k) => (
                    <option key={k} value={k}>
                      {CALLOUT_LABELS[k]}
                    </option>
                  ))}
                </select>
                <input
                  type="text"
                  value={block.title}
                  data-paste="rich"
                  aria-label="Callout title"
                  placeholder="Title (optional)"
                  onChange={(e) =>
                    updateBlock(block.id, (b) => (b.kind === 'callout' ? { ...b, title: e.target.value } : b))
                  }
                  onKeyDown={(e) => {
                    if (isComposing(e)) return;
                    if (e.key === 'Enter' && noModifiers(e)) {
                      e.preventDefault();
                      requestFocus({ blockId: block.id, offset: 'end' });
                      return;
                    }
                    handleArrowNav(e, block.id);
                  }}
                  className="flex-1 min-w-0 bg-transparent text-sm font-semibold text-[var(--callout-ink)] placeholder:text-[var(--ink-faint)] placeholder:font-normal focus:outline-none"
                />
              </div>
              {showsPreview(block, block.text) ? (
                <div className="text-base text-[var(--ink-body)]">
                  {renderLivePreview(block, block.text, 'callout')}
                </div>
              ) : (
                <LinkableTextarea
                  pages={pages}
                  richFormatting
                  data-primary-field
                  data-paste="rich"
                  aria-label={`${CALLOUT_LABELS[block.callout]} callout text`}
                  placeholder="Callout text"
                  value={block.text}
                  onFocus={() => onProseFocus(block.id)}
                  onBlur={() => onProseBlur(block.id)}
                  onValueChange={(val) =>
                    updateBlock(block.id, (b) => (b.kind === 'callout' ? { ...b, text: val } : b))
                  }
                  onKeyDown={(e) => {
                    if (handleMultilineBlockKey(e, block.id)) return;
                    if (e.key === 'Enter' && !e.shiftKey && noModifiers(e) && !isComposing(e)) {
                      if (applyResult(enterAtEndOfQuote(blocks, block.id, e.currentTarget.selectionStart ?? 0))) {
                        e.preventDefault();
                        return;
                      }
                    }
                    handleArrowNav(e, block.id);
                  }}
                  className="field-compact app-scroll bg-transparent text-base text-[var(--ink-body)] placeholder:text-[var(--ink-faint)] focus:outline-none resize-none"
                />
              )}
            </div>
          )}

          {block.kind === 'toggle' && (
            <div className="rounded-lg">
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  aria-expanded={!closedToggles.has(block.id)}
                  aria-label={closedToggles.has(block.id) ? 'Open toggle' : 'Close toggle'}
                  onClick={() =>
                    setClosedToggles((prev) => {
                      const next = new Set(prev);
                      if (next.has(block.id)) next.delete(block.id);
                      else next.add(block.id);
                      return next;
                    })
                  }
                  className="p-0.5 rounded-sm text-[var(--ink-muted)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                >
                  {closedToggles.has(block.id) ? (
                    <ChevronRight className="w-4 h-4" aria-hidden="true" />
                  ) : (
                    <ChevronDown className="w-4 h-4" aria-hidden="true" />
                  )}
                </button>
                <input
                  type="text"
                  data-primary-field
                  value={block.summary}
                  data-paste="rich"
                  aria-label="Toggle title"
                  placeholder="Toggle title"
                  onChange={(e) =>
                    updateBlock(block.id, (b) => (b.kind === 'toggle' ? { ...b, summary: e.target.value } : b))
                  }
                  onKeyDown={(e) => {
                    if (isComposing(e)) return;
                    if (e.key === 'Enter' && noModifiers(e)) {
                      // Enter opens the toggle and moves into its body.
                      e.preventDefault();
                      setClosedToggles((prev) => {
                        const next = new Set(prev);
                        next.delete(block.id);
                        return next;
                      });
                      window.requestAnimationFrame(() => {
                        document
                          .querySelector<HTMLTextAreaElement>(`[data-block-id="${block.id}"] textarea`)
                          ?.focus();
                      });
                      return;
                    }
                    if (e.key === 'Backspace' && noModifiers(e) && !block.summary && !block.text) {
                      e.preventDefault();
                      applyResult(clearBlockToParagraph(blocks, block.id));
                      return;
                    }
                    handleArrowNav(e, block.id);
                  }}
                  className="flex-1 min-w-0 bg-transparent text-base font-medium text-[var(--ink-primary)] placeholder:text-[var(--ink-faint)] placeholder:font-normal focus:outline-none"
                />
              </div>
              {!closedToggles.has(block.id) && (
                <div className="pl-7 mt-1 border-l border-[var(--border-subtle)] ml-[0.6rem]">
                  {showsPreview(block, block.text) ? (
                    <div className="text-base text-[var(--ink-body)]">
                      {renderLivePreview(block, block.text, 'toggle content')}
                    </div>
                  ) : (
                    <LinkableTextarea
                      pages={pages}
                      richFormatting
                      data-paste="rich"
                  aria-label="Toggle content"
                      placeholder="Content shown when the toggle is open"
                      value={block.text}
                      onFocus={() => onProseFocus(block.id)}
                      onBlur={() => onProseBlur(block.id)}
                      onValueChange={(val) =>
                        updateBlock(block.id, (b) => (b.kind === 'toggle' ? { ...b, text: val } : b))
                      }
                      onKeyDown={(e) => {
                        if (isComposing(e)) return;
                        if (isExitKey(e)) {
                          e.preventDefault();
                          applyResult(exitBlockBelow(blocks, block.id));
                          return;
                        }
                        if (e.key === 'Enter' && !e.shiftKey && noModifiers(e)) {
                          if (applyResult(enterAtEndOfQuote(blocks, block.id, e.currentTarget.selectionStart ?? 0))) {
                            e.preventDefault();
                            return;
                          }
                        }
                        handleArrowNav(e, block.id);
                      }}
                      className="field-compact app-scroll bg-transparent text-base text-[var(--ink-body)] placeholder:text-[var(--ink-faint)] focus:outline-none resize-none"
                    />
                  )}
                </div>
              )}
            </div>
          )}

          {block.kind === 'code' && (
            <div className="rounded-lg border border-[var(--code-border)] bg-[var(--code-bg)] overflow-hidden">
              <div className="px-3 py-1.5 bg-[var(--code-header-bg)] flex items-center gap-2">
                <input
                  type="text"
                  value={block.language}
                  aria-label="Code language"
                  placeholder="Language"
                  list="code-language-options"
                  spellCheck={false}
                  onChange={(e) =>
                    updateBlock(block.id, (b) =>
                      b.kind === 'code' ? { ...b, language: e.target.value } : b,
                    )
                  }
                  className={`bg-transparent text-xs font-mono text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] focus:outline-none ${block.language.startsWith('ext:') ? 'w-64' : 'w-28'}`}
                />
                <span id={`code-hint-${block.id}`} className="hidden sm:inline ml-auto text-2xs text-[var(--ink-muted)]">
                  Tab indents · Esc then Tab moves on
                </span>
                <button
                  type="button"
                  onClick={async () => {
                    const result = { id: block.id, ok: await copyText(block.code) };
                    setCodeCopy(result);
                    window.setTimeout(() => setCodeCopy((value) => value === result ? null : value), result.ok ? 1500 : 4000);
                  }}
                  aria-label="Copy code"
                  className="sm:ml-0 ml-auto inline-flex items-center gap-1 px-1.5 py-0.5 rounded-sm text-2xs text-[var(--ink-muted)] hover:text-[var(--ink-primary)] cursor-pointer"
                >
                  <Copy className="w-3 h-3" aria-hidden="true" />
                  <span aria-live="polite">{codeCopy?.id !== block.id ? 'Copy' : codeCopy.ok ? 'Copied' : 'Copy failed'}</span>
                </button>
              </div>
              <textarea
                aria-label={block.language ? `Code (${block.language})` : 'Code'}
                aria-describedby={`code-hint-${block.id}`}
                placeholder="Code"
                spellCheck={false}
                autoCapitalize="off"
                autoCorrect="off"
                value={block.code}
                onChange={(e) =>
                  updateBlock(block.id, (b) =>
                    b.kind === 'code' ? { ...b, code: e.target.value } : b,
                  )
                }
                onKeyDown={(e) => {
                  if (handleCodeKey(e)) return;
                  if (handleMultilineBlockKey(e, block.id)) return;
                  handleArrowNav(e, block.id);
                }}
                className="field-compact app-scroll p-3.5 text-sm font-mono bg-transparent text-[var(--code-ink)] placeholder:text-[var(--ink-muted)] focus:outline-none resize-none [tab-size:4]"
              />
              {(() => {
                const extBlock = findBlock(extensionBlocks, block.language, workspace);
                if (!extBlock) return null;
                return (
                  <div className="px-3 pb-3 bg-[var(--bg-card)]">
                    <ExtensionBlockFrame
                      block={extBlock}
                      source={block.code}
                      theme={theme}
                      onSourceChange={(next) =>
                        updateBlock(block.id, (b) => (b.kind === 'code' ? { ...b, code: next } : b))
                      }
                    />
                  </div>
                );
              })()}
            </div>
          )}

          {block.kind === 'mermaid' && (
            <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] p-4 space-y-3">
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium text-[var(--ink-secondary)]">Mermaid diagram</span>
                <button
                  type="button"
                  onClick={() =>
                    setEditingMermaidId((prev) => (prev === block.id ? null : block.id))
                  }
                  className="px-2 py-0.5 rounded-sm bg-[var(--bg-subtle)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] cursor-pointer"
                >
                  {editingMermaidId === block.id ? 'Hide source' : 'Edit source'}
                </button>
              </div>
              {editingMermaidId === block.id && (
                <textarea
                  value={block.chart}
                  onChange={(e) =>
                    updateBlock(block.id, (b) =>
                      b.kind === 'mermaid' ? { ...b, chart: e.target.value } : b,
                    )
                  }
                  className="field-compact app-scroll p-3 rounded-sm bg-[var(--bg-subtle)] border border-[var(--border-subtle)] text-xs font-mono text-[var(--ink-primary)] focus:outline-none resize-none"
                />
              )}
              <MarkdownRenderer
                markdown={`\`\`\`mermaid\n${block.chart}\n\`\`\``}
                theme={theme}
              />
            </div>
          )}


          {block.kind === 'human_lock' && (
            <div className="human-lock-block !my-1">
              <div className="human-lock-pill !opacity-100">
                <Lock className="w-3.5 h-3.5" aria-hidden="true" />
                <span>{lockCopy.lockPill}</span>
              </div>
              {showsPreview(block, block.text) ? (
                <div className="text-base text-[var(--ink-body)]">
                  {renderLivePreview(block, block.text, 'locked section')}
                </div>
              ) : (
                <LinkableTextarea
                  pages={pages}
                  richFormatting
                  data-paste="rich"
                  aria-label="Locked section"
                  placeholder="Text AI assistants can't change"
                  value={block.text}
                  onFocus={() => onProseFocus(block.id)}
                  onBlur={() => onProseBlur(block.id)}
                  onValueChange={(val) =>
                    updateBlock(block.id, (b) =>
                      b.kind === 'human_lock' ? { ...b, text: val } : b,
                    )
                  }
                  onKeyDown={(e) => {
                    if (handleMultilineBlockKey(e, block.id)) return;
                    if (e.key === 'Enter' && !e.shiftKey && noModifiers(e) && !isComposing(e)) {
                      if (applyResult(enterAtEndOfQuote(blocks, block.id, e.currentTarget.selectionStart ?? 0))) {
                        e.preventDefault();
                        return;
                      }
                    }
                    handleArrowNav(e, block.id);
                  }}
                  className="field-compact app-scroll bg-transparent text-base text-[var(--ink-body)] focus:outline-none resize-none"
                />
              )}
            </div>
          )}

          {block.kind === 'image' && (
            <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] p-4 space-y-3">
              {block.src ? (
                <div className="space-y-2.5">
                  <img
                    src={withBase(block.src)}
                    alt={block.alt || 'Document image'}
                    title={block.title || undefined}
                    width={block.width}
                    className="max-h-[380px] max-w-full rounded-sm border border-[var(--border-subtle)] bg-[var(--bg-subtle)] object-contain"
                  />
                  <div role="radiogroup" aria-label="Image size" className="inline-flex rounded-sm border border-[var(--border-subtle)] overflow-hidden text-2xs">
                    {imageSizeOptions(block.width)
                      .map((opt) => {
                        const active = (block.width ?? undefined) === opt.width;
                        return (
                          <button
                            key={opt.label}
                            type="button"
                            role="radio"
                            aria-checked={active}
                            title={opt.width ? `${opt.width} pixels wide` : 'As wide as the page'}
                            onClick={() =>
                              updateBlock(block.id, (b) => {
                                if (b.kind !== 'image') return b;
                                const { width: _old, ...rest } = b;
                                return opt.width ? { ...rest, width: opt.width } : rest;
                              }, false)
                            }
                            className={`px-2.5 py-1 cursor-pointer border-l first:border-l-0 border-[var(--border-subtle)] ${
                              active
                                ? 'bg-[var(--bg-active)] text-[var(--ink-primary)] font-medium'
                                : 'bg-[var(--bg-subtle)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
                            }`}
                          >
                            {opt.label}
                          </button>
                        );
                      })}
                  </div>
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <input
                      type="text"
                      value={block.alt}
                      placeholder="Describe the image for screen readers (alt text)"
                      aria-label="Image alt text"
                      onChange={(e) =>
                        updateBlock(block.id, (b) =>
                          b.kind === 'image' ? { ...b, alt: e.target.value } : b,
                        )
                      }
                      className="flex-1 min-w-[180px] px-2.5 py-1 rounded-sm bg-[var(--bg-subtle)] border border-[var(--border-subtle)] text-[var(--ink-primary)] focus:outline-none focus:border-[var(--accent)]"
                    />
                    <input
                      type="text"
                      value={block.title ?? ''}
                      placeholder="Hover title (optional)"
                      aria-label="Image title"
                      onChange={(e) =>
                        updateBlock(block.id, (b) =>
                          b.kind === 'image' ? { ...b, title: e.target.value } : b,
                        )
                      }
                      className="flex-1 min-w-[140px] px-2.5 py-1 rounded-sm bg-[var(--bg-subtle)] border border-[var(--border-subtle)] text-[var(--ink-primary)] focus:outline-none focus:border-[var(--accent)]"
                    />
                    {onUploadImage && (
                      <label className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-sm bg-[var(--bg-subtle)] hover:bg-[var(--bg-active)] border border-[var(--border-subtle)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] cursor-pointer">
                        <Upload className="w-3 h-3" aria-hidden="true" />
                        <span>{uploadingBlockId === block.id ? 'Uploading…' : 'Replace'}</span>
                        <input
                          type="file"
                          accept="image/png,image/jpeg,image/webp,image/gif"
                          className="sr-only"
                          onChange={(e) => {
                            const f = e.target.files?.[0];
                            if (f) void handleImageFileForBlock(block.id, f);
                            e.target.value = '';
                          }}
                        />
                      </label>
                    )}
                  </div>
                </div>
              ) : (
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-3 rounded-sm border border-dashed border-[var(--border-default)] bg-[var(--bg-subtle)]/60">
                  <div className="text-xs space-y-0.5">
                    <div className="font-medium text-[var(--ink-primary)]">
                      {uploadingBlockId === block.id
                        ? 'Uploading image…'
                        : 'Attach image (PNG, JPEG, WebP, GIF · max 3 MB)'}
                    </div>
                    <div className="text-2xs text-[var(--ink-muted)]">
                      Pick a file, drag &amp; drop, or paste an image anywhere on the canvas.
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    {onUploadImage && (
                      <label className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-sm text-xs font-medium btn-lit cursor-pointer">
                        <ImagePlus className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>{uploadingBlockId === block.id ? 'Uploading…' : 'Upload image'}</span>
                        <input
                          type="file"
                          accept="image/png,image/jpeg,image/webp,image/gif"
                          className="sr-only"
                          onChange={(e) => {
                            const f = e.target.files?.[0];
                            if (f) void handleImageFileForBlock(block.id, f);
                            e.target.value = '';
                          }}
                        />
                      </label>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}


          {block.kind === 'divider' && <hr className="my-3 border-t border-[var(--border-subtle)]" />}

          {renderSlashMenu(block.id)}
          </div>
        </div>
      ))}

      <datalist id="code-language-options">
        {CODE_LANGUAGES.map((lang) => (
          <option key={lang} value={lang} />
        ))}
      </datalist>

      {/* Clickable Open Paper Below Last Block */}
      <div
        onClick={focusOrAppendParagraph}
        className="min-h-[120px] pt-3 cursor-text flex flex-col justify-start"
      >
        <span className="text-2xs text-[var(--ink-faint)] select-none">
          Tip: type <kbd className="font-mono px-1 py-0.5 rounded-sm bg-[var(--bg-subtle)]">## </kbd>,{' '}
          <kbd className="font-mono px-1 py-0.5 rounded-sm bg-[var(--bg-subtle)]">- </kbd>,{' '}
          <kbd className="font-mono px-1 py-0.5 rounded-sm bg-[var(--bg-subtle)]">/</kbd> for blocks, or drop an image.
        </span>
      </div>
    </div>
  );
}
