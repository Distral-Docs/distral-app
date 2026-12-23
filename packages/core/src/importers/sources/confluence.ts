import type { PropertyValue } from '@distral/shared';
import {
  convertHtmlNodesToMarkdown,
  parseHtml,
  rawText,
  type ElementNode,
} from '../../html-to-markdown.js';
import {
  fileImageMarker,
  fileLinkMarker,
  pageLinkMarker,
  type ImportedExport,
  type ImportedPage,
  type ImportIssue,
  type ImportSource,
} from '../model.js';
import { findAll, findElement, hasClass } from '../html-dom.js';
import { decodeLinkTarget, isExternalLink, replaceMarkdownLinks, transformProse } from '../markdown-scan.js';
import { isQuietlyIgnored } from '../plan.js';
import { basename, dirname, extname, resolveRelative, SourceTree, stripExtension } from '../source-tree.js';

/**
 * Confluence space exports in HTML (Space settings → Export space → HTML), from
 * Confluence Cloud and Data Center:
 *
 * - `index.html` holds the space's page tree, which gives every page its parent
 *   and its place among its siblings. Breadcrumbs are used where the tree
 *   doesn't list a page.
 * - Each page is `Title_<pageId>.html` (or `<pageId>.html`), with its title,
 *   "Created by … last modified by … on …" line, body and an attachments list.
 * - Attachments sit in `attachments/<pageId>/`; images in the page and image
 *   attachments are uploaded, other files are reported.
 *
 * Links between pages, by file name or by `/pages/<id>` and `pageId=<id>` URLs,
 * become Distral links when the page is in the export.
 */

const PAGE_FILE = /(?:^|_)(\d{3,})\.html?$/i;

function pageIdOf(path: string): string | null {
  return basename(path).match(PAGE_FILE)?.[1] ?? null;
}

const URL_PAGE_ID = /(?:\/pages\/(\d{3,})(?:[/?#]|$)|[?&]pageId=(\d{3,}))/i;

export const confluenceSource: ImportSource = {
  id: 'confluence',
  label: 'Confluence',
  hint: 'In Confluence: Space settings, Export space, HTML. Give the ZIP it downloads.',
  detect(tree) {
    const { tree: inner } = tree.unwrapped();
    const files = inner.files();
    const hasIndex = files.some((f) => basename(f.path).toLowerCase() === 'index.html');
    const pages = files.filter((f) => extname(f.path) === '.html' && pageIdOf(f.path)).length;
    const attachments = files.some((f) => /(^|\/)attachments\/\d+\//.test(f.path));
    const site = files.some((f) => /(^|\/)styles\/site\.css$/.test(f.path));
    if (hasIndex && pages && (attachments || site)) return 0.97;
    if (hasIndex && pages >= 2) return 0.85;
    return 0;
  },
  read(input) {
    return readConfluenceExport(input);
  },
};

export function readConfluenceExport(input: SourceTree): ImportedExport {
  // Exports wrap everything in the space key's folder; there may be one more wrapper around that.
  let { tree } = input.unwrapped();
  if (!tree.files().some((f) => f.path.toLowerCase() === 'index.html')) tree = tree.unwrapped().tree;
  const issues: ImportIssue[] = [];
  const files = tree.files().filter((f) => !isQuietlyIgnored(f.path));
  const pageFiles = files.filter((f) => ['.html', '.htm'].includes(extname(f.path)) && f.path.toLowerCase() !== 'index.html');
  const pagePaths = new Set(pageFiles.map((f) => f.path));
  const byId = new Map<string, string>();
  for (const f of pageFiles) {
    const id = pageIdOf(f.path);
    if (id) byId.set(id, f.path);
  }

  // ---- Page tree from index.html --------------------------------------------------------------
  const parentOf = new Map<string, string | null>();
  const orderOf = new Map<string, number>();
  const indexHtml = tree.text('index.html');
  let spaceName: string | undefined;
  if (indexHtml) {
    const doc = parseHtml(indexHtml);
    spaceName = cleanTitle(rawText(findElement(doc, (el) => el.attrs.get('id') === 'title-text') ?? findElement(doc, (el) => el.name === 'title') ?? doc));
    let counter = 0;
    const walk = (list: ElementNode, parent: string | null) => {
      for (const li of list.children) {
        if (li.type !== 'element' || li.name !== 'li') continue;
        const a = li.children.find((c): c is ElementNode => c.type === 'element' && c.name === 'a');
        const href = a?.attrs.get('href');
        const target = href ? resolveRelative('', decodeLinkTarget(href.split('#')[0]!)) : null;
        const key = target && pagePaths.has(target) ? target : null;
        if (key && !parentOf.has(key)) {
          parentOf.set(key, parent);
          orderOf.set(key, counter++);
        }
        for (const child of li.children) {
          if (child.type === 'element' && (child.name === 'ul' || child.name === 'ol')) walk(child, key ?? parent);
        }
      }
    };
    // The tree is the first list after the "Available Pages" heading; any top-level list will do.
    for (const list of findAll(doc, (el) => el.name === 'ul')) {
      if (list.children.some((c) => c.type === 'element' && c.name === 'li')) {
        walk(list, null);
        if (parentOf.size) break;
      }
    }
  }

  const pages: ImportedPage[] = [];
  const referencedAttachments = new Set<string>();

  for (const file of pageFiles) {
    const doc = parseHtml(tree.text(file.path) ?? '');
    const titleEl = findElement(doc, (el) => el.attrs.get('id') === 'title-text') ?? findElement(doc, (el) => el.name === 'title');
    const title = (titleEl ? cleanTitle(rawText(titleEl), spaceName) : '') || stripExtension(basename(file.path)).replace(PAGE_FILE, '').replace(/[_-]+/g, ' ').trim() || 'Untitled';

    // Parent: the page tree, else the last breadcrumb that is a page.
    let parentKey = parentOf.get(file.path) ?? undefined;
    if (!parentOf.has(file.path)) {
      const crumbs = findAll(findElement(doc, (el) => el.attrs.get('id') === 'breadcrumbs') ?? doc, (el) => el.name === 'a' && el.attrs.has('href'))
        .map((a) => resolveRelative(dirname(file.path), decodeLinkTarget(a.attrs.get('href')!.split('#')[0]!)))
        .filter((p): p is string => !!p && pagePaths.has(p) && p !== file.path);
      parentKey = crumbs.at(-1);
    }

    // "Created by Ada Lovelace, last modified by Lin Wu on Jan 05, 2024"
    const meta = findElement(doc, (el) => hasClass(el, 'page-metadata'));
    const metaText = meta ? rawText(meta).replace(/\s+/g, ' ').trim() : '';
    const created = findElement(meta ?? doc, (el) => hasClass(el, 'author'));
    const edited = findElement(meta ?? doc, (el) => hasClass(el, 'editor'));
    const date = metaText.match(/\bon ([A-Z][a-z]{2,8}\.? \d{1,2}, \d{4}(?: \d{1,2}:\d{2}(?: ?[AP]M)?)?)/)?.[1];
    const parsedDate = date ? new Date(date.replace('.', '')) : null;
    const author = (edited ? rawText(edited) : created ? rawText(created) : '').replace(/\s+/g, ' ').trim();

    const body =
      findElement(doc, (el) => el.attrs.get('id') === 'main-content') ??
      findElement(doc, (el) => hasClass(el, 'wiki-content')) ??
      findElement(doc, (el) => el.name === 'body') ??
      doc;
    const converted = convertHtmlNodesToMarkdown(body.children, { keepLocalFiles: true });
    if (converted.losses.embeds) {
      issues.push({ kind: 'warning', sourcePath: file.path, message: `${converted.losses.embeds} embed(s) could not be brought along. A note marks each place.` });
    }
    let markdown = converted.markdown;

    // The attachments list sits outside the body: keep it as links, so image attachments come along too.
    const attachments: Array<{ path: string; name: string }> = [];
    const attachmentsSection = findAll(doc, (el) => hasClass(el, 'pageSection')).find((sec) =>
      /attachments/i.test(rawText(findElement(sec, (el) => /^h[1-6]$/.test(el.name)) ?? sec)),
    );
    if (attachmentsSection) {
      for (const a of findAll(attachmentsSection, (el) => el.name === 'a' && el.attrs.has('href'))) {
        const href = decodeLinkTarget(a.attrs.get('href')!.split('?')[0]!);
        const path = resolveRelative(dirname(file.path), href);
        if (path && tree.has(path)) {
          attachments.push({ path, name: rawText(a).trim() || basename(path) });
        }
      }
    }

    markdown = transformProse(markdown, (prose) =>
      replaceMarkdownLinks(prose, (link) => {
        const raw = link.target.trim();
        if (!raw || raw.startsWith('#')) return undefined;
        // Links to other pages by Confluence URL, absolute or from the site root.
        const m = raw.match(URL_PAGE_ID);
        const byUrl = m && (isExternalLink(raw) || raw.startsWith('/')) ? byId.get(m[1] ?? m[2]!) : undefined;
        if (byUrl && !link.image) return pageLinkMarker(byUrl, link.label);
        if (isExternalLink(raw)) return undefined;
        const target = decodeLinkTarget(raw.split('#')[0]!.split('?')[0]!);
        const path = resolveRelative(dirname(file.path), target);
        if (path && pagePaths.has(path)) return link.image ? undefined : pageLinkMarker(path, link.label);
        const id = pageIdOf(target);
        if (id && byId.has(id) && !link.image) return pageLinkMarker(byId.get(id)!, link.label);
        if (path && tree.has(path)) {
          referencedAttachments.add(path);
          // Exported attachments are named by id; the attachments list has their real names.
          const label = !link.label || link.label === basename(path) ? attachmentName(attachments, path) : link.label;
          return link.image ? fileImageMarker(path, label) : fileLinkMarker(path, label);
        }
        if (/^(images|styles)\//.test(target)) return link.image ? '' : link.label; // Confluence's own icons.
        return link.image ? fileImageMarker(path ?? target, link.label) : fileLinkMarker(path ?? target, link.label || basename(target));
      }),
    );

    const extra = attachments.filter((a) => !referencedAttachments.has(a.path));
    if (extra.length) {
      markdown += `\n\n## Attachments\n\n${extra.map((a) => `- ${fileLinkMarker(a.path, a.name)}`).join('\n')}`;
      for (const a of extra) referencedAttachments.add(a.path);
    }

    const properties: Record<string, PropertyValue> = {};
    const labels = findAll(doc, (el) => el.name === 'a' && hasClass(el, 'aui-label-split-main')).map((a) => rawText(a).trim()).filter(Boolean);
    const createdBy = created ? rawText(created).replace(/\s+/g, ' ').trim() : '';
    if (createdBy && edited) properties.source_created_by = createdBy;
    const id = pageIdOf(file.path);
    if (id) properties.confluence_page_id = id;

    pages.push({
      key: file.path,
      sourcePath: file.path,
      title,
      body: markdown,
      ...(parentKey ? { parentKey } : {}),
      ...(orderOf.has(file.path) ? { order: orderOf.get(file.path)! } : {}),
      ...(parsedDate && !Number.isNaN(parsedDate.getTime()) ? { updatedAt: parsedDate.toISOString() } : {}),
      ...(author ? { author: author.slice(0, 120) } : {}),
      ...(labels.length ? { tags: labels } : {}),
      properties,
    });
  }

  if (pages.length === 0) issues.push({ kind: 'warning', message: 'No Confluence pages were found in this export.' });

  // Confluence's own styles, scripts and icons are part of every export; they're not content.
  const consumed = files
    .filter((f) => f.path.toLowerCase() === 'index.html' || /^(styles|images|js)\//.test(f.path))
    .map((f) => f.path);

  return { source: 'confluence', sourceLabel: 'Confluence', pages, files: tree, consumed, issues };
}

function attachmentName(list: Array<{ path: string; name: string }>, path: string): string {
  return list.find((a) => a.path === path)?.name ?? basename(path);
}

/** "ENG : Onboarding" → "Onboarding"; Confluence prefixes titles with the space name. */
function cleanTitle(text: string, spaceName?: string): string {
  const t = text.replace(/\s+/g, ' ').trim();
  if (spaceName && t.startsWith(`${spaceName} : `)) return t.slice(spaceName.length + 3).trim();
  const colon = t.indexOf(' : ');
  return colon > 0 && colon < 60 ? t.slice(colon + 3).trim() : t;
}
