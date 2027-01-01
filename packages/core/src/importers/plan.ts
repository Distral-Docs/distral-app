import type { PageType, PropertyValue, SourceRef } from '@distral/shared';
import { ATTACHMENT_MIME_TYPES, findWikilinks, slugifyTitle } from '@distral/shared';
import { detectImageFormat, MAX_ASSET_BYTES, MAX_ATTACHMENT_BYTES } from '../knowledge-service.js';
import { inferPageType } from '../import-triage.js';
import { MARKERS, type ImportedExport, type ImportedPage, type ImportIssue } from './model.js';
import { replaceMarkdownLinks, transformProse } from './markdown-scan.js';
import { basename } from './source-tree.js';

/**
 * Turns what an importer read into a plan: a Distral path for every page
 * that keeps the source's hierarchy, links between pages pointing at those
 * paths, the images to upload, and a report of everything that didn't come
 * along. Planning changes nothing, so the same plan is the dry run and the
 * thing the import then carries out.
 */

export interface PlanOptions {
  workspace: string;
  /** Optional folder inside the workspace that holds the whole import, e.g. `from-notion`. */
  folder?: string;
  /** Pages that already exist. The import never overwrites one: it picks the next free name. */
  existingPaths?: Iterable<string>;
  /** Images larger than this are reported instead of uploaded. Defaults to the server's upload limit. */
  maxImageBytes?: number;
  /** Import safe non-image attachments (PDF, office docs, text, ZIP). Defaults to true only for confluence-xml. */
  importAttachments?: boolean;
  /** Attachments larger than this are reported instead of uploaded. Defaults to MAX_ATTACHMENT_BYTES. */
  maxAttachmentBytes?: number;
}

export interface PlannedPage {
  key: string;
  sourcePath: string;
  /** Distral path, e.g. `wiki/eng/onboarding/laptop-setup.md`. */
  path: string;
  title: string;
  /**
   * Markdown body. Links to other pages are final `[[path|title]]` wikilinks;
   * images still read `distral-import:asset:<key>` until they are uploaded
   * (see `renderPageBody`).
   */
  body: string;
  /** Keys of the images this page uses. */
  assetKeys: string[];
  pageType: PageType;
  tags: string[];
  createdAt?: string;
  updatedAt?: string;
  author?: string;
  sources: SourceRef[];
  properties: Record<string, PropertyValue>;
}

export interface PlannedAsset {
  key: string;
  sourcePath: string;
  filename: string;
  bytes: number;
  mimeType: string;
}

export interface ImportReport {
  source: string;
  sourceLabel: string;
  workspace: string;
  pages: number;
  images: number;
  linksRewritten: number;
  linksUnresolved: number;
  /** Files in the export that no page brought along. */
  filesSkipped: number;
  issues: ImportIssue[];
}

export interface ImportPlan {
  workspace: string;
  pages: PlannedPage[];
  assets: PlannedAsset[];
  report: ImportReport;
}

const ASSET_MARKER = 'distral-import:asset:';

/** Slug for one path segment. Keeps letters and digits in any script, so non-English titles stay readable. */
export function slugifySegment(input: string): string {
  return slugifyTitle(input, 80) || 'untitled';
}

export function planImport(exp: ImportedExport, options: PlanOptions): ImportPlan {
  const workspace = options.workspace.trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(workspace)) {
    throw new Error(`Invalid workspace slug "${options.workspace}"`);
  }
  const maxImageBytes = options.maxImageBytes ?? MAX_ASSET_BYTES;
  const maxAttachmentBytes = options.maxAttachmentBytes ?? MAX_ATTACHMENT_BYTES;
  const importAttachments = options.importAttachments ?? exp.source === 'confluence-xml';
  const issues: ImportIssue[] = [...exp.issues];
  const base = ['wiki', workspace, ...(options.folder ? options.folder.split('/').filter(Boolean).map(slugifySegment) : [])];

  // ---- Paths, following the hierarchy --------------------------------------------------------
  const byKey = new Map<string, ImportedPage>();
  for (const page of exp.pages) {
    if (byKey.has(page.key)) {
      issues.push({ kind: 'warning', sourcePath: page.sourcePath, message: 'Appears twice in the export; the first copy was imported.' });
      continue;
    }
    byKey.set(page.key, page);
  }
  const children = new Map<string | null, ImportedPage[]>();
  for (const page of byKey.values()) {
    const parent = page.parentKey && page.parentKey !== page.key && byKey.has(page.parentKey) ? page.parentKey : null;
    if (page.parentKey && !parent) {
      issues.push({ kind: 'info', sourcePath: page.sourcePath, message: 'Its parent page was not in the export, so it was placed at the top level.' });
    }
    const list = children.get(parent) ?? [];
    list.push(page);
    children.set(parent, list);
  }

  const used = new Set<string>();
  for (const p of options.existingPaths ?? []) used.add(p.toLowerCase());
  const pathOf = new Map<string, string>();
  const reserve = (dir: string[], slug: string): string => {
    for (let n = 1; ; n += 1) {
      const candidate = [...dir, n === 1 ? slug : `${slug}-${n}`].join('/') + '.md';
      if (!used.has(candidate.toLowerCase())) {
        used.add(candidate.toLowerCase());
        return candidate;
      }
    }
  };
  const sortSiblings = (list: ImportedPage[]) =>
    list.sort(
      (a, b) =>
        (a.order ?? Number.MAX_SAFE_INTEGER) - (b.order ?? Number.MAX_SAFE_INTEGER) ||
        a.title.localeCompare(b.title) ||
        a.key.localeCompare(b.key),
    );

  // Breadth-first, so a parent always has its path before its children. A page reached twice
  // (a cycle in parent links) keeps its first place.
  const queue: Array<{ page: ImportedPage; dir: string[] }> = sortSiblings(children.get(null) ?? []).map((page) => ({
    page,
    dir: [...base, ...(page.folders ?? []).map(slugifySegment)],
  }));
  while (queue.length) {
    const { page, dir } = queue.shift()!;
    if (pathOf.has(page.key)) continue;
    const path = reserve(dir, slugifySegment(page.title));
    pathOf.set(page.key, path);
    const childDir = path.replace(/\.md$/, '').split('/');
    for (const child of sortSiblings(children.get(page.key) ?? [])) {
      queue.push({ page: child, dir: [...childDir, ...(child.folders ?? []).map(slugifySegment)] });
    }
  }
  for (const page of byKey.values()) {
    if (!pathOf.has(page.key)) {
      // Only pages in a parent loop are left: put them at the top level.
      pathOf.set(page.key, reserve(base, slugifySegment(page.title)));
      issues.push({ kind: 'info', sourcePath: page.sourcePath, message: 'Its parent pages form a loop, so it was placed at the top level.' });
    }
  }

  // ---- Bodies: links and files ---------------------------------------------------------------
  const assets = new Map<string, PlannedAsset>();
  const usedFiles = new Set<string>();
  let linksRewritten = 0;
  let linksUnresolved = 0;
  const pages: PlannedPage[] = [];

  for (const page of byKey.values()) {
    const assetKeys = new Set<string>();
    const warn = (message: string) => issues.push({ kind: 'warning', sourcePath: page.sourcePath, message });

    const body = transformProse(page.body, (prose) => {
      // Page links.
      let out = '';
      let pos = 0;
      for (const link of findWikilinks(prose)) {
        const bare = link.target.startsWith(MARKERS.barePage);
        if (!bare && !link.target.startsWith(MARKERS.page)) continue;
        const key = safeDecode(link.target.slice((bare ? MARKERS.barePage : MARKERS.page).length));
        const target = byKey.get(key);
        const path = target ? pathOf.get(target.key) : undefined;
        let replacement: string;
        if (target && path) {
          replacement = bare ? `[[${path}]]` : `[[${path}|${(link.label ?? target.title).trim()}]]`;
          linksRewritten += 1;
        } else {
          replacement = link.label ?? basename(key).replace(/\.[a-z0-9]+$/i, '');
          linksUnresolved += 1;
          warn(`A link to "${replacement}" points at a page that wasn't in the export; it was kept as plain text.`);
        }
        out += prose.slice(pos, link.index) + replacement;
        pos = link.end;
      }
      out += prose.slice(pos);

      // Files: images become uploads, anything else a visible note.
      return replaceMarkdownLinks(out, (link) => {
        if (!link.target.startsWith(MARKERS.file)) return undefined;
        const key = safeDecode(link.target.slice(MARKERS.file.length));
        const file = exp.files.get(key);
        const name = basename(key);
        if (!file) {
          linksUnresolved += 1;
          warn(`"${name}" is referenced but wasn't in the export.`);
          return link.image ? `*(Image not imported: ${name})*` : link.label || name;
        }
        usedFiles.add(file.path);
        const format = detectImageFormat(Buffer.from(file.data.buffer, file.data.byteOffset, file.data.byteLength));
        if (format && file.data.byteLength <= maxImageBytes) {
          if (!assets.has(file.path)) {
            assets.set(file.path, {
              key: file.path,
              sourcePath: file.path,
              filename: basename(file.path),
              bytes: file.data.byteLength,
              mimeType: format.mime,
            });
          }
          assetKeys.add(file.path);
          const alt = link.image ? link.label : link.label || name;
          return `![${alt}](${ASSET_MARKER}${encodeURIComponent(file.path)})`;
        }
        if (!format && !link.image && importAttachments) {
          const originalName = exp.fileNames?.get(file.path) ?? basename(file.path);
          const lowerOrig = originalName.toLowerCase();
          const origDot = lowerOrig.lastIndexOf('.');
          const origExt = origDot === -1 ? '' : lowerOrig.slice(origDot);
          const lowerLabel = (link.label || '').toLowerCase();
          const labelDot = lowerLabel.lastIndexOf('.');
          const labelExt = labelDot === -1 ? '' : lowerLabel.slice(labelDot);
          const attMime = ATTACHMENT_MIME_TYPES[origExt] ?? ATTACHMENT_MIME_TYPES[labelExt];
          if (attMime && file.data.byteLength <= maxAttachmentBytes) {
            const filename = ATTACHMENT_MIME_TYPES[origExt] ? originalName : link.label || originalName;
            if (!assets.has(file.path)) {
              assets.set(file.path, {
                key: file.path,
                sourcePath: file.path,
                filename,
                bytes: file.data.byteLength,
                mimeType: attMime,
              });
            }
            assetKeys.add(file.path);
            return `[${link.label || filename}](${ASSET_MARKER}${encodeURIComponent(file.path)})`;
          }
        }
        const why = format
          ? `it is larger than ${Math.round(maxImageBytes / 1024 / 1024)} MB`
          : /\.(svg|bmp|tiff?|heic|avif|ico)$/i.test(name)
            ? 'Distral stores PNG, JPEG, WebP and GIF images'
            : 'Distral stores images only';
        warn(`"${name}" was not imported because ${why}. A note marks its place.`);
        return link.image
          ? `*(Image not imported: ${name})*`
          : `${link.label && link.label !== name ? `${link.label} ` : ''}*(Attachment not imported: ${name})*`;
      });
    });

    const sources: SourceRef[] = [];
    if (page.sourceUrl && /^https?:\/\//i.test(page.sourceUrl)) {
      sources.push({ type: 'url', ref: page.sourceUrl, title: `Original in ${exp.sourceLabel}`, url: page.sourceUrl });
    } else {
      sources.push({ type: 'other', ref: `${exp.sourceLabel}: ${page.sourcePath}`.slice(0, 500), title: `Imported from ${exp.sourceLabel}` });
    }

    const tags = [...new Set(['imported', ...(page.tags ?? []).map((t) => t.trim()).filter(Boolean)])];
    pages.push({
      key: page.key,
      sourcePath: page.sourcePath,
      path: pathOf.get(page.key)!,
      title: page.title.slice(0, 200),
      body: body.trim(),
      assetKeys: [...assetKeys],
      // From the title alone: a word in the text, such as a meeting's "decision", says little about the page.
      pageType: page.pageType ?? inferPageType(page.title, ''),
      tags,
      ...(page.createdAt ? { createdAt: page.createdAt } : {}),
      ...(page.updatedAt ? { updatedAt: page.updatedAt } : {}),
      ...(page.author ? { author: page.author } : {}),
      sources,
      properties: page.properties ?? {},
    });
  }
  pages.sort((a, b) => a.path.localeCompare(b.path));

  // ---- Files no page used ------------------------------------------------------------------
  const pageSources = new Set([...byKey.values()].flatMap((p) => [p.sourcePath, p.key]));
  for (const path of exp.consumed ?? []) pageSources.add(path);
  let filesSkipped = 0;
  for (const file of exp.files.files()) {
    if (usedFiles.has(file.path) || pageSources.has(file.path)) continue;
    if (isQuietlyIgnored(file.path)) continue;
    filesSkipped += 1;
    issues.push({ kind: 'skipped', sourcePath: file.path, message: 'No page uses this file, so it was not imported.' });
  }

  return {
    workspace,
    pages,
    assets: [...assets.values()].sort((a, b) => a.key.localeCompare(b.key)),
    report: {
      source: exp.source,
      sourceLabel: exp.sourceLabel,
      workspace,
      pages: pages.length,
      images: assets.size,
      linksRewritten,
      linksUnresolved,
      filesSkipped,
      issues,
    },
  };
}

/** Files every export has that nobody expects imported: OS clutter and tool settings. */
export function isQuietlyIgnored(path: string): boolean {
  const name = basename(path);
  return (
    name === '.DS_Store' ||
    name === 'Thumbs.db' ||
    name === 'desktop.ini' ||
    path.startsWith('__MACOSX/') ||
    path.split('/').some((seg) => seg === '.obsidian' || seg === '.trash' || seg === '.git' || seg === '.github')
  );
}

/**
 * The page body with uploaded images in place. `urls` maps each asset key to
 * the URL the server gave it; an image without one becomes a visible note.
 */
export function renderPageBody(page: PlannedPage, urls: Map<string, string>): string {
  return replaceMarkdownLinks(page.body, (link) => {
    if (!link.target.startsWith(ASSET_MARKER)) return undefined;
    const key = safeDecode(link.target.slice(ASSET_MARKER.length));
    const url = urls.get(key);
    if (url) return link.image ? `![${link.label}](${url})` : `[${link.label}](${url})`;
    return link.image ? `*(Image not imported: ${basename(key)})*` : `*(Attachment not imported: ${basename(key)})*`;
  });
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}
