/**
 * Small helpers for rewriting links in imported Markdown without touching
 * code: fenced code blocks and inline code spans are passed through as they
 * are, so a `[[link]]` or `![](x.png)` shown in a code sample stays text.
 * Every scan here moves forward only, so time grows with the size of the page.
 */

/** Applies `fn` to every stretch of the Markdown outside code, and returns the result. */
export function transformProse(markdown: string, fn: (prose: string) => string): string {
  let out = '';
  for (const block of splitFencedBlocks(markdown)) {
    out += block.code ? block.text : transformInlineProse(block.text, fn);
  }
  return out;
}

/** Applies `fn` to each stretch between fenced code blocks, whole (inline code included). */
export function transformOutsideFences(markdown: string, fn: (text: string) => string): string {
  return splitFencedBlocks(markdown)
    .map((block) => (block.code ? block.text : fn(block.text)))
    .join('');
}

interface Block {
  text: string;
  code: boolean;
}

function splitFencedBlocks(markdown: string): Block[] {
  const blocks: Block[] = [];
  const lines = markdown.split(/(?<=\n)/);
  let prose = '';
  let fence: { char: string; size: number } | null = null;
  let code = '';
  for (const line of lines) {
    if (fence) {
      code += line;
      const close = line.match(/^ {0,3}(`{3,}|~{3,})\s*$/);
      if (close && close[1]![0] === fence.char && close[1]!.length >= fence.size) {
        blocks.push({ text: code, code: true });
        code = '';
        fence = null;
      }
      continue;
    }
    const open = line.match(/^ {0,3}(`{3,}|~{3,})/);
    if (open && !(open[1]![0] === '`' && line.slice(open[0].length).includes('`'))) {
      if (prose) blocks.push({ text: prose, code: false });
      prose = '';
      fence = { char: open[1]![0]!, size: open[1]!.length };
      code = line;
      continue;
    }
    prose += line;
  }
  if (fence) blocks.push({ text: code, code: true });
  if (prose) blocks.push({ text: prose, code: false });
  return blocks;
}

function transformInlineProse(text: string, fn: (prose: string) => string): string {
  let out = '';
  let pending = '';
  let i = 0;
  while (i < text.length) {
    if (text[i] !== '`') {
      const next = text.indexOf('`', i);
      const end = next === -1 ? text.length : next;
      pending += text.slice(i, end);
      i = end;
      continue;
    }
    let run = 0;
    while (text[i + run] === '`') run += 1;
    const ticks = '`'.repeat(run);
    // The span closes at the next run of exactly the same length.
    let search = i + run;
    let close = -1;
    while (search < text.length) {
      const at = text.indexOf(ticks, search);
      if (at === -1) break;
      let len = 0;
      while (text[at + len] === '`') len += 1;
      if (len === run) {
        close = at;
        break;
      }
      search = at + len;
    }
    if (close === -1) {
      pending += ticks;
      i += run;
      continue;
    }
    out += fn(pending) + text.slice(i, close + run);
    pending = '';
    i = close + run;
  }
  return out + fn(pending);
}

export interface MarkdownLink {
  /** Start and end of the whole link in the text. */
  index: number;
  end: number;
  image: boolean;
  label: string;
  /** The destination as written, without angle brackets or a title. */
  target: string;
}

/**
 * Finds inline links and images, `[label](target)` and `![alt](target)`,
 * including targets in angle brackets and with a title. Reference-style links
 * are left alone. Labels may hold one level of brackets, which is enough for
 * an image inside a link.
 */
const MAX_LABEL = 2000;

export function findMarkdownLinks(text: string): MarkdownLink[] {
  const out: MarkdownLink[] = [];
  let i = 0;
  while (i < text.length) {
    const open = text.indexOf('[', i);
    if (open === -1) break;
    if (open > 0 && text[open - 1] === '\\') {
      i = open + 1;
      continue;
    }
    // A wikilink is not a Markdown link.
    if (text[open + 1] === '[') {
      const close = text.indexOf(']]', open + 2);
      i = close === -1 ? open + 2 : close + 2;
      continue;
    }
    let depth = 1;
    let j = open + 1;
    // Labels stop at a blank line, and at a fixed length so a stray `[` can't make the scan quadratic.
    const limit = Math.min(text.length, open + 1 + MAX_LABEL);
    while (j < limit) {
      const ch = text[j];
      if (ch === '\\') {
        j += 2;
        continue;
      }
      if (ch === '\n' && text[j + 1] === '\n') break;
      if (ch === '[') depth += 1;
      else if (ch === ']') {
        depth -= 1;
        if (depth === 0) break;
      }
      j += 1;
    }
    if (depth !== 0 || text[j + 1] !== '(') {
      i = open + 1;
      continue;
    }
    const label = text.slice(open + 1, j);
    let k = j + 2;
    let target = '';
    let end = -1;
    if (text[k] === '<') {
      const close = text.indexOf('>', k + 1);
      if (close === -1 || text.slice(k + 1, close).includes('\n')) {
        i = open + 1;
        continue;
      }
      target = text.slice(k + 1, close);
      k = close + 1;
      const paren = text.indexOf(')', k);
      if (paren === -1 || text.slice(k, paren).includes('\n\n')) {
        i = open + 1;
        continue;
      }
      end = paren + 1;
    } else {
      // Destination runs to whitespace or the closing paren, allowing balanced parens inside.
      let parens = 0;
      let m = k;
      while (m < text.length) {
        const ch = text[m]!;
        if (ch === '\\') {
          m += 2;
          continue;
        }
        if (ch === '(') parens += 1;
        else if (ch === ')') {
          if (parens === 0) break;
          parens -= 1;
        } else if (ch === ' ' || ch === '\n' || ch === '\t') break;
        m += 1;
      }
      target = text.slice(k, m);
      const paren = text.indexOf(')', m);
      if (paren === -1 || !/^\s*(?:"[^"\n]*"|'[^'\n]*'|\([^)\n]*\))?\s*$/.test(text.slice(m, paren))) {
        i = open + 1;
        continue;
      }
      end = paren + 1;
    }
    const image = open > 0 && text[open - 1] === '!';
    out.push({ index: image ? open - 1 : open, end, image, label, target });
    i = end;
  }
  return out;
}

/** Replaces each link `fn` returns a string for; links it returns undefined for stay as written. */
export function replaceMarkdownLinks(
  text: string,
  fn: (link: MarkdownLink) => string | undefined,
): string {
  let out = '';
  let pos = 0;
  for (const link of findMarkdownLinks(text)) {
    const next = fn(link);
    if (next === undefined) continue;
    out += text.slice(pos, link.index) + next;
    pos = link.end;
  }
  return out + text.slice(pos);
}

/** Decodes `%20`-style escapes in a link target, keeping the text as it is when it isn't valid. */
export function decodeLinkTarget(target: string): string {
  try {
    return decodeURIComponent(target);
  } catch {
    return target;
  }
}

/** True for a link to a web page, mail address or anything else outside the export. */
export function isExternalLink(target: string): boolean {
  return /^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith('//');
}
