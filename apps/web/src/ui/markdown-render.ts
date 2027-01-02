import { Marked, type Tokens } from 'marked';
import { trimChar } from './html-text';
import { routeToUrl } from './routes';

/**
 * GitHub-style alert kinds. `> [!NOTE]` on the first line of a quote turns the
 * quote into a callout. Text after the marker (Obsidian style) becomes the
 * callout's title; without it the kind's own label is used.
 */
export const CALLOUT_KINDS = ['note', 'tip', 'important', 'warning', 'caution'] as const;
export type CalloutKind = (typeof CALLOUT_KINDS)[number];

const CALLOUT_LABELS: Record<CalloutKind, string> = {
  note: 'Note',
  tip: 'Tip',
  important: 'Important',
  warning: 'Warning',
  caution: 'Caution',
};

const CALLOUT_MARKER = /^\[!(note|tip|important|warning|caution)\][ \t]*([^\r\n]*)(?:\r?\n|$)/i;

export function parseCalloutMarker(
  quoteText: string,
): { kind: CalloutKind; title: string; body: string } | null {
  const m = quoteText.match(CALLOUT_MARKER);
  if (!m) return null;
  const kind = m[1]!.toLowerCase() as CalloutKind;
  const title = m[2]!.trim() || CALLOUT_LABELS[kind];
  return { kind, title, body: quoteText.slice(m[0].length) };
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Obsidian's `==highlight==`. Both ends have to touch the text, and the start can't follow a letter
 * or another `=`, so `a == b` and `x==y==z` stay as they are.
 */
export const highlightExtension = {
  name: 'highlight',
  level: 'inline' as const,
  start(src: string) {
    const m = /(?<![\w=])==(?=[^\s=])/.exec(src);
    return m ? m.index : undefined;
  },
  tokenizer(this: { lexer: { inlineTokens(src: string): Tokens.Generic[] } }, src: string) {
    const m = /^==(?=[^\s=])([^\n]*?[^\s=])==(?![\w=])/.exec(src);
    if (!m) return undefined;
    return { type: 'highlight', raw: m[0], text: m[1]!, tokens: this.lexer.inlineTokens(m[1]!) };
  },
  renderer(this: { parser: { parseInline(tokens: Tokens.Generic[]): string } }, token: Tokens.Generic) {
    return `<mark>${this.parser.parseInline(token.tokens ?? [])}</mark>`;
  },
};

const markdown = new Marked({ gfm: true, breaks: false, async: false });
markdown.use({
  extensions: [highlightExtension],
  renderer: {
    blockquote(this: { parser: { parse(tokens: Tokens.Generic[]): string } }, token: Tokens.Blockquote) {
      const callout = parseCalloutMarker(token.text);
      if (!callout) return false;
      const inner = this.parser.parse(markdown.lexer(callout.body) as Tokens.Generic[]);
      return (
        `<div class="doc-callout doc-callout-${callout.kind}" data-callout="${callout.kind}">` +
        `<p class="doc-callout-title">${escapeHtml(callout.title)}</p>` +
        `${inner}</div>\n`
      );
    },
  },
});

/** Renders page Markdown to HTML (unsanitized: callers must sanitize). */
export function renderMarkdownHtml(source: string): string {
  return markdown.parse(source) as string;
}

/** The id a heading gets in the reader, and so the `#...` part of a link to it. */
export function slugifyHeading(text: string): string {
  return (
    trimChar(
      text
        .toLowerCase()
        .replace(/[`*_~[\]()]/g, '')
        .replace(/[^a-z0-9]+/g, '-'),
      '-',
    ) || 'section'
  );
}

/** `eng/auth`, `wiki/eng/auth`, `eng/auth.md` and `eng/auth#rollout` all point at `wiki/eng/auth.md`. */
export function wikiTargetToPath(target: string): string {
  const hash = target.indexOf('#');
  return pagePathOf(hash === -1 ? target : target.slice(0, hash));
}

function pagePathOf(page: string): string {
  const clean = page.trim();
  const withExt = clean.endsWith('.md') ? clean : `${clean}.md`;
  return /^(wiki|docs)\//.test(withExt) ? withExt : `wiki/${withExt}`;
}

/** The short form `[[...]]` takes: no `wiki/`, except where what is left would read as a path under `docs/`. */
export function shortPagePath(pagePath: string): string {
  const path = pagePath.replace(/\.md$/, '');
  return path.startsWith('wiki/docs/') ? path : path.replace(/^wiki\//, '');
}

/**
 * Turns `[[target]]` and `[[target|label]]` into Markdown links to the page's
 * own address (`/p/...`), so they survive sanitizing and open in a new tab
 * with a modifier click. A link without a label shows the target page's title
 * when it is known, and falls back to the target as written. `[[target#Heading]]` opens at that
 * heading, and `[[#Heading]]` is a heading of the page itself. Text in backticks is left alone;
 * callers pass prose only, never fenced code (`[[ -f x ]]` is shell, `A[[Sub]]` is Mermaid).
 */
export function linkifyWikilinks(
  source: string,
  titles?: ReadonlyMap<string, string>,
): string {
  return splitCodeSpans(source)
    .map((part) => (part.code ? part.text : linkifyProse(part.text, titles)))
    .join('');
}

/** Splits text at its code spans: a run of backticks up to the next run of the same length. */
function splitCodeSpans(source: string): Array<{ text: string; code: boolean }> {
  const runs = Array.from(source.matchAll(/`+/g), (m) => ({ at: m.index, length: m[0].length }));
  // For each run, the next one of the same length, found once from the end so this stays linear.
  const closing = new Array<number>(runs.length).fill(-1);
  const seen = new Map<number, number>();
  for (let i = runs.length - 1; i >= 0; i -= 1) {
    closing[i] = seen.get(runs[i]!.length) ?? -1;
    seen.set(runs[i]!.length, i);
  }
  const parts: Array<{ text: string; code: boolean }> = [];
  let from = 0;
  for (let i = 0; i < runs.length; i += 1) {
    const end = closing[i]!;
    if (end < 0) continue;
    const stop = runs[end]!.at + runs[end]!.length;
    // A code span can't cross a blank line, so a stray backtick doesn't swallow the next paragraph.
    if (/\n[ \t]*\n/.test(source.slice(runs[i]!.at, runs[end]!.at))) continue;
    parts.push({ text: source.slice(from, runs[i]!.at), code: false }, { text: source.slice(runs[i]!.at, stop), code: true });
    from = stop;
    i = end;
  }
  parts.push({ text: source.slice(from), code: false });
  return parts;
}

/** Where `[[target]]` leads and the words it shows when it has no label. */
export function describeWikiTarget(
  target: string,
  titles?: ReadonlyMap<string, string>,
): { path: string | null; heading: string; text: string } {
  // A file name can hold a "#" itself (c#-notes.md), so a page of that whole name comes first.
  const whole = pagePathOf(target);
  const hash = titles?.has(whole) ? -1 : target.indexOf('#');
  const heading = hash === -1 ? '' : target.slice(hash + 1).trim();
  const page = hash === -1 ? target : target.slice(0, hash);
  const path = page.trim() ? (hash === -1 ? whole : pagePathOf(page)) : null;
  const title = path ? titles?.get(path) : heading;
  const text = ((title && path && heading ? `${title}: ${heading}` : title) ?? target).trim();
  return { path, heading, text };
}

function linkifyProse(source: string, titles?: ReadonlyMap<string, string>): string {
  return source.replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_full, target: string, label?: string) => {
    const { path, heading, text } = describeWikiTarget(target, titles);
    const safe = (label ?? text).trim().replace(/([[\]\\])/g, '\\$1');
    const address = path ? routeToUrl({ kind: 'page', path }) : '';
    return `[${safe}](<${address}${heading ? `#${slugifyHeading(heading)}` : ''}>)`;
  });
}
