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

/**
 * Every `distral:lock` or legacy `human:lock` block, markers included.
 * Strict tag-name matching ensures `distral:lock` only closes with `/distral:lock`
 * and `human:lock` only closes with `/human:lock` in linear time.
 */
export function findHumanLockBlocks(markdown: string): Array<{ index: number; end: number; text: string }> {
  const out: Array<{ index: number; end: number; text: string }> = [];
  let pos = 0;
  let noCloseDistral = false;
  let noCloseHuman = false;
  for (;;) {
    if (noCloseDistral && noCloseHuman) return out;
    LOCK_OPEN.lastIndex = pos;
    const open = LOCK_OPEN.exec(markdown);
    if (!open) return out;
    const isDistral = open[1] === 'distral:lock';
    if ((isDistral && noCloseDistral) || (!isDistral && noCloseHuman)) {
      pos = open.index + open[0].length;
      continue;
    }
    const closeRe = isDistral ? LOCK_CLOSE_DISTRAL : LOCK_CLOSE_HUMAN;
    closeRe.lastIndex = open.index + open[0].length;
    const close = closeRe.exec(markdown);
    if (!close) {
      // No closing marker after this position means none after any later opener of the same tag either.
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
