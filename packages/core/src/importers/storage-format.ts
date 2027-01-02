import { convertHtmlNodesToMarkdown, parseHtml, rawText, type ElementNode, type HtmlNode } from '../html-to-markdown.js';

/**
 * Confluence keeps pages in its own "storage format": XHTML with `ac:` and `ri:` elements for
 * macros, links and images. The REST API and the XML export both carry it, so both importers
 * turn it into Markdown here.
 */
/** A page as storage format names it: by title, and space when it is in another one. */
export interface PageTitleRef {
  title: string;
  space?: string;
}

export interface StorageContext {
  /** Where a link to a page goes, or undefined for a page that isn't in the import. */
  pageLink(title: string, spaceKey: string | undefined): string | undefined;
  /** Address of an image attached to the page, or to `on`; `missing` is shown in place of one that isn't there. */
  image(filename: string, on?: PageTitleRef): Promise<{ src: string } | { missing: string }>;
  /** Address of any other file attached to the page, when the import brings those along. */
  file?(filename: string, on?: PageTitleRef): string | undefined;
  /** What to write for a Jira issue macro, given its key. Left out, the macro counts as dropped. */
  jiraIssue?(key: string): string;
  /** Counts macros that were left out, by name. */
  macros: Map<string, number>;
}

/** One warning for each kind of macro a page lost. */
export function droppedMacroMessages(macros: ReadonlyMap<string, number>): string[] {
  return [...macros].map(
    ([name, count]) =>
      `${count === 1 ? 'A' : count} "${name}" macro${count === 1 ? '' : 's'} can't be imported and ${count === 1 ? 'was' : 'were'} left out.`,
  );
}

const DROPPED_MACROS = new Set(['toc', 'children', 'recently-updated', 'pagetree', 'livesearch', 'contentbylabel', 'anchor', 'space-details', 'create-from-template']);
const CALLOUTS: Record<string, string> = { info: 'Info', note: 'Note', warning: 'Warning', tip: 'Tip', panel: '' };

export async function storageToMarkdown(storage: string, ctx: StorageContext): Promise<string> {
  const root = parseHtml(storage);
  const nodes = await transformAll(root.children, ctx);
  return convertHtmlNodesToMarkdown(nodes, { keepLocalFiles: true }).markdown;
}

function el(name: string, children: HtmlNode[] = [], attrs: Record<string, string> = {}): ElementNode {
  return { type: 'element', name, attrs: new Map(Object.entries(attrs)), children };
}
function text(t: string): HtmlNode {
  return { type: 'text', text: t };
}
function child(node: ElementNode, name: string): ElementNode | undefined {
  return node.children.find((c): c is ElementNode => c.type === 'element' && c.name === name);
}
function param(node: ElementNode, name: string): string | undefined {
  const p = node.children.find((c): c is ElementNode => c.type === 'element' && c.name === 'ac:parameter' && c.attrs.get('ac:name') === name);
  return p ? rawText(p).trim() : undefined;
}

/** The page an attachment is on, when it isn't the one being read. */
function ownerOf(attachment: ElementNode): PageTitleRef | undefined {
  const page = child(attachment, 'ri:page');
  const title = page?.attrs.get('ri:content-title');
  const space = page?.attrs.get('ri:space-key');
  return title ? { title, ...(space ? { space } : {}) } : undefined;
}

async function transformAll(nodes: HtmlNode[], ctx: StorageContext): Promise<HtmlNode[]> {
  const out: HtmlNode[] = [];
  for (const n of nodes) out.push(...(await transform(n, ctx)));
  return out;
}

async function transform(node: HtmlNode, ctx: StorageContext): Promise<HtmlNode[]> {
  if (node.type === 'text') return [node];
  switch (node.name) {
    case 'ac:structured-macro':
    case 'ac:macro':
      return macro(node, ctx);
    case 'ac:link':
      return [link(node, ctx)];
    case 'ac:image':
      return [await image(node, ctx)];
    case 'ac:task-list':
      return [
        el(
          'ul',
          await Promise.all(
            node.children
              .filter((c): c is ElementNode => c.type === 'element' && c.name === 'ac:task')
              .map(async (task) => {
                const done = rawText(child(task, 'ac:task-status') ?? el('x')).trim() === 'complete';
                const body = child(task, 'ac:task-body');
                return el('li', [text(done ? '[x] ' : '[ ] '), ...(body ? await transformAll(body.children, ctx) : [])]);
              }),
          ),
        ),
      ];
    case 'ac:emoticon':
      return [text(node.attrs.get('ac:emoji-fallback') ?? '')];
    case 'ac:placeholder':
    case 'ac:parameter':
      return [];
    case 'ac:inline-comment-marker':
    case 'ac:rich-text-body':
    case 'ac:layout':
    case 'ac:layout-section':
    case 'ac:layout-cell':
      return transformAll(node.children, ctx);
    case 'time':
      return [text(node.attrs.get('datetime') ?? rawText(node))];
    default:
      if (node.name.startsWith('ac:') || node.name.startsWith('ri:')) return transformAll(node.children, ctx);
      return [{ ...node, children: await transformAll(node.children, ctx) }];
  }
}

async function macro(node: ElementNode, ctx: StorageContext): Promise<HtmlNode[]> {
  const name = (node.attrs.get('ac:name') ?? '').toLowerCase();
  const body = child(node, 'ac:rich-text-body');
  const plainBody = child(node, 'ac:plain-text-body');
  if (name === 'code' || name === 'noformat') {
    const lang = param(node, 'language');
    return [el('pre', [el('code', [text(plainBody ? rawText(plainBody) : '')], lang ? { class: `language-${lang}` } : {})])];
  }
  if (name in CALLOUTS) {
    const label = param(node, 'title') || CALLOUTS[name]!;
    const inner = body ? await transformAll(body.children, ctx) : [];
    return [el('blockquote', [...(label ? [el('p', [el('strong', [text(label)])])] : []), ...inner])];
  }
  if (name === 'expand') {
    const title = param(node, 'title') || 'Details';
    return [el('p', [el('strong', [text(title)])]), ...(body ? await transformAll(body.children, ctx) : [])];
  }
  if (name === 'status') {
    const title = param(node, 'title');
    return title ? [el('strong', [text(title)])] : [];
  }
  const issueKey = name === 'jira' ? param(node, 'key') : undefined;
  if (issueKey && ctx.jiraIssue) return [text(ctx.jiraIssue(issueKey))];
  if (name === 'view-file' || name === 'viewpdf' || name === 'viewdoc' || name === 'viewxls' || name === 'viewppt') {
    const attachment = [node, ...node.children.filter((c): c is ElementNode => c.type === 'element')]
      .map((n) => child(n, 'ri:attachment'))
      .find(Boolean);
    const filename = attachment?.attrs.get('ri:filename');
    const href = attachment && filename && ctx.file?.(filename, ownerOf(attachment));
    if (href) return [el('p', [el('a', [text(filename)], { href })])];
  }
  if (DROPPED_MACROS.has(name)) return [];
  if (body) return transformAll(body.children, ctx);
  if (plainBody) return [el('pre', [el('code', [text(rawText(plainBody))])])];
  ctx.macros.set(name || 'unnamed', (ctx.macros.get(name || 'unnamed') ?? 0) + 1);
  return [];
}

function link(node: ElementNode, ctx: StorageContext): HtmlNode {
  const page = child(node, 'ri:page');
  const url = child(node, 'ri:url');
  const attachment = child(node, 'ri:attachment');
  const user = child(node, 'ri:user');
  const bodyText = child(node, 'ac:plain-text-link-body');
  const bodyRich = child(node, 'ac:link-body');
  const label = (fallback: string): HtmlNode[] => (bodyRich ? bodyRich.children : [text(bodyText ? rawText(bodyText) : fallback)]);
  if (page) {
    const title = page.attrs.get('ri:content-title') ?? '';
    const href = ctx.pageLink(title, page.attrs.get('ri:space-key'));
    return href ? el('a', label(title), { href }) : el('span', label(title));
  }
  if (url) {
    const href = url.attrs.get('ri:value') ?? '';
    return /^(https?|mailto):/i.test(href) ? el('a', label(href), { href }) : el('span', label(href));
  }
  if (attachment) {
    const filename = attachment.attrs.get('ri:filename') ?? '';
    const href = filename && ctx.file?.(filename, ownerOf(attachment));
    return href ? el('a', label(filename), { href }) : el('span', label(filename || 'attachment'));
  }
  if (user) return el('span', label('@someone'));
  return el('span', label(node.attrs.get('ac:anchor') ?? ''));
}

async function image(node: ElementNode, ctx: StorageContext): Promise<HtmlNode> {
  const alt = node.attrs.get('ac:alt') ?? node.attrs.get('ac:title') ?? '';
  const url = child(node, 'ri:url')?.attrs.get('ri:value');
  if (url && /^https?:/i.test(url)) return el('img', [], { src: url, alt });
  const attachment = child(node, 'ri:attachment');
  const filename = attachment?.attrs.get('ri:filename');
  if (!attachment || !filename) return el('img', [], { src: '', alt: alt || 'image' });
  const found = await ctx.image(filename, ownerOf(attachment));
  return 'src' in found ? el('img', [], { src: found.src, alt: alt || filename }) : el('em', [text(found.missing)]);
}
