import { storageKey } from './base-path';
/**
 * Pure helpers behind the page editor: path checks, wikilink autocomplete,
 * word counts and the on-device draft that survives a closed tab.
 * Kept free of React so they can be unit tested.
 */

export type PathCheck = { ok: true; path: string } | { ok: false; error: string };

/**
 * Mirrors the server's `normalizeWikiPath` so the editor can show the final path,
 * and say what is wrong with it, before anything is sent.
 */
export function checkPagePath(input: string): PathCheck {
  let normalized = input.replace(/\\/g, '/').trim();
  if (!normalized) return { ok: false, error: 'Add a path, like wiki/default/topic.md.' };
  if (normalized.includes('\0')) return { ok: false, error: 'The path has an invalid character.' };
  if (normalized.endsWith('/')) {
    return { ok: false, error: 'Add a file name after the last slash.' };
  }
  if (normalized.startsWith('/')) normalized = normalized.slice(1);
  if (!normalized.startsWith('wiki/') && !normalized.startsWith('docs/')) normalized = `wiki/${normalized}`;
  if (!normalized.endsWith('.md')) normalized = `${normalized}.md`;
  const segments = normalized.split('/');
  if (segments.some((seg) => seg === '' || seg === '.' || seg === '..')) {
    return { ok: false, error: 'The path can’t contain empty, "." or ".." parts.' };
  }
  if (segments.some((seg) => seg === '.git' || seg === '_schema')) {
    return { ok: false, error: 'Pages can’t live in .git or _schema.' };
  }
  if (segments.length < 3) {
    return { ok: false, error: 'Put the page inside a workspace, like wiki/default/topic.md.' };
  }
  const stem = segments[segments.length - 1]!.replace(/\.md$/, '');
  if (!stem || !/[\p{L}\p{N}]/u.test(stem)) {
    return { ok: false, error: 'Add a file name, like wiki/default/topic.md.' };
  }
  if (segments.some((seg) => seg.startsWith('.'))) {
    return { ok: false, error: 'File and folder names can’t start with ".".' };
  }
  return { ok: true, path: segments.join('/') };
}

/**
 * Turns a title in any language into a file name: "OAuth 2.1 flow" -> "oauth-2-1-flow",
 * "船の予定" -> "船の予定". The same as the server's `slugifyTitle` in @distral/shared.
 */
export function slugifyTitle(title: string): string {
  const plain = title
    .normalize('NFKD')
    .replace(/([a-z])\p{M}+/giu, '$1')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, '-');
  // Cut by character, not by UTF-16 unit, so a rare character is never split in half.
  return [...plain.replace(/^-|-$/g, '')].slice(0, 64).join('').replace(/-$/, '');
}

/** The folder part of a path, ending in a slash: "wiki/a/b.md" -> "wiki/a/". */
export function folderOf(pagePath: string): string {
  const idx = pagePath.lastIndexOf('/');
  return idx === -1 ? '' : pagePath.slice(0, idx + 1);
}

/** Suggests a page path from the folder already typed and the title. */
export function suggestPathFromTitle(currentPath: string, title: string): string {
  const slug = slugifyTitle(title);
  const folder = folderOf(currentPath) || 'wiki/default/';
  return slug ? `${folder}${slug}.md` : folder;
}

export interface WikilinkQuery {
  /** Index of the first "[" of the opening "[[". */
  start: number;
  /** Text typed after "[[" up to the caret. */
  query: string;
}

/** Finds an unclosed `[[` before the caret on the same line, as typed in Markdown. */
export function findWikilinkQuery(text: string, caret: number): WikilinkQuery | null {
  const before = text.slice(0, caret);
  const open = before.lastIndexOf('[[');
  if (open === -1) return null;
  const typed = before.slice(open + 2);
  if (/[\]\n|]/.test(typed) || typed.length > 80) return null;
  return { start: open, query: typed };
}

export interface LinkablePage {
  path: string;
  title: string;
  page_type?: string;
}

/** Ranks pages for the wikilink menu: title starts-with, then word match, then path match. */
export function rankPages(pages: LinkablePage[], query: string, limit = 8): LinkablePage[] {
  const q = query.trim().toLowerCase();
  if (!q) return pages.slice(0, limit);
  const scored: Array<{ page: LinkablePage; score: number }> = [];
  for (const page of pages) {
    const title = page.title.toLowerCase();
    const path = page.path.toLowerCase();
    let score = -1;
    if (title.startsWith(q)) score = 0;
    else if (title.split(/[\s\-_/]+/).some((w) => w.startsWith(q))) score = 1;
    else if (title.includes(q)) score = 2;
    else if (path.includes(q)) score = 3;
    if (score >= 0) scored.push({ page, score });
  }
  scored.sort((a, b) => a.score - b.score || a.page.title.localeCompare(b.page.title));
  return scored.slice(0, limit).map((s) => s.page);
}

/** The text that replaces `[[query` when a page is picked. */
export function wikilinkFor(page: LinkablePage): string {
  return `[[${page.path}|${page.title}]]`;
}

/** Applies a picked wikilink, returning the new text and where the caret goes. */
export function applyWikilink(
  text: string,
  caret: number,
  match: WikilinkQuery,
  page: LinkablePage,
): { text: string; caret: number } {
  let end = caret;
  // Swallow a "]]" that auto-closing or the toolbar already put after the caret.
  if (text.slice(caret, caret + 2) === ']]') end = caret + 2;
  const link = wikilinkFor(page);
  return {
    text: text.slice(0, match.start) + link + text.slice(end),
    caret: match.start + link.length,
  };
}

/** Word count and reading time, ignoring code fences, comments and link targets. */
export function wordStats(markdown: string): { words: number; minutes: number } {
  const prose = markdown
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, '$2')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[#>*_`|\-[\]]/g, ' ');
  const words = prose.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length;
  return { words, minutes: words === 0 ? 0 : Math.max(1, Math.round(words / 230)) };
}

/** Fields of the editor that a draft keeps. */
export interface DraftFields {
  pagePath: string;
  title: string;
  pageType: string;
  status: string;
  tagsText: string;
  content: string;
  changeSummary: string;
  /** Typed properties from the ontology. */
  properties: Record<string, string | number | boolean | string[]>;
  /** Typed relations, including rows still being filled in. */
  relations: Array<{ rel: string; to: string }>;
  /** Custom freshness review interval in days (empty string = workspace default). */
  reviewIntervalDays?: string;
  /** Newline- or comma-separated `code_paths` globs linking code changes to this page. */
  codePathsText?: string;
  zone?: 'wiki' | 'docs';
  visibility?: 'private' | 'public';
  devDocsSpecSource?: string;
  devDocsOperationId?: string;
  devDocsMethod?: string;
  devDocsPath?: string;
  devDocsVersion?: string;
}

export interface StoredDraft {
  version: 1;
  savedAt: string;
  /** Revision the edits started from, so a restored draft can warn about newer saves. */
  baseRevision: string | null;
  fields: DraftFields;
}

// Every workspace on a shared host (Distral Cloud) sees the same localStorage, so drafts are kept
// apart by base path. Self-hosted servers keep the plain key.
const DRAFT_PREFIX = storageKey('distral:draft:');

/** One draft per page being edited, plus one for a new page. */
export function draftKey(mode: 'create' | 'edit', pagePath: string): string {
  return mode === 'create' ? `${DRAFT_PREFIX}new` : `${DRAFT_PREFIX}edit:${pagePath}`;
}

/**
 * Where a new page's draft waits once someone starts another new page without deciding about it.
 * It is offered again the next time they start one.
 */
export const EARLIER_DRAFT_KEY = `${DRAFT_PREFIX}new:earlier`;

type KeyValueStore = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

function defaultStore(): KeyValueStore | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null; // Storage can be blocked (private mode, policies).
  }
}

export function saveDraft(
  key: string,
  draft: Omit<StoredDraft, 'version'>,
  store: KeyValueStore | null = defaultStore(),
): boolean {
  if (!store) return false;
  try {
    store.setItem(key, JSON.stringify({ version: 1, ...draft }));
    return true;
  } catch {
    return false; // Quota full: the editor keeps working, just without the safety copy.
  }
}

export function loadDraft(
  key: string,
  store: KeyValueStore | null = defaultStore(),
): StoredDraft | null {
  if (!store) return null;
  try {
    const raw = store.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredDraft>;
    const f = parsed.fields as Partial<DraftFields> | undefined;
    if (parsed.version !== 1 || !f || typeof parsed.savedAt !== 'string') return null;
    const fields: DraftFields = {
      pagePath: String(f.pagePath ?? ''),
      title: String(f.title ?? ''),
      pageType: String(f.pageType ?? 'note'),
      status: String(f.status ?? 'active'),
      tagsText: String(f.tagsText ?? ''),
      content: String(f.content ?? ''),
      changeSummary: String(f.changeSummary ?? ''),
      properties:
        f.properties && typeof f.properties === 'object' && !Array.isArray(f.properties)
          ? (f.properties as DraftFields['properties'])
          : {},
      relations: Array.isArray(f.relations)
        ? f.relations
            .filter((r): r is { rel: string; to: string } => !!r && typeof r === 'object')
            .map((r) => ({ rel: String(r.rel ?? ''), to: String(r.to ?? '') }))
        : [],
      ...(typeof f.reviewIntervalDays === 'string' && f.reviewIntervalDays
        ? { reviewIntervalDays: f.reviewIntervalDays }
        : {}),
      ...(typeof f.codePathsText === 'string' && f.codePathsText
        ? { codePathsText: f.codePathsText }
        : {}),
      ...(f.zone === 'wiki' || f.zone === 'docs' ? { zone: f.zone } : {}),
      ...(f.visibility === 'private' || f.visibility === 'public' ? { visibility: f.visibility } : {}),
      ...(typeof f.devDocsSpecSource === 'string' ? { devDocsSpecSource: f.devDocsSpecSource } : {}),
      ...(typeof f.devDocsOperationId === 'string' ? { devDocsOperationId: f.devDocsOperationId } : {}),
      ...(typeof f.devDocsMethod === 'string' ? { devDocsMethod: f.devDocsMethod } : {}),
      ...(typeof f.devDocsPath === 'string' ? { devDocsPath: f.devDocsPath } : {}),
      ...(typeof f.devDocsVersion === 'string' ? { devDocsVersion: f.devDocsVersion } : {}),
    };
    return {
      version: 1,
      savedAt: parsed.savedAt,
      baseRevision: typeof parsed.baseRevision === 'string' ? parsed.baseRevision : null,
      fields,
    };
  } catch {
    return null;
  }
}

export function clearDraft(key: string, store: KeyValueStore | null = defaultStore()): void {
  try {
    store?.removeItem(key);
  } catch {
    // Nothing to do: a stale draft only means an extra restore offer later.
  }
}

export function sameFields(a: DraftFields, b: DraftFields): boolean {
  return (
    a.pagePath === b.pagePath &&
    a.title === b.title &&
    a.pageType === b.pageType &&
    a.status === b.status &&
    a.tagsText === b.tagsText &&
    a.content === b.content &&
    a.changeSummary === b.changeSummary &&
    JSON.stringify(a.properties) === JSON.stringify(b.properties) &&
    JSON.stringify(a.relations) === JSON.stringify(b.relations) &&
    (a.reviewIntervalDays ?? '') === (b.reviewIntervalDays ?? '') &&
    (a.codePathsText ?? '') === (b.codePathsText ?? '') &&
    (a.zone ?? '') === (b.zone ?? '') &&
    (a.visibility ?? '') === (b.visibility ?? '') &&
    (a.devDocsSpecSource ?? '') === (b.devDocsSpecSource ?? '') &&
    (a.devDocsOperationId ?? '') === (b.devDocsOperationId ?? '') &&
    (a.devDocsMethod ?? '') === (b.devDocsMethod ?? '') &&
    (a.devDocsPath ?? '') === (b.devDocsPath ?? '') &&
    (a.devDocsVersion ?? '') === (b.devDocsVersion ?? '')
  );
}

/** What leaving the editor would lose: nothing, everything typed, or only the page's details. */
export type UnsavedEdits = false | 'all' | 'details';

/**
 * Fields the shared live draft doesn't carry (it holds the title, text, type, status and tags).
 * Leaving the editor loses changes to these unless the page was saved.
 */
export function detailsChanged(a: DraftFields, b: DraftFields): boolean {
  const live = { title: '', content: '', pageType: '', status: '', tagsText: '' };
  return !sameFields({ ...a, ...live }, { ...b, ...live });
}

/** Splits the comma-separated tag field into clean, de-duplicated tags. */
export function parseTags(tagsText: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of tagsText.split(',')) {
    const tag = raw.trim();
    if (tag && !seen.has(tag.toLowerCase())) {
      seen.add(tag.toLowerCase());
      out.push(tag);
    }
  }
  return out;
}

/** Splits newline- or comma-separated code_paths globs into clean, de-duplicated entries. */
export function parseCodePaths(text: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of text.split(/[\r\n,]+/)) {
    const entry = raw.trim();
    if (entry && !seen.has(entry)) {
      seen.add(entry);
      out.push(entry);
    }
  }
  return out;
}

/** Wraps the selection in Markdown markers, or unwraps it when already wrapped. */
export function toggleWrap(
  text: string,
  start: number,
  end: number,
  marker: string,
  placeholder: string,
): { text: string; selStart: number; selEnd: number } {
  const m = marker.length;
  if (
    start >= m &&
    text.slice(start - m, start) === marker &&
    text.slice(end, end + m) === marker
  ) {
    return {
      text: text.slice(0, start - m) + text.slice(start, end) + text.slice(end + m),
      selStart: start - m,
      selEnd: end - m,
    };
  }
  const selected = text.slice(start, end) || placeholder;
  return {
    text: text.slice(0, start) + marker + selected + marker + text.slice(end),
    selStart: start + m,
    selEnd: start + m + selected.length,
  };
}

/**
 * Pages keep their title twice: in frontmatter and as a leading `# H1` in the
 * body. The editor shows only the title field, so it takes the H1 off the body
 * it edits, and puts it back, matching the title, when it saves.
 */
export function splitTitleHeading(markdown: string): {
  body: string;
  hasHeading: boolean;
  heading: string | null;
} {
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
