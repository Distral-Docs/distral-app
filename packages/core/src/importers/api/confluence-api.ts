import { convertHtmlNodesToMarkdown, parseHtml, rawText, type ElementNode, type HtmlNode } from '../../html-to-markdown.js';
import { ApiClient, ImportApiError, type FetchLike } from './http.js';
import { SnapshotBuilder, snapshotFileLink, snapshotPageLink } from './snapshot.js';

/**
 * Fetches one Confluence Cloud space through the REST API (v2) with the
 * person's own email and API token, into a snapshot.
 */

export interface ConfluenceFetchOptions {
  /** The site, e.g. `https://acme.atlassian.net` (a trailing `/wiki` is fine). */
  siteUrl: string;
  email: string;
  token: string;
  spaceKey: string;
  fetch?: FetchLike;
  sleep?: (ms: number) => Promise<void>;
  signal?: AbortSignal;
  maxPages?: number;
  maxBytes?: number;
  maxImageBytes?: number;
  onProgress?: (progress: { pages: number; total: number }) => void;
  /** Hosts the importer may call besides `*.atlassian.net` (none by default). */
  extraHosts?: string[];
}

interface Paged<T> {
  results: T[];
  _links?: { next?: string };
}
interface Space {
  id: string;
  key: string;
  name: string;
  homepageId?: string;
  _links?: { webui?: string };
}
interface Page {
  id: string;
  title: string;
  status?: string;
  parentId?: string | null;
  parentType?: string | null;
  position?: number | null;
  authorId?: string;
  ownerId?: string;
  createdAt?: string;
  version?: { createdAt?: string; authorId?: string };
  body?: { storage?: { value?: string } };
  _links?: { webui?: string };
}
interface Attachment {
  id: string;
  title: string;
  mediaType?: string;
  fileSize?: number;
  downloadLink?: string;
}

/** Checks the site address and returns its origin; only Atlassian Cloud sites unless more hosts are allowed. */
export function confluenceSiteOrigin(siteUrl: string, extraHosts: string[] = []): string {
  let url: URL;
  try {
    url = new URL(siteUrl.trim());
  } catch {
    throw new ImportApiError('Give the Confluence site address, like https://your-team.atlassian.net.');
  }
  const host = url.hostname.toLowerCase();
  const allowed = /^[a-z0-9][a-z0-9-]*\.atlassian\.net$/.test(host) || extraHosts.map((h) => h.toLowerCase()).includes(host);
  if (url.protocol !== 'https:' || !allowed || url.username || url.password) {
    throw new ImportApiError('Give a Confluence Cloud address, like https://your-team.atlassian.net.');
  }
  return url.origin;
}

export async function fetchConfluenceSpace(options: ConfluenceFetchOptions): Promise<SnapshotBuilder> {
  const origin = confluenceSiteOrigin(options.siteUrl, options.extraHosts);
  if (!options.email.trim() || !options.token.trim()) throw new ImportApiError('Give the Atlassian account email and an API token.');
  const spaceKey = options.spaceKey.trim();
  if (!/^[A-Za-z0-9~_-]{1,255}$/.test(spaceKey)) throw new ImportApiError('Give the space key, as in the space address (for example ENG).');
  const api = new ApiClient({
    baseUrl: `${origin}/`,
    headers: { Authorization: `Basic ${Buffer.from(`${options.email.trim()}:${options.token.trim()}`).toString('base64')}` },
    service: 'Confluence',
    ...(options.fetch ? { fetch: options.fetch } : {}),
    ...(options.sleep ? { sleep: options.sleep } : {}),
    ...(options.signal ? { signal: options.signal } : {}),
  });
  const maxPages = options.maxPages ?? 20_000;
  const maxBytes = options.maxBytes ?? 512 * 1024 * 1024;
  const maxImageBytes = options.maxImageBytes ?? 3 * 1024 * 1024;

  const spaces = await api.json<Paged<Space>>(`wiki/api/v2/spaces?keys=${encodeURIComponent(spaceKey)}`);
  const space = spaces.results[0];
  if (!space) throw new ImportApiError(`Confluence has no space with the key ${spaceKey} that this account can see.`);
  const snapshot = new SnapshotBuilder('confluence', `Confluence space ${space.name}`);

  const pages: Page[] = [];
  for await (const page of paged<Page>(api, `wiki/api/v2/spaces/${encodeURIComponent(space.id)}/pages?body-format=storage&status=current&limit=250`)) {
    pages.push(page);
    if (pages.length > maxPages) throw new ImportApiError(`The space has more than ${maxPages} pages; import it in parts.`);
  }
  if (!pages.length) throw new ImportApiError(`The space ${space.name} has no pages this account can see.`);

  const ids = new Set(pages.map((p) => p.id));
  const byTitle = new Map(pages.map((p) => [p.title.toLowerCase(), p.id]));
  const names = await userNames(api, [...new Set(pages.flatMap((p) => [p.authorId, p.version?.authorId]).filter((x): x is string => Boolean(x)))], snapshot);

  let done = 0;
  for (const page of pages) {
    if (snapshot.bytes > maxBytes) throw new ImportApiError('The space is larger than this server takes in one import; import it in parts.');
    const [labels, attachments] = await Promise.all([
      collect(paged<{ name: string }>(api, `wiki/api/v2/pages/${encodeURIComponent(page.id)}/labels?limit=250`)).catch(() => []),
      collect(paged<Attachment>(api, `wiki/api/v2/pages/${encodeURIComponent(page.id)}/attachments?limit=250`)).catch(() => []),
    ]);
    const ctx: StorageContext = {
      api,
      snapshot,
      page,
      byTitle,
      spaceKey: space.key,
      attachments,
      maxImageBytes,
      used: new Set(),
      macros: new Map(),
    };
    let markdown = await storageToMarkdown(page.body?.storage?.value ?? '', ctx);
    const others = attachments.filter((a) => !ctx.used.has(a.title));
    if (others.length) {
      markdown += `\n\n## Attachments\n\nThese files stay in Confluence:\n\n${others.map((a) => `- ${escapeText(a.title)}`).join('\n')}`;
    }
    for (const [name, count] of ctx.macros) {
      snapshot.issue('warning', page.title, `${count === 1 ? 'A' : count} "${name}" macro${count === 1 ? '' : 's'} can't be imported and ${count === 1 ? 'was' : 'were'} left out.`);
    }
    const author = (page.authorId && names.get(page.authorId)) || undefined;
    const editor = (page.version?.authorId && names.get(page.version.authorId)) || undefined;
    snapshot.addPage({
      id: page.id,
      ...(page.parentId && ids.has(page.parentId) ? { parentId: page.parentId } : {}),
      title: page.title || 'Untitled',
      markdown,
      ...(page.createdAt ? { createdAt: page.createdAt } : {}),
      ...(page.version?.createdAt ? { updatedAt: page.version.createdAt } : {}),
      ...(author ? { author } : {}),
      ...(labels.length ? { tags: labels.map((l) => l.name) } : {}),
      properties: { confluence_page_id: page.id, ...(editor && editor !== author ? { last_edited_by: editor } : {}) },
      ...(page._links?.webui ? { sourceUrl: `${origin}/wiki${page._links.webui}` } : {}),
      ...(typeof page.position === 'number' ? { order: page.position } : {}),
    });
    done += 1;
    options.onProgress?.({ pages: done, total: pages.length });
  }
  return snapshot;
}

async function* paged<T>(api: ApiClient, first: string): AsyncGenerator<T> {
  let next: string | undefined = first;
  while (next) {
    const res: Paged<T> = await api.json(next);
    yield* res.results;
    next = res._links?.next;
  }
}

async function collect<T>(it: AsyncGenerator<T>): Promise<T[]> {
  const out: T[] = [];
  for await (const x of it) out.push(x);
  return out;
}

async function userNames(api: ApiClient, accountIds: string[], snapshot: SnapshotBuilder): Promise<Map<string, string>> {
  const names = new Map<string, string>();
  for (let i = 0; i < accountIds.length; i += 100) {
    try {
      const res = await api.json<Paged<{ accountId: string; displayName?: string; publicName?: string }>>('wiki/api/v2/users-bulk', {
        method: 'POST',
        body: { accountIds: accountIds.slice(i, i + 100) },
      });
      for (const u of res.results) {
        const name = u.displayName || u.publicName;
        if (name) names.set(u.accountId, name);
      }
    } catch {
      snapshot.issue('info', '', "Confluence didn't give people's names, so pages have no author.");
      break;
    }
  }
  return names;
}

interface StorageContext {
  api: ApiClient;
  snapshot: SnapshotBuilder;
  page: Page;
  byTitle: Map<string, string>;
  spaceKey: string;
  attachments: Attachment[];
  maxImageBytes: number;
  /** Attachments shown in the page. */
  used: Set<string>;
  macros: Map<string, number>;
}

const DROPPED_MACROS = new Set(['toc', 'children', 'recently-updated', 'pagetree', 'livesearch', 'contentbylabel', 'anchor', 'space-details', 'create-from-template']);
const CALLOUTS: Record<string, string> = { info: 'Info', note: 'Note', warning: 'Warning', tip: 'Tip', panel: '' };
/** Where Atlassian serves attachments from, such as api.media.atlassian.com. */
const ATLASSIAN_FILE_HOSTS = /^([a-z0-9-]+\.)+atlassian\.(com|net)$/i;
const IMAGE_TYPES = /^image\/(png|jpe?g|gif|webp)$/i;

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
    const space = page.attrs.get('ri:space-key');
    const id = !space || space === ctx.spaceKey ? ctx.byTitle.get(title.toLowerCase()) : undefined;
    return id ? el('a', label(title), { href: snapshotPageLink(id) }) : el('span', label(title));
  }
  if (url) {
    const href = url.attrs.get('ri:value') ?? '';
    return /^(https?|mailto):/i.test(href) ? el('a', label(href), { href }) : el('span', label(href));
  }
  if (attachment) return el('span', label(attachment.attrs.get('ri:filename') ?? 'attachment'));
  if (user) return el('span', label('@someone'));
  return el('span', label(node.attrs.get('ac:anchor') ?? ''));
}

async function image(node: ElementNode, ctx: StorageContext): Promise<HtmlNode> {
  const alt = node.attrs.get('ac:alt') ?? node.attrs.get('ac:title') ?? '';
  const url = child(node, 'ri:url')?.attrs.get('ri:value');
  if (url && /^https?:/i.test(url)) return el('img', [], { src: url, alt });
  const filename = child(node, 'ri:attachment')?.attrs.get('ri:filename');
  if (!filename) return el('img', [], { src: '', alt: alt || 'image' });
  const att = ctx.attachments.find((a) => a.title === filename);
  if (!att?.downloadLink || !IMAGE_TYPES.test(att.mediaType ?? '')) {
    ctx.snapshot.issue('warning', ctx.page.title, `The image ${filename} isn't among the page's attachments, so it was left out.`);
    return el('em', [text(`Image not imported: ${filename}`)]);
  }
  ctx.used.add(filename);
  try {
    const bytes = await downloadAttachment(att, att.downloadLink, ctx);
    if (!bytes) {
      ctx.snapshot.issue('warning', ctx.page.title, `The image ${filename} is larger than the import takes, so it was left out.`);
      return el('em', [text(`Image not imported: ${filename}`)]);
    }
    const path = ctx.snapshot.addFile(ctx.page.id, filename, bytes);
    return el('img', [], { src: snapshotFileLink(path), alt: alt || filename });
  } catch (err) {
    ctx.snapshot.issue('warning', ctx.page.title, `The image ${filename} could not be downloaded: ${err instanceof Error ? err.message : String(err)}`);
    return el('em', [text(`Image not imported: ${filename}`)]);
  }
}

/**
 * Confluence Cloud refuses API tokens on an attachment's own download link, which is for browsers; the
 * REST download endpoint takes them and answers with a redirect to Atlassian's file host. Sites without
 * that endpoint (Data Center) still use the link, which is relative to the wiki and stays on the site.
 */
async function downloadAttachment(att: Attachment, link: string, ctx: StorageContext): Promise<Uint8Array | undefined> {
  const endpoint = `wiki/rest/api/content/${encodeURIComponent(ctx.page.id)}/child/attachment/${encodeURIComponent(att.id)}/download`;
  try {
    return await ctx.api.download(ctx.api.url(endpoint), ctx.maxImageBytes, { redirectHosts: ATLASSIAN_FILE_HOSTS });
  } catch (err) {
    if (!(err instanceof ImportApiError) || err.status !== 404) throw err;
    return ctx.api.download(ctx.api.url(`wiki${link.startsWith('/') ? '' : '/'}${link}`), ctx.maxImageBytes);
  }
}

function escapeText(t: string): string {
  return t.replace(/([\\`*_[\]<])/g, '\\$1');
}
