/**
 * Turns what other apps put on the clipboard (Google Docs, Notion, Confluence, Microsoft Word,
 * GitHub, spreadsheets and ordinary web pages) into editor blocks, so a paste keeps its
 * headings, lists, to-dos, tables, quotes, code, links and inline formatting.
 *
 * The converter works on a small element tree rather than the DOM, so it runs the same in the
 * browser (built from `DOMParser`) and in tests (built by any HTML parser).
 */
import {
  CALLOUT_BLOCK_KINDS,
  MAX_LIST_INDENT,
  genBlockId,
  type CalloutBlockKind,
  type ChecklistItem,
  type DocBlock,
  type HeadingLevel,
  type ListItem,
  type TableAlign,
} from './markdown-blocks';

export type PasteNode =
  | { type: 'text'; text: string }
  | { type: 'element'; name: string; attrs: ReadonlyMap<string, string>; children: PasteNode[] };

type PasteElement = Extract<PasteNode, { type: 'element' }>;

export interface PasteResult {
  blocks: DocBlock[];
  /** Pictures that only lived on the clipboard (data: or local file addresses) and couldn't come along. */
  skippedImages: number;
}

/** Builds a paste tree from a parsed HTML document or element (browser only). */
export function domToPasteTree(node: Node): PasteNode {
  if (node.nodeType === 3) return { type: 'text', text: node.nodeValue ?? '' };
  const attrs = new Map<string, string>();
  let name = '#root';
  if (node.nodeType === 1) {
    const el = node as Element;
    name = el.localName.toLowerCase();
    for (const a of Array.from(el.attributes)) attrs.set(a.name.toLowerCase(), a.value);
  }
  const children: PasteNode[] = [];
  node.childNodes.forEach((child) => {
    if (child.nodeType === 1 || child.nodeType === 3) children.push(domToPasteTree(child));
  });
  return { type: 'element', name, attrs, children };
}

// ---------------------------------------------------------------------------
// Inline marks from styles (Google Docs and Word mark bold and italic with CSS, not tags)
// ---------------------------------------------------------------------------

interface Marks {
  strong?: boolean;
  em?: boolean;
  del?: boolean;
  code?: boolean;
  link?: boolean;
}

function styleOf(el: PasteElement): Map<string, string> {
  const out = new Map<string, string>();
  for (const decl of (el.attrs.get('style') ?? '').split(';')) {
    const colon = decl.indexOf(':');
    if (colon === -1) continue;
    out.set(decl.slice(0, colon).trim().toLowerCase(), decl.slice(colon + 1).trim().toLowerCase());
  }
  return out;
}

const MONO_FONT = /(courier|consolas|monaco|menlo|monospace|source code|roboto mono|fira code|jetbrains mono|sfmono)/;

/** The marks an element adds, from its tag and its inline style. */
function marksFrom(el: PasteElement, inherited: Marks): Marks {
  const m: Marks = { ...inherited };
  const style = styleOf(el);
  const weight = style.get('font-weight');
  const isGoogleWrapper = el.name === 'b' && (el.attrs.get('id') ?? '').startsWith('docs-internal-guid');
  if (!isGoogleWrapper && (el.name === 'b' || el.name === 'strong')) m.strong = true;
  if (el.name === 'em' || el.name === 'i' || el.name === 'cite') m.em = true;
  if (el.name === 'del' || el.name === 's' || el.name === 'strike') m.del = true;
  if (el.name === 'code' || el.name === 'kbd' || el.name === 'samp' || el.name === 'tt') m.code = true;
  if (weight) {
    if (weight === 'bold' || weight === 'bolder' || Number.parseInt(weight, 10) >= 600) m.strong = true;
    else if (weight === 'normal' || Number.parseInt(weight, 10) <= 500) m.strong = false;
  }
  const fontStyle = style.get('font-style');
  if (fontStyle === 'italic' || fontStyle === 'oblique') m.em = true;
  else if (fontStyle === 'normal') m.em = false;
  const decoration = `${style.get('text-decoration') ?? ''} ${style.get('text-decoration-line') ?? ''}`;
  if (decoration.includes('line-through')) m.del = true;
  if (MONO_FONT.test(style.get('font-family') ?? '')) m.code = true;
  return m;
}

// ---------------------------------------------------------------------------
// Inline Markdown
// ---------------------------------------------------------------------------

/**
 * Escapes text so it reads as itself in Markdown: emphasis and code marks, link brackets, and
 * HTML. Underscores inside words are left alone, since GFM doesn't read them as emphasis.
 */
export function escapeInline(text: string): string {
  return text
    .replace(/\\/g, '\\\\')
    .replace(/([*`[\]~])/g, '\\$1')
    .replace(/(^|[^\p{L}\p{N}])_|_(?=[^\p{L}\p{N}]|$)/gu, (m) => m.replace('_', '\\_'))
    .replace(/</g, '&lt;');
}

/** Characters at the start of a line that would turn it into another kind of block. */
function escapeLineStart(text: string): string {
  return text.replace(/^(\s*)([#>+-]|\d+[.)])(?=\s|$)/gm, (_m, sp: string, mark: string) =>
    /^\d/.test(mark) ? `${sp}${mark.replace(/([.)])$/, '\\$1')}` : `${sp}\\${mark}`,
  );
}

function wrap(inner: string, mark: string): string {
  const text = inner.trim();
  if (!text) return inner;
  const lead = /^\s/.test(inner) ? ' ' : '';
  const tail = /\s$/.test(inner) ? ' ' : '';
  return `${lead}${mark}${text}${mark}${tail}`;
}

function codeSpan(text: string): string {
  const t = text.replace(/\s+/g, ' ');
  if (!t.trim()) return t;
  let ticks = '`';
  while (t.includes(ticks)) ticks += '`';
  const pad = t.startsWith('`') || t.endsWith('`') ? ' ' : '';
  return `${ticks}${pad}${t}${pad}${ticks}`;
}

function isWebAddress(url: string): boolean {
  return /^(https?:|mailto:)/i.test(url.trim());
}

function linkTarget(url: string): string {
  const u = url.trim();
  return /[\s()<>]/.test(u) ? `<${u.replace(/[<>]/g, encodeURIComponent)}>` : u;
}

function textOf(node: PasteNode): string {
  if (node.type === 'text') return node.text;
  if (node.name === 'br') return '\n';
  return node.children.map(textOf).join('');
}

const SKIPPED = new Set(['script', 'style', 'meta', 'link', 'title', 'head', 'template', 'noscript', 'o:p', 'xml', 'button', 'svg']);

interface Ctx {
  skippedImages: number;
}

/** Inline Markdown for a run of nodes. Line breaks become `\n` for the caller to place. */
function inline(nodes: PasteNode[], marks: Marks, ctx: Ctx): string {
  let out = '';
  for (const n of nodes) {
    if (n.type === 'text') {
      const text = n.text.replace(/[ \t\r\n\f]+/g, ' ').replace(/\u00a0/g, ' ');
      if (!text) continue;
      if (marks.code) {
        out += text;
        continue;
      }
      out += escapeInline(text);
      continue;
    }
    if (SKIPPED.has(n.name)) continue;
    // Word marks its own bullet characters as `mso-list:Ignore`; the list itself says what they were.
    if ((n.attrs.get('style') ?? '').toLowerCase().includes('mso-list:ignore')) continue;
    if (n.name === 'br') {
      out += '\n';
      continue;
    }
    if (n.name === 'img') {
      const src = n.attrs.get('src') ?? '';
      if (isWebAddress(src)) out += `![${escapeInline(n.attrs.get('alt') ?? '')}](${linkTarget(src)})`;
      else ctx.skippedImages += 1;
      continue;
    }
    if (n.name === 'input') continue;
    const m = marksFrom(n, marks);
    if (n.name === 'a') {
      const href = n.attrs.get('href') ?? '';
      const label = inline(n.children, { ...m, link: true }, ctx);
      if (!marks.link && isWebAddress(href) && label.trim()) {
        out += `${/^\s/.test(label) ? ' ' : ''}[${label.trim()}](${linkTarget(href)})${/\s$/.test(label) ? ' ' : ''}`;
      } else {
        out += label;
      }
      continue;
    }
    if (m.code && !marks.code) {
      out += codeSpan(textOf(n));
      continue;
    }
    let inner = inline(n.children, m, ctx);
    if (m.del && !marks.del) inner = wrap(inner, '~~');
    if (m.em && !marks.em) inner = wrap(inner, '*');
    if (m.strong && !marks.strong) inner = wrap(inner, '**');
    out += BLOCKISH.has(n.name) ? `\n${inner}\n` : inner;
  }
  return out;
}

/** Joins inline output into one block's text: lines trimmed, runs of blank lines dropped. */
function tidy(text: string): string {
  return text
    .split('\n')
    .map((l) => l.trim())
    .filter((l, i, all) => l !== '' || (i > 0 && all[i - 1] !== ''))
    .join('\n')
    .trim();
}

// ---------------------------------------------------------------------------
// Blocks
// ---------------------------------------------------------------------------

const BLOCKISH = new Set([
  'p', 'div', 'section', 'article', 'header', 'footer', 'main', 'aside', 'figure', 'figcaption', 'blockquote', 'pre',
  'ul', 'ol', 'li', 'table', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'hr', 'details', 'summary', 'dl', 'dt', 'dd',
]);

const HEADINGS: Record<string, HeadingLevel> = { h1: 1, h2: 2, h3: 3, h4: 4, h5: 5, h6: 6 };

function hasBlockChild(el: PasteElement): boolean {
  return el.children.some((c) => c.type === 'element' && BLOCKISH.has(c.name) && !SKIPPED.has(c.name));
}

function classOf(el: PasteElement): string {
  return (el.attrs.get('class') ?? '').toLowerCase();
}

function find(el: PasteElement, test: (e: PasteElement) => boolean): PasteElement | null {
  const todo: PasteNode[] = [...el.children];
  while (todo.length > 0) {
    const n = todo.shift()!;
    if (n.type !== 'element') continue;
    if (test(n)) return n;
    todo.push(...n.children);
  }
  return null;
}

/** Language of a code block from the usual class names (`language-ts`, `lang-ts`, GitHub's `highlight-source-ts`). */
function codeLanguage(el: PasteElement, ancestors: PasteElement[]): string {
  const sources = [el, ...(find(el, (e) => e.name === 'code') ? [find(el, (e) => e.name === 'code')!] : []), ...ancestors.slice(-3)];
  for (const s of sources) {
    const cls = classOf(s);
    const m = cls.match(/(?:^|\s)(?:language|lang|highlight-source|highlight)-([\w+#-]+)/);
    if (m) return m[1]!;
    const data = s.attrs.get('data-language') ?? s.attrs.get('data-lang');
    if (data) return data.replace(/[^\w+#-]/g, '');
  }
  return '';
}

function cellAlign(cell: PasteElement): TableAlign {
  const a = (cell.attrs.get('align') ?? styleOf(cell).get('text-align') ?? '').toLowerCase();
  if (a === 'center') return 'center';
  if (a === 'right' || a === 'end') return 'right';
  if (a === 'left' || a === 'start') return 'left';
  return null;
}

/** Rows of a table (not of tables inside its cells), each cell as inline Markdown on one line. */
function tableBlock(table: PasteElement, ctx: Ctx): DocBlock | null {
  const rows: { cells: string[]; align: TableAlign[]; header: boolean }[] = [];
  const todo: PasteNode[] = [...table.children];
  while (todo.length > 0) {
    const n = todo.shift()!;
    if (n.type !== 'element' || n.name === 'table') continue;
    if (n.name === 'tr') {
      const cells: string[] = [];
      const align: TableAlign[] = [];
      let header = true;
      for (const c of n.children) {
        if (c.type !== 'element' || (c.name !== 'td' && c.name !== 'th')) continue;
        if (c.name === 'td') header = false;
        cells.push(tidy(inline(c.children, {}, ctx)).replace(/\n+/g, ' '));
        align.push(cellAlign(c));
        const span = Number.parseInt(c.attrs.get('colspan') ?? '1', 10);
        for (let k = 1; k < Math.min(span, 50); k += 1) {
          cells.push('');
          align.push(null);
        }
      }
      if (cells.length > 0) rows.push({ cells, align, header });
      continue;
    }
    todo.unshift(...n.children);
  }
  if (rows.length === 0) return null;
  const cols = Math.max(...rows.map((r) => r.cells.length));
  const pad = (r: string[]) => Array.from({ length: cols }, (_, k) => r[k] ?? '');
  const [first, ...rest] = rows;
  const align = Array.from({ length: cols }, (_, k) => rows[1]?.align[k] ?? first!.align[k] ?? null);
  return {
    id: genBlockId(),
    kind: 'table',
    // The header row is drawn bold anyway; bold written into it only adds marks to edit around.
    headers: pad(first!.cells.map((c) => c.replace(/^\*\*([^*]+)\*\*$/, '$1'))),
    rows: rest.length > 0 ? rest.map((r) => pad(r.cells)) : [pad([])],
    ...(align.some((a) => a !== null) ? { align } : {}),
    dirty: true,
  };
}

function isTaskItem(li: PasteElement, taskList: boolean): { checked: boolean } | null {
  const box = find(li, (e) => e.name === 'input' && (e.attrs.get('type') ?? '').toLowerCase() === 'checkbox');
  if (box) return { checked: box.attrs.has('checked') };
  // Notion draws its to-do boxes as classed elements.
  const drawn = find(li, (e) => /checkbox-(on|off)|to-do-children-(checked|unchecked)/.test(classOf(e)));
  if (drawn) return { checked: /checkbox-on|to-do-children-checked/.test(classOf(drawn)) };
  const cls = classOf(li);
  if (taskList) return { checked: /checked|done/.test(cls) };
  const state = li.attrs.get('data-task-state') ?? li.attrs.get('aria-checked');
  if (/task-list-item|to-do|todo|checklist/.test(cls) || state !== undefined) {
    return { checked: state === 'complete' || state === 'true' || /checked|done/.test(cls) };
  }
  return null;
}

interface FlatItem {
  text: string;
  indent: number;
  /** Numbered or bulleted, when the source says so for each nested list. */
  ordered?: boolean;
  task: { checked: boolean } | null;
}

/** A list and the lists nested in its items, flattened with their depth. */
function listItems(list: PasteElement, depth: number, ctx: Ctx, out: FlatItem[]): void {
  const taskList = /to-do|task-list|checklist/.test(classOf(list));
  for (const li of list.children) {
    if (li.type !== 'element') continue;
    if (li.name === 'ul' || li.name === 'ol') {
      // Google Docs and some editors nest a list directly in a list.
      listItems(li, depth + 1, ctx, out);
      continue;
    }
    if (li.name !== 'li') continue;
    const own = li.children.filter((c) => !(c.type === 'element' && (c.name === 'ul' || c.name === 'ol')));
    // Google Docs keeps nested items in one flat list and gives their depth as aria-level.
    const ariaLevel = Number.parseInt(li.attrs.get('aria-level') ?? '', 10);
    const level = Number.isFinite(ariaLevel) && ariaLevel > 0 ? ariaLevel - 1 + depth : depth;
    out.push({
      text: tidy(inline(own, {}, ctx)).replace(/\n+/g, ' '),
      indent: Math.min(level, MAX_LIST_INDENT),
      ordered: list.name === 'ol',
      task: isTaskItem(li, taskList),
    });
    for (const c of li.children) {
      if (c.type === 'element' && (c.name === 'ul' || c.name === 'ol')) listItems(c, depth + 1, ctx, out);
    }
  }
}

function listBlock(list: PasteElement, ctx: Ctx): DocBlock | null {
  const items: FlatItem[] = [];
  listItems(list, 0, ctx, items);
  if (items.length === 0) return null;
  // Depth can only grow one level at a time, as in the editor.
  for (let k = 0; k < items.length; k += 1) {
    const ceiling = k === 0 ? 0 : items[k - 1]!.indent + 1;
    items[k]!.indent = Math.min(items[k]!.indent, ceiling);
  }
  if (items.every((it) => it.task)) {
    const checklist: ChecklistItem[] = items.map((it) => ({ checked: it.task!.checked, text: it.text, indent: it.indent }));
    return { id: genBlockId(), kind: 'checklist', items: checklist, dirty: true };
  }
  const ordered = list.name === 'ol';
  const listed: ListItem[] = items.map((it) => ({
    text: it.text,
    indent: it.indent,
    ...(it.indent > 0 && it.ordered !== undefined && it.ordered !== ordered ? { ordered: it.ordered } : {}),
  }));
  return { id: genBlockId(), kind: 'list', ordered, items: listed, dirty: true };
}

/** Word writes list items as paragraphs with `mso-list` in their style. */
function wordListInfo(el: PasteElement): { level: number; ordered: boolean } | null {
  const style = el.attrs.get('style') ?? '';
  const m = style.match(/mso-list:\s*l\d+\s+level(\d+)/i);
  if (!m && !/msolistparagraph/i.test(classOf(el))) return null;
  const marker = find(el, (e) => (e.attrs.get('style') ?? '').toLowerCase().includes('mso-list:ignore'));
  const markerText = marker ? textOf(marker).trim() : '';
  return { level: m ? Number.parseInt(m[1]!, 10) - 1 : 0, ordered: /^(\d+|[a-z]|[ivx]+)[.)]$/i.test(markerText) };
}

function calloutKindFrom(el: PasteElement): CalloutBlockKind {
  const hint = `${classOf(el)} ${el.attrs.get('data-callout') ?? ''} ${el.attrs.get('data-macro-name') ?? ''}`;
  for (const k of CALLOUT_BLOCK_KINDS) if (hint.includes(k)) return k;
  if (/info/.test(hint)) return 'note';
  if (/success|check/.test(hint)) return 'tip';
  if (/error|danger/.test(hint)) return 'caution';
  return 'note';
}

function isCallout(el: PasteElement): boolean {
  if (el.name === 'aside') return true;
  const tokens = classOf(el).split(/\s+/);
  return (
    tokens.some((t) => ['callout', 'admonition', 'markdown-alert', 'confluence-information-macro', 'panel'].includes(t)) ||
    el.attrs.has('data-callout')
  );
}

/** Blocks for a run of nodes; `ancestors` lets code blocks find a language on a wrapper. */
function blocksOf(nodes: PasteNode[], ctx: Ctx, ancestors: PasteElement[] = []): DocBlock[] {
  const out: DocBlock[] = [];
  let run: PasteNode[] = [];
  let wordList: { items: FlatItem[]; ordered: boolean } | null = null;

  const flushWordList = () => {
    if (!wordList) return;
    out.push({
      id: genBlockId(),
      kind: 'list',
      ordered: wordList.ordered,
      items: wordList.items.map((it) => ({ text: it.text, indent: it.indent })),
      dirty: true,
    });
    wordList = null;
  };
  const pushParagraph = (text: string) => {
    const t = escapeLineStart(tidy(text));
    if (t) out.push({ id: genBlockId(), kind: 'paragraph', text: t, dirty: true });
  };
  const flushRun = () => {
    if (run.length > 0) pushParagraph(inline(run, {}, ctx));
    run = [];
  };

  for (const n of nodes) {
    if (n.type === 'text' || (n.type === 'element' && !BLOCKISH.has(n.name))) {
      if (n.type === 'element' && SKIPPED.has(n.name)) continue;
      // A lone picture between blocks is a block of its own.
      if (n.type === 'element' && n.name === 'img' && run.every((r) => r.type === 'text' && !r.text.trim())) {
        const src = n.attrs.get('src') ?? '';
        if (isWebAddress(src)) {
          flushWordList();
          run = [];
          out.push({ id: genBlockId(), kind: 'image', src, alt: n.attrs.get('alt') ?? '', dirty: true });
        } else ctx.skippedImages += 1;
        continue;
      }
      // Google Docs wraps the whole paste in <b id="docs-internal-guid-…">: look inside it.
      if (n.type === 'element' && n.name === 'b' && (n.attrs.get('id') ?? '').startsWith('docs-internal-guid') && hasBlockChild(n)) {
        flushRun();
        flushWordList();
        out.push(...blocksOf(n.children, ctx, [...ancestors, n]));
        continue;
      }
      if (n.type === 'text' && !n.text.trim() && run.length === 0) continue;
      run.push(n);
      continue;
    }
    flushRun();
    const el = n;
    const word = el.name === 'p' ? wordListInfo(el) : null;
    if (word) {
      if (!wordList || wordList.ordered !== word.ordered) {
        flushWordList();
        wordList = { items: [], ordered: word.ordered };
      }
      const prev = wordList.items[wordList.items.length - 1];
      const ceiling = prev ? prev.indent + 1 : 0;
      wordList.items.push({
        text: tidy(inline(el.children, {}, ctx)).replace(/\n+/g, ' '),
        indent: Math.min(word.level, ceiling, MAX_LIST_INDENT),
        task: null,
      });
      continue;
    }
    flushWordList();

    const level = HEADINGS[el.name] ?? (el.attrs.get('role') === 'heading' ? 2 : undefined);
    if (level) {
      const text = tidy(inline(el.children, {}, ctx)).replace(/\n+/g, ' ');
      if (text) out.push({ id: genBlockId(), kind: 'heading', level, text, dirty: true });
      continue;
    }
    switch (el.name) {
      case 'p':
      case 'dt':
      case 'dd':
      case 'figcaption':
      case 'summary':
        if (hasBlockChild(el)) out.push(...blocksOf(el.children, ctx, [...ancestors, el]));
        else pushParagraph(inline(el.children, {}, ctx));
        break;
      case 'pre': {
        const code = textOf(el).replace(/^\n/, '').replace(/\s+$/, '');
        const language = codeLanguage(el, ancestors);
        if (language.toLowerCase() === 'mermaid') out.push({ id: genBlockId(), kind: 'mermaid', chart: code, dirty: true });
        else out.push({ id: genBlockId(), kind: 'code', language, code, dirty: true });
        break;
      }
      case 'ul':
      case 'ol': {
        const list = listBlock(el, ctx);
        if (list) out.push(list);
        break;
      }
      case 'table': {
        const table = tableBlock(el, ctx);
        if (table) out.push(table);
        break;
      }
      case 'hr':
        out.push({ id: genBlockId(), kind: 'divider', dirty: true });
        break;
      case 'details': {
        const summaryEl = el.children.find((c): c is PasteElement => c.type === 'element' && c.name === 'summary');
        const body = blocksOf(
          el.children.filter((c) => c !== summaryEl),
          ctx,
          [...ancestors, el],
        );
        out.push({
          id: genBlockId(),
          kind: 'toggle',
          summary: summaryEl ? tidy(inline(summaryEl.children, {}, ctx)).replace(/\n+/g, ' ') : '',
          text: blocksToMarkdownText(body),
          dirty: true,
        });
        break;
      }
      case 'blockquote':
        if (isCallout(el)) out.push(calloutBlock(el, ctx, ancestors));
        else {
          const text = blocksToMarkdownText(blocksOf(el.children, ctx, [...ancestors, el]));
          if (text) out.push({ id: genBlockId(), kind: 'blockquote', text, dirty: true });
        }
        break;
      default:
        if (isPreformatted(el)) {
          // Code editors (VS Code, IntelliJ) copy code as monospace blocks that keep their spaces.
          const code = preText(el).replace(/\s+$/, '');
          if (code) out.push({ id: genBlockId(), kind: 'code', language: codeLanguage(el, ancestors), code, dirty: true });
        } else if (isCallout(el)) out.push(calloutBlock(el, ctx, ancestors));
        else if (hasBlockChild(el)) out.push(...blocksOf(el.children, ctx, [...ancestors, el]));
        else pushParagraph(inline(el.children, {}, ctx));
    }
  }
  flushRun();
  flushWordList();
  return out;
}

function isPreformatted(el: PasteElement): boolean {
  const style = styleOf(el);
  return (style.get('white-space') ?? '').startsWith('pre') && MONO_FONT.test(style.get('font-family') ?? '');
}

/** Text of a preformatted block, with a line for each block-level child and each `<br>`. */
function preText(node: PasteNode): string {
  if (node.type === 'text') return node.text;
  if (node.name === 'br') return '\n';
  const parts = node.children.map((c) => {
    const t = preText(c);
    return c.type === 'element' && BLOCKISH.has(c.name) && !t.endsWith('\n') ? `${t}\n` : t;
  });
  return parts.join('');
}

function calloutBlock(el: PasteElement, ctx: Ctx, ancestors: PasteElement[]): DocBlock {
  // GitHub's rendered alerts start with a title paragraph naming the kind; it isn't content.
  const children = el.children.filter(
    (c) => !(c.type === 'element' && /markdown-alert-title|callout-title|admonition-title/.test(classOf(c))),
  );
  return {
    id: genBlockId(),
    kind: 'callout',
    callout: calloutKindFrom(el),
    title: '',
    text: blocksToMarkdownText(blocksOf(children, ctx, [...ancestors, el])),
    dirty: true,
  };
}

/** Markdown for blocks nested inside a quote, callout or toggle (which hold Markdown text). */
function blocksToMarkdownText(blocks: DocBlock[]): string {
  return blocks
    .map((b) => {
      switch (b.kind) {
        case 'paragraph':
          return b.text;
        case 'heading':
          return `${'#'.repeat(b.level)} ${b.text}`;
        case 'list':
          return b.items
            .map((it, i) => `${'  '.repeat(it.indent)}${b.ordered ? `${i + 1}.` : '-'} ${it.text}`)
            .join('\n');
        case 'checklist':
          return b.items.map((it) => `${'  '.repeat(it.indent)}- [${it.checked ? 'x' : ' '}] ${it.text}`).join('\n');
        case 'code':
          return `\`\`\`${b.language}\n${b.code}\n\`\`\``;
        case 'image':
          return `![${escapeInline(b.alt)}](${linkTarget(b.src)})`;
        case 'divider':
          return '---';
        case 'blockquote':
        case 'callout':
        case 'toggle':
          return b.text
            .split('\n')
            .map((l) => (l ? `> ${l}` : '>'))
            .join('\n');
        default:
          return '';
      }
    })
    .filter(Boolean)
    .join('\n\n');
}

/** Converts a clipboard HTML tree to editor blocks. */
export function pasteTreeToBlocks(root: PasteNode): PasteResult {
  const ctx: Ctx = { skippedImages: 0 };
  const start = root.type === 'element' ? (find(root, (e) => e.name === 'body') ?? root) : root;
  const blocks = start.type === 'element' ? blocksOf(start.children, ctx) : [];
  return { blocks, skippedImages: ctx.skippedImages };
}

/**
 * True when the HTML carries structure or formatting worth keeping. A bare run of text (what
 * many sites put on the clipboard alongside plain text) is better pasted as that text.
 */
export function htmlHasStructure(root: PasteNode): boolean {
  if (root.type !== 'element') return false;
  return Boolean(
    find(root, (e) => {
      if (BLOCKISH.has(e.name) && e.name !== 'div' && e.name !== 'p') return true;
      if (['a', 'b', 'strong', 'em', 'i', 'code', 'del', 's', 'img'].includes(e.name)) {
        return !(e.name === 'b' && (e.attrs.get('id') ?? '').startsWith('docs-internal-guid'));
      }
      const m = marksFrom(e, {});
      return Boolean(m.strong || m.em || m.del || m.code);
    }),
  );
}

// ---------------------------------------------------------------------------
// Plain text
// ---------------------------------------------------------------------------

/** A single web address, the kind that turns selected text into a link when pasted over it. */
export function pastedUrl(text: string): string | null {
  const t = text.trim();
  return /^(https?:\/\/|mailto:)[^\s<>]+$/i.test(t) ? t : null;
}

/** Tab-separated rows, as spreadsheets copy them; null unless it's at least two cells. */
export function parseTsv(text: string): string[][] | null {
  const lines = text.replace(/\r\n?/g, '\n').replace(/\n$/, '').split('\n');
  if (!lines.some((l) => l.includes('\t'))) return null;
  const rows = lines.map((l) => l.split('\t').map((c) => c.trim()));
  return rows.length > 0 ? rows : null;
}
