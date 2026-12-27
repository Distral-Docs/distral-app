/**
 * Linear-time text helpers for the few patterns where a regular expression
 * backtracks badly on crafted input (long runs of spaces, slashes, `[[` or
 * unclosed `human:lock` markers). Page bodies and tool arguments can be several
 * megabytes, and one slow match blocks the whole server, so these scan the text
 * once instead.
 *
 * Each helper returns exactly what the regular expression named in its comment
 * returned, edge cases included; `packages/shared/test/text.test.ts` checks
 * that against the old expressions.
 */

/** JavaScript's `\s`: the characters `String.prototype.trim` removes. */
function isSpace(ch: string): boolean {
  return ch.length > 0 && ch.trim() === '';
}

/** Characters that `.` does not match (without the `s` flag). */
function isLineTerminator(ch: string): boolean {
  return ch === '\n' || ch === '\r' || ch === '\u2028' || ch === '\u2029';
}

/** Removes every leading and trailing `char`. Same as `s.replace(/^c+|c+$/g, '')`. */
export function trimChar(input: string, char: string): string {
  let start = 0;
  let end = input.length;
  while (start < end && input[start] === char) start += 1;
  while (end > start && input[end - 1] === char) end -= 1;
  return input.slice(start, end);
}

/** Removes every trailing `char`. Same as `s.replace(/c+$/, '')`. */
export function trimCharEnd(input: string, char: string): string {
  let end = input.length;
  while (end > 0 && input[end - 1] === char) end -= 1;
  return input.slice(0, end);
}

/**
 * The text after the hashes when the heading's leading whitespace is `rest`,
 * for a pattern `\s+(.+?)<tail>$` where `contentEnd` is where the `<tail>`
 * would start for the regex's first try.
 */
function headingCapture(rest: string, contentEnd: (afterSpace: string) => number): string | null {
  let ws = 0;
  while (ws < rest.length && isSpace(rest[ws]!)) ws += 1;
  if (ws === 0) return null;
  const after = rest.slice(ws);
  if (after.length > 0) {
    // `\s+` takes all the leading whitespace and `(.+?)` the shortest text that leaves a valid tail.
    const text = after.slice(0, contentEnd(after));
    for (const ch of text) if (isLineTerminator(ch)) return null;
    return text;
  }
  // The line is all whitespace after the hashes: `\s+` gives one character back to `(.+?)`.
  for (let i = rest.length - 1; i >= 1; i -= 1) {
    if (!isLineTerminator(rest[i]!)) return rest[i]!;
  }
  return null;
}

function leadingHashes(line: string): number {
  let n = 0;
  while (n < line.length && line[n] === '#') n += 1;
  return n >= 1 && n <= 6 ? n : 0;
}

/**
 * An ATX heading line. Same as `line.match(/^(#{1,6})\s+(.+?)\s*$/)`, giving
 * the level and capture 2 (not trimmed).
 */
export function matchAtxHeading(line: string): { level: number; text: string } | null {
  const level = leadingHashes(line);
  if (!level) return null;
  const text = headingCapture(line.slice(level), (after) => after.trimEnd().length);
  return text === null ? null : { level, text };
}

/**
 * An ATX heading line whose closing hashes are dropped. Same as capture 1 of
 * `line.match(/^#{1,6}\s+(.+?)\s*#*\s*$/)`.
 */
export function matchAtxHeadingText(line: string): string | null {
  const level = leadingHashes(line);
  if (!level) return null;
  return headingCapture(line.slice(level), (after) => {
    // Shortest text whose remainder is whitespace, hashes, whitespace.
    let end = after.trimEnd().length;
    while (end > 0 && after[end - 1] === '#') end -= 1;
    end = after.slice(0, end).trimEnd().length;
    // The text needs at least one character; the first one is then a `#`.
    return end === 0 ? 1 : end;
  });
}

/**
 * A leading `# Title` line. Same as `body.match(/^#\s+(.+?)\r?\n+/)` (or with
 * a single `\r?\n` when `manyNewlines` is false): `title` is capture 1 and
 * `end` the index just past the match.
 */
export function matchLeadingH1(
  body: string,
  options: { manyNewlines: boolean },
): { title: string; end: number } | null {
  if (body[0] !== '#') return null;
  const rest = body.slice(1);
  let ws = 0;
  while (ws < rest.length && isSpace(rest[ws]!)) ws += 1;
  if (ws === 0) return null;

  // nextBreak[i]: index of the first line terminator at or after i.
  const nextBreak = new Int32Array(rest.length + 1);
  nextBreak[rest.length] = rest.length;
  for (let i = rest.length - 1; i >= 0; i -= 1) {
    nextBreak[i] = isLineTerminator(rest[i]!) ? i : nextBreak[i + 1]!;
  }

  // The regex tries `\s+` greedy first, then gives back one character at a time.
  for (let start = ws; start >= 1; start -= 1) {
    if (start >= rest.length || isLineTerminator(rest[start]!)) continue;
    const t = nextBreak[start]!;
    let end: number;
    if (rest[t] === '\n') end = t + 1;
    else if (rest[t] === '\r' && rest[t + 1] === '\n') end = t + 2;
    else continue;
    if (options.manyNewlines) while (rest[end] === '\n') end += 1;
    return { title: rest.slice(start, t), end: end + 1 };
  }
  return null;
}

export interface WikilinkMatch {
  index: number;
  end: number;
  target: string;
  label?: string;
}

/**
 * Every `[[target]]` and `[[target|label]]`. Same matches, in the same order,
 * as `/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g`.
 */
export function findWikilinks(markdown: string): WikilinkMatch[] {
  const out: WikilinkMatch[] = [];
  let pos = 0;
  for (;;) {
    const index = markdown.indexOf('[[', pos);
    if (index === -1) return out;
    // The target runs to the first `]` or `|`, the label to the first `]`.
    let i = index + 2;
    while (i < markdown.length && markdown[i] !== ']' && markdown[i] !== '|') i += 1;
    if (i >= markdown.length) return out;
    const target = markdown.slice(index + 2, i);
    let label: string | undefined;
    let close = i;
    if (markdown[i] === '|') {
      let j = i + 1;
      while (j < markdown.length && markdown[j] !== ']') j += 1;
      if (j >= markdown.length) return out;
      if (j > i + 1) label = markdown.slice(i + 1, j);
      close = j;
    }
    const closes = markdown[close] === ']' && markdown[close + 1] === ']';
    if (target.length > 0 && closes && (markdown[i] === ']' || label !== undefined)) {
      out.push({ index, end: close + 2, target, ...(label !== undefined ? { label } : {}) });
      pos = close + 2;
    } else if (target.length === 0) {
      // `[[|...`: a link may still start inside what would have been the label.
      pos = i + 1;
    } else {
      // Any `[[` before this `]` stops at the same `]` and fails the same way.
      pos = close + 1;
    }
  }
}

const LOCK_OPEN = /<!--\s*(distral:lock|human:lock)\s*-->/g;
const LOCK_CLOSE_DISTRAL = /<!--\s*\/distral:lock\s*-->/g;
const LOCK_CLOSE_HUMAN = /<!--\s*\/human:lock\s*-->/g;

function offsetInRanges(ranges: ReadonlyArray< readonly [number, number] >, offset: number): boolean {
  let lo = 0;
  let hi = ranges.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const [start, end] = ranges[mid]!;
    if (offset < start) hi = mid - 1;
    else if (offset >= end) lo = mid + 1;
    else return true;
  }
  return false;
}

/**
 * Every `distral:lock` or legacy `human:lock` block, markers included, ignoring
 * markers shown inside inline code spans or fenced code blocks.
 * Strict tag-name matching ensures `distral:lock` only closes with `/distral:lock`
 * and `human:lock` only closes with `/human:lock` in linear time.
 */
export function findHumanLockBlocks(markdown: string): Array<{ index: number; end: number; text: string }> {
  const out: Array<{ index: number; end: number; text: string }> = [];
  if (!markdown.includes('distral:lock') && !markdown.includes('human:lock')) return out;
  const codeRanges =
    markdown.includes('`') || markdown.includes('~') ? findCodeRanges(markdown) : [];
  let pos = 0;
  let noCloseDistral = false;
  let noCloseHuman = false;
  for (;;) {
    if (noCloseDistral && noCloseHuman) return out;
    LOCK_OPEN.lastIndex = pos;
    const open = LOCK_OPEN.exec(markdown);
    if (!open) return out;
    if (codeRanges.length > 0 && offsetInRanges(codeRanges, open.index)) {
      pos = open.index + open[0].length;
      continue;
    }
    const isDistral = open[1] === 'distral:lock';
    if ((isDistral && noCloseDistral) || (!isDistral && noCloseHuman)) {
      pos = open.index + open[0].length;
      continue;
    }
    const closeRe = isDistral ? LOCK_CLOSE_DISTRAL : LOCK_CLOSE_HUMAN;
    let searchCloseFrom = open.index + open[0].length;
    let close: RegExpExecArray | null = null;
    for (;;) {
      closeRe.lastIndex = searchCloseFrom;
      const candidate = closeRe.exec(markdown);
      if (!candidate) break;
      if (codeRanges.length > 0 && offsetInRanges(codeRanges, candidate.index)) {
        searchCloseFrom = candidate.index + candidate[0].length;
        continue;
      }
      close = candidate;
      break;
    }
    if (!close) {
      // No closing marker outside code after this position means none after any later opener of the same tag either.
      if (isDistral) noCloseDistral = true;
      else noCloseHuman = true;
      pos = open.index + open[0].length;
      continue;
    }
    const end = close.index + close[0].length;
    out.push({ index: open.index, end, text: markdown.slice(open.index, end) });
    pos = end;
  }
}

/**
 * Where a page's Markdown is code: fenced blocks (also inside quotes and list
 * items) and inline code spans, as [start, end) offsets in order. Text in these
 * ranges is shown as written, so a `[[link]]` there is not a link.
 */
export function findCodeRanges(markdown: string): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  let fence: { char: string; length: number; start: number } | null = null;
  let proseStart = 0;
  let pos = 0;
  while (pos < markdown.length) {
    const newline = markdown.indexOf('\n', pos);
    const lineEnd = newline === -1 ? markdown.length : newline;
    const next = newline === -1 ? markdown.length : newline + 1;
    const marker = fenceMarker(markdown.slice(pos, lineEnd));
    if (fence) {
      if (marker && marker.bare && marker.char === fence.char && marker.length >= fence.length) {
        out.push([fence.start, next]);
        fence = null;
        proseStart = next;
      }
    } else if (marker && marker.opens) {
      addCodeSpans(markdown, proseStart, pos, out);
      fence = { char: marker.char, length: marker.length, start: pos };
    } else if (markdown.slice(pos, lineEnd).trim() === '') {
      // A blank line ends the paragraph, and an inline code span can't cross it.
      addCodeSpans(markdown, proseStart, pos, out);
      proseStart = next;
    }
    pos = next;
  }
  if (fence) out.push([fence.start, markdown.length]);
  else addCodeSpans(markdown, proseStart, markdown.length, out);
  return out;
}

/** The ``` or ~~~ run that starts a line, after any quote or list markers. */
export function fenceMarker(line: string): { char: string; length: number; bare: boolean; opens: boolean } | null {
  let i = 0;
  for (;;) {
    while (i < line.length && (isSpace(line[i]!) || line[i] === '>')) i += 1;
    let j = i;
    if (line[j] === '-' || line[j] === '*' || line[j] === '+') {
      j += 1;
    } else {
      while (j < line.length && line[j]! >= '0' && line[j]! <= '9') j += 1;
      if (j === i || (line[j] !== '.' && line[j] !== ')')) break;
      j += 1;
    }
    if (j >= line.length || !isSpace(line[j]!)) break;
    i = j;
  }
  const char = line[i];
  if (char !== '`' && char !== '~') return null;
  let end = i;
  while (end < line.length && line[end] === char) end += 1;
  if (end - i < 3) return null;
  const rest = line.slice(end);
  return { char, length: end - i, bare: rest.trim() === '', opens: char === '~' || !rest.includes('`') };
}

/** Adds the inline code spans of one paragraph: a run of backticks up to the next run of the same length. */
function addCodeSpans(markdown: string, from: number, to: number, out: Array<[number, number]>): void {
  const runs: Array<{ start: number; end: number; escaped: boolean }> = [];
  for (let i = markdown.indexOf('`', from); i !== -1 && i < to; i = markdown.indexOf('`', i)) {
    let end = i;
    while (end < to && markdown[end] === '`') end += 1;
    let slashes = 0;
    while (i - 1 - slashes >= from && markdown[i - 1 - slashes] === '\\') slashes += 1;
    runs.push({ start: i, end, escaped: slashes % 2 === 1 });
    i = end;
  }
  // The next run of the same length, worked out from the back so each run is looked at once.
  const closing = new Array<number>(runs.length).fill(-1);
  const latest = new Map<number, number>();
  for (let r = runs.length - 1; r >= 0; r -= 1) {
    const length = runs[r]!.end - runs[r]!.start;
    // An escaped backtick is text, so only the rest of its run can open a span.
    closing[r] = latest.get(runs[r]!.escaped ? length - 1 : length) ?? -1;
    latest.set(length, r);
  }
  for (let r = 0; r < runs.length; r += 1) {
    const close = closing[r]!;
    if (close === -1) continue;
    out.push([runs[r]!.start, runs[close]!.end]);
    r = close;
  }
}

/** Letters of scripts written without spaces between words. */
const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}ー]+/gu;

/**
 * The searchable parts of a text in any language. `words` are runs of letters,
 * digits and underscores, lowercased. Chinese, Japanese, Thai and similar
 * scripts have no spaces between words, so their runs become overlapping pairs
 * of characters in `fragments` instead ("返金方針" gives 返金, 金方, 方針).
 */
export function searchTerms(text: string): { words: string[]; fragments: string[] } {
  const words: string[] = [];
  const fragments: string[] = [];
  for (const run of text.normalize('NFC').toLowerCase().match(/[\p{L}\p{M}\p{N}_]+/gu) ?? []) {
    const spaced = run.replace(UNSPACED, (part) => {
      const chars = [...part];
      if (chars.length === 1) fragments.push(part);
      for (let i = 0; i + 1 < chars.length; i += 1) fragments.push(chars[i]! + chars[i + 1]!);
      return ' ';
    });
    for (const word of spaced.split(' ')) if (word) words.push(word);
  }
  return { words, fragments };
}

/**
 * English words that carry a sentence rather than its subject. A question is mostly these, so
 * search and routing leave them out when anything else is left.
 */
export const FUNCTION_WORDS: ReadonlySet<string> = new Set(
  (
    'a about after again all also an and any are as at be been before both but by can could did do does each ' +
    'every few for from had has have how i if in into is it its just let me more most must my need needs no not ' +
    'of on once one only or other our out over per please should so some such than that the their them then there ' +
    'these they this those to too up us very was we were what when where which who why will with would you your'
  ).split(' '),
);

/** True when a term came from a script without spaces (see `searchTerms`). */
export function isUnspacedTerm(term: string): boolean {
  return term.search(UNSPACED) !== -1;
}

/**
 * A file name for a title in any language: letters and digits joined by "-",
 * lowercased, with accents taken off Latin letters. Empty when the title has neither.
 */
export function slugifyTitle(title: string, maxLength = 64): string {
  const plain = title
    .normalize('NFKD')
    .replace(/([a-z])\p{M}+/giu, '$1')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, '-');
  // Cut by character, not by UTF-16 unit, so a rare character is never split in half.
  return trimChar([...trimChar(plain, '-')].slice(0, maxLength).join(''), '-');
}
