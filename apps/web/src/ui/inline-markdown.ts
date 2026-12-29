/**
 * Inline Markdown <-> a ProseMirror document, for editing a block's text as formatted text.
 *
 * Pages stay Markdown in Git, so the editor only shows a field as rich text when writing the
 * parsed document back gives the field's Markdown byte for byte (`isRichCompatible`). Anything
 * else (unusual escapes, constructs the schema doesn't model) keeps the plain Markdown field,
 * so no edit can change text the writer didn't touch.
 *
 * Source details that Markdown allows two ways (`**` or `__`, `*` or `_`, `<url>` or a bare
 * address) are kept on the marks, so a sentence edited in the middle keeps its own style.
 */
import { Marked, type Tokens } from 'marked';
import { withBase } from './base-path';
import { highlightExtension } from './markdown-render';
import { Fragment, Schema, type Mark, type Node as PMNode } from 'prosemirror-model';

export const inlineSchema = new Schema({
  nodes: {
    doc: { content: 'paragraph' },
    paragraph: {
      content: 'inline*',
      parseDOM: [{ tag: 'p' }],
      toDOM: () => ['p', 0],
    },
    text: { group: 'inline' },
    hard_break: {
      inline: true,
      group: 'inline',
      selectable: false,
      // How the break was written: a plain newline, two spaces and a newline, or a backslash.
      attrs: { raw: { default: '\n' } },
      parseDOM: [{ tag: 'br' }],
      toDOM: () => ['br'],
      leafText: () => '\n',
    },
    image: {
      inline: true,
      group: 'inline',
      atom: true,
      draggable: false,
      attrs: { src: { default: '' }, alt: { default: '' }, raw: { default: '' } },
      toDOM: (node) => ['img', { src: withBase(node.attrs.src as string), alt: node.attrs.alt as string, class: 'rt-inline-image' }],
      leafText: (node) => node.attrs.raw as string,
    },
    /** `[[path]]` without a label of its own: shown as the page's title, kept as written. */
    wikilink: {
      inline: true,
      group: 'inline',
      atom: true,
      draggable: false,
      attrs: { target: { default: '' }, raw: { default: '' } },
      toDOM: (node) => ['a', { class: 'rt-wikilink', href: '#', title: node.attrs.target as string }, node.attrs.target as string],
      leafText: (node) => node.attrs.raw as string,
    },
    /** Inline HTML and anything else kept exactly as written, shown as its source. */
    raw: {
      inline: true,
      group: 'inline',
      atom: true,
      attrs: { raw: { default: '' } },
      toDOM: (node) => ['code', { class: 'rt-raw', title: 'Kept as written' }, node.attrs.raw as string],
      leafText: (node) => node.attrs.raw as string,
    },
  },
  marks: {
    link: {
      attrs: {
        href: { default: '' },
        title: { default: null },
        /** inline `[t](u)`, angle `<u>`, bare `u`, or wiki `[[path|label]]`. */
        form: { default: 'inline' },
        /** Written inside emphasis (`**[a](b)**`) rather than around it (`[**a**](b)`). */
        inner: { default: false },
      },
      inclusive: false,
      toDOM: (mark) => [
        'a',
        {
          href: mark.attrs.form === 'wiki' ? '#' : (mark.attrs.href as string),
          class: mark.attrs.form === 'wiki' ? 'rt-wikilink' : 'rt-link',
          title: (mark.attrs.href as string) || '',
          rel: 'noopener noreferrer',
        },
        0,
      ],
    },
    strong: {
      attrs: { delim: { default: '**' } },
      toDOM: () => ['strong', 0],
    },
    em: {
      attrs: { delim: { default: '*' } },
      toDOM: () => ['em', 0],
    },
    strike: {
      attrs: { delim: { default: '~~' } },
      toDOM: () => ['s', 0],
    },
    /** Obsidian's `==highlight==`. */
    highlight: {
      /** Written inside other formatting (`**==a==**`) rather than around it. */
      attrs: { inner: { default: false } },
      toDOM: () => ['mark', 0],
    },
    code: {
      excludes: '_',
      /** Backticks the span was written with, when more than it needs. */
      attrs: { ticks: { default: 1 } },
      toDOM: () => ['code', { class: 'rt-code' }, 0],
    },
    /** A character written with a backslash (`\*`), kept that way. */
    esc: {
      inclusive: false,
      toDOM: () => ['span', { class: 'rt-esc' }, 0],
    },
  },
});

const S = inlineSchema;

const lexer = new Marked({ gfm: true, breaks: false });
lexer.use({
  extensions: [
    {
      name: 'wikilink',
      level: 'inline',
      start(src: string) {
        const i = src.indexOf('[[');
        return i < 0 ? undefined : i;
      },
      tokenizer(src: string) {
        const m = /^\[\[([^\]|\n]+)(?:\|([^\]\n]+))?\]\]/.exec(src);
        if (!m) return undefined;
        return { type: 'wikilink', raw: m[0], target: m[1]!, label: m[2] };
      },
    },
    highlightExtension,
  ],
});

type InlineToken = Tokens.Generic & { tokens?: InlineToken[] };

function textNodes(text: string, marks: readonly Mark[]): PMNode[] {
  const out: PMNode[] = [];
  const parts = text.split('\n');
  parts.forEach((part, i) => {
    if (i > 0) out.push(S.nodes.hard_break!.create({ raw: '\n' }));
    if (part) out.push(S.text(part, marks));
  });
  return out;
}

function addMark(marks: readonly Mark[], mark: Mark): readonly Mark[] {
  return mark.addToSet(marks as Mark[]);
}

function convert(tokens: InlineToken[], marks: readonly Mark[]): PMNode[] {
  const out: PMNode[] = [];
  for (const t of tokens) {
    switch (t.type) {
      case 'text':
        // Nested text tokens (inside emphasis) carry their own inline tokens.
        if (t.tokens && t.tokens.length > 0 && !(t.tokens.length === 1 && t.tokens[0]!.type === 'text' && t.tokens[0]!.raw === t.raw)) {
          out.push(...convert(t.tokens, marks));
        } else out.push(...textNodes(t.raw as string, marks));
        break;
      case 'escape':
        out.push(S.text(t.text as string, addMark(marks, S.marks.esc!.create())));
        break;
      case 'strong':
        out.push(...convert(t.tokens ?? [], addMark(marks, S.marks.strong!.create({ delim: (t.raw as string).slice(0, 2) }))));
        break;
      case 'em':
        out.push(...convert(t.tokens ?? [], addMark(marks, S.marks.em!.create({ delim: (t.raw as string)[0] }))));
        break;
      case 'del': {
        const delim = (t.raw as string).startsWith('~~') ? '~~' : '~';
        out.push(...convert(t.tokens ?? [], addMark(marks, S.marks.strike!.create({ delim }))));
        break;
      }
      case 'codespan': {
        // Keep the text between the backticks as written (marked trims one space at each end).
        const raw = t.raw as string;
        const ticks = /^`+/.exec(raw)![0].length;
        const inner = raw.slice(ticks, raw.length - ticks);
        if (inner) out.push(S.text(inner, addMark(marks, S.marks.code!.create({ ticks }))));
        break;
      }
      case 'link': {
        const raw = t.raw as string;
        const form = raw.startsWith('<') ? 'angle' : raw.startsWith('[') ? 'inline' : 'bare';
        const mark = S.marks.link!.create({
          href: t.href as string,
          title: (t.title as string | null) ?? null,
          form,
          inner: marks.length > 0,
        });
        out.push(...convert(t.tokens ?? [], addMark(marks, mark)));
        break;
      }
      case 'highlight':
        out.push(...convert(t.tokens ?? [], addMark(marks, S.marks.highlight!.create({ inner: marks.length > 0 }))));
        break;
      case 'wikilink': {
        const target = t.target as string;
        const label = t.label as string | undefined;
        if (label === undefined) {
          out.push(S.nodes.wikilink!.create({ target, raw: t.raw as string }, null, marks as Mark[]));
          break;
        }
        const mark = S.marks.link!.create({ href: target, form: 'wiki', inner: marks.length > 0 });
        out.push(...textNodes(label, addMark(marks, mark)));
        break;
      }
      case 'image':
        out.push(S.nodes.image!.create({ src: t.href as string, alt: t.text as string, raw: t.raw as string }, null, marks as Mark[]));
        break;
      case 'br':
        out.push(S.nodes.hard_break!.create({ raw: t.raw as string }));
        break;
      default:
        // Inline HTML, footnote references from extensions and the like: kept as written.
        out.push(S.nodes.raw!.create({ raw: t.raw as string }, null, marks as Mark[]));
    }
  }
  return out;
}

/** Parses a field's inline Markdown into a document. */
export function parseInline(markdown: string): PMNode {
  const tokens = lexer.Lexer.lexInline(markdown, lexer.defaults) as InlineToken[];
  const para = S.nodes.paragraph!.create(null, Fragment.fromArray(convert(tokens, [])));
  return S.nodes.doc!.create(null, para);
}

// ---------------------------------------------------------------------------
// Writing Markdown
// ---------------------------------------------------------------------------

/** Escapes every character that could start Markdown inline syntax. */
function escapeAll(text: string): string {
  return text.replace(/[\\`*_[\]~<!&]/g, (ch) => (ch === '!' || ch === '&' ? ch : `\\${ch}`));
}

/**
 * A code span around text, with enough backticks to hold any backticks inside, and a space of
 * padding where the text starts or ends with a backtick.
 */
export function codeSpan(text: string, minTicks = 1): string {
  let count = Math.max(minTicks, 1);
  const runs = new Set(Array.from(text.matchAll(/`+/g), (m) => m[0].length));
  while (runs.has(count)) count += 1;
  const ticks = '`'.repeat(count);
  const pad = (text.startsWith('`') && !text.startsWith(' ')) || (text.endsWith('`') && !text.endsWith(' ')) ? ' ' : '';
  return `${ticks}${pad}${text}${pad}${ticks}`;
}

const MARK_ORDER = ['link', 'highlight', 'strong', 'em', 'strike', 'code', 'esc'];

function sortMarks(marks: readonly Mark[]): Mark[] {
  const rank = (m: Mark) =>
    (m.type.name === 'link' || m.type.name === 'highlight') && m.attrs.inner ? MARK_ORDER.indexOf('strike') + (m.type.name === 'link' ? 0.4 : 0.5) : MARK_ORDER.indexOf(m.type.name);
  return [...marks].sort((a, b) => rank(a) - rank(b));
}

function openMark(mark: Mark): string {
  switch (mark.type.name) {
    case 'strong':
    case 'em':
    case 'strike':
      return mark.attrs.delim as string;
    case 'highlight':
      return '==';
    case 'link':
      return mark.attrs.form === 'inline' ? '[' : mark.attrs.form === 'angle' ? '<' : mark.attrs.form === 'wiki' ? '[[' : '';
    default:
      return '';
  }
}

function closeMark(mark: Mark, linkText: string): string {
  switch (mark.type.name) {
    case 'strong':
    case 'em':
    case 'strike':
      return mark.attrs.delim as string;
    case 'highlight':
      return '==';
    case 'link': {
      const href = mark.attrs.href as string;
      if (mark.attrs.form === 'angle') return '>';
      if (mark.attrs.form === 'bare') return '';
      if (mark.attrs.form === 'wiki') return ']]';
      const title = mark.attrs.title ? ` "${(mark.attrs.title as string).replace(/[\\"]/g, '\\$&')}"` : '';
      const target = /[\s()<>]/.test(href) ? `<${href}>` : href;
      void linkText;
      return `](${target}${title})`;
    }
    default:
      return '';
  }
}

/**
 * Links whose written form depends on their text (`<url>`, a bare address) fall
 * back to an ordinary form when the text no longer matches.
 */
function normalizeLinks(para: PMNode): { mark: Mark; text: string; from: number; to: number }[] {
  const spans: { mark: Mark; text: string; from: number; to: number }[] = [];
  para.forEach((child, offset) => {
    const link = child.marks.find((m) => m.type.name === 'link');
    const last = spans[spans.length - 1];
    if (link && last && last.mark.eq(link) && last.to === offset) {
      last.text += child.textContent;
      last.to = offset + child.nodeSize;
    } else if (link) {
      spans.push({ mark: link, text: child.textContent, from: offset, to: offset + child.nodeSize });
    }
  });
  return spans;
}

function writeParagraph(para: PMNode, escapeText: (t: string) => string): string {
  const linkSpans = normalizeLinks(para);
  const effectiveLink = new Map<number, Mark>();
  for (const span of linkSpans) {
    let mark = span.mark;
    const form = mark.attrs.form as string;
    if ((form === 'angle' || form === 'bare') && span.text !== mark.attrs.href) {
      mark = S.marks.link!.create({ ...mark.attrs, form: 'inline' });
    }
    for (let p = span.from; p < span.to; p += 1) effectiveLink.set(p, mark);
  }

  let out = '';
  let open: Mark[] = [];
  let linkText = '';

  const closeTo = (keep: number) => {
    while (open.length > keep) {
      const m = open.pop()!;
      if (m.type.name === 'link' && m.attrs.form === 'wiki') {
        // `[[path|label]]`: the label was written as text already; put the target in front.
        out = out.slice(0, out.length - linkText.length) + `${m.attrs.href as string}|${linkText}`;
      }
      out += closeMark(m, linkText);
    }
  };

  para.forEach((child, offset) => {
    let marks = sortMarks(child.marks);
    const link = effectiveLink.get(offset);
    if (link) marks = sortMarks([link, ...marks.filter((m) => m.type.name !== 'link')]);
    // Keep the longest run of marks already open that this node also has.
    let keep = 0;
    while (keep < open.length && keep < marks.length && open[keep]!.eq(marks[keep]!)) keep += 1;
    closeTo(keep);
    for (let k = keep; k < marks.length; k += 1) {
      out += openMark(marks[k]!);
      if (marks[k]!.type.name === 'link') linkText = '';
      open.push(marks[k]!);
    }
    let piece: string;
    if (child.isText) {
      const isCode = marks.some((m) => m.type.name === 'code');
      const link = marks.find((m) => m.type.name === 'link');
      const literal = isCode || (link && link.attrs.form !== 'inline' && link.attrs.form !== 'wiki');
      const escaped = marks.some((m) => m.type.name === 'esc');
      const code = marks.find((m) => m.type.name === 'code');
      piece = code
        ? codeSpan(child.text!, code.attrs.ticks as number)
        : escaped
          ? child.text!.replace(/[\s\S]/gu, (ch) => `\\${ch}`)
          : literal
            ? child.text!
            : escapeText(child.text!);
      // Code spans and escaped characters are complete on their own.
      open = open.filter((m) => m.type.name !== 'code' && m.type.name !== 'esc');
    } else if (child.type.name === 'hard_break') {
      piece = child.attrs.raw as string;
    } else {
      piece = child.attrs.raw as string;
    }
    out += piece;
    if (open.some((m) => m.type.name === 'link')) linkText += piece;
  });
  closeTo(0);
  return out;
}

/**
 * Writes a document back as inline Markdown. Text is written as typed when that reads back the
 * same; otherwise every character that could be markup is escaped.
 */
export function serializeInline(doc: PMNode): string {
  const para = doc.type.name === 'paragraph' ? doc : doc.firstChild!;
  const plain = writeParagraph(para, (t) => t);
  if (parseInline(plain).firstChild!.eq(para)) return plain;
  return writeParagraph(para, escapeAll);
}

/** True when a field's Markdown can be edited as formatted text without changing a byte. */
export function isRichCompatible(markdown: string): boolean {
  try {
    return serializeInline(parseInline(markdown)) === markdown;
  } catch {
    return false;
  }
}
