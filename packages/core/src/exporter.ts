import { deflateRaw } from 'node:zlib';
import { promisify } from 'node:util';
import { matchLeadingH1, normalizeAssetPath, ValidationError, type PageFrontmatter } from '@distral/shared';

const deflateRawAsync = promisify(deflateRaw);

/** Largest total of uncompressed page and image bytes one export may hold. */
export const MAX_EXPORT_BYTES = 256 * 1024 * 1024;
/** Classic ZIP (no ZIP64) limits: entry count is a UInt16, sizes and offsets are UInt32. */
const ZIP_MAX_ENTRIES = 0xffff;
const ZIP_MAX_UINT32 = 0xffffffff;

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = CRC_TABLE[(crc ^ buf[i]!) & 0xff]! ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function toDosTimeDate(date: Date): { dosTime: number; dosDate: number } {
  const year = Math.max(1980, date.getUTCFullYear());
  const month = date.getUTCMonth() + 1;
  const day = date.getUTCDate();
  const hours = date.getUTCHours();
  const mins = date.getUTCMinutes();
  const secs = Math.floor(date.getUTCSeconds() / 2);

  const dosTime = (hours << 11) | (mins << 5) | secs;
  const dosDate = ((year - 1980) << 9) | (month << 5) | day;
  return { dosTime, dosDate };
}

const ALREADY_COMPRESSED_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.zip', '.gz']);

export interface ZipEntryInput {
  name: string;
  data: Buffer;
  mtime?: Date;
}

/**
 * Pure-Node standard PKZIP writer using built-in `zlib.deflateRaw` (off the event loop).
 * Avoids extra external dependencies and sets UTF-8 filename flag (bit 11).
 * Writes classic ZIP only, so it refuses archives that would overflow the
 * 16-bit entry count or the 32-bit size and offset fields instead of writing a corrupt file.
 */
export async function buildZipArchive(entries: ZipEntryInput[]): Promise<Buffer> {
  if (entries.length > ZIP_MAX_ENTRIES) {
    throw new ValidationError(
      `Export has ${entries.length} files; a ZIP export holds at most ${ZIP_MAX_ENTRIES}. Export one space at a time.`,
    );
  }
  const localChunks: Buffer[] = [];
  const centralChunks: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const cleanName = entry.name.replace(/\\/g, '/').replace(/^\/+/, '');
    const nameBuf = Buffer.from(cleanName, 'utf8');
    const rawData = entry.data;
    if (nameBuf.length > 0xffff) {
      throw new ValidationError(`File name too long for a ZIP entry: ${cleanName.slice(0, 80)}…`);
    }
    if (rawData.length >= ZIP_MAX_UINT32) {
      throw new ValidationError(`File too large for a ZIP export: ${cleanName}`);
    }
    const rawCrc = crc32(rawData);

    const lower = cleanName.toLowerCase();
    const dot = lower.lastIndexOf('.');
    const ext = dot === -1 ? '' : lower.slice(dot);
    const shouldStore = ALREADY_COMPRESSED_EXTS.has(ext) || rawData.length < 32;

    let method = 0;
    let payload = rawData;
    if (!shouldStore) {
      const deflated = await deflateRawAsync(rawData);
      if (deflated.length < rawData.length) {
        method = 8;
        payload = deflated;
      }
    }

    const { dosTime, dosDate } = toDosTimeDate(entry.mtime ?? new Date());
    const flags = 0x0800; // UTF-8 filename

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4); // version needed 2.0
    localHeader.writeUInt16LE(flags, 6);
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt16LE(dosTime, 10);
    localHeader.writeUInt16LE(dosDate, 12);
    localHeader.writeUInt32LE(rawCrc, 14);
    localHeader.writeUInt32LE(payload.length, 18);
    localHeader.writeUInt32LE(rawData.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28); // extra len

    localChunks.push(localHeader, nameBuf, payload);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4); // version made by
    centralHeader.writeUInt16LE(20, 6); // version needed
    centralHeader.writeUInt16LE(flags, 8);
    centralHeader.writeUInt16LE(method, 10);
    centralHeader.writeUInt16LE(dosTime, 12);
    centralHeader.writeUInt16LE(dosDate, 14);
    centralHeader.writeUInt32LE(rawCrc, 16);
    centralHeader.writeUInt32LE(payload.length, 20);
    centralHeader.writeUInt32LE(rawData.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30); // extra len
    centralHeader.writeUInt16LE(0, 32); // comment len
    centralHeader.writeUInt16LE(0, 34); // disk start
    centralHeader.writeUInt16LE(0, 36); // internal attrs
    centralHeader.writeUInt32LE(0, 38); // external attrs
    centralHeader.writeUInt32LE(offset, 42);

    centralChunks.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + payload.length;
    if (offset >= ZIP_MAX_UINT32) {
      throw new ValidationError('Export is larger than 4 GB, which a ZIP export cannot hold. Export one space at a time.');
    }
  }

  const centralDir = Buffer.concat(centralChunks);
  if (offset + centralDir.length >= ZIP_MAX_UINT32) {
    throw new ValidationError('Export is larger than 4 GB, which a ZIP export cannot hold. Export one space at a time.');
  }
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localChunks, centralDir, eocd]);
}

export interface AssetUrlOptions {
  /**
   * This server's base URLs (scheme, host, port and any path prefix, such as
   * `https://cloud.distral.app/w/acme`). Absolute `<base>/api/assets/` URLs count as this
   * server's images; absolute URLs anywhere else are left alone. When omitted, any
   * origin counts.
   */
  origins?: string[];
}

/**
 * Finds image references in Markdown: `/api/assets/...` (optionally with an origin),
 * and bare `assets/...` used as a Markdown link target or an `<img src>`.
 */
const ASSET_URL_REGEX =
  /(https?:\/\/[^/\s"'()<>]+(?:\/[A-Za-z0-9._~-]+)*)?\/api\/(assets\/[^\s"'()<>]+)|(?<=\]\(\s*|\bsrc=["'])(assets\/[^\s"'()<>]+)/gi;

/**
 * "https://Host/w/acme/" → "https://host/w/acme". A server under a path prefix (a Distral Cloud
 * workspace) serves its images at `<origin><prefix>/api/assets/...`, so the prefix is part of
 * what identifies this server.
 */
function serverBaseOf(url: string): string | null {
  try {
    const parsed = new URL(url);
    return `${parsed.origin.toLowerCase()}${parsed.pathname.replace(/\/+$/, '')}`;
  } catch {
    return null;
  }
}

/**
 * Calls `replace` for every image reference that points at a Distral asset and
 * substitutes its return value (or leaves the text unchanged when it returns null).
 * Extraction and rewriting both go through this, so they always agree on what counts.
 */
export function mapAssetUrls(
  markdown: string,
  replace: (assetPath: string) => string | null,
  options?: AssetUrlOptions,
): string {
  const origins = options?.origins
    ?.map((o) => serverBaseOf(o))
    .filter((o): o is string => o !== null);
  return markdown.replace(
    ASSET_URL_REGEX,
    (match: string, origin: string | undefined, apiPath: string | undefined, barePath: string | undefined) => {
      if (origin && origins && !origins.includes(serverBaseOf(origin) ?? '')) return match;
      const candidate = apiPath ?? barePath;
      if (!candidate) return match;
      let assetPath: string;
      try {
        assetPath = normalizeAssetPath(candidate);
      } catch {
        return match;
      }
      const next = replace(assetPath);
      return next ?? match;
    },
  );
}

/**
 * Extracts normalized `assets/<workspace>/<file>` paths referenced in Markdown.
 */
export function extractReferencedAssetPaths(markdown: string, options?: AssetUrlOptions): string[] {
  const found = new Set<string>();
  mapAssetUrls(
    markdown,
    (assetPath) => {
      found.add(assetPath);
      return null;
    },
    options,
  );
  return [...found];
}

/**
 * Rewrites asset URLs in exported Markdown files to relative paths pointing to
 * the top-level `assets/` folder in an exported ZIP archive.
 */
export function rewriteAssetUrlsForExport(
  markdown: string,
  pagePath: string,
  options?: AssetUrlOptions,
): string {
  const depth = Math.max(0, pagePath.split('/').length - 1);
  const relPrefix = depth > 0 ? '../'.repeat(depth) : '';
  return mapAssetUrls(markdown, (assetPath) => `${relPrefix}${assetPath}`, options);
}

/**
 * Rewrites asset URLs to absolute `https://host/api/assets/...` URLs, for exports
 * that leave the app as a single Markdown file with no images beside it.
 */
export function absolutizeAssetUrls(
  markdown: string,
  baseUrl: string,
  options?: AssetUrlOptions,
): string {
  const base = baseUrl.replace(/\/+$/, '');
  return mapAssetUrls(markdown, (assetPath) => `${base}/api/${assetPath}`, options);
}

export interface ExportablePageRecord {
  pagePath: string;
  raw: string;
  frontmatter: PageFrontmatter;
  body: string;
}

export function buildMarkdownBundle(pages: ExportablePageRecord[], bundleTitle: string): string {
  const lines: string[] = [
    `# ${bundleTitle}`,
    '',
    `Exported at: ${new Date().toISOString()}  `,
    `Pages included: ${pages.length}`,
    '',
    '## Table of Contents',
    '',
  ];

  pages.forEach((p, idx) => {
    const slugAnchor = p.frontmatter.title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '');
    lines.push(`${idx + 1}. [${p.frontmatter.title}](#${slugAnchor || `page-${idx + 1}`}) — \`${p.pagePath}\` (${p.frontmatter.status})`);
  });

  lines.push('');

  for (const p of pages) {
    lines.push('---', '');
    lines.push(`## ${p.frontmatter.title}`, '');
    const verifiedNote = p.frontmatter.verified_at
      ? `Verified ${p.frontmatter.verified_at.slice(0, 10)}${p.frontmatter.verified_by ? ` by ${p.frontmatter.verified_by}` : ''}`
      : `Updated ${p.frontmatter.updated_at.slice(0, 10)}`;
    lines.push(
      `> **Path:** \`${p.pagePath}\` · **Workspace:** \`${p.frontmatter.workspace}\` · **Type:** \`${p.frontmatter.page_type}\` · **Status:** \`${p.frontmatter.status}\` · **${verifiedNote}**`,
      '',
    );
    const h1 = matchLeadingH1(p.body, { manyNewlines: true });
    const cleanedBody = (h1 ? p.body.slice(h1.end) : p.body).trim();
    if (cleanedBody) {
      lines.push(cleanedBody, '');
    }
  }

  return `${lines.join('\n').trimEnd()}\n`;
}
