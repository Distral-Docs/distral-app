import { ApiClient, ImportApiError, type FetchLike } from './http.js';
import { calloutMarkdown } from '../callout.js';
import { SnapshotBuilder, snapshotFileLink, snapshotPageLink } from './snapshot.js';

/**
 * Fetches every page and database a Notion integration can see, through the
 * public API with the person's own integration token, into a snapshot.
 */

export const NOTION_API_VERSION = '2022-06-28';

export interface NotionFetchOptions {
  token: string;
  fetch?: FetchLike;
  sleep?: (ms: number) => Promise<void>;
  signal?: AbortSignal;
  /** Stop after this many pages (default 20,000). */
  maxPages?: number;
  /** Stop when the snapshot passes this size (default 512 MB). */
  maxBytes?: number;
  /** Largest image downloaded (default 3 MB, the import's own limit). */
  maxImageBytes?: number;
  onProgress?: (progress: { pages: number; total: number }) => void;
  /** API base, for tests. */
  baseUrl?: string;
}

/* Shapes of the Notion API, as far as the importer reads them. */
interface RichText {
  type: 'text' | 'mention' | 'equation';
  plain_text: string;
  href?: string | null;
  text?: { content: string; link?: { url: string } | null };
  mention?: { type: string; page?: { id: string }; database?: { id: string }; user?: { id: string; name?: string } };
  equation?: { expression: string };
  annotations?: { bold?: boolean; italic?: boolean; strikethrough?: boolean; underline?: boolean; code?: boolean };
}
interface Parent {
  type: 'page_id' | 'database_id' | 'block_id' | 'workspace';
  page_id?: string;
  database_id?: string;
  block_id?: string;
}
interface NotionPage {
  object: 'page';
  id: string;
  url?: string;
  created_time?: string;
  last_edited_time?: string;
  created_by?: { id: string };
  archived?: boolean;
  in_trash?: boolean;
  parent: Parent;
  properties: Record<string, NotionProperty>;
}
interface NotionDatabase {
  object: 'database';
  id: string;
  url?: string;
  title?: RichText[];
  created_time?: string;
  last_edited_time?: string;
  created_by?: { id: string };
  archived?: boolean;
  in_trash?: boolean;
  parent: Parent;
}
interface NotionProperty {
  type: string;
  [key: string]: unknown;
}
interface Block {
  id: string;
  type: string;
  has_children?: boolean;
  [key: string]: unknown;
}
interface ListResult<T> {
  results: T[];
  has_more: boolean;
  next_cursor: string | null;
}

const NOTION_FILE_HOSTS = /(^|\.)(amazonaws\.com|notion\.so|notion-static\.com|notionusercontent\.com)$/i;

export async function fetchNotionWorkspace(options: NotionFetchOptions): Promise<SnapshotBuilder> {
  if (!options.token.trim()) throw new ImportApiError('Give a Notion integration token.');
  const api = new ApiClient({
    baseUrl: options.baseUrl ?? 'https://api.notion.com/',
    headers: { Authorization: `Bearer ${options.token.trim()}`, 'Notion-Version': NOTION_API_VERSION },
    service: 'Notion',
    ...(options.fetch ? { fetch: options.fetch } : {}),
    ...(options.sleep ? { sleep: options.sleep } : {}),
    ...(options.signal ? { signal: options.signal } : {}),
  });
  const maxPages = options.maxPages ?? 20_000;
  const maxBytes = options.maxBytes ?? 512 * 1024 * 1024;
  const maxImageBytes = options.maxImageBytes ?? 3 * 1024 * 1024;
  const snapshot = new SnapshotBuilder('notion', 'Notion');

  // 1. Everything shared with the integration.
  const pages = new Map<string, NotionPage>();
  const databases = new Map<string, NotionDatabase>();
  let cursor: string | null = null;
  do {
    const res: ListResult<NotionPage | NotionDatabase> = await api.json('v1/search', {
      method: 'POST',
      body: { page_size: 100, ...(cursor ? { start_cursor: cursor } : {}) },
    });
    for (const item of res.results) {
      if (item.archived || item.in_trash) continue;
      if (item.object === 'page') pages.set(item.id, item);
      else if (item.object === 'database') databases.set(item.id, item);
    }
    cursor = res.has_more ? res.next_cursor : null;
  } while (cursor);
  if (!pages.size && !databases.size) {
    throw new ImportApiError('Notion shows this integration no pages. In Notion, open the pages to import, choose ••• → Connections, and add the integration.');
  }

  const titles = new Map<string, string>();
  for (const p of pages.values()) titles.set(p.id, pageTitle(p));
  for (const d of databases.values()) titles.set(d.id, plain(d.title) || 'Untitled database');

  // Parents found while reading pages (a child page inside a column or toggle has a block as its parent).
  const foundParent = new Map<string, string>();
  const foundOrder = new Map<string, number>();
  const users = new Map<string, string | null>();
  let usersRefused = false;
  const userName = async (id?: string): Promise<string | undefined> => {
    if (!id || usersRefused) return undefined;
    if (!users.has(id)) {
      try {
        const u = await api.json<{ name?: string | null }>(`v1/users/${encodeURIComponent(id)}`);
        users.set(id, u.name ?? null);
      } catch (err) {
        if (err instanceof ImportApiError && (err.status === 403 || err.status === 401)) {
          usersRefused = true;
          snapshot.issue('info', '', "Notion didn't let the integration read people's names, so pages have no author. Give it the \"Read user information\" capability to keep them.");
          return undefined;
        }
        users.set(id, null);
      }
    }
    return users.get(id) ?? undefined;
  };

  const total = pages.size + databases.size;
  const progress = () => options.onProgress?.({ pages: snapshot.pageCount, total });
  const checkLimits = () => {
    if (snapshot.pageCount >= maxPages) throw new ImportApiError(`The workspace has more than ${maxPages} pages; import it in parts by sharing fewer pages with the integration.`);
    if (snapshot.bytes > maxBytes) throw new ImportApiError('The workspace is larger than this server takes in one import; import it in parts.');
  };

  const ctx: RenderContext = {
    api,
    snapshot,
    titles,
    maxImageBytes,
    unsupported: new Map(),
    onChildPage: (ownerId, childId, order) => {
      if (!foundParent.has(childId)) foundParent.set(childId, ownerId);
      if (!foundOrder.has(childId)) foundOrder.set(childId, order);
    },
  };

  // 2. Pages, then databases (which list their rows).
  for (const page of pages.values()) {
    checkLimits();
    ctx.ownerId = page.id;
    ctx.childOrder = 0;
    const blocks = await listChildren(api, page.id);
    const body = await renderBlocks(blocks, ctx, '');
    const { tags, properties } = readProperties(page);
    const author = await userName(page.created_by?.id);
    snapshot.addPage({
      id: page.id,
      title: titles.get(page.id) ?? 'Untitled',
      markdown: body,
      ...(page.created_time ? { createdAt: page.created_time } : {}),
      ...(page.last_edited_time ? { updatedAt: page.last_edited_time } : {}),
      ...(author ? { author } : {}),
      ...(tags.length ? { tags } : {}),
      properties: { ...properties, notion_page_id: page.id },
      ...(page.url ? { sourceUrl: page.url } : {}),
    });
    progress();
  }
  for (const db of databases.values()) {
    checkLimits();
    const rows = [...pages.values()].filter((p) => p.parent.type === 'database_id' && p.parent.database_id === db.id);
    const columns = rows.length ? Object.keys(rows[0]!.properties).filter((k) => rows[0]!.properties[k]!.type !== 'title').slice(0, 6) : [];
    const head = ['Name', ...columns];
    const lines = [
      `| ${head.map(cell).join(' | ')} |`,
      `| ${head.map(() => '---').join(' | ')} |`,
      ...rows.map((r) => `| ${[`[${escapeLabel(titles.get(r.id) ?? 'Untitled')}](${snapshotPageLink(r.id)})`, ...columns.map((c) => cell(propertyText(r.properties[c])))].join(' | ')} |`),
    ];
    const author = await userName(db.created_by?.id);
    snapshot.addPage({
      id: db.id,
      title: titles.get(db.id)!,
      markdown: rows.length ? lines.join('\n') : '*This database had no rows the integration could see.*',
      ...(db.created_time ? { createdAt: db.created_time } : {}),
      ...(db.last_edited_time ? { updatedAt: db.last_edited_time } : {}),
      ...(author ? { author } : {}),
      properties: { notion_database_id: db.id },
      ...(db.url ? { sourceUrl: db.url } : {}),
    });
    progress();
  }

  // 3. The tree: the parent Notion gives, else the page that showed it as a child.
  const fixParents = (id: string, parent: Parent) => {
    const direct = parent.type === 'page_id' ? parent.page_id : parent.type === 'database_id' ? parent.database_id : undefined;
    const parentId = direct && snapshot.hasPage(direct) ? direct : foundParent.get(id);
    return parentId && parentId !== id ? parentId : undefined;
  };
  for (const page of pages.values()) snapshot.setParent(page.id, fixParents(page.id, page.parent), foundOrder.get(page.id));
  for (const db of databases.values()) snapshot.setParent(db.id, fixParents(db.id, db.parent), foundOrder.get(db.id));

  for (const [type, count] of ctx.unsupported) {
    snapshot.issue('warning', '', `${count} Notion block${count === 1 ? '' : 's'} of type "${type}" can't be read through the API and ${count === 1 ? 'was' : 'were'} left out.`);
  }
  return snapshot;
}

async function listChildren(api: ApiClient, blockId: string): Promise<Block[]> {
  const out: Block[] = [];
  let cursor: string | null = null;
  do {
    const query = new URLSearchParams({ page_size: '100', ...(cursor ? { start_cursor: cursor } : {}) });
    const res: ListResult<Block> = await api.json(`v1/blocks/${encodeURIComponent(blockId)}/children?${query}`);
    out.push(...res.results);
    cursor = res.has_more ? res.next_cursor : null;
  } while (cursor);
  return out;
}

interface RenderContext {
  api: ApiClient;
  snapshot: SnapshotBuilder;
  titles: Map<string, string>;
  maxImageBytes: number;
  unsupported: Map<string, number>;
  ownerId?: string;
  childOrder?: number;
  onChildPage: (ownerId: string, childId: string, order: number) => void;
}

const SILENT = new Set(['table_of_contents', 'breadcrumb', 'template', 'unsupported_block_placeholder']);

async function renderBlocks(blocks: Block[], ctx: RenderContext, indent: string): Promise<string> {
  const parts: string[] = [];
  let number = 0;
  let prevList: string | undefined;
  for (const block of blocks) {
    const listKind = ['bulleted_list_item', 'numbered_list_item', 'to_do'].includes(block.type) ? block.type : undefined;
    number = block.type === 'numbered_list_item' ? (prevList === 'numbered_list_item' ? number + 1 : 1) : 0;
    const text = await renderBlock(block, ctx, indent, number);
    if (text === undefined) continue;
    // Items of one list stay together; everything else is its own paragraph.
    if (listKind && prevList && parts.length) parts[parts.length - 1] += `\n${text}`;
    else parts.push(text);
    prevList = listKind;
  }
  return parts.join('\n\n');
}

async function children(block: Block, ctx: RenderContext, indent: string): Promise<string> {
  if (!block.has_children) return '';
  const kids = await listChildren(ctx.api, block.id);
  return renderBlocks(kids, ctx, indent);
}

function data(block: Block): Record<string, unknown> {
  return (block[block.type] as Record<string, unknown>) ?? {};
}

async function renderBlock(block: Block, ctx: RenderContext, indent: string, number: number): Promise<string | undefined> {
  const d = data(block);
  const rt = (key = 'rich_text') => richText((d[key] as RichText[]) ?? [], ctx);
  const withKids = async (head: string, childIndent: string) => {
    const kids = await children(block, ctx, indent + childIndent);
    return kids ? `${head}\n${kids}` : head;
  };
  switch (block.type) {
    case 'paragraph': {
      const kids = await children(block, ctx, indent);
      const text = rt();
      return [text ? indent + text : '', kids].filter(Boolean).join('\n\n') || undefined;
    }
    case 'heading_1':
    case 'heading_2':
    case 'heading_3': {
      const level = Number(block.type.slice(-1));
      const kids = await children(block, ctx, indent);
      return [`${indent}${'#'.repeat(level)} ${rt()}`, kids].filter(Boolean).join('\n\n');
    }
    case 'bulleted_list_item':
      return withKids(`${indent}- ${rt()}`, '  ');
    case 'numbered_list_item':
      return withKids(`${indent}${number}. ${rt()}`, ' '.repeat(String(number).length + 2));
    case 'to_do':
      return withKids(`${indent}- [${d.checked ? 'x' : ' '}] ${rt()}`, '  ');
    case 'toggle':
      return withKids(`${indent}- ${rt()}`, '  ');
    case 'quote':
    case 'callout': {
      const icon = block.type === 'callout' ? (d.icon as { emoji?: string } | undefined)?.emoji : undefined;
      const kids = await children(block, ctx, '');
      const text = [`${icon ? `${icon} ` : ''}${rt()}`, kids].filter(Boolean).join('\n\n');
      if (block.type === 'callout') return calloutMarkdown(text).split('\n').map((l) => indent + l).join('\n');
      return text
        .split('\n')
        .map((l) => `${indent}>${l ? ` ${l}` : ''}`)
        .join('\n');
    }
    case 'code': {
      const language = String(d.language ?? '').replace(/^plain text$/i, '').replace(/\s+/g, '-');
      const code = plain(d.rich_text as RichText[]);
      const fence = code.includes('```') ? '````' : '```';
      return [`${fence}${language}`, ...code.split('\n'), fence].map((l) => indent + l).join('\n');
    }
    case 'divider':
      return `${indent}---`;
    case 'equation':
      return `${indent}$$\n${indent}${String(d.expression ?? '')}\n${indent}$$`;
    case 'image':
      return indent + (await renderImage(block, ctx));
    case 'file':
    case 'pdf':
    case 'video':
    case 'audio': {
      const f = fileOf(d);
      const name = plain(d.caption as RichText[]) || (d.name as string | undefined) || block.type;
      if (f.type === 'external' && f.url) return `${indent}[${escapeLabel(name)}](${linkDestination(f.url)})`;
      ctx.snapshot.issue('warning', ctx.titles.get(ctx.ownerId ?? '') ?? '', `The attached ${block.type} "${name}" stays in Notion; only images are imported.`);
      return `${indent}*${block.type === 'file' ? 'File' : capital(block.type)} not imported: ${escapeLabel(name)}*`;
    }
    case 'bookmark':
    case 'embed':
    case 'link_preview': {
      const url = String(d.url ?? '');
      if (!/^https?:/i.test(url)) return undefined;
      const caption = plain(d.caption as RichText[]);
      return `${indent}[${escapeLabel(caption || url)}](${linkDestination(url)})`;
    }
    case 'table':
      return renderTable(block, d, ctx, indent);
    case 'column_list':
    case 'column':
      return (await children(block, ctx, indent)) || undefined;
    case 'synced_block': {
      const from = (d.synced_from as { block_id?: string } | null)?.block_id;
      if (!from) return (await children(block, ctx, indent)) || undefined;
      try {
        return (await renderBlocks(await listChildren(ctx.api, from), ctx, indent)) || undefined;
      } catch {
        ctx.snapshot.issue('warning', ctx.titles.get(ctx.ownerId ?? '') ?? '', 'A synced block comes from a page the integration can\'t see, so it was left out.');
        return undefined;
      }
    }
    case 'child_page':
    case 'child_database': {
      if (ctx.ownerId) ctx.onChildPage(ctx.ownerId, block.id, (ctx.childOrder = (ctx.childOrder ?? 0) + 1));
      const title = ctx.titles.get(block.id) ?? String(d.title ?? 'Untitled');
      return `${indent}[${escapeLabel(title)}](${snapshotPageLink(block.id)})`;
    }
    case 'link_to_page': {
      const id = (d.page_id ?? d.database_id) as string | undefined;
      if (!id) return undefined;
      return `${indent}[${escapeLabel(ctx.titles.get(id) ?? 'Linked page')}](${snapshotPageLink(id)})`;
    }
    default:
      if (SILENT.has(block.type)) return undefined;
      ctx.unsupported.set(block.type, (ctx.unsupported.get(block.type) ?? 0) + 1);
      return undefined;
  }
}

async function renderTable(block: Block, d: Record<string, unknown>, ctx: RenderContext, indent: string): Promise<string | undefined> {
  const rows = (await listChildren(ctx.api, block.id)).filter((r) => r.type === 'table_row');
  if (!rows.length) return undefined;
  const cells = rows.map((r) => ((data(r).cells as RichText[][]) ?? []).map((c) => richText(c, ctx).split('|').join('\\|').replace(/\n/g, ' ')));
  const width = Math.max(Number(d.table_width ?? 0), ...cells.map((r) => r.length));
  const pad = (r: string[]) => [...r, ...Array(width - r.length).fill('')];
  const [first, ...rest] = d.has_column_header ? cells : [Array(width).fill(''), ...cells];
  return [
    `| ${pad(first!).join(' | ')} |`,
    `| ${Array(width).fill('---').join(' | ')} |`,
    ...rest.map((r) => `| ${pad(r).join(' | ')} |`),
  ]
    .map((l) => indent + l)
    .join('\n');
}

function fileOf(d: Record<string, unknown>): { type?: string; url?: string } {
  const type = d.type as string | undefined;
  const inner = type ? (d[type] as { url?: string } | undefined) : undefined;
  return { ...(type ? { type } : {}), ...(inner?.url ? { url: inner.url } : {}) };
}

/** The file name in a link; as written when it isn't valid percent-encoding, so one odd name can't stop the fetch. */
function fileNameFromUrl(url: string): string {
  try {
    const name = new URL(url, 'https://x').pathname.split('/').pop() || 'image';
    try {
      return decodeURIComponent(name);
    } catch {
      return name;
    }
  } catch {
    return 'image';
  }
}

async function renderImage(block: Block, ctx: RenderContext): Promise<string> {
  const d = data(block);
  const f = fileOf(d);
  const caption = plain(d.caption as RichText[]);
  if (!f.url) return `*Image not imported: ${escapeLabel(caption || 'untitled')}*`;
  if (f.type === 'external') return `![${escapeLabel(caption)}](${linkDestination(f.url)})`;
  let host = '';
  try {
    const u = new URL(f.url);
    host = u.protocol === 'https:' ? u.hostname : '';
  } catch {
    host = '';
  }
  const name = fileNameFromUrl(f.url);
  if (!host || !NOTION_FILE_HOSTS.test(host)) {
    ctx.snapshot.issue('warning', ctx.titles.get(ctx.ownerId ?? '') ?? '', `The image "${caption || name}" wasn't stored by Notion, so it was left out.`);
    return `*Image not imported: ${escapeLabel(caption || name)}*`;
  }
  try {
    const bytes = await ctx.api.download(f.url, ctx.maxImageBytes);
    if (!bytes) {
      ctx.snapshot.issue('warning', ctx.titles.get(ctx.ownerId ?? '') ?? '', `The image "${caption || name}" is larger than the import takes, so it was left out.`);
      return `*Image not imported: ${escapeLabel(caption || name)}*`;
    }
    const path = ctx.snapshot.addFile(ctx.ownerId ?? 'images', name, bytes);
    return `![${escapeLabel(caption)}](${snapshotFileLink(path)})`;
  } catch (err) {
    ctx.snapshot.issue('warning', ctx.titles.get(ctx.ownerId ?? '') ?? '', `The image "${caption || name}" could not be downloaded: ${err instanceof Error ? err.message : String(err)}`);
    return `*Image not imported: ${escapeLabel(caption || name)}*`;
  }
}

function pageTitle(page: NotionPage): string {
  for (const prop of Object.values(page.properties ?? {})) {
    if (prop.type === 'title') return plain(prop.title as RichText[]) || 'Untitled';
  }
  return 'Untitled';
}

function readProperties(page: NotionPage): { tags: string[]; properties: Record<string, string | number | boolean | string[]> } {
  const tags: string[] = [];
  const properties: Record<string, string | number | boolean | string[]> = {};
  for (const [name, prop] of Object.entries(page.properties ?? {})) {
    if (prop.type === 'title' || ['created_time', 'last_edited_time', 'created_by', 'last_edited_by'].includes(prop.type)) continue;
    if (prop.type === 'multi_select' && /^tags?$/i.test(name)) {
      tags.push(...((prop.multi_select as Array<{ name: string }>) ?? []).map((o) => o.name));
      continue;
    }
    const value = propertyValue(prop);
    if (value !== undefined && value !== '' && !(Array.isArray(value) && !value.length)) properties[name.slice(0, 64)] = value;
  }
  return { tags, properties };
}

function propertyValue(prop: NotionProperty | undefined): string | number | boolean | string[] | undefined {
  if (!prop) return undefined;
  const v = prop[prop.type] as unknown;
  switch (prop.type) {
    case 'rich_text':
      return plain(v as RichText[]);
    case 'number':
      return typeof v === 'number' ? v : undefined;
    case 'checkbox':
      return Boolean(v);
    case 'select':
    case 'status':
      return (v as { name?: string } | null)?.name;
    case 'multi_select':
      return ((v as Array<{ name: string }>) ?? []).map((o) => o.name);
    case 'date': {
      const date = v as { start?: string; end?: string | null } | null;
      return date?.start ? (date.end ? `${date.start} to ${date.end}` : date.start) : undefined;
    }
    case 'url':
    case 'email':
    case 'phone_number':
      return typeof v === 'string' ? v : undefined;
    case 'people':
      return ((v as Array<{ name?: string }>) ?? []).map((p) => p.name).filter((n): n is string => Boolean(n));
    case 'formula': {
      const f = v as { type: string; [k: string]: unknown } | null;
      const out = f ? f[f.type] : undefined;
      return typeof out === 'string' || typeof out === 'number' || typeof out === 'boolean' ? out : undefined;
    }
    case 'unique_id': {
      const u = v as { prefix?: string | null; number?: number } | null;
      return u?.number !== undefined ? `${u.prefix ? `${u.prefix}-` : ''}${u.number}` : undefined;
    }
    default:
      return undefined;
  }
}

function propertyText(prop: NotionProperty | undefined): string {
  const v = propertyValue(prop);
  return v === undefined ? '' : Array.isArray(v) ? v.join(', ') : String(v);
}

function plain(rt: RichText[] | undefined): string {
  return (rt ?? []).map((t) => t.plain_text ?? '').join('');
}

function richText(items: RichText[], ctx: RenderContext): string {
  return items
    .map((t) => {
      if (t.type === 'equation') return `$${t.equation?.expression ?? t.plain_text}$`;
      const a = t.annotations ?? {};
      let text = a.code ? codeSpan(t.plain_text) : escapeText(t.plain_text);
      if (!text.trim()) return text;
      const lead = text.match(/^\s*/)![0];
      const trail = text.match(/\s*$/)![0];
      let core = text.trim();
      if (!a.code) {
        if (a.strikethrough) core = `~~${core}~~`;
        if (a.italic) core = `*${core}*`;
        if (a.bold) core = `**${core}**`;
      }
      const mentioned = t.type === 'mention' ? (t.mention?.page?.id ?? t.mention?.database?.id) : undefined;
      if (mentioned) core = `[${core}](${snapshotPageLink(mentioned)})`;
      else {
        const url = t.text?.link?.url ?? t.href ?? undefined;
        if (url && t.type === 'text') core = /^https?:|^mailto:/i.test(url) ? `[${core}](${linkDestination(url)})` : notionLink(url, core);
      }
      text = lead + core + trail;
      return text;
    })
    .join('');

  function notionLink(url: string, label: string): string {
    // Links between pages of the workspace come as "/<id>" or a notion.so address.
    const id = url.replace(/-/g, '').match(/([0-9a-f]{32})(?:[?#].*)?$/i)?.[1];
    if (!id) return label;
    const dashed = `${id.slice(0, 8)}-${id.slice(8, 12)}-${id.slice(12, 16)}-${id.slice(16, 20)}-${id.slice(20)}`.toLowerCase();
    return ctx.titles.has(dashed) ? `[${label}](${snapshotPageLink(dashed)})` : label;
  }
}

function escapeText(text: string): string {
  return text.replace(/([\\`*_[\]~<])/g, '\\$1');
}

function escapeLabel(text: string): string {
  return text.replace(/([\\[\]])/g, '\\$1').replace(/\n/g, ' ');
}

function codeSpan(text: string): string {
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((m) => m.length));
  const fence = '`'.repeat(longest + 1);
  return fence.length > 1 || text.startsWith(' ') || text.endsWith(' ') ? `${fence} ${text} ${fence}` : `${fence}${text}${fence}`;
}

function linkDestination(url: string): string {
  return /[\s()<>]/.test(url) ? `<${url.replace(/[<>]/g, encodeURIComponent)}>` : url;
}

function cell(text: string): string {
  return text.replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/\n+/g, ' ');
}

function capital(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}
