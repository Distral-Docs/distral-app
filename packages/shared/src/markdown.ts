import { createHash } from 'node:crypto';
import YAML from 'yaml';
import { PageFrontmatterSchema, type PageFrontmatter } from './schemas.js';
import { ValidationError } from './errors.js';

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
const WIKILINK_REGEX = /\[\[([^\]|]+)(?:\|[^\]]+)?\]\]/g;
const HUMAN_LOCK_REGEX = /<!--\s*human:lock\s*-->([\s\S]*?)<!--\s*\/human:lock\s*-->/g;

export function sha256(content: string): string {
  return createHash('sha256').update(content, 'utf8').digest('hex');
}

/**
 * Normalizes and validates a wiki page path so writes remain strictly confined to `wiki/`.
 */
export function normalizeWikiPath(input: string): string {
  if (!input || input.includes('\0')) {
    throw new ValidationError('Invalid wiki path: path must be non-empty without null bytes');
  }

  let normalized = input.replace(/\\/g, '/').trim();
  if (normalized.startsWith('/')) {
    normalized = normalized.slice(1);
  }
  if (!normalized.startsWith('wiki/')) {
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
  if (segments.length < 2 || segments[0] !== 'wiki') {
    throw new ValidationError(`Invalid wiki path "${input}": must reside under wiki/`);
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
 */
const ALLOWED_ASSET_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif']);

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
      `Invalid asset extension "${ext || 'none'}": allowed types are PNG, JPEG, WebP, and GIF`,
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
 * Infers workspace slug from `wiki/<workspace>/...`, falling back to the given default.
 */
export function inferWorkspaceFromPath(wikiPath: string, defaultWorkspace = 'default'): string {
  const normalized = normalizeWikiPath(wikiPath);
  const parts = normalized.split('/');
  // wiki/<workspace>/<file>.md has >= 3 segments; wiki/index.md has 2 segments
  if (parts.length >= 3 && parts[1]) {
    return parts[1];
  }
  return defaultWorkspace;
}

/**
 * Generates a valid deterministic page ID from a wiki path when omitted on create.
 */
export function derivePageIdFromPath(wikiPath: string): string {
  const normalized = normalizeWikiPath(wikiPath);
  const stem = normalized
    .replace(/^wiki\//, '')
    .replace(/\.md$/, '')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '');
  const id = `dst_${stem || 'page'}`;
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

export function extractWikilinks(markdown: string): string[] {
  const links = new Set<string>();
  for (const match of markdown.matchAll(WIKILINK_REGEX)) {
    const target = match[1]?.trim();
    if (target) {
      links.add(target);
    }
  }
  return [...links];
}

/** True when a link target (with or without `wiki/` and `.md`) names the given page path. */
export function wikiTargetIs(target: string, normalizedPath: string): boolean {
  try {
    return normalizeWikiPath(target.trim()) === normalizedPath;
  } catch {
    return false;
  }
}

/**
 * Points every `[[...]]` link at `fromPath` to `toPath` instead, keeping each
 * link's own style (with or without `wiki/` and `.md`). A link label that
 * repeats the old title follows a rename to the new title; other labels stay.
 */
export function rewriteWikilinks(
  markdown: string,
  fromPath: string,
  toPath: string,
  titles?: { from: string; to: string },
): { markdown: string; count: number } {
  let count = 0;
  const out = markdown.replace(
    /\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g,
    (full, rawTarget: string, label?: string) => {
      if (!wikiTargetIs(rawTarget, fromPath)) return full;
      count += 1;
      const target = rawTarget.trim();
      let next = toPath;
      if (!target.startsWith('wiki/')) next = next.replace(/^wiki\//, '');
      if (!target.endsWith('.md')) next = next.replace(/\.md$/, '');
      let nextLabel = label;
      if (label !== undefined && titles && label.trim() === titles.from) nextLabel = titles.to;
      return nextLabel !== undefined ? `[[${next}|${nextLabel}]]` : `[[${next}]]`;
    },
  );
  return { markdown: out, count };
}

export function extractHumanLocks(markdown: string): string[] {
  const blocks: string[] = [];
  for (const match of markdown.matchAll(HUMAN_LOCK_REGEX)) {
    blocks.push(match[0]);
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
  let inFence = false;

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
    if (/^\s*```/.test(line)) {
      inFence = !inFence;
      buffer.push(line);
      continue;
    }

    if (!inFence) {
      const headingMatch = line.match(/^(#{1,6})\s+(.+?)\s*$/);
      if (headingMatch) {
        flush();
        const level = headingMatch[1]!.length;
        const text = headingMatch[2]!.trim();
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
