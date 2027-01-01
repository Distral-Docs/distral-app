import { ValidationError } from '@distral/shared';
import type { ImportedExport, ImportSource, ImportSourceOptions } from './model.js';
import { markdownSource } from './sources/markdown.js';
import { notionSource } from './sources/notion.js';
import { confluenceSource } from './sources/confluence.js';
import { confluenceXmlSource } from './sources/confluence-xml.js';
import { officeSource } from './sources/office.js';
import { docusaurusSource, gitbookSource, mintlifySource, mkdocsSource } from './sources/docs-sites.js';
import { extname, SourceTree, type SourceFile } from './source-tree.js';
import { apiSnapshotSource } from './api/snapshot.js';
import { DEFAULT_ZIP_LIMITS, looksLikeZip, readZip, type ZipLimits } from './zip-reader.js';

/** Every importer, most specific first. `auto` picks the one that scores highest. */
export const IMPORT_SOURCES: readonly ImportSource[] = [
  confluenceXmlSource,
  confluenceSource,
  notionSource,
  mintlifySource,
  gitbookSource,
  docusaurusSource,
  mkdocsSource,
  officeSource,
  markdownSource,
];

/** `extra` adds importers that aren't built in, such as those installed extensions contribute. */
export function findImportSource(id: string, extra: readonly ImportSource[] = []): ImportSource | undefined {
  if (id === apiSnapshotSource.id) return apiSnapshotSource;
  return IMPORT_SOURCES.find((s) => s.id === id) ?? extra.find((s) => s.id === id);
}

/** The importer that recognises the tree best, or null when none does. */
export function detectImportSource(tree: SourceTree, extra: readonly ImportSource[] = []): ImportSource | null {
  // Pages fetched with a token come as a snapshot with a manifest.
  if (apiSnapshotSource.detect(tree) > 0) return apiSnapshotSource;
  let best: { source: ImportSource; score: number } | null = null;
  // Built-in importers come first, so they win a tie.
  for (const source of [...IMPORT_SOURCES, ...extra]) {
    const score = source.detect(tree);
    if (score > 0 && (!best || score > best.score)) best = { source, score };
  }
  return best?.source ?? null;
}

/**
 * Builds the file tree for an import from a ZIP. ZIPs inside it are opened
 * too, one level deep and within the same size limits, because Notion splits
 * large exports into "Part-1.zip", "Part-2.zip" inside an outer ZIP.
 */
export function sourceTreeFromZip(
  zip: Buffer,
  limits: ZipLimits = DEFAULT_ZIP_LIMITS,
): { tree: SourceTree; skipped: Array<{ path: string; reason: string }> } {
  const outer = readZip(zip, limits);
  const files: SourceFile[] = [];
  const skipped = [...outer.skipped];
  let budget = limits.maxTotalBytes;
  for (const entry of outer.entries) {
    budget -= entry.data.length;
    if (extname(entry.path) === '.zip' && looksLikeZip(entry.data)) {
      const inner = readZip(entry.data, { ...limits, maxTotalBytes: Math.max(0, budget) });
      for (const e of inner.entries) {
        budget -= e.data.length;
        files.push({ path: e.path, data: e.data, ...(e.modifiedAt ? { modifiedAt: e.modifiedAt } : {}) });
      }
      skipped.push(...inner.skipped.map((s) => ({ path: `${entry.path}/${s.path}`, reason: s.reason })));
      continue;
    }
    files.push({ path: entry.path, data: entry.data, ...(entry.modifiedAt ? { modifiedAt: entry.modifiedAt } : {}) });
  }
  return { tree: new SourceTree(files), skipped };
}

/** Reads an export with the importer named, or the one `detectImportSource` picks for `auto`. */
export async function readExport(
  tree: SourceTree,
  sourceId: string = 'auto',
  options?: ImportSourceOptions,
  extra: readonly ImportSource[] = [],
): Promise<ImportedExport> {
  const source = sourceId === 'auto' ? detectImportSource(tree, extra) : findImportSource(sourceId, extra);
  if (!source) {
    throw new ValidationError(
      sourceId === 'auto'
        ? 'This export was not recognised. Pick the tool it came from.'
        : `Unknown import source "${sourceId}". Choose one of: ${[...IMPORT_SOURCES, ...extra].map((s) => s.id).join(', ')}.`,
    );
  }
  return source.read(tree, options);
}
