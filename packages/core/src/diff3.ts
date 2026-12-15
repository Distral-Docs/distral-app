/**
 * Line-level three-way merge (diff3) tuned for prose documentation.
 *
 * Differences from a plain diff3 such as `git merge-file`:
 * - Lines are compared ignoring trailing whitespace, and a side whose change is
 *   whitespace-only (trailing spaces, extra blank lines) counts as unchanged.
 * - When both sides only *insert* lines at the same spot (two bullets appended to
 *   one list, two rows added to one table, two Decision Log entries), both
 *   insertions are kept: current's first, then incoming's. Nothing is lost and the
 *   caller is told via `unions` so it can surface the ordering to a reviewer.
 * - When both sides replace the same number of lines as the base region and never
 *   touch the same line, the edits are combined line by line, so edits to adjacent
 *   lines of one paragraph do not conflict.
 *
 * Anything else where both sides changed the same base region is a conflict.
 */

export interface Merge3Conflict {
  base: string[];
  current: string[];
  incoming: string[];
}

export interface Merge3Result {
  /** Merged lines. Conflicting regions are wrapped in conflict markers. */
  lines: string[];
  conflicts: Merge3Conflict[];
  /** Number of regions where both sides' insertions were kept. */
  unions: number;
}

const MAX_LCS_CELLS = 4_000_000;

function key(line: string): string {
  return line.trimEnd();
}

/** For each index of `o`, the matched index in `x` (or -1), via LCS on normalized lines. */
function lcsMatch(o: string[], x: string[]): Int32Array {
  const m = o.length;
  const n = x.length;
  const match = new Int32Array(m).fill(-1);
  if (m === 0 || n === 0) return match;

  // Trim common prefix and suffix first; prose edits are usually local.
  let start = 0;
  while (start < m && start < n && key(o[start]!) === key(x[start]!)) {
    match[start] = start;
    start++;
  }
  let endO = m - 1;
  let endX = n - 1;
  while (endO >= start && endX >= start && key(o[endO]!) === key(x[endX]!)) {
    match[endO] = endX;
    endO--;
    endX--;
  }

  const mm = endO - start + 1;
  const nn = endX - start + 1;
  if (mm <= 0 || nn <= 0) return match;
  if (mm * nn > MAX_LCS_CELLS) {
    // Too large to align precisely: treat the middle as one changed region.
    return match;
  }

  const ko = o.slice(start, endO + 1).map(key);
  const kx = x.slice(start, endX + 1).map(key);
  const dp: Uint32Array[] = Array.from({ length: mm + 1 }, () => new Uint32Array(nn + 1));
  for (let i = mm - 1; i >= 0; i--) {
    const row = dp[i]!;
    const next = dp[i + 1]!;
    for (let j = nn - 1; j >= 0; j--) {
      row[j] = ko[i] === kx[j] ? next[j + 1]! + 1 : Math.max(next[j]!, row[j + 1]!);
    }
  }
  let i = 0;
  let j = 0;
  while (i < mm && j < nn) {
    if (ko[i] === kx[j]) {
      match[start + i] = start + j;
      i++;
      j++;
    } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) {
      i++;
    } else {
      j++;
    }
  }
  return match;
}

function contentKeys(lines: string[]): string[] {
  return lines.map(key).filter((l) => l.length > 0);
}

/** True when two line runs differ only in trailing whitespace or blank lines. */
export function sameIgnoringWhitespace(a: string[], b: string[]): boolean {
  const ka = contentKeys(a);
  const kb = contentKeys(b);
  return ka.length === kb.length && ka.every((l, idx) => l === kb[idx]);
}

/**
 * The label of a "Label: value" line, ignoring list markers. Dates are not labels,
 * so two Decision Log entries from the same day are still two entries.
 */
function factLabel(line: string): string | null {
  const text = line.trim().replace(/^([-*+]|\d+[.)])\s+(\[[ xX]\]\s+)?/, '').replace(/^\*\*|\*\*(?=:)/g, '');
  const m = text.match(/^([^:|`]{1,40}?):\s+\S/);
  if (!m) return null;
  const label = m[1]!.trim().toLowerCase();
  if (/^\d{4}-\d{2}-\d{2}/.test(label) || /^https?$/.test(label)) return null;
  return label;
}

function sharesLabel(a: string[], b: string[]): boolean {
  const labelsA = new Set(a.map(factLabel).filter((l): l is string => l !== null));
  if (labelsA.size === 0) return false;
  return b.some((line) => {
    const label = factLabel(line);
    return label !== null && labelsA.has(label);
  });
}

function resolveChunk(
  o: string[],
  a: string[],
  b: string[],
  out: string[],
  result: Merge3Result,
  labels: { current: string; incoming: string },
): void {
  if (sameIgnoringWhitespace(a, o)) {
    out.push(...b);
    return;
  }
  if (sameIgnoringWhitespace(b, o)) {
    out.push(...a);
    return;
  }
  if (sameIgnoringWhitespace(a, b)) {
    out.push(...a);
    return;
  }

  // Both sides only inserted lines at this point: keep both, current first,
  // unless they set the same labelled fact ("- Queue: Redis" vs "- Queue: SQLite"),
  // which is a disagreement rather than two additions.
  if (contentKeys(o).length === 0 && !sharesLabel(a, b)) {
    const seen = new Set(contentKeys(a));
    const union = [...a, ...b.filter((l) => key(l).length === 0 || !seen.has(key(l)))];
    // Collapse the doubled blank lines a union can create.
    for (const line of union) {
      const prev = out[out.length - 1];
      if (key(line).length === 0 && prev !== undefined && key(prev).length === 0) continue;
      out.push(line);
    }
    result.unions++;
    return;
  }

  // Same-shaped replacement: combine edits line by line when they never touch the same line.
  if (a.length === o.length && b.length === o.length) {
    const combined: string[] = [];
    let ok = true;
    for (let idx = 0; idx < o.length; idx++) {
      const ko = key(o[idx]!);
      const ka = key(a[idx]!);
      const kb = key(b[idx]!);
      if (ka === ko) combined.push(b[idx]!);
      else if (kb === ko) combined.push(a[idx]!);
      else if (ka === kb) combined.push(a[idx]!);
      else {
        ok = false;
        break;
      }
    }
    if (ok) {
      out.push(...combined);
      return;
    }
  }

  result.conflicts.push({ base: o, current: a, incoming: b });
  out.push(`<<<<<<< ${labels.current}`, ...a, '=======', ...b, `>>>>>>> ${labels.incoming}`);
}

export function merge3Lines(
  base: string[],
  current: string[],
  incoming: string[],
  labels: { current: string; incoming: string } = { current: 'current', incoming: 'incoming' },
): Merge3Result {
  const result: Merge3Result = { lines: [], conflicts: [], unions: 0 };
  const mA = lcsMatch(base, current);
  const mB = lcsMatch(base, incoming);

  let i = 0;
  let ia = 0;
  let ib = 0;
  for (;;) {
    let j = i;
    while (j < base.length && !(mA[j]! >= ia && mB[j]! >= ib)) j++;
    const aEnd = j < base.length ? mA[j]! : current.length;
    const bEnd = j < base.length ? mB[j]! : incoming.length;
    if (j > i || aEnd > ia || bEnd > ib) {
      resolveChunk(
        base.slice(i, j),
        current.slice(ia, aEnd),
        incoming.slice(ib, bEnd),
        result.lines,
        result,
        labels,
      );
    }
    if (j >= base.length) break;
    // Stable line: unchanged on both sides. Keep current's spelling of it.
    result.lines.push(current[mA[j]!]!);
    i = j + 1;
    ia = mA[j]! + 1;
    ib = mB[j]! + 1;
  }
  return result;
}
