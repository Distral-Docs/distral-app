/**
 * The files of one export, as a flat list of paths. Every importer reads from
 * this, whether the export came as a ZIP, a folder on disk or files picked in
 * the browser, so a source never touches the file system itself.
 */

export interface SourceFile {
  /** Path inside the export, `/`-separated, never absolute, never with `..`. */
  path: string;
  data: Uint8Array;
  /** Last-modified time from the archive or the disk, when known. */
  modifiedAt?: string;
}

export class SourceTree {
  private readonly byPath = new Map<string, SourceFile>();
  private readonly byLowerPath = new Map<string, SourceFile>();

  constructor(files: Iterable<SourceFile>) {
    for (const file of files) {
      if (this.byPath.has(file.path)) continue;
      this.byPath.set(file.path, file);
      const lower = file.path.toLowerCase();
      if (!this.byLowerPath.has(lower)) this.byLowerPath.set(lower, file);
    }
  }

  get size(): number {
    return this.byPath.size;
  }

  files(): SourceFile[] {
    return [...this.byPath.values()].sort((a, b) => a.path.localeCompare(b.path));
  }

  get(path: string): SourceFile | undefined {
    return this.byPath.get(path) ?? this.byLowerPath.get(path.toLowerCase());
  }

  has(path: string): boolean {
    return this.get(path) !== undefined;
  }

  text(path: string): string | undefined {
    const file = this.get(path);
    return file ? decodeText(file.data) : undefined;
  }

  /**
   * The tree without a single folder that wraps everything, as many exports
   * have ("My Vault/...", "Export-1a2b/..."). Returns the folder name too.
   */
  unwrapped(): { tree: SourceTree; wrapper: string | null } {
    const files = this.files();
    if (files.length === 0) return { tree: this, wrapper: null };
    const first = files[0]!.path.split('/')[0]!;
    if (!files.every((f) => f.path.startsWith(`${first}/`))) return { tree: this, wrapper: null };
    return {
      tree: new SourceTree(files.map((f) => ({ ...f, path: f.path.slice(first.length + 1) }))),
      wrapper: first,
    };
  }
}

/** Decodes text files as UTF-8, dropping a byte-order mark; UTF-16 files are decoded too. */
export function decodeText(data: Uint8Array): string {
  if (data.length >= 2 && data[0] === 0xff && data[1] === 0xfe) return new TextDecoder('utf-16le').decode(data.subarray(2));
  if (data.length >= 2 && data[0] === 0xfe && data[1] === 0xff) return new TextDecoder('utf-16be').decode(data.subarray(2));
  const text = new TextDecoder('utf-8').decode(data);
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

/**
 * Cleans a path from an archive or a browser folder pick. Returns null for a
 * path that could escape the import (absolute, drive letter, `..`, NUL).
 */
export function normalizeSourcePath(raw: string): string | null {
  if (!raw || raw.includes('\0')) return null;
  const slashed = raw.replace(/\\/g, '/');
  if (slashed.startsWith('/') || /^[a-zA-Z]:/.test(slashed)) return null;
  const segments = slashed.split('/').filter((s) => s !== '' && s !== '.');
  if (segments.length === 0 || segments.some((s) => s === '..')) return null;
  return segments.join('/');
}

export function extname(path: string): string {
  const base = basename(path);
  const dot = base.lastIndexOf('.');
  return dot <= 0 ? '' : base.slice(dot).toLowerCase();
}

export function basename(path: string): string {
  const slash = path.lastIndexOf('/');
  return slash === -1 ? path : path.slice(slash + 1);
}

export function dirname(path: string): string {
  const slash = path.lastIndexOf('/');
  return slash === -1 ? '' : path.slice(0, slash);
}

export function stripExtension(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot <= 0 ? name : name.slice(0, dot);
}

/** Joins a link written inside `fromDir` with that folder, resolving `./` and `../`. Null if it leaves the export. */
export function resolveRelative(fromDir: string, target: string): string | null {
  const parts = fromDir ? fromDir.split('/') : [];
  for (const seg of target.split('/')) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') {
      if (parts.length === 0) return null;
      parts.pop();
    } else {
      parts.push(seg);
    }
  }
  return parts.length ? parts.join('/') : null;
}
