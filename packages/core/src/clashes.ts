import { trimCharEnd } from '@distral/shared';

/** One place where the page and a suggested edit say different things. */
export interface TextClash {
  section_heading: string;
  /** What the page says now. Empty when the page no longer has this text. */
  current: string;
  /** What the suggestion says. Empty when it removes this text. */
  suggested: string;
}

type Part = { lines: string[] } | { clash: TextClash };

const OPEN = /^<<<<<<< /;
const MIDDLE = /^=======$/;
const CLOSE = /^>>>>>>> /;

/** The words of a heading line, without its marks: `## Limits ##` is "Limits". Null for any other line. */
function headingText(line: string): string | null {
  const m = /^#{1,6}\s+(\S.*)$/.exec(line);
  return m ? trimCharEnd(m[1]!.trimEnd(), '#').trimEnd() || null : null;
}

/** Splits a merge result at its conflict markers. */
function splitAtClashes(markdown: string): Part[] {
  const lines = markdown.split('\n');
  const parts: Part[] = [];
  let text: string[] = [];
  let heading = '';
  for (let i = 0; i < lines.length; i++) {
    const end = OPEN.test(lines[i]!) ? closingLine(lines, i) : null;
    if (!end) {
      heading = headingText(lines[i]!) ?? heading;
      text.push(lines[i]!);
      continue;
    }
    const current = lines.slice(i + 1, end.middle);
    // A suggestion that was itself saved with markers counts for what it suggested.
    const suggested = settleClashes(lines.slice(end.middle + 1, end.close).join('\n'), (c) => c.suggested);
    const own = headingText(current[0] ?? '');
    parts.push({ lines: text }, { clash: { section_heading: own ?? heading, current: current.join('\n'), suggested } });
    text = [];
    i = end.close;
  }
  parts.push({ lines: text });
  return parts;
}

function closingLine(lines: string[], open: number): { middle: number; close: number } | null {
  let depth = 0;
  let middle = -1;
  for (let i = open; i < lines.length; i++) {
    if (OPEN.test(lines[i]!)) depth++;
    else if (depth === 1 && middle < 0 && MIDDLE.test(lines[i]!)) middle = i;
    else if (CLOSE.test(lines[i]!) && --depth === 0) return middle < 0 ? null : { middle, close: i };
  }
  return null;
}

export function findClashes(markdown: string): TextClash[] {
  return splitAtClashes(markdown).flatMap((part) => ('clash' in part ? [part.clash] : []));
}

/** Replaces each clash with the text chosen for it. */
export function settleClashes(markdown: string, choose: (clash: TextClash, index: number) => string): string {
  const out: string[] = [];
  let index = 0;
  for (const part of splitAtClashes(markdown)) {
    const lines = 'clash' in part ? choose(part.clash, index++).split('\n') : part.lines;
    // Dropping a paragraph leaves the blank lines from both sides of it; keep one.
    if ('clash' in part && lines.length === 1 && lines[0] === '') continue;
    const [first, ...rest] = lines;
    if (first === undefined || (first === '' && out.length > 0 && out[out.length - 1] === '')) out.push(...rest);
    else out.push(...lines);
  }
  return out.join('\n');
}
