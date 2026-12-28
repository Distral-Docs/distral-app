/** What the "/" menu needs to know about a block to find it by name. */
export interface SlashSearchable {
  label: string;
  description: string;
  keywords: string;
}

const words = (text: string) => text.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
const squash = (text: string) => words(text).join('');

/** How well an option answers what was typed: lower is better, null is no match. */
function rank(option: SlashSearchable, query: string): number | null {
  const label = option.label.toLowerCase();
  const compact = squash(query);
  if (label === query || (compact && squash(label) === compact)) return 0;
  const keywords = words(option.keywords);
  if (keywords.includes(query)) return 1;
  if (label.startsWith(query)) return 2;
  if (words(label).some((w) => w.startsWith(query))) return 3;
  if (keywords.some((w) => w.startsWith(query))) return 4;
  if (compact && squash(label).startsWith(compact)) return 5;
  // Everything matches on how words start, not on their middle, so "lock" doesn't find every "block".
  if (words(option.description).some((w) => w.startsWith(query))) return 6;
  return null;
}

/** The options that match what follows "/", best match first; equal matches keep the menu's order. */
export function filterSlashOptions<T extends SlashSearchable>(options: readonly T[], typed: string): T[] {
  const query = typed.trim().toLowerCase();
  if (!query) return [...options];
  return options
    .map((option, order) => ({ option, order, rank: rank(option, query) }))
    .filter((o): o is { option: T; order: number; rank: number } => o.rank !== null)
    .sort((a, b) => a.rank - b.rank || a.order - b.order)
    .map((o) => o.option);
}
