/**
 * Helpers for mapping repository file paths to canonical Distral Docs pages via
 * optional `code_paths` globs (e.g. `distral-cloud:infra/tenant-host/**` or `src/auth/**`).
 */

const NOISE_EXTENSIONS = new Set([
  'ts',
  'tsx',
  'mts',
  'cts',
  'js',
  'jsx',
  'mjs',
  'cjs',
  'md',
  'mdx',
  'json',
  'yaml',
  'yml',
  'toml',
  'sh',
  'bash',
  'css',
  'scss',
  'html',
  'sql',
  'py',
  'go',
  'rs',
  'java',
  'kt',
  'swift',
  'rb',
  'php',
]);

const NOISE_TOKENS = new Set([
  'src',
  'app',
  'apps',
  'pkg',
  'pkgs',
  'package',
  'packages',
  'lib',
  'libs',
  'dist',
  'build',
  'out',
  'test',
  'tests',
  'spec',
  'specs',
  'doc',
  'docs',
  'index',
  'main',
  'mod',
  'util',
  'utils',
  'helper',
  'helpers',
  'type',
  'types',
  'component',
  'components',
  'ui',
  'infra',
  'script',
  'scripts',
  'config',
  'common',
  'shared',
  'core',
  'server',
  'web',
]);

function stripLeadingDotsAndSlashes(value: string): string {
  let s = value.replace(/\\/g, '/').trim();
  while (s.startsWith('./') || s.startsWith('/')) {
    s = s.startsWith('./') ? s.slice(2) : s.slice(1);
  }
  return s;
}

/**
 * Normalizes a `code_paths` pattern while preserving an optional `repo:` prefix.
 */
export function normalizeCodePathPattern(raw: string): string {
  const cleaned = raw.replace(/\\/g, '/').trim();
  if (!cleaned) return '';
  const colonIdx = cleaned.indexOf(':');
  if (colonIdx !== -1) {
    const repo = cleaned.slice(0, colonIdx).trim();
    const pathPart = stripLeadingDotsAndSlashes(cleaned.slice(colonIdx + 1));
    if (!pathPart) return '';
    return repo ? `${repo}:${pathPart}` : pathPart;
  }
  return stripLeadingDotsAndSlashes(cleaned);
}

/**
 * Normalizes and deduplicates a list of `code_paths` patterns, preserving order.
 */
export function normalizeCodePaths(raw?: string[]): string[] {
  if (!raw || raw.length === 0) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    const normalized = normalizeCodePathPattern(item);
    if (!normalized || seen.has(normalized)) continue;
    seen.add(normalized);
    out.push(normalized);
  }
  return out;
}

function escapeRegexChar(ch: string): string {
  return ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function globToRegExp(glob: string): RegExp {
  // Collapse runs of 3+ asterisks to prevent exponential backtracking.
  const collapsed = glob.replace(/\*{3,}/g, '**');
  let regex = '^';
  let i = 0;
  while (i < collapsed.length) {
    if (collapsed.startsWith('**/', i)) {
      regex += '(?:.+/)?';
      i += 3;
      continue;
    }
    if (collapsed.startsWith('/**', i) && i + 3 === collapsed.length) {
      regex += '(?:/.*)?';
      i += 3;
      continue;
    }
    if (collapsed.startsWith('**', i)) {
      regex += '.*';
      i += 2;
      continue;
    }
    const ch = collapsed[i]!;
    if (ch === '*') {
      regex += '[^/]*';
    } else if (ch === '?') {
      regex += '[^/]';
    } else {
      regex += escapeRegexChar(ch);
    }
    i += 1;
  }
  regex += '$';
  return new RegExp(regex);
}

function repoMatches(patternRepo: string, actualRepo: string): boolean {
  const p = patternRepo.toLowerCase();
  const a = actualRepo.toLowerCase();
  return a === p || a.endsWith(`/${p}`);
}

/**
 * Tests whether a changed file (optionally scoped to `repo`) matches a `code_paths` glob.
 * Supports repo-qualified patterns (`distral-cloud:infra/tenant-host/**` or `org/repo:src/**`)
 * as well as unqualified relative globs (`src/auth/**`).
 */
export function matchCodePathPattern(pattern: string, filePath: string, repo?: string): boolean {
  const normPattern = normalizeCodePathPattern(pattern);
  const normFileRaw = filePath.replace(/\\/g, '/').trim();
  if (!normPattern || !normFileRaw) return false;

  const pColon = normPattern.indexOf(':');
  const fColon = normFileRaw.indexOf(':');
  const patternRepo = pColon === -1 ? undefined : normPattern.slice(0, pColon);
  const glob = pColon === -1 ? normPattern : normPattern.slice(pColon + 1);

  let effectiveRepo = repo?.trim();
  let effectiveFile = normFileRaw;
  if (fColon !== -1 && !effectiveRepo) {
    effectiveRepo = normFileRaw.slice(0, fColon).trim();
    effectiveFile = normFileRaw.slice(fColon + 1);
  }
  effectiveFile = stripLeadingDotsAndSlashes(effectiveFile);
  if (!effectiveFile) return false;

  if (patternRepo) {
    if (effectiveRepo) {
      if (!repoMatches(patternRepo, effectiveRepo)) return false;
    } else if (effectiveFile.toLowerCase().startsWith(`${patternRepo.toLowerCase()}/`)) {
      effectiveFile = effectiveFile.slice(patternRepo.length + 1);
    } else {
      return false;
    }
  }

  return globToRegExp(glob).test(effectiveFile);
}

/**
 * Extracts up to 8 meaningful search terms from repository file paths for fallback matching
 * when pages have not declared explicit `code_paths`.
 */
export function extractSearchTermsFromFiles(files: string[], repo?: string): string[] {
  const seen = new Set<string>();
  const terms: string[] = [];

  const push = (token: string) => {
    const clean = token.trim().toLowerCase();
    if (clean.length < 3) return;
    if (NOISE_EXTENSIONS.has(clean) || NOISE_TOKENS.has(clean)) return;
    if (/^\d+$/.test(clean)) return;
    if (seen.has(clean)) return;
    seen.add(clean);
    terms.push(clean);
  };

  if (repo) {
    const repoName = repo.split('/').pop() ?? repo;
    for (const part of repoName.split(/[-_.\s]+/)) {
      push(part);
      if (terms.length >= 8) return terms;
    }
  }

  for (const rawFile of files) {
    const cleaned = stripLeadingDotsAndSlashes(rawFile);
    const parts = cleaned.split(/[\/\-_.\s]+/);
    for (const part of parts) {
      push(part);
      if (terms.length >= 8) return terms;
    }
  }

  return terms;
}
