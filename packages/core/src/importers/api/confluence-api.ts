import { droppedMacroMessages, storageToMarkdown } from '../storage-format.js';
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
    const files: PageFiles = { api, snapshot, page, attachments, maxImageBytes, used: new Set() };
    const macros = new Map<string, number>();
    let markdown = await storageToMarkdown(page.body?.storage?.value ?? '', {
      pageLink: (title, inSpace) => {
        const id = !inSpace || inSpace === space.key ? byTitle.get(title.toLowerCase()) : undefined;
        return id && snapshotPageLink(id);
      },
      image: (filename) => image(filename, files),
      macros,
    });
    const others = attachments.filter((a) => !files.used.has(a.title));
    if (others.length) {
      markdown += `\n\n## Attachments\n\nThese files stay in Confluence:\n\n${others.map((a) => `- ${escapeText(a.title)}`).join('\n')}`;
    }
    for (const message of droppedMacroMessages(macros)) snapshot.issue('warning', page.title, message);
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

/** Where Atlassian serves attachments from, such as api.media.atlassian.com. */
const ATLASSIAN_FILE_HOSTS = /^([a-z0-9-]+\.)+atlassian\.(com|net)$/i;
const IMAGE_TYPES = /^image\/(png|jpe?g|gif|webp)$/i;

interface PageFiles {
  api: ApiClient;
  snapshot: SnapshotBuilder;
  page: Page;
  attachments: Attachment[];
  maxImageBytes: number;
  /** Attachments shown in the page. */
  used: Set<string>;
}

async function image(filename: string, ctx: PageFiles): Promise<{ src: string } | { missing: string }> {
  const missing = `Image not imported: ${filename}`;
  const att = ctx.attachments.find((a) => a.title === filename);
  if (!att?.downloadLink || !IMAGE_TYPES.test(att.mediaType ?? '')) {
    ctx.snapshot.issue('warning', ctx.page.title, `The image ${filename} isn't among the page's attachments, so it was left out.`);
    return { missing };
  }
  ctx.used.add(filename);
  try {
    const bytes = await downloadAttachment(att, att.downloadLink, ctx);
    if (!bytes) {
      ctx.snapshot.issue('warning', ctx.page.title, `The image ${filename} is larger than the import takes, so it was left out.`);
      return { missing };
    }
    return { src: snapshotFileLink(ctx.snapshot.addFile(ctx.page.id, filename, bytes)) };
  } catch (err) {
    ctx.snapshot.issue('warning', ctx.page.title, `The image ${filename} could not be downloaded: ${err instanceof Error ? err.message : String(err)}`);
    return { missing };
  }
}

/**
 * Confluence Cloud refuses API tokens on an attachment's own download link, which is for browsers; the
 * REST download endpoint takes them and answers with a redirect to Atlassian's file host. Sites without
 * that endpoint (Data Center) still use the link, which is relative to the wiki and stays on the site.
 */
async function downloadAttachment(att: Attachment, link: string, ctx: PageFiles): Promise<Uint8Array | undefined> {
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
