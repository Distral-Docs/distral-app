/**
 * Spelling help for search: finds the word a person meant among the words that
 * are really in their pages. No dictionary, so product names work like any word.
 */

/** Edits between two words, counting two swapped letters as one. Gives up past `max`. */
export function editDistance(a: string, b: string, max: number): number {
  const s = [...a];
  const t = [...b];
  if (Math.abs(s.length - t.length) > max) return max + 1;
  let before: number[] = [];
  let last = Array.from({ length: t.length + 1 }, (_, j) => j);
  for (let i = 1; i <= s.length; i += 1) {
    const row = [i];
    for (let j = 1; j <= t.length; j += 1) {
      const same = s[i - 1] === t[j - 1] ? 0 : 1;
      let d = Math.min(last[j]! + 1, row[j - 1]! + 1, last[j - 1]! + same);
      if (i > 1 && j > 1 && s[i - 1] === t[j - 2] && s[i - 2] === t[j - 1]) d = Math.min(d, before[j - 2]! + 1);
      row.push(d);
    }
    if (Math.min(...row) > max) return max + 1;
    before = last;
    last = row;
  }
  return last[t.length]!;
}

/** Only plain words of four letters or more: short words and ids like "e142" are too easy to get wrong. */
export function canCorrect(word: string): boolean {
  return /^[\p{L}\p{M}]+$/u.test(word) && [...word].length >= 4;
}

/**
 * The closest known word, or null when none is close enough: one edit, two for
 * words of eight letters or more. The first letter has to match in short words,
 * where people rarely miss it. Between equals, the word on more pages wins.
 */
export function closestWord(word: string, known: ReadonlyMap<string, number>): string | null {
  const length = [...word].length;
  const max = length >= 8 ? 2 : 1;
  let best: { word: string; distance: number; pages: number } | null = null;
  for (const [candidate, pages] of known) {
    if (length < 6 && candidate[0] !== word[0]) continue;
    const distance = editDistance(word, candidate, best ? best.distance : max);
    if (distance > max) continue;
    if (
      !best ||
      distance < best.distance ||
      (distance === best.distance && (pages > best.pages || (pages === best.pages && candidate < best.word)))
    ) {
      best = { word: candidate, distance, pages };
    }
  }
  return best?.word ?? null;
}
