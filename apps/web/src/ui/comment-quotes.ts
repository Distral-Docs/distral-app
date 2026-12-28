/**
 * Comments on chosen words: turning a selection into a quote, and finding the
 * quote on the page again. Spaces and line breaks are ignored both ways, so a
 * quote survives re-wrapping and runs across paragraphs, lists and bold text.
 */

/** Longest quote kept with a comment; a longer selection keeps its beginning. */
export const QUOTE_MAX = 600;

export interface CommentQuote {
  text: string;
  /** The text of the heading the words are under, when there is one. */
  section: string | null;
}

/** Where `quote` is in `text`, from `from` on if it is there, else anywhere. Offsets are into `text`. */
export function findQuote(text: string, quote: string, from = 0): { start: number; end: number } | null {
  const wanted = quote.replace(/\s+/g, '');
  if (!wanted) return null;
  let bare = '';
  const at: number[] = [];
  for (let i = 0; i < text.length; i += 1) {
    if (/\s/.test(text[i]!)) continue;
    bare += text[i];
    at.push(i);
  }
  const bareFrom = at.findIndex((i) => i >= from);
  let hit = bareFrom > 0 ? bare.indexOf(wanted, bareFrom) : -1;
  if (hit === -1) hit = bare.indexOf(wanted);
  if (hit === -1) return null;
  return { start: at[hit]!, end: at[hit + wanted.length - 1]! + 1 };
}

/** The selected words as they are kept: single spaces, and not longer than a quote may be. */
export function tidyQuote(selected: string): string {
  return [...selected.replace(/\s+/g, ' ').trim()].slice(0, QUOTE_MAX).join('').trim();
}

const NOT_TEXT = 'button, script, style, svg, [aria-hidden="true"]';

function textNodes(root: Element): Text[] {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: (n) => (n.parentElement?.closest(NOT_TEXT) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
  });
  const nodes: Text[] = [];
  while (walker.nextNode()) nodes.push(walker.currentNode as Text);
  return nodes;
}

/** The quoted words on the page, looked for under their own heading first. */
export function quoteRange(root: Element, quote: CommentQuote, headingId?: string): Range | null {
  const nodes = textNodes(root);
  const starts: number[] = [];
  let text = '';
  for (const n of nodes) {
    starts.push(text.length);
    text += n.data;
  }
  const heading = headingId ? root.querySelector(`#${CSS.escape(headingId)}`) : null;
  const under = heading ? nodes.findIndex((n) => heading.contains(n)) : -1;
  const found = findQuote(text, quote.text, under === -1 ? 0 : starts[under]);
  if (!found) return null;
  const place = (offset: number) => {
    let i = starts.length - 1;
    while (starts[i]! > offset) i -= 1;
    return [nodes[i]!, offset - starts[i]!] as const;
  };
  const range = document.createRange();
  range.setStart(...place(found.start));
  const [endNode, endAt] = place(found.end - 1);
  range.setEnd(endNode, endAt + 1);
  return range;
}

/** What the reader has selected inside `root` and the heading it is under, or null when nothing is. */
export function selectedQuote(root: Element): { text: string; headingId: string | null; rect: DOMRect } | null {
  const selection = document.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);
  if (!root.contains(range.startContainer)) return null;
  const text = tidyQuote(selection.toString());
  if (!text) return null;
  let headingId: string | null = null;
  for (const h of root.querySelectorAll('h1[id], h2[id], h3[id], h4[id], h5[id], h6[id]')) {
    // Headings after the start of the selection are not the one it is under.
    if (range.startContainer.compareDocumentPosition(h) & Node.DOCUMENT_POSITION_FOLLOWING) break;
    headingId = h.id;
  }
  return { text, headingId, rect: range.getBoundingClientRect() };
}
