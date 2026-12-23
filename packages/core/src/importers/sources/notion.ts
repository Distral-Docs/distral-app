import { matchLeadingH1, type PropertyValue } from '@distral/shared';
import {
  convertHtmlNodesToMarkdown,
  parseHtml,
  rawText,
  type ElementNode,
  type HtmlNode,
} from '../../html-to-markdown.js';
import { parseCsv } from '../csv.js';
import {
  barePageLinkMarker,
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
 * Notion's workspace and page exports, in either format Notion offers:
 *
 * - **Markdown & CSV**: `Page Title <id>.md` files, a folder of the same name
 *   holding each page's subpages and files, and every database as
 *   `Name <id>.csv` (plus `Name <id>_all.csv` with every row) beside a folder
 *   of row pages.
 * - **HTML**: the same tree as `.html` files.
 *
 * Large exports arrive as `Part-1.zip`, `Part-2.zip`... inside one ZIP; the
 * import opens those. Subpages keep their place under their parent, links
 * between pages (relative paths and `notion.so` links to pages in the export)
 * become Distral links, images are uploaded, and a database becomes a page
 * with a table of its rows, each row a page under it with its columns as
 * properties.
 */

const ID = /\s([0-9a-f]{32})$/i;

/** The Notion id at the end of a file or folder name, if any. */
export function notionIdOf(name: string): string | null {
  const m = stripExtension(name).replace(/_all$/, '').match(ID);
  return m ? m[1]!.toLowerCase() : null;
}

/** A file or folder name without its Notion id and extension. */
export function notionTitleOf(name: string): string {
  return stripExtension(name).replace(/_all$/, '').replace(ID, '').trim() || 'Untitled';
}

const NOTION_URL_ID = /notion\.(?:so|site)\/[^)\s]*?([0-9a-f]{32})(?![0-9a-f])/i;

const CREATED_COLUMNS = ['created time', 'created', 'date created'];
const UPDATED_COLUMNS = ['last edited time', 'last edited', 'updated', 'last updated'];
const AUTHOR_COLUMNS = ['last edited by', 'created by', 'author'];
const TAG_COLUMNS = ['tags', 'tag', 'labels'];

export const notionSource: ImportSource = {
  id: 'notion',
  label: 'Notion',
  hint: 'In Notion: Settings, Export all workspace content (or a page’s ••• menu, Export), as Markdown & CSV or HTML, with subpages.',
  detect(tree) {
    const files = tree.files();
    if (!files.length) return 0;
    const withId = files.filter((f) => f.path.split('/').some((seg) => notionIdOf(seg)));
    if (withId.length) return withId.length / files.length >= 0.5 ? 0.95 : 0.6;
    // Exports without ids in names still have Notion's database layout: Name.csv / Name_all.csv beside a Name/ folder.
    if (files.some((f) => /_all\.csv$/i.test(f.path))) return 0.9;
    const folders = new Set(files.map((f) => dirname(f.path)));
    const dbLike = files.some((f) => extname(f.path) === '.csv' && folders.has(`${dirname(f.path) ? `${dirname(f.path)}/` : ''}${stripExtension(basename(f.path))}`));
    return dbLike ? 0.7 : 0;
  },
  read(input) {
    return readNotionExport(input);
  },
};

interface Database {
  key: string;
  title: string;
  folder: string;
  rows: string[][];
}

export function readNotionExport(input: SourceTree): ImportedExport {
  const { tree } = input.unwrapped();
  const issues: ImportIssue[] = [];
  const files = tree.files().filter((f) => !isQuietlyIgnored(f.path));

  // ---- Databases: prefer "Name <id>_all.csv", which has every row --------------------------------
  const databases = new Map<string, Database>();
  for (const f of files.filter((x) => extname(x.path) === '.csv')) {
    const folder = `${dirname(f.path) ? `${dirname(f.path)}/` : ''}${stripExtension(basename(f.path)).replace(/_all$/, '')}`;
    const isAll = /_all\.csv$/i.test(f.path);
    const existing = databases.get(folder);
    if (existing && !isAll) continue;
    databases.set(folder, {
      key: existing?.key ?? `${folder}.csv`,
      title: notionTitleOf(basename(f.path)),
      folder,
      rows: parseCsv(tree.text(f.path) ?? ''),
    });
  }
  const csvPaths = new Set(files.filter((x) => extname(x.path) === '.csv').map((x) => x.path));

  // ---- Pages and the folders they own --------------------------------------------------------
  const pageFiles = files.filter((f) => ['.md', '.html', '.htm'].includes(extname(f.path)));
  const pageOfFolder = new Map<string, string>();
  for (const f of pageFiles) pageOfFolder.set(`${dirname(f.path) ? `${dirname(f.path)}/` : ''}${stripExtension(basename(f.path))}`, f.path);
  for (const db of databases.values()) if (!pageOfFolder.has(db.folder)) pageOfFolder.set(db.folder, db.key);

  const byId = new Map<string, string>();
  for (const [folder, key] of pageOfFolder) {
    const id = notionIdOf(basename(folder));
    if (id && !byId.has(id)) byId.set(id, key);
  }
  const pageKeys = new Set(pageOfFolder.values());

  const placement = (path: string): { parentKey?: string; folders?: string[] } => {
    const segs = dirname(path) ? dirname(path).split('/') : [];
    for (let n = segs.length; n >= 1; n -= 1) {
      const owner = pageOfFolder.get(segs.slice(0, n).join('/'));
      if (owner && owner !== path) {
        const between = segs.slice(n).map(notionTitleOf);
        return { parentKey: owner, ...(between.length ? { folders: between } : {}) };
      }
    }
    return segs.length ? { folders: segs.map(notionTitleOf) } : {};
  };

  const resolveLocal = (fromDir: string, target: string): string | undefined => {
    const decoded = decodeLinkTarget(target.split('#')[0]!.split('?')[0]!);
    const path = resolveRelative(fromDir, decoded) ?? decoded;
    const hit = tree.get(path);
    if (hit) {
      if (csvPaths.has(hit.path)) {
        const folder = `${dirname(hit.path) ? `${dirname(hit.path)}/` : ''}${stripExtension(basename(hit.path)).replace(/_all$/, '')}`;
        return databases.get(folder)?.key;
      }
      return hit.path;
    }
    const id = notionIdOf(basename(path));
    return id ? byId.get(id) : undefined;
  };

  const rewrite = (body: string, fromDir: string): string =>
    transformProse(body, (prose) =>
      replaceMarkdownLinks(prose, (link) => {
        const target = link.target.trim();
        if (!target || target.startsWith('#')) return undefined;
        if (isExternalLink(target)) {
          const m = target.match(NOTION_URL_ID);
          const key = m ? byId.get(m[1]!.toLowerCase()) : undefined;
          return key && !link.image ? pageLinkMarker(key, link.label) : undefined;
        }
        const hit = resolveLocal(fromDir, target);
        if (hit && pageKeys.has(hit)) return link.image ? undefined : pageLinkMarker(hit, link.label);
        if (hit) return link.image ? fileImageMarker(hit, link.label) : fileLinkMarker(hit, link.label);
        const name = notionTitleOf(basename(decodeLinkTarget(target)));
        if (/\.(md|html?|csv)$/i.test(target.split(/[?#]/)[0]!)) return link.image ? undefined : pageLinkMarker(target, link.label || name);
        return link.image ? fileImageMarker(decodeLinkTarget(target), link.label) : fileLinkMarker(decodeLinkTarget(target), link.label || name);
      }),
    );

  // Database rows by their row page, for properties.
  const rowFor = new Map<string, Record<string, string>>();
  for (const db of databases.values()) {
    const [header, ...rows] = db.rows;
    if (!header) continue;
    const rowPages = pageFiles.filter((f) => dirname(f.path) === db.folder);
    const byTitle = new Map<string, string[]>();
    for (const f of rowPages) {
      const t = notionTitleOf(basename(f.path)).toLowerCase();
      byTitle.set(t, [...(byTitle.get(t) ?? []), f.path]);
    }
    for (const row of rows) {
      const title = (row[0] ?? '').trim().toLowerCase();
      const candidates = byTitle.get(title);
      const path = candidates?.shift();
      if (!path) continue;
      rowFor.set(path, Object.fromEntries(header.map((h, i) => [h.trim(), (row[i] ?? '').trim()])));
    }
  }

  const pages: ImportedPage[] = [];

  // ---- Database pages ---------------------------------------------------------------------------
  for (const db of databases.values()) {
    if (pageFiles.some((f) => `${dirname(f.path) ? `${dirname(f.path)}/` : ''}${stripExtension(basename(f.path))}` === db.folder)) continue;
    const [header, ...rows] = db.rows;
    const rowPages = pageFiles.filter((f) => dirname(f.path) === db.folder);
    const titleToKey = new Map<string, string[]>();
    for (const f of rowPages) {
      const t = notionTitleOf(basename(f.path)).toLowerCase();
      titleToKey.set(t, [...(titleToKey.get(t) ?? []), f.path]);
    }
    let body = '';
    if (header && header.length) {
      const shown = rows.slice(0, 1000);
      const cell = (v: string) => v.replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ').trim();
      body = [
        `| ${header.map(cell).join(' | ')} |`,
        `| ${header.map(() => '---').join(' | ')} |`,
        ...shown.map((row) => {
          const key = titleToKey.get((row[0] ?? '').trim().toLowerCase())?.shift();
          const first = key ? barePageLinkMarker(key) : cell(row[0] ?? '');
          return `| ${[first, ...header.slice(1).map((_, i) => cell(cleanPropertyValue(row[i + 1] ?? '')))].join(' | ')} |`;
        }),
      ].join('\n');
      if (rows.length > shown.length) {
        body += `\n\n*${rows.length - shown.length} more rows are pages under this one.*`;
      }
    } else {
      body = '*This database had no rows.*';
    }
    pages.push({ key: db.key, sourcePath: db.key, title: db.title, body, pageType: 'index', ...placement(db.key) });
  }

  // ---- Pages ------------------------------------------------------------------------------------
  for (const file of pageFiles) {
    const raw = tree.text(file.path) ?? '';
    const ext = extname(file.path);
    const fromDir = dirname(file.path);
    const csvRow = rowFor.get(file.path);
    const inDatabase = [...databases.values()].some((db) => db.folder === fromDir);

    let title = notionTitleOf(basename(file.path));
    let body: string;
    let props: Record<string, string> = {};

    if (ext === '.md') {
      let text = raw.replace(/\r\n/g, '\n');
      const h1 = matchLeadingH1(text.trimStart(), { manyNewlines: false });
      if (h1) {
        title = h1.title.trim() || title;
        text = text.trimStart().slice(h1.end);
      }
      if (inDatabase) {
        // Row pages start with their properties, one "Name: value" per line.
        const lines = text.replace(/^\n+/, '').split('\n');
        let n = 0;
        while (n < lines.length && /^[^:\n]{1,80}: ?.*$/.test(lines[n]!) && !/^\s*[-*>#|]/.test(lines[n]!)) {
          const idx = lines[n]!.indexOf(':');
          props[lines[n]!.slice(0, idx).trim()] = lines[n]!.slice(idx + 1).trim();
          n += 1;
        }
        if (n > 0) text = lines.slice(n).join('\n');
      }
      body = convertAsides(text);
    } else {
      const doc = parseHtml(raw);
      const titleEl = findElement(doc, (el) => hasClass(el, 'page-title'));
      if (titleEl) title = rawText(titleEl).trim() || title;
      const propsTable = findElement(doc, (el) => el.name === 'table' && hasClass(el, 'properties'));
      if (propsTable) {
        for (const tr of findAll(propsTable, (el) => el.name === 'tr')) {
          const th = findElement(tr, (el) => el.name === 'th');
          const td = findElement(tr, (el) => el.name === 'td');
          if (th && td) props[rawText(th).trim()] = rawText(td).replace(/\s+/g, ' ').trim();
        }
      }
      const bodyEl =
        findElement(doc, (el) => hasClass(el, 'page-body')) ??
        findElement(doc, (el) => el.name === 'article') ??
        findElement(doc, (el) => el.name === 'body') ??
        doc;
      const converted = convertHtmlNodesToMarkdown(bodyEl.children, { keepLocalFiles: true });
      body = converted.markdown;
      if (converted.losses.embeds) {
        issues.push({ kind: 'warning', sourcePath: file.path, message: `${converted.losses.embeds} embed(s) could not be brought along. A note marks each place.` });
      }
    }

    if (csvRow) props = { ...props, ...csvRow };
    const titleColumn = csvRow ? Object.keys(csvRow)[0] : undefined;
    if (titleColumn) delete props[titleColumn];

    const meta = readProperties(props, file.path, issues);
    pages.push({
      key: file.path,
      sourcePath: file.path,
      title,
      body: rewrite(body, fromDir),
      ...placement(file.path),
      ...meta,
    });
  }

  if (pages.length === 0) issues.push({ kind: 'warning', message: 'No Notion pages were found in this export.' });

  return { source: 'notion', sourceLabel: 'Notion', pages, files: tree, consumed: [...csvPaths], issues };
}

/** Notion writes callouts as `<aside>` blocks inside Markdown; they become quotes. */
function convertAsides(markdown: string): string {
  return markdown.replace(/^<aside>\s*\n([\s\S]*?)\n<\/aside>\s*$/gm, (_m, inner: string) =>
    inner
      .trim()
      .split('\n')
      .map((l) => (l.trim() ? `> ${l}` : '>'))
      .join('\n'),
  );
}

function readProperties(props: Record<string, string>, sourcePath: string, _issues: ImportIssue[]): Partial<ImportedPage> {
  const out: Partial<ImportedPage> = {};
  const properties: Record<string, PropertyValue> = {};
  for (const [rawKey, value] of Object.entries(props)) {
    const key = rawKey.trim();
    const lower = key.toLowerCase();
    if (!key || !value) continue;
    if (CREATED_COLUMNS.includes(lower)) {
      const d = new Date(value);
      if (!Number.isNaN(d.getTime())) out.createdAt = d.toISOString();
      continue;
    }
    if (UPDATED_COLUMNS.includes(lower)) {
      const d = new Date(value);
      if (!Number.isNaN(d.getTime())) out.updatedAt = d.toISOString();
      continue;
    }
    if (AUTHOR_COLUMNS.includes(lower)) {
      if (!out.author || lower === 'last edited by') out.author = value.slice(0, 120);
      continue;
    }
    if (TAG_COLUMNS.includes(lower)) {
      out.tags = value.split(',').map((t) => t.trim()).filter(Boolean);
      continue;
    }
    // Relations and links to other pages arrive as file paths or notion.so URLs: keep the names.
    properties[key.slice(0, 64)] = cleanPropertyValue(value);
  }
  void sourcePath;
  if (Object.keys(properties).length) out.properties = properties;
  return out;
}

function cleanPropertyValue(value: string): string {
  return value
    .split(/,\s*(?=[^,]*\.(?:md|html)\b|https:\/\/www\.notion\.so)/)
    .map((part) => {
      const trimmed = part.trim();
      if (/\.(md|html)(\)|$)/i.test(trimmed) || /notion\.so\//.test(trimmed)) {
        const name = decodeLinkTarget(trimmed.replace(/^.*\(|\)$/g, '').split('/').pop() ?? trimmed);
        return notionTitleOf(name.replace(/-[0-9a-f]{32}$/i, ''));
      }
      return trimmed;
    })
    .join(', ')
    .slice(0, 2000);
}

function hasClass(el: ElementNode, cls: string): boolean {
  return (el.attrs.get('class') ?? '').split(/\s+/).includes(cls);
}

function findElement(root: ElementNode, test: (el: ElementNode) => boolean): ElementNode | undefined {
  const stack: HtmlNode[] = [...root.children].reverse();
  while (stack.length) {
    const n = stack.pop()!;
    if (n.type !== 'element') continue;
    if (test(n)) return n;
    for (let i = n.children.length - 1; i >= 0; i -= 1) stack.push(n.children[i]!);
  }
  return undefined;
}

function findAll(root: ElementNode, test: (el: ElementNode) => boolean): ElementNode[] {
  const out: ElementNode[] = [];
  const stack: HtmlNode[] = [...root.children].reverse();
  while (stack.length) {
    const n = stack.pop()!;
    if (n.type !== 'element') continue;
    if (test(n)) out.push(n);
    for (let i = n.children.length - 1; i >= 0; i -= 1) stack.push(n.children[i]!);
  }
  return out;
}
