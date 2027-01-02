import { FUNCTION_WORDS, normalizeWikiPath, PageFrontmatterSchema, searchTerms, splitWikiTarget } from '@distral/shared';
import type { IndexedPage } from './ontology-query.js';

export interface DocProblems {
  pages_checked: number;
  /** Active pages in one space whose titles are nearly the same and that don't refer to each other. */
  similar_titles: Array<{ pages: [{ page_path: string; title: string }, { page_path: string; title: string }]; similarity: number }>;
  /** Links with no page behind them, or none the caller can read: the two aren't told apart. */
  dead_links: Array<{ page_path: string; target: string }>;
  /** True when there were more problems than are listed. */
  truncated: boolean;
}

const MAX_LISTED = 100;
/** Share of title words two pages have in common before they count as alike. */
const ALIKE = 0.6;

/** Looks over `pages`, which must be only pages the caller may read. */
export function findDocProblems(params: {
  pages: readonly IndexedPage[];
  linksFrom: (pagePath: string) => Array<{ target_path: string; link_type: string }>;
  workspace?: string;
}): DocProblems {
  const readable = new Set(params.pages.flatMap((p) => [p.path, p.page_id]));
  const isReadable = (target: string): boolean => {
    const page = splitWikiTarget(target).page.trim();
    if (!page || readable.has(page)) return true;
    try {
      return readable.has(normalizeWikiPath(page));
    } catch {
      return false;
    }
  };

  const dead: DocProblems['dead_links'] = [];
  const pages = [];
  for (const row of params.pages) {
    if (params.workspace && row.workspace !== params.workspace) continue;
    const parsed = PageFrontmatterSchema.safeParse(JSON.parse(row.frontmatter_json));
    if (!parsed.success || parsed.data.status !== 'active' || parsed.data.superseded_by) continue;
    const links = params.linksFrom(row.path).map((link) => link.target_path);
    for (const target of links) if (!isReadable(target)) dead.push({ page_path: row.path, target });
    pages.push({ path: row.path, id: row.page_id, workspace: row.workspace, title: parsed.data.title, words: titleWords(parsed.data.title), links });
  }

  // Only pages that share a title word are compared, so a large wiki doesn't compare every pair.
  const similar: DocProblems['similar_titles'] = [];
  const byWord = new Map<string, number[]>();
  for (const [i, page] of pages.entries()) {
    const shared = new Map<number, number>();
    for (const word of page.words) {
      const key = `${page.workspace}\0${word}`;
      const seen = byWord.get(key) ?? [];
      for (const j of seen) shared.set(j, (shared.get(j) ?? 0) + 1);
      byWord.set(key, [...seen, i]);
    }
    for (const [j, count] of shared) {
      const other = pages[j]!;
      const similarity = count / (page.words.size + other.words.size - count);
      if (similarity < ALIKE || differOnlyInNumbers(page.words, other.words)) continue;
      // Pages that refer to each other are two parts of one subject, and somebody knows about both.
      if (page.links.some((l) => l === other.path || l === other.id) || other.links.some((l) => l === page.path || l === page.id)) continue;
      similar.push({
        pages: [
          { page_path: other.path, title: other.title },
          { page_path: page.path, title: page.title },
        ],
        similarity: Number(similarity.toFixed(2)),
      });
    }
  }
  similar.sort((a, b) => b.similarity - a.similarity || a.pages[0].page_path.localeCompare(b.pages[0].page_path));

  return {
    pages_checked: pages.length,
    similar_titles: similar.slice(0, MAX_LISTED),
    dead_links: dead.slice(0, MAX_LISTED),
    truncated: similar.length > MAX_LISTED || dead.length > MAX_LISTED,
  };
}

/** "Team notes 2026-01-04" and "Team notes 2026-01-11" are a series, not the same page twice. */
function differOnlyInNumbers(a: Set<string>, b: Set<string>): boolean {
  const apart = [...a].filter((w) => !b.has(w)).concat([...b].filter((w) => !a.has(w)));
  return apart.length > 0 && apart.every((w) => /^\d+$/.test(w));
}

function titleWords(title: string): Set<string> {
  const { words, fragments } = searchTerms(title);
  return new Set([...words.filter((w) => (w.length > 2 || /\d/.test(w)) && !FUNCTION_WORDS.has(w)), ...fragments]);
}
