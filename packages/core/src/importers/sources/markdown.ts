import { parse as parseYaml } from 'yaml';
import { findWikilinks, matchLeadingH1, PageTypeSchema, type PropertyValue } from '@distral/shared';
import { convertHtmlToMarkdown } from '../../html-to-markdown.js';
import {
  fileImageMarker,
  fileLinkMarker,
  pageLinkMarker,
  type ImportedExport,
  type ImportedPage,
  type ImportIssue,
  type ImportSource,
} from '../model.js';
import { decodeLinkTarget, isExternalLink, replaceMarkdownLinks, transformProse } from '../markdown-scan.js';
import { isQuietlyIgnored } from '../plan.js';
import { basename, dirname, extname, resolveRelative, SourceTree, stripExtension } from '../source-tree.js';

/**
 * A folder of Markdown files: an Obsidian vault, a Logseq or Foam folder,
 * Bear, Outline, Joplin and Typora exports, a docs folder from a Git
 * repository, or a Distral ZIP export being moved to another server.
 *
 * - Folders become the page hierarchy. A folder's own page is its "folder
 *   note": `Folder.md` next to the folder, or `Folder/Folder.md`,
 *   `Folder/index.md` or `Folder/README.md` inside it.
 * - `[[wikilinks]]` (with labels, headings and block ids), `![[embeds]]`
 *   and relative Markdown links are resolved the way Obsidian does: by path
 *   first, then by file name anywhere in the vault.
 * - Frontmatter `title`, `tags`, `aliases`, dates and `author` are kept; other
 *   simple values become page properties.
 */

const PAGE_EXTENSIONS = new Set(['.md', '.mdx', '.markdown', '.mdown', '.txt', '.html', '.htm']);
const PAGE_EXTENSION_ORDER = ['.md', '.mdx', '.markdown', '.mdown', '.html', '.htm', '.txt'];

export interface MarkdownFolderOptions {
  source?: string;
  sourceLabel?: string;
  /** Only files under this folder are pages, and their folders count from it. */
  pageRoot?: string;
  /** Folders that links from the site root (`/img/logo.png`) may point into, such as Docusaurus's `static/`. */
  assetRoots?: string[];
  /** Rewrites a page's Markdown before its links are read: a site's components and admonitions. */
  transform?: (markdown: string, path: string, issues: ImportIssue[]) => string;
  /** Sort order of pages among their siblings, from a site's navigation. */
  order?: Map<string, number>;
  /** Parent pages from a site's navigation, where it differs from the folders. */
  parents?: Map<string, string>;
  /** Titles from a site's navigation, for pages that have none of their own. */
  titles?: Map<string, string>;
  /** Use the tree as given, without removing a wrapping folder. */
  keepWrapper?: boolean;
}
const FOLDER_NOTE_NAMES = ['index', 'readme', '_index'];

export const markdownSource: ImportSource = {
  id: 'markdown',
  label: 'Markdown folder',
  hint: 'A ZIP or folder of Markdown files, such as an Obsidian vault or a docs folder.',
  detect(tree) {
    const files = tree.files();
    if (files.some((f) => f.path.split('/').includes('.obsidian'))) return 0.8;
    const pages = files.filter((f) => ['.md', '.markdown'].includes(extname(f.path))).length;
    return pages > 0 ? 0.3 : 0;
  },
  read(input, options) {
    void options;
    return readMarkdownFolder(input);
  },
};

export function readMarkdownFolder(input: SourceTree, options: MarkdownFolderOptions = {}): ImportedExport {
  const tree = options.keepWrapper ? input : input.unwrapped().tree;
  const pageRoot = options.pageRoot?.replace(/^\/+|\/+$/g, '') ?? '';
  const issues: ImportIssue[] = [];
  let files = tree.files().filter((f) => !isQuietlyIgnored(f.path));
  // A Distral ZIP export: pages under wiki/<workspace>/, images under assets/, plus a generated INDEX.md.
  const markdownPaths = files.filter((f) => ['.md', '.markdown'].includes(extname(f.path))).map((f) => f.path);
  const distralExport =
    markdownPaths.some((p) => p.startsWith('wiki/')) && markdownPaths.every((p) => p.startsWith('wiki/') || p === 'INDEX.md');
  if (distralExport) files = files.filter((f) => f.path !== 'INDEX.md');
  const exportWorkspaces = new Set(markdownPaths.filter((p) => p.startsWith('wiki/')).map((p) => p.split('/')[1]));
  const prefixToDrop = distralExport ? (exportWorkspaces.size === 1 ? 2 : 1) : pageRoot ? pageRoot.split('/').length : 0;
  const pageFiles = files.filter(
    (f) => PAGE_EXTENSIONS.has(extname(f.path)) && (!pageRoot || f.path.startsWith(`${pageRoot}/`)),
  );
  const pagePaths = new Set(pageFiles.map((f) => f.path));

  // ---- Folder notes ---------------------------------------------------------------------------
  const lowerPages = new Map<string, string>();
  for (const p of pagePaths) lowerPages.set(p.toLowerCase(), p);
  const findPage = (withoutExt: string): string | undefined => {
    for (const ext of PAGE_EXTENSION_ORDER) {
      const hit = lowerPages.get(`${withoutExt}${ext}`.toLowerCase());
      if (hit) return hit;
    }
    return undefined;
  };
  const folders = new Set<string>();
  for (const f of files) {
    let d = dirname(f.path);
    while (d) {
      folders.add(d);
      d = dirname(d);
    }
  }
  const noteOf = new Map<string, string>();
  const folderOfNote = new Map<string, string>();
  for (const folder of [...folders].sort()) {
    // The site's own docs folder holds the home page, not a parent of every page.
    if (pageRoot && folder === pageRoot) continue;
    const name = basename(folder);
    const candidates = [folder, `${folder}/${name}`, ...FOLDER_NOTE_NAMES.map((n) => `${folder}/${n}`)];
    for (const c of candidates) {
      const hit = findPage(c);
      if (hit && !folderOfNote.has(hit)) {
        noteOf.set(folder, hit);
        folderOfNote.set(hit, folder);
        break;
      }
    }
  }

  // ---- Link resolution, Obsidian style ------------------------------------------------------
  const byBaseName = new Map<string, string[]>();
  for (const f of files) {
    for (const name of [basename(f.path).toLowerCase(), stripExtension(basename(f.path)).toLowerCase()]) {
      const list = byBaseName.get(name) ?? [];
      if (!list.includes(f.path)) list.push(f.path);
      byBaseName.set(name, list);
    }
  }
  const resolve = (fromDir: string, rawTarget: string): string | undefined => {
    const target = rawTarget.replace(/^\/+/, '');
    const roots = rawTarget.startsWith('/') ? [pageRoot, '', ...(options.assetRoots ?? [])] : ['', pageRoot];
    const tries = [
      ...(rawTarget.startsWith('/') ? [] : [resolveRelative(fromDir, target)]),
      ...roots.map((root) => resolveRelative(root, target)),
    ].filter((t): t is string => !!t);
    for (const t of tries) {
      const exact = tree.get(t);
      if (exact && !isQuietlyIgnored(exact.path)) return exact.path;
      const page = findPage(t) ?? (/\.mdx?$/i.test(t) ? findPage(t.replace(/\.mdx?$/i, '')) : undefined);
      if (page) return page;
    }
    if (target.includes('/') && tries.length) {
      // A partial path ("Projects/Plan") can still match the end of a full one.
      const suffix = `/${target.toLowerCase()}`;
      const hits = files.filter((f) => {
        const lower = f.path.toLowerCase();
        return lower.endsWith(suffix) || stripExtension(lower).endsWith(suffix);
      });
      if (hits.length) return pickClosest(hits.map((h) => h.path), fromDir);
    }
    const hits = byBaseName.get(basename(target).toLowerCase());
    return hits?.length ? pickClosest(hits, fromDir) : undefined;
  };

  // ---- Pages ------------------------------------------------------------------------------------
  const pages: ImportedPage[] = [];
  for (const file of pageFiles) {
    const raw = tree.text(file.path) ?? '';
    const ext = extname(file.path);
    const ownFolder = folderOfNote.get(file.path);
    const isInsideNote = ownFolder !== undefined && dirname(file.path) === ownFolder;
    const container = isInsideNote ? dirname(ownFolder!) : dirname(file.path);

    // Parent: the nearest enclosing folder with a note that isn't this page.
    let parentKey: string | undefined;
    let between: string[] = [];
    const segs = container ? container.split('/') : [];
    for (let n = segs.length; n >= 1; n -= 1) {
      const note = noteOf.get(segs.slice(0, n).join('/'));
      if (note && note !== file.path) {
        parentKey = note;
        between = segs.slice(n);
        break;
      }
    }
    if (!parentKey) between = segs.slice(prefixToDrop);
    const navParent = options.parents?.get(file.path);
    if (navParent && navParent !== file.path) {
      parentKey = navParent;
      between = [];
    }

    let markdown = raw;
    if (ext === '.html' || ext === '.htm') {
      const converted = convertHtmlToMarkdown(raw);
      markdown = converted.markdown;
      if (converted.losses.images) {
        issues.push({ kind: 'warning', sourcePath: file.path, message: `${converted.losses.images} image(s) inside the HTML could not be brought along. A note marks each place.` });
      }
      if (converted.losses.embeds) {
        issues.push({ kind: 'warning', sourcePath: file.path, message: `${converted.losses.embeds} embed(s) could not be brought along. A note marks each place.` });
      }
    }

    const { meta, body: afterFrontmatter, error } = splitFrontmatter(markdown);
    if (error) issues.push({ kind: 'warning', sourcePath: file.path, message: `Its frontmatter could not be read (${error}), so it was imported as text.` });
    const fallbackTitle = isInsideNote || (ownFolder && FOLDER_NOTE_NAMES.includes(stripExtension(basename(file.path)).toLowerCase()))
      ? basename(ownFolder ?? container) || stripExtension(basename(file.path))
      : stripExtension(basename(file.path));
    const metaTitle = typeof meta.title === 'string' && meta.title.trim() ? meta.title.trim() : undefined;
    const h1 = matchLeadingH1(afterFrontmatter.trimStart(), { manyNewlines: true });
    const h1Title = h1?.title.trim();
    const title = metaTitle ?? h1Title ?? options.titles?.get(file.path) ?? fallbackTitle;
    let body = afterFrontmatter.trimStart();
    if (h1 && (h1Title === title || !metaTitle)) body = body.slice(h1.end);
    if (options.transform) body = options.transform(body, file.path, issues);

    const fromDir = dirname(file.path);
    body = rewriteLinks(body, fromDir, file.path, resolve, pagePaths, issues);

    const page: ImportedPage = {
      key: file.path,
      sourcePath: file.path,
      title,
      body,
      ...(parentKey ? { parentKey } : {}),
      ...(between.length ? { folders: between } : {}),
      ...readMeta(meta, file.path, issues),
    };
    const order = options.order?.get(file.path) ?? (typeof meta.sidebar_position === 'number' ? meta.sidebar_position : undefined);
    if (order !== undefined) page.order = order;
    pages.push(page);
  }

  if (pageFiles.length === 0) {
    issues.push({ kind: 'warning', message: 'No Markdown, text or HTML files were found in this export.' });
  }

  return { source: options.source ?? 'markdown', sourceLabel: options.sourceLabel ?? 'Markdown', pages, files: tree, issues };
}

function pickClosest(paths: string[], fromDir: string): string {
  const score = (p: string) => {
    const dir = dirname(p);
    if (dir === fromDir) return -1;
    return p.split('/').length;
  };
  return [...paths].sort((a, b) => score(a) - score(b) || a.localeCompare(b))[0]!;
}

function rewriteLinks(
  body: string,
  fromDir: string,
  selfPath: string,
  resolve: (fromDir: string, target: string) => string | undefined,
  pagePaths: Set<string>,
  issues: ImportIssue[],
): string {
  return transformProse(body, (prose) => {
    // Wikilinks and embeds.
    let out = '';
    let pos = 0;
    for (const link of findWikilinks(prose)) {
      const embed = link.index > 0 && prose[link.index - 1] === '!';
      const start = embed ? link.index - 1 : link.index;
      const rawTarget = link.target.trim();
      const target = rawTarget.split(/[#^]/)[0]!.trim();
      const label = link.label?.trim();
      let replacement: string;
      if (!target) {
        // [[#Heading]] points inside this page.
        replacement = label ?? rawTarget.replace(/^[#^]+/, '');
      } else {
        const hit = resolve(fromDir, target);
        const isPage = hit ? pagePaths.has(hit) : !/\.[a-z0-9]{2,5}$/i.test(target) || /\.(md|markdown)$/i.test(target);
        if (embed && hit && !isPage) {
          // ![[image.png|300]]: the part after | is a size, not a caption.
          const alt = label && !/^\d+(x\d+)?$/.test(label) ? label : stripExtension(basename(hit));
          replacement = fileImageMarker(hit, alt);
        } else if (isPage) {
          const key = hit ?? `${target}.md`;
          replacement = pageLinkMarker(key, label ?? (hit ? undefined : target));
          if (embed) {
            issues.push({ kind: 'warning', sourcePath: selfPath, message: `An embedded note ("${target}") became a link, because Distral doesn't show one page inside another.` });
          }
        } else {
          replacement = embed ? fileImageMarker(hit ?? target, label ?? basename(target)) : fileLinkMarker(hit ?? target, label ?? basename(target));
        }
      }
      out += prose.slice(pos, start) + replacement;
      pos = link.end;
    }
    out += prose.slice(pos);

    // Markdown links and images.
    return replaceMarkdownLinks(out, (link) => {
      const rawTarget = link.target.trim();
      if (!rawTarget || rawTarget.startsWith('#') || isExternalLink(rawTarget)) return undefined;
      const target = decodeLinkTarget(rawTarget.split('#')[0]!);
      if (!target) return undefined;
      const hit = resolve(fromDir, target);
      if (hit && pagePaths.has(hit)) {
        return link.image ? undefined : pageLinkMarker(hit, link.label);
      }
      if (hit) return link.image ? fileImageMarker(hit, link.label) : fileLinkMarker(hit, link.label);
      if (/\.(md|markdown)$/i.test(target)) return link.image ? undefined : pageLinkMarker(target, link.label || basename(target));
      return link.image ? fileImageMarker(target, link.label) : fileLinkMarker(target, link.label || basename(target));
    });
  });
}

function splitFrontmatter(markdown: string): { meta: Record<string, unknown>; body: string; error?: string } {
  const text = markdown.replace(/^\uFEFF/, '');
  const match = text.match(/^---[ \t]*\r?\n/);
  if (!match) return { meta: {}, body: text };
  const rest = text.slice(match[0].length);
  const close = rest.match(/^(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/m);
  if (!close || close.index === undefined) return { meta: {}, body: text };
  const yamlText = rest.slice(0, close.index);
  const body = rest.slice(close.index + close[0].length);
  try {
    const parsed = parseYaml(yamlText, { maxAliasCount: 50 });
    if (parsed === null || parsed === undefined) return { meta: {}, body };
    if (typeof parsed !== 'object' || Array.isArray(parsed)) return { meta: {}, body, error: 'not a list of fields' };
    return { meta: parsed as Record<string, unknown>, body };
  } catch (err) {
    return { meta: {}, body: text, error: err instanceof Error ? err.message.split('\n')[0]! : 'invalid YAML' };
  }
}

const CREATED_KEYS = ['created_at', 'created', 'date', 'date_created', 'creation_date'];
const UPDATED_KEYS = ['updated_at', 'updated', 'modified', 'last_modified', 'lastmod', 'date_modified'];
const HANDLED_KEYS = new Set([
  'title', 'tags', 'tag', 'author', 'authors', 'page_type', 'id', 'workspace', 'status', 'sources', 'related',
  'supersedes', 'superseded_by', 'superseded_decisions', 'relations', 'verified_at', 'verified_by',
  'review_interval_days', 'last_modified_by', 'properties', 'cssclass', 'cssclasses', 'publish',
  // Settings of docs-site generators (Mintlify, Docusaurus, MkDocs, GitBook, Jekyll), not content.
  'slug', 'sidebar_position', 'sidebar_label', 'sidebartitle', 'sidebar_class_name', 'icon', 'icontype', 'mode',
  'hide', 'pagination_next', 'pagination_prev', 'displayed_sidebar', 'toc_min_heading_level', 'toc_max_heading_level',
  'hide_title', 'hide_table_of_contents', 'layout', 'nav_order', 'parent', 'has_children', 'search', 'template',
  'openapi', 'api', 'og:title', 'og:description', 'og:image', 'canonical', 'noindex', 'permalink', 'weight',
  ...CREATED_KEYS,
  ...UPDATED_KEYS,
]);

function toIso(value: unknown): string | undefined {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? undefined : value.toISOString();
  if (typeof value === 'string' || typeof value === 'number') {
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? undefined : d.toISOString();
  }
  return undefined;
}

function toPropertyValue(value: unknown): PropertyValue | undefined {
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return value;
  if (value instanceof Date) return toIso(value);
  if (Array.isArray(value) && value.every((v) => ['string', 'number', 'boolean'].includes(typeof v) || v instanceof Date)) {
    return value.map((v) => (v instanceof Date ? v.toISOString() : String(v)));
  }
  return undefined;
}

function readMeta(meta: Record<string, unknown>, sourcePath: string, issues: ImportIssue[]): Partial<ImportedPage> {
  const out: Partial<ImportedPage> = {};
  const rawTags = meta.tags ?? meta.tag;
  const tags = (Array.isArray(rawTags) ? rawTags.map(String) : typeof rawTags === 'string' ? rawTags.split(/[,\s]+/) : [])
    .map((t) => t.replace(/^#/, '').trim())
    .filter(Boolean);
  if (tags.length) out.tags = tags;
  for (const k of CREATED_KEYS) {
    const iso = toIso(meta[k]);
    if (iso) {
      out.createdAt = iso;
      break;
    }
  }
  for (const k of UPDATED_KEYS) {
    const iso = toIso(meta[k]);
    if (iso) {
      out.updatedAt = iso;
      break;
    }
  }
  const author = Array.isArray(meta.authors) ? meta.authors.map(String).join(', ') : meta.author ?? meta.authors;
  if (typeof author === 'string' && author.trim()) out.author = author.trim().slice(0, 120);
  const pageType = PageTypeSchema.safeParse(meta.page_type);
  if (pageType.success) out.pageType = pageType.data;

  const properties: Record<string, PropertyValue> = {};
  const nested = meta.properties && typeof meta.properties === 'object' && !Array.isArray(meta.properties) ? (meta.properties as Record<string, unknown>) : {};
  // Keys under `properties:` are always properties, even one named like a page field ("Status").
  const entries: Array<[string, unknown, boolean]> = [
    ...Object.entries(meta).map(([k, v]): [string, unknown, boolean] => [k, v, false]),
    ...Object.entries(nested).map(([k, v]): [string, unknown, boolean] => [k, v, true]),
  ];
  for (const [key, value, explicit] of entries) {
    if (!explicit && HANDLED_KEYS.has(key.toLowerCase())) continue;
    const name = key.trim().slice(0, 64);
    if (!name) continue;
    const v = toPropertyValue(value);
    if (v === undefined) {
      if (value !== null && value !== undefined) {
        issues.push({ kind: 'warning', sourcePath, message: `The property "${name}" holds nested data, so it wasn't imported.` });
      }
      continue;
    }
    properties[name] = v;
  }
  if (Object.keys(properties).length) out.properties = properties;
  return out;
}
