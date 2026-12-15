import { Marked, type Tokens } from 'marked';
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

const markdown = new Marked({ gfm: true, breaks: false, async: false });
markdown.use({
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

/** `eng/auth`, `wiki/eng/auth` and `eng/auth.md` all point at `wiki/eng/auth.md`. */
export function wikiTargetToPath(target: string): string {
  const clean = target.trim();
  const withExt = clean.endsWith('.md') ? clean : `${clean}.md`;
  return withExt.startsWith('wiki/') ? withExt : `wiki/${withExt}`;
}

/**
 * Turns `[[target]]` and `[[target|label]]` into Markdown links to the page's
 * own address (`/p/...`), so they survive sanitizing and open in a new tab
 * with a modifier click. A link without a label shows the target page's title
 * when it is known, and falls back to the target as written.
 */
export function linkifyWikilinks(
  source: string,
  titles?: ReadonlyMap<string, string>,
): string {
  return source.replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_full, target: string, label?: string) => {
    const path = wikiTargetToPath(target);
    const text = (label ?? titles?.get(path) ?? target).trim();
    const safe = text.replace(/([[\]\\])/g, '\\$1');
    return `[${safe}](<${routeToUrl({ kind: 'page', path })}>)`;
  });
}
