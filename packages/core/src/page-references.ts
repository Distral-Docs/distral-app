import {
  rewriteWikilinks,
  wikiTargetIs,
  type PageFrontmatter,
} from '@distral/shared';

export interface ReferenceRewrite {
  frontmatter: PageFrontmatter;
  body: string;
  /** How many links, backlinks and relations now point at the new path. */
  count: number;
}

/**
 * Points every reference to `fromPath` in one page at `toPath`: `[[wikilinks]]`
 * in the body, `related`, `supersedes`, `superseded_by` and typed relations.
 * References by page id (dst_...) need no change, because a move keeps the id.
 */
export function rewritePageReferences(
  frontmatter: PageFrontmatter,
  body: string,
  fromPath: string,
  toPath: string,
  titles?: { from: string; to: string },
): ReferenceRewrite {
  let count = 0;
  const swap = (target: string): string => {
    if (!wikiTargetIs(target, fromPath)) return target;
    count += 1;
    return toPath;
  };
  const dedupe = (list: string[]): string[] => [...new Set(list)];

  const related = dedupe(frontmatter.related.map(swap));
  const supersedes = dedupe(frontmatter.supersedes.map(swap));
  const superseded_by = frontmatter.superseded_by ? swap(frontmatter.superseded_by) : null;
  const relations = frontmatter.relations.map((edge) =>
    edge.to.startsWith('dst_') ? edge : { rel: edge.rel, to: swap(edge.to) },
  );
  // Also rewrite page_ref string properties that point at the old path.
  const properties: typeof frontmatter.properties = { ...frontmatter.properties };
  for (const [key, val] of Object.entries(properties)) {
    if (typeof val === 'string' && !val.startsWith('dst_') && wikiTargetIs(val, fromPath)) {
      properties[key] = toPath;
      count += 1;
    }
  }
  const links = rewriteWikilinks(body, fromPath, toPath, titles);
  count += links.count;

  return {
    frontmatter: { ...frontmatter, related, supersedes, superseded_by, relations, properties },
    body: links.markdown,
    count,
  };
}

/** True when the page refers to `pagePath` anywhere a move would rewrite. */
export function pageRefersTo(frontmatter: PageFrontmatter, body: string, pagePath: string): boolean {
  return rewritePageReferences(frontmatter, body, pagePath, pagePath).count > 0;
}

/** A trash id that sorts by deletion time: 20261215T101500Z-1a2b3c. */
export function newTrashId(now: Date, random: string): string {
  const stamp = now.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
  return `${stamp}-${random}`;
}
