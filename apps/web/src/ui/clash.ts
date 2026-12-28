import { ApiError } from '../api';

/** One place where the page and a waiting suggestion say different things. */
export interface TextClash {
  section_heading: string;
  current: string;
  suggested: string;
}

export interface ClashReport {
  revision: string;
  clashes: TextClash[];
  lockedSections: string[];
}

/** Reads the clashes out of a refused approval. Null when it was refused for another reason. */
export function clashReport(err: unknown): ClashReport | null {
  if (!(err instanceof ApiError) || err.code !== 'REVISION_CONFLICT') return null;
  const d = err.details as { current_revision?: string; clashes?: TextClash[]; locked_sections?: string[] } | undefined;
  if (!d?.current_revision || !Array.isArray(d.clashes)) return null;
  return { revision: d.current_revision, clashes: d.clashes, lockedSections: d.locked_sections ?? [] };
}

export type ClashChoice = { keep: 'page' } | { keep: 'suggestion' } | { keep: 'own'; text: string };

/** The text to save for each clash, or null while any is still open. */
export function chosenTexts(clashes: readonly TextClash[], choices: Readonly<Record<number, ClashChoice>>): string[] | null {
  const texts: string[] = [];
  for (const [i, clash] of clashes.entries()) {
    const choice = choices[i];
    if (!choice) return null;
    texts.push(choice.keep === 'page' ? clash.current : choice.keep === 'suggestion' ? clash.suggested : choice.text);
  }
  return texts;
}

/** Leaves out the marker lines Git puts around two versions; the review card lays them out itself. */
export function withoutMarkers(diff: string): string {
  return diff
    .split('\n')
    .filter((line) => !/^\+(<{7} |={7}$|>{7} )/.test(line))
    .join('\n');
}

export interface WordRun {
  text: string;
  changed: boolean;
}

/** Splits `text` into runs, marking the words that `other` doesn't have in the same place. */
export function markChangedWords(text: string, other: string): WordRun[] {
  const a = text.match(/\s+|[^\s]+/g) ?? [];
  const b = other.match(/\s+|[^\s]+/g) ?? [];
  // Comparing two very long passages word by word is slow and says little.
  if (a.length * b.length > 400_000 || b.length === 0) return text ? [{ text, changed: false }] : [];
  const width = b.length + 1;
  const best = new Uint32Array((a.length + 1) * width);
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      best[i * width + j] =
        a[i] === b[j]
          ? best[(i + 1) * width + j + 1]! + 1
          : Math.max(best[(i + 1) * width + j]!, best[i * width + j + 1]!);
    }
  }
  const runs: WordRun[] = [];
  const push = (word: string, changed: boolean) => {
    const last = runs[runs.length - 1];
    if (last && last.changed === changed) last.text += word;
    else runs.push({ text: word, changed });
  };
  for (let i = 0, j = 0; i < a.length; ) {
    if (j < b.length && a[i] === b[j]) {
      push(a[i++]!, false);
      j++;
    } else if (j < b.length && best[i * width + j + 1]! > best[(i + 1) * width + j]!) {
      j++;
    } else {
      push(a[i]!, a[i]!.trim() !== '');
      i++;
    }
  }
  return runs;
}
