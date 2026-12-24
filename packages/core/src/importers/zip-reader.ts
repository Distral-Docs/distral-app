import { crc32, inflateRawSync } from 'node:zlib';
import { ValidationError } from '@distral/shared';
import { normalizeSourcePath } from './source-tree.js';

/**
 * Reads the ZIP files that Notion, Confluence, Google Drive, Obsidian users
 * and every other tool hand out as "export".
 *
 * An export comes from someone else's tool and is opened on the server, so
 * the reader treats it as hostile:
 *
 * - Names are cleaned before use. Absolute paths, `..`, drive letters and NUL
 *   bytes are refused, so no entry can point outside the import.
 * - Symlinks are skipped, never followed.
 * - Every entry is inflated with a hard cap at its declared size, and the
 *   whole archive with a cap on the total, so a ZIP bomb stops at the limit
 *   instead of filling memory.
 * - CRCs are checked, so a damaged download fails clearly instead of
 *   importing half a page.
 *
 * Classic ZIP and ZIP64 (exports over 4 GB, or with more than 65,535 files)
 * are both read. Only "stored" and "deflate" entries are supported; those are
 * what every tool above writes.
 */

export interface ZipLimits {
  /** Most files read from one archive. */
  maxEntries: number;
  /** Most bytes after decompression, for the whole archive. */
  maxTotalBytes: number;
  /** Most bytes after decompression, for one file. */
  maxEntryBytes: number;
}

export const DEFAULT_ZIP_LIMITS: ZipLimits = {
  maxEntries: 50_000,
  maxTotalBytes: 2 * 1024 * 1024 * 1024,
  maxEntryBytes: 512 * 1024 * 1024,
};

export interface ZipEntry {
  /** Cleaned path inside the archive, with `/` separators. */
  path: string;
  data: Buffer;
  /** Last-modified time stored in the archive, when it has a usable one. */
  modifiedAt?: string;
}

export interface ZipReadResult {
  entries: ZipEntry[];
  /** Entries left out, with why, in words for the person importing. */
  skipped: Array<{ path: string; reason: string }>;
}

const SIG_EOCD = 0x06054b50;
const SIG_EOCD64 = 0x06064b50;
const SIG_EOCD64_LOCATOR = 0x07064b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_LOCAL = 0x04034b50;

/** IBM PC code page 437, bytes 0x80-0xFF: the default for ZIP names without the UTF-8 flag. */
const CP437_HIGH =
  'ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜ¢£¥₧ƒáíóúñÑªº¿⌐¬½¼¡«»░▒▓│┤╡╢╖╕╣║╗╝╜╛┐└┴┬├─┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀αßΓπΣσµτΦΘΩδ∞φε∩≡±≥≤⌠⌡÷≈°∙·√ⁿ²■ ';

function decodeName(raw: Buffer, utf8Flag: boolean): string {
  if (utf8Flag) return raw.toString('utf8');
  // Many tools write UTF-8 without setting the flag. Use UTF-8 when the bytes are valid UTF-8.
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(raw);
  } catch {
    let out = '';
    for (const byte of raw) out += byte < 0x80 ? String.fromCharCode(byte) : CP437_HIGH[byte - 0x80];
    return out;
  }
}

function dosDateTimeToIso(time: number, date: number): string | undefined {
  const year = ((date >> 9) & 0x7f) + 1980;
  const month = (date >> 5) & 0x0f;
  const day = date & 0x1f;
  if (month < 1 || month > 12 || day < 1 || year < 1981) return undefined;
  const d = new Date(
    Date.UTC(year, month - 1, day, (time >> 11) & 0x1f, (time >> 5) & 0x3f, (time & 0x1f) * 2),
  );
  return Number.isNaN(d.getTime()) ? undefined : d.toISOString();
}

function findEndOfCentralDirectory(buf: Buffer): number {
  // The record is 22 bytes plus a comment of at most 65,535 bytes, at the very end.
  const stop = Math.max(0, buf.length - 22 - 0xffff);
  for (let i = buf.length - 22; i >= stop; i -= 1) {
    if (buf.readUInt32LE(i) === SIG_EOCD) return i;
  }
  return -1;
}

function damaged(detail: string): ValidationError {
  return new ValidationError(`This file isn't a readable ZIP archive (${detail}). Download the export again and retry.`);
}

function readUInt64(buf: Buffer, at: number): number {
  const value = buf.readBigUInt64LE(at);
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw damaged('a size is out of range');
  return Number(value);
}

/** True when the buffer starts like a ZIP archive. */
export function looksLikeZip(buf: Uint8Array): boolean {
  return (
    buf.length >= 4 &&
    buf[0] === 0x50 &&
    buf[1] === 0x4b &&
    ((buf[2] === 0x03 && buf[3] === 0x04) || (buf[2] === 0x05 && buf[3] === 0x06))
  );
}

export function readZip(buf: Buffer, limits: ZipLimits = DEFAULT_ZIP_LIMITS): ZipReadResult {
  const eocd = findEndOfCentralDirectory(buf);
  if (eocd === -1) throw damaged('no end-of-archive record');

  let entryCount = buf.readUInt16LE(eocd + 10);
  let centralSize = buf.readUInt32LE(eocd + 12);
  let centralOffset = buf.readUInt32LE(eocd + 16);

  // ZIP64: the classic record holds 0xFFFF / 0xFFFFFFFF and points to a ZIP64 record.
  if (eocd >= 20 && buf.readUInt32LE(eocd - 20) === SIG_EOCD64_LOCATOR) {
    const eocd64 = readUInt64(buf, eocd - 20 + 8);
    if (eocd64 + 56 > buf.length || buf.readUInt32LE(eocd64) !== SIG_EOCD64) {
      throw damaged('broken ZIP64 record');
    }
    entryCount = readUInt64(buf, eocd64 + 32);
    centralSize = readUInt64(buf, eocd64 + 40);
    centralOffset = readUInt64(buf, eocd64 + 48);
  }

  if (centralOffset + centralSize > buf.length) throw damaged('the file list is cut off');
  if (entryCount > limits.maxEntries) {
    throw new ValidationError(
      `This export has ${entryCount} files; an import reads at most ${limits.maxEntries}. Export a smaller part, such as one space or one top-level page.`,
    );
  }

  const entries: ZipEntry[] = [];
  const skipped: ZipReadResult['skipped'] = [];
  const seen = new Set<string>();
  let total = 0;
  let pos = centralOffset;

  for (let n = 0; n < entryCount; n += 1) {
    if (pos + 46 > buf.length || buf.readUInt32LE(pos) !== SIG_CENTRAL) throw damaged('a file entry is broken');
    const versionMadeBy = buf.readUInt16LE(pos + 4);
    const flags = buf.readUInt16LE(pos + 8);
    const method = buf.readUInt16LE(pos + 10);
    const time = buf.readUInt16LE(pos + 12);
    const date = buf.readUInt16LE(pos + 14);
    const expectedCrc = buf.readUInt32LE(pos + 16);
    let compressedSize = buf.readUInt32LE(pos + 20);
    let size = buf.readUInt32LE(pos + 24);
    const nameLen = buf.readUInt16LE(pos + 28);
    const extraLen = buf.readUInt16LE(pos + 30);
    const commentLen = buf.readUInt16LE(pos + 32);
    const externalAttrs = buf.readUInt32LE(pos + 38);
    let localOffset = buf.readUInt32LE(pos + 42);
    const nameStart = pos + 46;
    const extraStart = nameStart + nameLen;
    const next = extraStart + extraLen + commentLen;
    if (next > buf.length) throw damaged('a file entry is cut off');

    // ZIP64 extra field: the 64-bit values appear in this order, only for fields set to 0xFFFFFFFF.
    for (let x = extraStart; x + 4 <= extraStart + extraLen; ) {
      const id = buf.readUInt16LE(x);
      const len = buf.readUInt16LE(x + 2);
      if (id === 0x0001) {
        let at = x + 4;
        if (size === 0xffffffff && at + 8 <= x + 4 + len) (size = readUInt64(buf, at)), (at += 8);
        if (compressedSize === 0xffffffff && at + 8 <= x + 4 + len) (compressedSize = readUInt64(buf, at)), (at += 8);
        if (localOffset === 0xffffffff && at + 8 <= x + 4 + len) localOffset = readUInt64(buf, at);
      }
      x += 4 + len;
    }

    const rawName = decodeName(buf.subarray(nameStart, extraStart), (flags & 0x0800) !== 0);
    pos = next;

    if (rawName.endsWith('/') || rawName.endsWith('\\')) continue; // folder entry
    const madeOnUnix = versionMadeBy >> 8 === 3;
    if (madeOnUnix && ((externalAttrs >>> 16) & 0o170000) === 0o120000) {
      skipped.push({ path: rawName, reason: 'Symbolic link, left out.' });
      continue;
    }
    const path = normalizeSourcePath(rawName);
    if (!path) {
      skipped.push({ path: rawName, reason: 'Unsafe file name, left out.' });
      continue;
    }
    if (seen.has(path)) {
      skipped.push({ path, reason: 'Appears twice in the archive; the first copy was used.' });
      continue;
    }
    if ((flags & 0x0001) !== 0) {
      skipped.push({ path, reason: 'Encrypted, so it could not be read. Export without a password.' });
      continue;
    }
    if (method !== 0 && method !== 8) {
      skipped.push({ path, reason: `Compressed with an unsupported method (${method}).` });
      continue;
    }
    if (size > limits.maxEntryBytes) {
      skipped.push({ path, reason: `Larger than ${Math.round(limits.maxEntryBytes / 1024 / 1024)} MB, left out.` });
      continue;
    }
    if (total + size > limits.maxTotalBytes) {
      throw new ValidationError(
        `This export unpacks to more than ${Math.round(limits.maxTotalBytes / 1024 / 1024)} MB. Export a smaller part, such as one space or one top-level page.`,
      );
    }

    if (localOffset + 30 > buf.length || buf.readUInt32LE(localOffset) !== SIG_LOCAL) {
      throw damaged(`the entry for ${path} is broken`);
    }
    const dataStart = localOffset + 30 + buf.readUInt16LE(localOffset + 26) + buf.readUInt16LE(localOffset + 28);
    if (dataStart + compressedSize > buf.length) throw damaged(`${path} is cut off`);
    const payload = buf.subarray(dataStart, dataStart + compressedSize);

    let data: Buffer;
    if (method === 0) {
      if (compressedSize !== size) throw damaged(`${path} has inconsistent sizes`);
      data = Buffer.from(payload);
    } else {
      try {
        // One byte over the declared size: a file that inflates past it is lying about its size.
        data = inflateRawSync(payload, { maxOutputLength: Math.max(1, size + 1) });
      } catch {
        throw damaged(`${path} could not be decompressed`);
      }
      if (data.length !== size) throw damaged(`${path} is not the size its entry says`);
    }
    if ((crc32(data) >>> 0) !== expectedCrc) throw damaged(`${path} failed its checksum`);

    total += data.length;
    seen.add(path);
    const modifiedAt = dosDateTimeToIso(time, date);
    entries.push({ path, data, ...(modifiedAt ? { modifiedAt } : {}) });
  }

  return { entries, skipped };
}
