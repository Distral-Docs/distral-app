import { createHash } from 'node:crypto';
import YAML from 'yaml';
import { PageFrontmatterSchema, type PageFrontmatter } from './schemas.js';
import { ValidationError } from './errors.js';
import {
  fenceMarker,
  findCodeRanges,
  findHumanLockBlocks,
  findWikilinks,
  matchAtxHeading,
  trimChar,
  type WikilinkMatch,
} from './text.js';

export interface ParsedMarkdown {
  frontmatter: PageFrontmatter;
  body: string;
}

export interface MarkdownChunk {
  headingPath: string;
  content: string;
  tokenCount: number;
}

const FRONTMATTER_REGEX = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/;

export function sha256(content: string): string {
  return createHash('sha256').update(content, 'utf8').digest('hex');
}

/** Reserved section folders directly under `docs/` (not workspace slugs). */
const DOCS_RESERVED_SECTIONS = new Set(['specs', 'guides', 'api-reference']);

/**
 * Infers the content zone (`wiki` or `docs`) from a repository path.
 */
export function inferZoneFromPath(input: string): 'wiki' | 'docs' {
  const normalized = input.replace(/\\/g, '/').trim().replace(/^\/+/, '');
  return normalized === 'docs' || normalized.startsWith('docs/') ? 'docs' : 'wiki';
}

/**
 * Normalizes and validates a canonical page path so writes remain strictly
 * confined to `wiki/` or `docs/`. Bare paths without a zone prefix continue
 * to normalize under `wiki/` for backwards compatibility.
 */
export function normalizeWikiPath(input: string): string {
  if (!input || input.includes('\0')) {
    throw new ValidationError('Invalid wiki path: path must be non-empty without null bytes');
  }

  let normalized = input.replace(/\\/g, '/').trim();
  if (normalized.startsWith('/')) {
    normalized = normalized.slice(1);
  }
  const hasDocsZone = normalized === 'docs' || normalized.startsWith('docs/');
  if (!hasDocsZone && !normalized.startsWith('wiki/')) {
    normalized = `wiki/${normalized}`;
  }
  if (!normalized.endsWith('.md')) {
    normalized = `${normalized}.md`;
  }

  const segments = normalized.split('/');
  if (
    segments.some(
      (seg) => seg === '' || seg === '.' || seg === '..' || seg === '.git' || seg === '_schema',
    )
  ) {
    throw new ValidationError(`Invalid wiki path "${input}": unsafe path segment`);
  }
  if (segments.length < 2 || (segments[0] !== 'wiki' && segments[0] !== 'docs')) {
    throw new ValidationError(`Invalid wiki path "${input}": must reside under wiki/ or docs/`);
  }

  return segments.join('/');
}

const ALLOWED_SPEC_EXTENSIONS = new Set(['.yaml', '.yml', '.json']);

/**
 * Normalizes and validates an OpenAPI/AsyncAPI spec path under `docs/`.
 */
export function normalizeSpecFilePath(input: string): string {
  if (!input || input.includes('\0')) {
    throw new ValidationError('Invalid spec path: path must be non-empty without null bytes');
  }
  let normalized = input.replace(/\\/g, '/').trim().replace(/^\/+/, '');
  if (!normalized.startsWith('docs/')) {
    normalized = `docs/specs/${normalized}`;
  }
  const segments = normalized.split('/');
  if (
    segments.length < 2 ||
    segments[0] !== 'docs' ||
    segments.some((seg) => seg === '' || seg === '.' || seg === '..' || seg === '.git' || seg === '_schema')
  ) {
    throw new ValidationError(`Invalid spec path "${input}": must reside safely under docs/`);
  }
  const file = segments[segments.length - 1]!.toLowerCase();
  const dot = file.lastIndexOf('.');
  const ext = dot === -1 ? '' : file.slice(dot);
  if (!ALLOWED_SPEC_EXTENSIONS.has(ext)) {
    throw new ValidationError(
      `Invalid spec file extension "${ext || 'none'}": allowed types are .yaml, .yml, and .json`,
    );
  }
  return segments.join('/');
}

/**
 * Extra check for paths that are about to become new pages. `normalizeWikiPath`
 * turns "distral/" into "wiki/distral/.md", which is a hidden file with no name;
 * existing pages like that stay readable, but nothing new may be created there.
 * Returns the normalized path.
 */
export function assertNewPagePath(input: string): string {
  const normalized = normalizeWikiPath(input);
  const segments = normalized.split('/');
  const fileName = segments[segments.length - 1]!;
  const stem = fileName.replace(/\.md$/, '');
  if (!stem || /^\.+$/.test(stem) || !/[\p{L}\p{N}]/u.test(stem)) {
    throw new ValidationError(
      `Invalid page path "${input}": the file name is empty. Use a name like wiki/<workspace>/<topic>.md`,
    );
  }
  if (segments.some((seg) => seg.startsWith('.'))) {
    throw new ValidationError(
      `Invalid page path "${input}": file and folder names can't start with "."`,
    );
  }
  return normalized;
}

/**
 * Normalizes and validates an asset path so binary assets remain strictly confined to `assets/`.
 * Raster images may be served inline; non-raster attachments MUST be served with
 * `Content-Disposition: attachment`, `X-Content-Type-Options: nosniff`, and sandbox CSP.
 */
const RASTER_IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif']);
const SAFE_ATTACHMENT_EXTENSIONS = new Set([
  '.pdf',
  '.txt',
  '.csv',
  '.json',
  '.yaml',
  '.yml',
  '.xml',
  '.md',
  '.zip',
  '.docx',
  '.xlsx',
  '.pptx',
]);
const ALLOWED_ASSET_EXTENSIONS = new Set([...RASTER_IMAGE_EXTENSIONS, ...SAFE_ATTACHMENT_EXTENSIONS]);

export function isRasterImageExtension(filenameOrPath: string): boolean {
  const lower = filenameOrPath.toLowerCase();
  const dotIdx = lower.lastIndexOf('.');
  return dotIdx !== -1 && RASTER_IMAGE_EXTENSIONS.has(lower.slice(dotIdx));
}

export const ATTACHMENT_MIME_TYPES: Record<string, string> = {
  '.pdf': 'application/pdf',
  '.txt': 'text/plain; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.yaml': 'application/yaml; charset=utf-8',
  '.yml': 'application/yaml; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.zip': 'application/zip',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};

export function normalizeAssetPath(input: string): string {
  if (!input || input.includes('\0')) {
    throw new ValidationError('Invalid asset path: path must be non-empty without null bytes');
  }

  let normalized = input.replace(/\\/g, '/').trim();
  if (normalized.startsWith('/')) {
    normalized = normalized.slice(1);
  }
  if (!normalized.startsWith('assets/')) {
    throw new ValidationError(`Invalid asset path "${input}": must reside under assets/`);
  }

  const segments = normalized.split('/');
  if (
    segments.length < 3 ||
    segments.some(
      (seg) => seg === '' || seg === '.' || seg === '..' || seg === '.git' || seg === '_schema',
    )
  ) {
    throw new ValidationError(`Invalid asset path "${input}": unsafe path segment`);
  }

  const filename = segments[segments.length - 1]!.toLowerCase();
  const dotIdx = filename.lastIndexOf('.');
  const ext = dotIdx === -1 ? '' : filename.slice(dotIdx);
  if (!ALLOWED_ASSET_EXTENSIONS.has(ext)) {
    throw new ValidationError(
      `Invalid asset extension "${ext || 'none'}": allowed types are images (PNG, JPEG, WebP, GIF) and safe attachments (PDF, TXT, CSV, JSON, YAML, XML, MD, ZIP, DOCX, XLSX, PPTX)`,
    );
  }

  return segments.join('/');
}

/**
 * Infers workspace slug from `assets/<workspace>/<file>`.
 */
export function inferWorkspaceFromAssetPath(assetPath: string): string {
  const normalized = normalizeAssetPath(assetPath);
  const parts = normalized.split('/');
  return parts[1] || 'default';
}

/**
 * Infers workspace slug from `wiki/<workspace>/...` or `docs/<workspace>/...`,
 * falling back to the given default for `wiki/index.md` or reserved `docs/`
 * section folders (`docs/specs/...`, `docs/guides/...`, `docs/api-reference/...`).
 */
export function inferWorkspaceFromPath(wikiPath: string, defaultWorkspace = 'default'): string {
  const normalized = normalizeWikiPath(wikiPath);
  const parts = normalized.split('/');
  if (parts[0] === 'docs') {
    if (parts.length >= 3 && parts[1] && !DOCS_RESERVED_SECTIONS.has(parts[1])) {
      return parts[1];
    }
    return defaultWorkspace;
  }
  // wiki/<workspace>/<file>.md has >= 3 segments; wiki/index.md has 2 segments
  if (parts.length >= 3 && parts[1]) {
    return parts[1];
  }
  return defaultWorkspace;
}

/**
 * The workspace a new page belongs to. The folder decides: a page in
 * `wiki/<workspace>/` is in that workspace whatever the request called it, so the
 * label can't disagree with where the file is or with who may write there. Only
 * a page outside every workspace folder (`wiki/x.md`) takes the requested one.
 */
export function workspaceForNewPage(
  wikiPath: string,
  requested: string | undefined,
  defaultWorkspace: string,
): string {
  return inferWorkspaceFromPath(wikiPath, requested || defaultWorkspace);
}

/**
 * Generates a valid deterministic page ID from a canonical page path when omitted on create.
 * Pages under `docs/` get a `dst_docs_` prefix so they never collide with `wiki/` pages.
 */
export function derivePageIdFromPath(wikiPath: string): string {
  const normalized = normalizeWikiPath(wikiPath);
  const isDocs = normalized.startsWith('docs/');
  const stem = normalized
    .replace(/^(wiki|docs)\//, '')
    .replace(/\.md$/, '')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '_');
  const prefix = isDocs ? 'dst_docs_' : 'dst_';
  const id = `${prefix}${trimChar(stem, '_') || 'page'}`;
  return id.slice(0, 84);
}

export function parseCanonicalMarkdown(raw: string): ParsedMarkdown {
  const match = raw.match(FRONTMATTER_REGEX);
  if (!match) {
    throw new ValidationError('Canonical Markdown page must start with YAML frontmatter (---)');
  }

  const yamlSource = match[1] ?? '';
  const body = (match[2] ?? '').replace(/^\r?\n/, '');

  let parsedYaml: unknown;
  try {
    parsedYaml = YAML.parse(yamlSource);
  } catch (err) {
    throw new ValidationError(
      `Invalid YAML frontmatter: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  const validated = PageFrontmatterSchema.safeParse(parsedYaml);
  if (!validated.success) {
    throw new ValidationError('Invalid page frontmatter schema', {
      issues: validated.error.issues,
    });
  }

  return {
    frontmatter: validated.data,
    body,
  };
}

export function serializeCanonicalMarkdown(frontmatter: PageFrontmatter, body: string): string {
  const validated = PageFrontmatterSchema.parse(frontmatter);
  const ordered: Record<string, unknown> = {
    id: validated.id,
    title: validated.title,
    workspace: validated.workspace,
    page_type: validated.page_type,
    status: validated.status,
    tags: validated.tags,
    created_at: validated.created_at,
    updated_at: validated.updated_at,
    sources: validated.sources,
    related: validated.related,
    supersedes: validated.supersedes,
    superseded_by: validated.superseded_by,
    superseded_decisions: validated.superseded_decisions,
  };
  // Written only when used, so pages without typed data keep their exact bytes.
  if (validated.code_paths.length > 0) {
    ordered.code_paths = validated.code_paths;
  }
  if (Object.keys(validated.properties).length > 0) {
    ordered.properties = validated.properties;
  }
  if (validated.relations.length > 0) {
    ordered.relations = validated.relations;
  }
  if (validated.verified_at) {
    ordered.verified_at = validated.verified_at;
  }
  if (validated.verified_by) {
    ordered.verified_by = validated.verified_by;
  }
  if (validated.review_interval_days !== undefined) {
    ordered.review_interval_days = validated.review_interval_days;
  }
  if (validated.zone === 'docs') {
    ordered.zone = validated.zone;
  }
  if (validated.visibility === 'public') {
    ordered.visibility = validated.visibility;
  }
  if (validated.dev_docs !== undefined) {
    ordered.dev_docs = validated.dev_docs;
  }
  if (validated.last_modified_by) {
    ordered.last_modified_by = validated.last_modified_by;
  }
  if (validated.deleted_at) ordered.deleted_at = validated.deleted_at;
  if (validated.deleted_by) ordered.deleted_by = validated.deleted_by;
  if (validated.deleted_from) ordered.deleted_from = validated.deleted_from;

  const yamlText = YAML.stringify(ordered, { lineWidth: 0 }).trimEnd();
  const cleanBody = body.replace(/^\r?\n+/, '').trimEnd();
  return cleanBody ? `---\n${yamlText}\n---\n\n${cleanBody}\n` : `---\n${yamlText}\n---\n`;
}

/** The `[[links]]` of a page, leaving out ones shown as code. */
function findPageLinks(markdown: string): WikilinkMatch[] {
  const matches = findWikilinks(markdown);
  if (matches.length === 0) return matches;
  const code = findCodeRanges(markdown);
  let c = 0;
  return matches.filter((match) => {
    while (c < code.length && code[c]![1] <= match.index) c += 1;
    return !(c < code.length && code[c]![0] <= match.index);
  });
}

/** Splits `path#heading`. Without a `#`, `heading` is empty and otherwise keeps its `#`. */
export function splitWikiTarget(target: string): { page: string; heading: string } {
  const hash = target.indexOf('#');
  return hash === -1 ? { page: target, heading: '' } : { page: target.slice(0, hash), heading: target.slice(hash) };
}

export function extractWikilinks(markdown: string): string[] {
  const links = new Set<string>();
  for (const match of findPageLinks(markdown)) {
    const target = match.target.trim();
    // `[[#heading]]` points inside the page itself, not at another page.
    if (target && !target.startsWith('#')) {
      links.add(target);
    }
  }
  return [...links];
}

/**
 * True when a link target (with or without `wiki/` and `.md`) names the given
 * page path. For a target with a `#heading`, pass the page part.
 */
export function wikiTargetIs(target: string, normalizedPath: string): boolean {
  try {
    return normalizeWikiPath(target.trim()) === normalizedPath;
  } catch {
    return false;
  }
}

/**
 * Points every `[[...]]` link at `fromPath` to `toPath` instead, keeping each
 * link's own style (with or without `wiki/` and `.md`) and any `#heading`.
 * Links shown as code are text and stay as written. A link label that repeats
 * the old title follows a rename to the new title; other labels stay.
 */
export function rewriteWikilinks(
  markdown: string,
  fromPath: string,
  toPath: string,
  titles?: { from: string; to: string },
): { markdown: string; count: number } {
  let count = 0;
  let out = '';
  let pos = 0;
  for (const { index, end, target: rawTarget, label } of findPageLinks(markdown)) {
    // A file name can hold a "#" itself (c#-notes.md), so the whole target is tried first.
    const { page, heading } = wikiTargetIs(rawTarget, fromPath)
      ? { page: rawTarget, heading: '' }
      : splitWikiTarget(rawTarget);
    if (!wikiTargetIs(page, fromPath)) continue;
    count += 1;
    const target = page.trim();
    let next = toPath;
    if (!target.startsWith('wiki/')) next = next.replace(/^wiki\//, '');
    if (!target.endsWith('.md')) next = next.replace(/\.md$/, '');
    next += heading.trimEnd();
    let nextLabel = label;
    if (label !== undefined && titles && label.trim() === titles.from) nextLabel = titles.to;
    out += markdown.slice(pos, index) + (nextLabel !== undefined ? `[[${next}|${nextLabel}]]` : `[[${next}]]`);
    pos = end;
  }
  return { markdown: out + markdown.slice(pos), count };
}

export function extractHumanLocks(markdown: string): string[] {
  const blocks: string[] = [];
  for (const block of findHumanLockBlocks(markdown)) {
    blocks.push(block.text);
  }
  return blocks;
}

export function validateHumanLocksPreserved(
  oldBody: string,
  newBody: string,
): { valid: boolean; violatedBlocks: number[] } {
  const oldLocks = extractHumanLocks(oldBody);
  if (oldLocks.length === 0) {
    return { valid: true, violatedBlocks: [] };
  }

  const violatedBlocks: number[] = [];
  let searchFrom = 0;
  for (let i = 0; i < oldLocks.length; i++) {
    const block = oldLocks[i]!;
    const idx = newBody.indexOf(block, searchFrom);
    if (idx === -1) {
      violatedBlocks.push(i);
    } else {
      searchFrom = idx + block.length;
    }
  }

  return {
    valid: violatedBlocks.length === 0,
    violatedBlocks,
  };
}

/**
 * Splits Markdown into heading-aware chunks, ignoring headings inside fenced code blocks.
 */
export function chunkMarkdownByHeadings(
  markdown: string,
  fallbackHeading = 'Overview',
): MarkdownChunk[] {
  const lines = markdown.split(/\r?\n/);
  const headingStack: Array<{ level: number; text: string }> = [];
  const chunks: MarkdownChunk[] = [];

  let currentHeadingPath = fallbackHeading;
  let buffer: string[] = [];
  let activeFence: { char: string; length: number } | null = null;

  const flush = () => {
    const content = buffer.join('\n').trim();
    if (content) {
      const tokenCount = content.split(/\s+/).filter(Boolean).length;
      chunks.push({
        headingPath: currentHeadingPath,
        content,
        tokenCount,
      });
    }
    buffer = [];
  };

  for (const line of lines) {
    const marker = fenceMarker(line);
    if (activeFence) {
      if (marker && marker.bare && marker.char === activeFence.char && marker.length >= activeFence.length) {
        activeFence = null;
      }
      buffer.push(line);
      continue;
    }
    if (marker && marker.opens) {
      activeFence = { char: marker.char, length: marker.length };
      buffer.push(line);
      continue;
    }

    if (!activeFence) {
      const headingMatch = matchAtxHeading(line);
      if (headingMatch) {
        flush();
        const level = headingMatch.level;
        const text = headingMatch.text.trim();
        while (headingStack.length > 0 && headingStack[headingStack.length - 1]!.level >= level) {
          headingStack.pop();
        }
        headingStack.push({ level, text });
        currentHeadingPath = headingStack.map((h) => h.text).join(' > ');
        buffer.push(line);
        continue;
      }
    }

    buffer.push(line);
  }

  flush();

  if (chunks.length === 0) {
    const trimmed = markdown.trim();
    if (trimmed) {
      chunks.push({
        headingPath: fallbackHeading,
        content: trimmed,
        tokenCount: trimmed.split(/\s+/).filter(Boolean).length,
      });
    }
  }

  return chunks;
}
