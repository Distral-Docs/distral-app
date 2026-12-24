import { convertHtmlNodesToMarkdown, decodeHtmlEntities, parseHtml, type ElementNode, type HtmlNode } from '../../html-to-markdown.js';
import { convertDocx, unwrapGoogleRedirect } from '../docx.js';
import { findElement, hasClass } from '../html-dom.js';
import type { ImportedExport, ImportIssue, ImportSource } from '../model.js';
import { isQuietlyIgnored } from '../plan.js';
import { basename, extname, SourceTree, stripExtension, type SourceFile } from '../source-tree.js';
import { readMarkdownFolder } from './markdown.js';

/**
 * Google Docs and Word documents:
 *
 * - Google Takeout of Drive, or any folder of `.docx` files (Takeout's default
 *   format for Docs). Drive folders become the page tree.
 * - Google Docs' "Download → Web page (.html, zipped)", one document with its
 *   `images/` folder.
 *
 * Each document becomes a page with its title, author, last editor and dates.
 * Images in it are uploaded; comments and tracked changes are reported.
 */

export const officeSource: ImportSource = {
  id: 'google-docs-word',
  label: 'Google Docs & Word',
  hint: 'Google Takeout of Drive (Docs as .docx), Word files, or a Google Doc downloaded as Web page (.html, zipped).',
  detect(input) {
    const files = input.files().filter((f) => !isQuietlyIgnored(f.path));
    const docx = files.filter((f) => extname(f.path) === '.docx').length;
    const md = files.filter((f) => ['.md', '.mdx'].includes(extname(f.path))).length;
    if (docx && docx >= md) return 0.9;
    const html = files.filter((f) => extname(f.path) === '.html');
    if (html.length && html.every((f) => isGoogleDocHtml(input.text(f.path) ?? ''))) return 0.9;
    return docx ? 0.5 : 0;
  },
  read(input) {
    return readOfficeExport(input);
  },
};

/** The text inside each `<name>…</name>` of the source, for elements the HTML reader leaves out. */
function rawElementTexts(html: string, name: string): string[] {
  const lower = html.toLowerCase();
  const out: string[] = [];
  let at = 0;
  for (;;) {
    const open = lower.indexOf(`<${name}`, at);
    if (open === -1) break;
    const start = lower.indexOf('>', open);
    if (start === -1) break;
    const close = lower.indexOf(`</${name}`, start);
    if (close === -1) break;
    out.push(html.slice(start + 1, close));
    at = close + name.length + 2;
  }
  return out;
}

function isGoogleDocHtml(html: string): boolean {
  return /class="[^"]*\bdoc-content\b/.test(html) || /themes\.googleusercontent\.com|docs-internal-guid/.test(html);
}

export function readOfficeExport(input: SourceTree): ImportedExport {
  // Takeout wraps Drive in Takeout/Drive/; that wrapper isn't part of anyone's folders.
  let { tree } = input.unwrapped();
  if (tree.files().every((f) => f.path.startsWith('Drive/'))) tree = tree.unwrapped().tree;
  const issues: ImportIssue[] = [];
  const out: SourceFile[] = [];
  const originalOf = new Map<string, string>();

  for (const file of tree.files()) {
    const ext = extname(file.path);
    if (basename(file.path) === 'archive_browser.html') continue; // Takeout's index of the archive, not a document.
    if (ext === '.docx') {
      try {
        const base = stripExtension(file.path);
        const doc = convertDocx(file.data, `${base}.media`);
        const front = [
          '---',
          `title: ${JSON.stringify(doc.title?.trim() || basename(base))}`,
          ...(doc.lastModifiedBy || doc.author ? [`author: ${JSON.stringify(doc.lastModifiedBy ?? doc.author)}`] : []),
          ...(doc.author && doc.lastModifiedBy && doc.author !== doc.lastModifiedBy ? [`source_created_by: ${JSON.stringify(doc.author)}`] : []),
          ...(doc.createdAt ? [`created: ${doc.createdAt}`] : []),
          ...(doc.updatedAt ? [`updated: ${doc.updatedAt}`] : []),
          '---',
          '',
        ].join('\n');
        const pagePath = `${base}.docx.md`;
        out.push({ path: pagePath, data: new TextEncoder().encode(front + doc.markdown) });
        originalOf.set(pagePath, file.path);
        for (const img of doc.images) out.push({ path: img.path, data: img.data });
        for (const loss of doc.losses) issues.push({ kind: 'warning', sourcePath: file.path, message: loss });
      } catch (err) {
        issues.push({ kind: 'skipped', sourcePath: file.path, message: `This Word file could not be read (${err instanceof Error ? err.message : 'unknown error'}).` });
      }
      continue;
    }
    if (ext === '.html' && isGoogleDocHtml(tree.text(file.path) ?? '')) {
      const { markdown, title } = convertGoogleDocHtml(tree.text(file.path) ?? '');
      const pagePath = `${stripExtension(file.path)}.html.md`;
      out.push({ path: pagePath, data: new TextEncoder().encode(`---\ntitle: ${JSON.stringify(title || stripExtension(basename(file.path)))}\n---\n\n${markdown}`) });
      originalOf.set(pagePath, file.path);
      continue;
    }
    if (['.doc', '.odt', '.rtf', '.pages', '.gdoc', '.pdf'].includes(ext)) {
      issues.push({
        kind: 'skipped',
        sourcePath: file.path,
        message:
          ext === '.gdoc'
            ? 'This is a shortcut to a Google Doc, not its contents. Export Drive with Google Takeout to get the documents as .docx.'
            : `${ext} files can't be imported yet. Save it as .docx and import it again.`,
      });
      continue;
    }
    out.push(file);
  }

  const exp = readMarkdownFolder(new SourceTree(out), { source: 'google-docs-word', sourceLabel: 'Google Docs & Word', keepWrapper: true });
  for (const page of exp.pages) page.sourcePath = originalOf.get(page.key) ?? page.sourcePath;
  const skippedPaths = new Set(issues.filter((i) => i.kind === 'skipped').map((i) => i.sourcePath));
  return {
    ...exp,
    issues: [...issues, ...exp.issues],
    // Files reported above as unreadable aren't reported a second time as unused.
    consumed: [...(exp.consumed ?? []), ...[...skippedPaths].filter((p): p is string => !!p)],
  };
}

/**
 * Google Docs' HTML marks bold and italic with generated classes (`.c3{font-weight:700}`)
 * and wraps links in google.com redirects. Both are undone before converting.
 */
export function convertGoogleDocHtml(html: string): { markdown: string; title: string } {
  const doc = parseHtml(html);
  // The HTML reader leaves out <style> and <title> with their contents, so read those from the source.
  const css = rawElementTexts(html, 'style').join('\n');
  const bold = new Set<string>();
  const italic = new Set<string>();
  const strike = new Set<string>();
  const mono = new Set<string>();
  for (const m of css.matchAll(/\.([\w-]+)\{([^}]*)\}/g)) {
    const rules = m[2]!;
    if (/font-weight:\s*(700|bold)/.test(rules)) bold.add(m[1]!);
    if (/font-style:\s*italic/.test(rules)) italic.add(m[1]!);
    if (/text-decoration:\s*line-through/.test(rules)) strike.add(m[1]!);
    if (/font-family:\s*"?(Courier|Consolas|Roboto Mono|Source Code)/i.test(rules)) mono.add(m[1]!);
  }
  const walk = (node: ElementNode) => {
    for (let i = 0; i < node.children.length; i += 1) {
      const child = node.children[i]!;
      if (child.type !== 'element') continue;
      walk(child);
      if (child.name === 'a') {
        const href = child.attrs.get('href');
        if (href) child.attrs.set('href', unwrapGoogleRedirect(href));
      }
      if (child.name !== 'span') continue;
      const classes = (child.attrs.get('class') ?? '').split(/\s+/);
      let current: ElementNode = child;
      const wrap = (name: string) => {
        const inner: ElementNode = { type: 'element', name, attrs: new Map(), children: current.children };
        current.children = [inner];
        current = inner;
      };
      if (classes.some((c) => mono.has(c))) wrap('code');
      else {
        if (classes.some((c) => bold.has(c))) wrap('strong');
        if (classes.some((c) => italic.has(c))) wrap('em');
        if (classes.some((c) => strike.has(c))) wrap('s');
      }
    }
  };
  walk(doc);
  const body = findElement(doc, (el) => el.name === 'body') ?? doc;
  // The document's own title paragraph repeats the page title.
  const titleParagraph = findElement(body, (el) => el.name === 'p' && hasClass(el, 'title'));
  if (titleParagraph) titleParagraph.children = [];
  const children: HtmlNode[] = body.children;
  return {
    markdown: convertHtmlNodesToMarkdown(children, { keepLocalFiles: true }).markdown,
    title: decodeHtmlEntities(rawElementTexts(html, 'title')[0] ?? '').replace(/\s+/g, ' ').trim(),
  };
}
