import { readZip, type ZipLimits } from './zip-reader.js';
import { childElements, findAllXml, findXml, firstChild, parseXml, xmlText, type XmlElement } from './xml.js';
import { decodeText } from './source-tree.js';

/**
 * Word documents (.docx) to Markdown, for Google Docs (Takeout and
 * "Download → Microsoft Word") and Word files. Reads headings by style,
 * bulleted and numbered lists by their numbering, bold, italic, strikethrough,
 * code by monospace font, links, tables, line breaks and images, and the
 * document's title, author, last editor and dates.
 *
 * Images come back as files to upload, named after the document so two
 * documents' `image1.png` never clash. Anything else (comments, tracked
 * changes, text boxes, equations, footnotes) is counted for the report.
 */

export interface DocxResult {
  markdown: string;
  title?: string;
  author?: string;
  lastModifiedBy?: string;
  createdAt?: string;
  updatedAt?: string;
  /** Images used, with the path each was written as in the Markdown. */
  images: Array<{ path: string; data: Uint8Array }>;
  /** What couldn't come along, in words. */
  losses: string[];
}

const DOCX_LIMITS: ZipLimits = { maxEntries: 5000, maxTotalBytes: 512 * 1024 * 1024, maxEntryBytes: 128 * 1024 * 1024 };
const MONOSPACE = /^(courier|consolas|menlo|monaco|source code|roboto mono|fira (code|mono)|jetbrains mono|lucida console|ubuntu mono|inconsolata)/i;

interface Ctx {
  rels: Map<string, { target: string; external: boolean }>;
  media: Map<string, Uint8Array>;
  styles: Map<string, { name: string; basedOn?: string; mono?: boolean }>;
  listFormats: Map<string, string[]>; // numId -> numFmt per level
  imageBase: string;
  images: Array<{ path: string; data: Uint8Array }>;
  imageNames: Map<string, string>;
  losses: Map<string, number>;
  /** Rendering inside a table cell, where a pipe would end the cell. */
  inCell?: boolean;
}

export function convertDocx(data: Uint8Array, imageBase: string): DocxResult {
  const { entries } = readZip(Buffer.from(data.buffer, data.byteOffset, data.byteLength), DOCX_LIMITS);
  const file = (name: string) => entries.find((e) => e.path === name)?.data;
  const xml = (name: string) => {
    const d = file(name);
    return d ? parseXml(decodeText(d)) : undefined;
  };
  const document = xml('word/document.xml');
  if (!document) throw new Error('This .docx file has no document inside it.');

  const ctx: Ctx = {
    rels: new Map(),
    media: new Map(entries.filter((e) => e.path.startsWith('word/media/')).map((e) => [e.path, e.data])),
    styles: new Map(),
    listFormats: new Map(),
    imageBase,
    images: [],
    imageNames: new Map(),
    losses: new Map(),
  };

  for (const rel of findAllXml(xml('word/_rels/document.xml.rels') ?? parseXml(''), 'Relationship')) {
    const external = rel.attrs.TargetMode === 'External';
    const target = rel.attrs.Target ?? '';
    ctx.rels.set(rel.attrs.Id ?? '', { target: external ? target : `word/${target.replace(/^\/?word\//, '').replace(/^\.\//, '')}`, external });
  }
  for (const style of findAllXml(xml('word/styles.xml') ?? parseXml(''), 'w:style')) {
    const id = style.attrs['w:styleId'];
    if (!id) continue;
    const fonts = findXml(style, 'w:rFonts');
    ctx.styles.set(id, {
      name: (firstChild(style, 'w:name')?.attrs['w:val'] ?? id).toLowerCase(),
      ...(firstChild(style, 'w:basedOn')?.attrs['w:val'] ? { basedOn: firstChild(style, 'w:basedOn')!.attrs['w:val']! } : {}),
      ...(fonts && MONOSPACE.test(fonts.attrs['w:ascii'] ?? '') ? { mono: true } : {}),
    });
  }
  const numbering = xml('word/numbering.xml');
  if (numbering) {
    const abstract = new Map<string, string[]>();
    for (const a of findAllXml(numbering, 'w:abstractNum')) {
      const formats: string[] = [];
      for (const lvl of childElements(a, 'w:lvl')) {
        formats[Number(lvl.attrs['w:ilvl'] ?? 0)] = firstChild(lvl, 'w:numFmt')?.attrs['w:val'] ?? 'bullet';
      }
      abstract.set(a.attrs['w:abstractNumId'] ?? '', formats);
    }
    for (const num of findAllXml(numbering, 'w:num')) {
      const abs = firstChild(num, 'w:abstractNumId')?.attrs['w:val'] ?? '';
      ctx.listFormats.set(num.attrs['w:numId'] ?? '', abstract.get(abs) ?? []);
    }
  }

  const body = findXml(document, 'w:body');
  const blocks = body ? renderBlocks(childElements(body), ctx) : [];
  const markdown = blocks.join('\n\n').replace(/\n{3,}/g, '\n\n').trim();

  const core = xml('docProps/core.xml');
  const meta = (name: string) => {
    const el = core ? findXml(core, name) : undefined;
    const value = el ? xmlText(el).trim() : '';
    return value || undefined;
  };
  const iso = (v?: string) => {
    const d = v ? new Date(v) : null;
    return d && !Number.isNaN(d.getTime()) ? d.toISOString() : undefined;
  };

  const result: DocxResult = { markdown, images: ctx.images, losses: [] };
  const title = meta('dc:title');
  if (title) result.title = title;
  const author = meta('dc:creator');
  if (author) result.author = author;
  const lastBy = meta('cp:lastModifiedBy');
  if (lastBy) result.lastModifiedBy = lastBy;
  const created = iso(meta('dcterms:created'));
  if (created) result.createdAt = created;
  const modified = iso(meta('dcterms:modified'));
  if (modified) result.updatedAt = modified;

  if (findXml(document, 'w:commentReference') || file('word/comments.xml')) ctx.losses.set('comments', 1);
  if (findXml(document, 'w:footnoteReference')) ctx.losses.set('footnotes', findAllXml(document, 'w:footnoteReference').length);
  if (findXml(document, 'w:ins') || findXml(document, 'w:del')) ctx.losses.set('tracked changes', 1);
  for (const [what, n] of ctx.losses) {
    if (what === 'comments') result.losses.push('Its comments were not imported.');
    else if (what === 'tracked changes') result.losses.push('It has tracked changes; the document was imported as if all changes were accepted.');
    else result.losses.push(`${n} ${what} could not be brought along.`);
  }
  return result;
}

function styleName(ctx: Ctx, id: string | undefined): string {
  return id ? (ctx.styles.get(id)?.name ?? id.toLowerCase()) : '';
}

function headingLevel(ctx: Ctx, styleId: string | undefined): number | null {
  let id = styleId;
  for (let hops = 0; id && hops < 5; hops += 1) {
    const name = styleName(ctx, id);
    if (name === 'title') return 1;
    const m = name.match(/^heading\s*(\d)$/) ?? id.match(/^Heading(\d)$/);
    if (m) return Math.min(6, Number(m[1]));
    id = ctx.styles.get(id)?.basedOn;
  }
  return null;
}

function renderBlocks(nodes: XmlElement[], ctx: Ctx): string[] {
  const out: string[] = [];
  let list: string[] = [];
  let listId: string | null = null;
  const counters = new Map<string, number>();
  const flushList = () => {
    if (list.length) out.push(list.join('\n'));
    list = [];
    listId = null;
  };
  for (const node of nodes) {
    if (node.name === 'w:p') {
      const pPr = firstChild(node, 'w:pPr');
      const styleId = pPr ? firstChild(pPr, 'w:pStyle')?.attrs['w:val'] : undefined;
      const numPr = pPr ? firstChild(pPr, 'w:numPr') : undefined;
      const text = renderRuns(node, ctx).trim();
      const numId = numPr ? firstChild(numPr, 'w:numId')?.attrs['w:val'] : undefined;
      if (numId && numId !== '0') {
        if (listId !== null && listId !== numId) flushList();
        listId = numId;
        const level = Number(numPr ? (firstChild(numPr, 'w:ilvl')?.attrs['w:val'] ?? 0) : 0);
        const format = ctx.listFormats.get(numId)?.[level] ?? 'bullet';
        const key = `${numId}:${level}`;
        const n = (counters.get(key) ?? 0) + 1;
        counters.set(key, n);
        for (const k of counters.keys()) if (k.startsWith(`${numId}:`) && Number(k.split(':')[1]) > level) counters.delete(k);
        const marker = format === 'bullet' || format === 'none' ? '-' : `${n}.`;
        if (text) list.push(`${'   '.repeat(level)}${marker} ${text}`);
        continue;
      }
      flushList();
      if (!text) continue;
      const level = headingLevel(ctx, styleId);
      const name = styleName(ctx, styleId);
      if (level) out.push(`${'#'.repeat(level)} ${text.replace(/\n+/g, ' ')}`);
      else if (name === 'subtitle') out.push(`*${text}*`);
      else if (/quote/.test(name)) out.push(text.split('\n').map((l) => `> ${l}`).join('\n'));
      else if (styleId && ctx.styles.get(styleId)?.mono) out.push(`\`\`\`\n${xmlText(node).trimEnd()}\n\`\`\``);
      else out.push(text);
    } else if (node.name === 'w:tbl') {
      flushList();
      out.push(renderTable(node, ctx));
    } else if (node.name === 'w:sdt') {
      // Content controls (Google's and Word's tables of contents, form fields) hold ordinary blocks.
      const content = firstChild(node, 'w:sdtContent');
      if (content) {
        flushList();
        out.push(...renderBlocks(childElements(content), ctx));
      }
    }
  }
  flushList();
  return out;
}

function renderTable(tbl: XmlElement, outer: Ctx): string {
  const ctx: Ctx = { ...outer, inCell: true };
  const rows = childElements(tbl, 'w:tr').map((tr) =>
    childElements(tr, 'w:tc').map((tc) =>
      childElements(tc, 'w:p')
        .map((p) => renderRuns(p, ctx).trim())
        .filter(Boolean)
        .join('<br>')
        .replace(/\n/g, ' '),
    ),
  );
  if (!rows.length) return '';
  const width = Math.max(...rows.map((r) => r.length));
  const pad = (r: string[]) => [...r, ...Array(width - r.length).fill('')];
  const [head, ...rest] = rows;
  return [
    `| ${pad(head!).join(' | ')} |`,
    `| ${Array(width).fill('---').join(' | ')} |`,
    ...rest.map((r) => `| ${pad(r).join(' | ')} |`),
  ].join('\n');
}

function renderRuns(p: XmlElement, ctx: Ctx): string {
  let out = '';
  for (const child of childElements(p)) {
    if (child.name === 'w:r') out += renderRun(child, ctx);
    else if (child.name === 'w:hyperlink') {
      const inner = childElements(child, 'w:r').map((r) => renderRun(r, ctx)).join('');
      const rel = child.attrs['r:id'] ? ctx.rels.get(child.attrs['r:id']) : undefined;
      // Links inside the document (to a bookmark) keep only their text.
      out += rel?.external && /^(https?|mailto):/i.test(rel.target) ? `[${inner.trim() || rel.target}](${unwrapGoogleRedirect(rel.target)})` : inner;
    } else if (child.name === 'w:ins' || child.name === 'w:smartTag' || child.name === 'w:sdt' || child.name === 'w:fldSimple') {
      const content = child.name === 'w:sdt' ? firstChild(child, 'w:sdtContent') : child;
      if (content) out += renderRuns(content, ctx);
    }
    // w:del (deleted text), w:bookmarkStart/End, w:proofErr: nothing to show.
  }
  return out;
}

function renderRun(r: XmlElement, ctx: Ctx): string {
  const rPr = firstChild(r, 'w:rPr');
  const on = (name: string) => {
    const el = rPr ? firstChild(rPr, name) : undefined;
    return !!el && el.attrs['w:val'] !== '0' && el.attrs['w:val'] !== 'false';
  };
  const font = rPr ? firstChild(rPr, 'w:rFonts')?.attrs['w:ascii'] : undefined;
  const runStyle = rPr ? firstChild(rPr, 'w:rStyle')?.attrs['w:val'] : undefined;
  const mono = (font && MONOSPACE.test(font)) || (runStyle && ctx.styles.get(runStyle)?.mono);

  let text = '';
  for (const c of childElements(r)) {
    if (c.name === 'w:t') text += xmlText(c);
    else if (c.name === 'w:tab') text += '\t';
    else if (c.name === 'w:br' || c.name === 'w:cr') text += c.attrs['w:type'] === 'page' ? '' : '  \n';
    else if (c.name === 'w:drawing' || c.name === 'w:pict') text += renderImage(c, ctx);
  }
  if (!text.trim() || text.startsWith('![')) return text;
  if (mono) {
    // Backslashes are literal inside a code span; only a pipe in a table cell needs one.
    const code = text.replace(/`/g, "'");
    return `\`${ctx.inCell ? code.split('|').join('\\|') : code}\``;
  }
  const lead = text.match(/^\s*/)![0];
  const trail = text.match(/\s*$/)![0];
  let core = text.trim().replace(ctx.inCell ? /([\\*_~|])/g : /([\\*_~])/g, '\\$1');
  if (on('w:strike') || on('w:dstrike')) core = `~~${core}~~`;
  if (on('w:i')) core = `*${core}*`;
  if (on('w:b')) core = `**${core}**`;
  return lead + core + trail;
}

function renderImage(drawing: XmlElement, ctx: Ctx): string {
  const blip = findXml(drawing, 'a:blip') ?? findXml(drawing, 'v:imagedata');
  const relId = blip?.attrs['r:embed'] ?? blip?.attrs['r:id'];
  const rel = relId ? ctx.rels.get(relId) : undefined;
  const alt = (findXml(drawing, 'wp:docPr')?.attrs.descr ?? findXml(drawing, 'wp:docPr')?.attrs.title ?? '').replace(/[\[\]\n]/g, ' ').trim();
  if (!rel) return '';
  if (rel.external) return /^https?:/i.test(rel.target) ? `![${alt}](${rel.target})` : '';
  let path = ctx.imageNames.get(rel.target);
  if (!path) {
    const data = ctx.media.get(rel.target);
    if (!data) return '';
    path = `${ctx.imageBase}/${rel.target.split('/').pop()}`;
    ctx.imageNames.set(rel.target, path);
    ctx.images.push({ path, data });
  }
  return `![${alt}](<${path}>)`;
}

/** Google Docs exports wrap every link in https://www.google.com/url?q=<real link>. */
export function unwrapGoogleRedirect(url: string): string {
  const m = url.match(/^https?:\/\/(?:www\.)?google\.com\/url\?(.*)$/i);
  if (!m) return url;
  const q = new URLSearchParams(m[1]).get('q');
  return q && /^(https?|mailto):/i.test(q) ? q : url;
}
