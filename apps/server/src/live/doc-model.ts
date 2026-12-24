import * as Y from 'yjs';

/**
 * The shape of a page's live document. The body is Markdown, as Git stores it, minus the leading
 * `# Title` line, which the editor shows as the title field (the same split the web editor makes).
 * The other editor fields are plain values in `meta`; the last writer wins per field.
 */
export const BODY = 'body';
export const META = 'meta';

export interface LiveMeta {
  title: string;
  /** Whether the stored page starts with a `# Title` heading the title field stands in for. */
  has_title_heading: boolean;
  page_type: string;
  status: string;
  tags: string[];
}

export interface LiveSnapshot {
  body: string;
  meta: LiveMeta;
}

export function splitTitleHeading(markdown: string): { body: string; hasHeading: boolean; heading: string | null } {
  const m = markdown.match(/^\s*#[ \t]+([^\r\n]*)(?:\r?\n|$)/);
  if (!m) return { body: markdown, hasHeading: false, heading: null };
  return {
    body: markdown.slice(m[0].length).replace(/^(?:[ \t]*\r?\n)+/, ''),
    hasHeading: true,
    heading: m[1]!.replace(/\s+#+\s*$/, '').trim(),
  };
}

export function withTitleHeading(title: string, body: string): string {
  const rest = body.replace(/^\s+/, '');
  return rest ? `# ${title.trim()}\n\n${rest}` : `# ${title.trim()}\n`;
}

/** Live fields from a page as read from Git. */
export function snapshotFromPage(page: {
  content_markdown: string;
  frontmatter: { title: string; page_type: string; status: string; tags: string[] };
}): LiveSnapshot {
  const split = splitTitleHeading(page.content_markdown);
  return {
    body: split.body,
    meta: {
      title: page.frontmatter.title,
      has_title_heading: split.hasHeading,
      page_type: page.frontmatter.page_type,
      status: page.frontmatter.status,
      tags: [...page.frontmatter.tags],
    },
  };
}

/** The Markdown a snapshot stands for, as it would be written to Git. */
export function markdownOf(snapshot: LiveSnapshot): string {
  return snapshot.meta.has_title_heading ? withTitleHeading(snapshot.meta.title, snapshot.body) : snapshot.body;
}

export function readSnapshot(doc: Y.Doc): LiveSnapshot {
  const meta = doc.getMap<unknown>(META);
  const tags = meta.get('tags');
  return {
    body: doc.getText(BODY).toString(),
    meta: {
      title: String(meta.get('title') ?? ''),
      has_title_heading: meta.get('has_title_heading') !== false,
      page_type: String(meta.get('page_type') ?? 'note'),
      status: String(meta.get('status') ?? 'active'),
      tags: Array.isArray(tags) ? tags.map(String) : [],
    },
  };
}

export function sameSnapshot(a: LiveSnapshot, b: LiveSnapshot): boolean {
  return (
    a.body === b.body &&
    a.meta.title === b.meta.title &&
    a.meta.has_title_heading === b.meta.has_title_heading &&
    a.meta.page_type === b.meta.page_type &&
    a.meta.status === b.meta.status &&
    a.meta.tags.length === b.meta.tags.length &&
    a.meta.tags.every((t, i) => t === b.meta.tags[i])
  );
}

/**
 * The smallest single splice that turns `from` into `to`: common prefix and suffix kept, the
 * middle replaced. Keeps other people's cursors and concurrent edits outside the changed span.
 */
export function textSplice(from: string, to: string): { index: number; remove: number; insert: string } | null {
  if (from === to) return null;
  let start = 0;
  const max = Math.min(from.length, to.length);
  while (start < max && from.charCodeAt(start) === to.charCodeAt(start)) start++;
  // Don't split a surrogate pair.
  if (start > 0 && start < from.length && isLowSurrogate(from.charCodeAt(start))) start--;
  let endFrom = from.length;
  let endTo = to.length;
  while (endFrom > start && endTo > start && from.charCodeAt(endFrom - 1) === to.charCodeAt(endTo - 1)) {
    endFrom--;
    endTo--;
  }
  if (endFrom < from.length && isLowSurrogate(from.charCodeAt(endFrom))) {
    endFrom++;
    endTo++;
  }
  return { index: start, remove: endFrom - start, insert: to.slice(start, endTo) };
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}

/** Writes a snapshot into a document as small edits, in one transaction. */
export function applySnapshot(doc: Y.Doc, next: LiveSnapshot, origin: unknown): void {
  doc.transact(() => {
    const text = doc.getText(BODY);
    const splice = textSplice(text.toString(), next.body);
    if (splice) {
      if (splice.remove > 0) text.delete(splice.index, splice.remove);
      if (splice.insert) text.insert(splice.index, splice.insert);
    }
    const meta = doc.getMap<unknown>(META);
    const current = readSnapshot(doc).meta;
    if (meta.get('title') === undefined || current.title !== next.meta.title) meta.set('title', next.meta.title);
    if (meta.get('has_title_heading') === undefined || current.has_title_heading !== next.meta.has_title_heading) {
      meta.set('has_title_heading', next.meta.has_title_heading);
    }
    if (meta.get('page_type') === undefined || current.page_type !== next.meta.page_type) meta.set('page_type', next.meta.page_type);
    if (meta.get('status') === undefined || current.status !== next.meta.status) meta.set('status', next.meta.status);
    if (meta.get('tags') === undefined || current.tags.join('\u0000') !== next.meta.tags.join('\u0000')) {
      meta.set('tags', [...next.meta.tags]);
    }
  }, origin);
}
