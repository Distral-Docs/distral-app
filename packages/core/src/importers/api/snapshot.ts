import { stringify as stringifyYaml } from 'yaml';
import { buildZipArchive } from '../../exporter.js';
import type { ImportIssue, ImportSource } from '../model.js';
import { SourceTree, dirname, type SourceFile } from '../source-tree.js';
import { readMarkdownFolder } from '../sources/markdown.js';

/**
 * What an API import fetched, written as a folder of Markdown pages with their
 * attachments and a manifest. The fetch (with the person's token) happens once;
 * the dry run and the import then read this snapshot like any export, and the
 * token is never stored.
 */
export const SNAPSHOT_MANIFEST = 'distral-import.json';
const PAGE_ROOT = 'pages';
const FILE_ROOT = 'files';
const PAGE_LINK = 'distral-snapshot:page:';
const FILE_LINK = 'distral-snapshot:file:';

interface Manifest {
  format: 'distral-api-snapshot';
  version: 1;
  source: string;
  sourceLabel: string;
  fetchedAt: string;
  pages: Record<string, { sourceUrl?: string; order?: number }>;
  issues: ImportIssue[];
}

export interface SnapshotPage {
  /** The source's own id, which links to this page use. */
  id: string;
  /** Id of the parent page, when it has one in the snapshot. */
  parentId?: string;
  title: string;
  markdown: string;
  createdAt?: string;
  updatedAt?: string;
  author?: string;
  tags?: string[];
  properties?: Record<string, string | number | boolean | string[]>;
  sourceUrl?: string;
  order?: number;
}

/** Link to another page of the snapshot, resolved once every page is in. */
export function snapshotPageLink(id: string): string {
  return `${PAGE_LINK}${encodeURIComponent(id)}`;
}

/** Link to a file added with `addFile`. */
export function snapshotFileLink(path: string): string {
  return `${FILE_LINK}${encodePath(path)}`;
}

export class SnapshotBuilder {
  private readonly pages = new Map<string, SnapshotPage>();
  private readonly files = new Map<string, Uint8Array>();
  readonly issues: ImportIssue[] = [];
  bytes = 0;

  constructor(
    readonly source: string,
    readonly sourceLabel: string,
  ) {}

  get pageCount(): number {
    return this.pages.size;
  }

  hasPage(id: string): boolean {
    return this.pages.has(id);
  }

  addPage(page: SnapshotPage): void {
    if (this.pages.has(page.id)) return;
    this.pages.set(page.id, page);
    this.bytes += page.markdown.length;
  }

  /** Places a page under another page of the snapshot, and among its siblings. */
  setParent(id: string, parentId: string | undefined, order?: number): void {
    const page = this.pages.get(id);
    if (!page) return;
    if (parentId && this.pages.has(parentId) && parentId !== id) page.parentId = parentId;
    if (order !== undefined) page.order = order;
  }

  /** Stores an attachment under the page it belongs to and returns its snapshot path. */
  addFile(ownerId: string, name: string, data: Uint8Array): string {
    const dir = `${FILE_ROOT}/${safeName(ownerId)}`;
    let file = `${dir}/${safeName(name) || 'file'}`;
    for (let n = 2; this.files.has(file); n += 1) file = `${dir}/${withSuffix(safeName(name) || 'file', n)}`;
    this.files.set(file, data);
    this.bytes += data.byteLength;
    return file;
  }

  issue(kind: ImportIssue['kind'], sourcePath: string, message: string): void {
    this.issues.push({ kind, sourcePath, message });
  }

  /** The snapshot as files: pages under `pages/` in their tree, attachments under `files/`. */
  build(): SourceFile[] {
    const paths = this.assignPaths();
    const out: SourceFile[] = [];
    const manifest: Manifest = {
      format: 'distral-api-snapshot',
      version: 1,
      source: this.source,
      sourceLabel: this.sourceLabel,
      fetchedAt: new Date().toISOString(),
      pages: {},
      issues: this.issues,
    };
    const encoder = new TextEncoder();
    for (const page of this.pages.values()) {
      const path = paths.get(page.id)!;
      const from = dirname(path);
      const body = page.markdown
        .replace(/\]\(<?distral-snapshot:page:([^)>\s]+)>?\)/g, (_m, id: string) => {
          const target = paths.get(decodeURIComponent(id));
          const original = this.pages.get(decodeURIComponent(id))?.sourceUrl;
          return target ? `](${linkTo(from, target)})` : original ? `](${original})` : `](#)`;
        })
        .replace(/\]\(<?distral-snapshot:file:([^)>\s]+)>?\)/g, (_m, file: string) => `](${linkTo(from, safeDecode(file))})`);
      const meta: Record<string, unknown> = { title: page.title };
      if (page.createdAt) meta.created = page.createdAt;
      if (page.updatedAt) meta.updated = page.updatedAt;
      if (page.author) meta.author = page.author;
      if (page.tags?.length) meta.tags = page.tags;
      if (page.properties && Object.keys(page.properties).length) meta.properties = page.properties;
      const text = `---\n${stringifyYaml(meta).trimEnd()}\n---\n\n${body.trim()}\n`;
      out.push({ path, data: encoder.encode(text) });
      manifest.pages[path] = {
        ...(page.sourceUrl ? { sourceUrl: page.sourceUrl } : {}),
        ...(page.order !== undefined ? { order: page.order } : {}),
      };
    }
    for (const [path, data] of this.files) out.push({ path, data });
    out.push({ path: SNAPSHOT_MANIFEST, data: encoder.encode(JSON.stringify(manifest, null, 2)) });
    return out;
  }

  async toZip(): Promise<Buffer> {
    return buildZipArchive(this.build().map((f) => ({ name: f.path, data: Buffer.from(f.data) })));
  }

  /** `pages/Parent/Child.md`, with children in a folder named like their parent. */
  private assignPaths(): Map<string, string> {
    const paths = new Map<string, string>();
    const taken = new Set<string>();
    const resolving = new Set<string>();
    const pathOf = (page: SnapshotPage): string => {
      const done = paths.get(page.id);
      if (done) return done;
      const parent = page.parentId && page.parentId !== page.id ? this.pages.get(page.parentId) : undefined;
      let dir = PAGE_ROOT;
      if (parent && !resolving.has(parent.id)) {
        resolving.add(page.id);
        dir = pathOf(parent).replace(/\.md$/, '');
        resolving.delete(page.id);
      }
      const base = safeName(page.title) || 'Untitled';
      let path = `${dir}/${base}.md`;
      for (let n = 2; taken.has(path.toLowerCase()); n += 1) path = `${dir}/${withSuffix(base, n)}.md`;
      taken.add(path.toLowerCase());
      paths.set(page.id, path);
      return path;
    };
    for (const page of this.pages.values()) pathOf(page);
    return paths;
  }
}

/** Reads a snapshot written by `SnapshotBuilder`, as the source it came from. */
export const apiSnapshotSource: ImportSource = {
  id: 'api-snapshot',
  label: 'Fetched with a token',
  hint: 'Pages fetched from Notion or Confluence with an API token.',
  detect(tree) {
    return readManifest(tree) ? 1 : 0;
  },
  read(tree) {
    const manifest = readManifest(tree);
    if (!manifest) throw new Error('This is not an API snapshot.');
    const order = new Map<string, number>();
    for (const [path, info] of Object.entries(manifest.pages)) if (info.order !== undefined) order.set(path, info.order);
    const exp = readMarkdownFolder(tree, {
      source: manifest.source,
      sourceLabel: manifest.sourceLabel,
      pageRoot: PAGE_ROOT,
      order,
      keepWrapper: true,
    });
    for (const page of exp.pages) {
      const url = manifest.pages[page.sourcePath]?.sourceUrl;
      if (url) page.sourceUrl = url;
    }
    exp.issues.unshift(...manifest.issues);
    exp.consumed = [...(exp.consumed ?? []), SNAPSHOT_MANIFEST];
    return exp;
  },
};

function readManifest(tree: SourceTree): Manifest | undefined {
  const text = tree.text(SNAPSHOT_MANIFEST);
  if (!text) return undefined;
  try {
    const m = JSON.parse(text) as Manifest;
    return m.format === 'distral-api-snapshot' && m.version === 1 && typeof m.source === 'string' ? m : undefined;
  } catch {
    return undefined;
  }
}

/** A file or folder name that is safe on every system and in a ZIP. */
export function safeName(name: string): string {
  return name
    .normalize('NFC')
    .replace(/[\u0000-\u001f\u007f/\\:*?"<>|#^[\]]+/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[\s.]+|[\s.]+$/g, '')
    .slice(0, 100)
    .trim();
}

function withSuffix(name: string, n: number): string {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? `${name.slice(0, dot)} ${n}${name.slice(dot)}` : `${name} ${n}`;
}

function encodePath(path: string): string {
  return path
    .split('/')
    .map((p) => encodeURIComponent(p).replace(/\(/g, '%28').replace(/\)/g, '%29'))
    .join('/');
}

function safeDecode(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

/** Relative, encoded link from a folder to a file in the snapshot. */
function linkTo(fromDir: string, target: string): string {
  const from = fromDir ? fromDir.split('/') : [];
  const to = target.split('/');
  let common = 0;
  while (common < from.length && common < to.length - 1 && from[common] === to[common]) common += 1;
  const parts = [...Array(from.length - common).fill('..'), ...to.slice(common)];
  return parts.map((p) => (p === '..' ? p : encodePath(p))).join('/');
}
