/**
 * Keeps block identities steady when the page's Markdown changes under the editor, as it does when
 * someone else types. Without this every external change re-parses the page into new blocks with
 * new ids, which remounts the field you're typing in and throws your caret away.
 *
 * Generic over the block shape: it needs only `id`, `kind` and a way to print one block.
 */
export function reconcileBlocks<B extends { id: string; kind: string }>(
  previous: B[],
  next: B[],
  keyOf: (block: B) => string,
): B[] {
  const oldKeys = previous.map(keyOf);
  const newKeys = next.map(keyOf);
  const pairs = lcsPairs(oldKeys, newKeys);

  const keepId = new Array<string | null>(next.length).fill(null);
  for (const [o, n] of pairs) keepId[n] = previous[o]!.id;

  // Between two matched blocks, blocks of the same kind in the same order were edited in place.
  const anchors: Array<[number, number]> = [[-1, -1], ...pairs, [previous.length, next.length]];
  for (let i = 0; i + 1 < anchors.length; i++) {
    const [o0, n0] = anchors[i]!;
    const [o1, n1] = anchors[i + 1]!;
    let o = o0 + 1;
    for (let n = n0 + 1; n < n1; n++) {
      while (o < o1 && previous[o]!.kind !== next[n]!.kind) o++;
      if (o >= o1) break;
      keepId[n] = previous[o]!.id;
      o++;
    }
  }

  const used = new Set<string>();
  return next.map((block, i) => {
    const id = keepId[i];
    if (id && !used.has(id)) {
      used.add(id);
      return id === block.id ? block : { ...block, id };
    }
    used.add(block.id);
    return block;
  });
}

/** Index pairs of a longest common subsequence, in order. Falls back to prefix/suffix for huge pages. */
function lcsPairs(a: string[], b: string[]): Array<[number, number]> {
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const pairs: Array<[number, number]> = [];
  for (let i = 0; i < start; i++) pairs.push([i, i]);
  const m = endA - start;
  const n = endB - start;
  if (m > 0 && n > 0 && m * n <= 250_000) {
    const dp: Uint16Array[] = Array.from({ length: m + 1 }, () => new Uint16Array(n + 1));
    for (let i = m - 1; i >= 0; i--) {
      for (let j = n - 1; j >= 0; j--) {
        dp[i]![j] =
          a[start + i] === b[start + j] ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
      }
    }
    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (a[start + i] === b[start + j]) {
        pairs.push([start + i, start + j]);
        i++;
        j++;
      } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) i++;
      else j++;
    }
  }
  for (let k = 0; k < a.length - endA; k++) pairs.push([endA + k, endB + k]);
  return pairs;
}
