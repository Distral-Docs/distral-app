import path from 'node:path';

export interface ChangedFileDiff {
  path: string;
  status?: 'added' | 'modified' | 'removed' | 'renamed';
  patch?: string;
}

export interface UntrackedCodeSurface {
  file: string;
  suggested_glob: string;
  suggested_doc_path: string;
  exports: string[];
  routes: string[];
  cli_flags: string[];
  env_vars: string[];
}

const TEST_OR_DOC_RE =
  /(^|\/)(test|tests|__tests__|spec|e2e|docs?|fixtures?)\/|\.(test|spec|d)\.[cm]?[jt]sx?$|\.md$|\.mdx$|\.lock$|\.snap$|\.map$/i;
const SOURCE_EXT_RE = /\.(ts|tsx|js|jsx|mjs|cjs|py|go|rs|java|kt|rb)$/i;

const EXPORT_RE =
  /^\+\s*export\s+(?:async\s+)?(?:function|class|const|interface|type|enum)\s+([A-Za-z_][A-Za-z0-9_]*)/;
const ROUTE_RE =
  /^\+.*\b(?:app|router|server)\.(get|post|put|patch|delete)\(\s*['"`]([^'"`]+)['"`]/i;
const CLI_FLAG_RE = /^\+.*['"`](--[a-z][a-z0-9-]{1,40})['"`]/;
const ENV_VAR_RE = /^\+.*(?:process\.env\.|os\.environ(?:\.get)?\(?['"]|os\.Getenv\(['"])([A-Z][A-Z0-9_]{2,50})/;

function suggestGlob(filePath: string): string {
  const dir = path.posix.dirname(filePath);
  if (!dir || dir === '.') return filePath;
  return `${dir}/**`;
}

function suggestDocPath(filePath: string, workspace = 'default', repo?: string): string {
  const base = path.posix
    .basename(filePath, path.posix.extname(filePath))
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const repoSlug = repo
    ? repo.split('/').pop()!.toLowerCase().replace(/[^a-z0-9-]+/g, '-')
    : '';
  const name = base && base !== 'index' ? base : repoSlug || 'module';
  return `docs/${workspace}/guides/${name}.md`;
}

/**
 * Deterministically inspects changed non-test source files that matched no
 * `code_paths` pattern and extracts newly added public surfaces (exports,
 * HTTP routes, CLI flags, env vars) worth documenting.
 */
export function detectUntrackedCodeSurfaces(params: {
  files: ChangedFileDiff[];
  matchedFiles: ReadonlySet<string>;
  workspace?: string;
  repo?: string;
}): UntrackedCodeSurface[] {
  const out: UntrackedCodeSurface[] = [];
  for (const file of params.files) {
    if (file.status === 'removed') continue;
    const norm = file.path.replace(/\\/g, '/').replace(/^\.\//, '');
    if (!norm || params.matchedFiles.has(norm)) continue;
    if (TEST_OR_DOC_RE.test(norm) || !SOURCE_EXT_RE.test(norm)) continue;

    const exports = new Set<string>();
    const routes = new Set<string>();
    const cliFlags = new Set<string>();
    const envVars = new Set<string>();

    if (file.patch) {
      for (const line of file.patch.split(/\r?\n/)) {
        if (!line.startsWith('+') || line.startsWith('+++')) continue;
        const exp = line.match(EXPORT_RE)?.[1];
        if (exp) exports.add(exp);
        const route = line.match(ROUTE_RE);
        if (route) routes.add(`${route[1]!.toUpperCase()} ${route[2]}`);
        const flag = line.match(CLI_FLAG_RE)?.[1];
        if (flag) cliFlags.add(flag);
        const env = line.match(ENV_VAR_RE)?.[1];
        if (env && !/(SECRET|PASSWORD|PRIVATE_KEY|TOKEN)/i.test(env)) {
          envVars.add(env);
        }
      }
    }

    if (
      exports.size === 0 &&
      routes.size === 0 &&
      cliFlags.size === 0 &&
      envVars.size === 0 &&
      file.status !== 'added'
    ) {
      continue;
    }

    const prefix = params.repo ? `${params.repo}:` : '';
    out.push({
      file: norm,
      suggested_glob: `${prefix}${suggestGlob(norm)}`,
      suggested_doc_path: suggestDocPath(norm, params.workspace ?? 'default', params.repo),
      exports: [...exports],
      routes: [...routes],
      cli_flags: [...cliFlags],
      env_vars: [...envVars],
    });
  }
  return out;
}

export function renderUntrackedDocStub(surface: UntrackedCodeSurface, prRef: string): string {
  const title = path.posix
    .basename(surface.file, path.posix.extname(surface.file))
    .replace(/[-_]+/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase());
  const lines = [
    `# ${title}`,
    '',
    `Auto-proposed from untracked code changes in ${prRef} (\`${surface.file}\`).`,
    '',
    '## Overview',
    '',
    'Summarize the purpose, behavior, and usage of this module.',
  ];
  if (surface.routes.length > 0) {
    lines.push('', '## HTTP Routes', '', ...surface.routes.map((r) => `- \`${r}\``));
  }
  if (surface.exports.length > 0) {
    lines.push('', '## Exported API', '', ...surface.exports.map((e) => `- \`${e}\``));
  }
  if (surface.cli_flags.length > 0) {
    lines.push('', '## CLI Flags', '', ...surface.cli_flags.map((f) => `- \`${f}\``));
  }
  if (surface.env_vars.length > 0) {
    lines.push('', '## Environment Variables', '', ...surface.env_vars.map((v) => `- \`${v}\``));
  }
  return `${lines.join('\n')}\n`;
}
