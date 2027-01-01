import { createHash } from 'node:crypto';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { simpleGit, type SimpleGit } from 'simple-git';
import YAML from 'yaml';
import {
  NotFoundError,
  RemoteSyncConflictError,
  ValidationError,
  normalizeAssetPath,
  normalizeSpecFilePath,
  normalizeWikiPath,
  parseCanonicalMarkdown,
  serializeCanonicalMarkdown,
  sha256,
  trimChar,
  type PageFrontmatter,
  type SourceRef,
} from '@distral/shared';

/** Lists the files of the commit being written, so a crash in the middle can be undone. */
const WRITE_JOURNAL = 'distral-writing.json';

export interface StoredPage {
  pagePath: string;
  raw: string;
  frontmatter: PageFrontmatter;
  body: string;
  contentHash: string;
  revision: string;
}

export interface StoredRawFile {
  rawPath: string;
  raw: string;
  contentHash: string;
  revision: string;
  title: string;
  updatedAt: string;
}

/** The workspace a raw capture was made in, from the `Workspace:` line of its header. */
export function rawCaptureWorkspace(raw: string): string {
  const header = raw.split(/^---$/m, 1)[0]!;
  return header.match(/^Workspace:(.*)$/m)?.[1]?.trim() || 'default';
}

export interface CommitMetadata {
  operation:
    | 'init'
    | 'create'
    | 'update'
    | 'link'
    | 'supersede'
    | 'raw_capture'
    | 'verify'
    | 'asset_upload'
    | 'move'
    | 'delete'
    | 'restore'
    | 'snapshot_create';
  summary: string;
  actor: string;
  client: string;
  /** The signed-in user or credential that made the change, when it differs from `actor`. */
  subject?: string;
  pageIds: string[];
  intent?: string;
  sources?: SourceRef[];
}

/** A file to write, or (with `delete: true`) a tracked file to remove, in one commit. */
export type FileChange =
  | { relPath: string; content: string | Buffer; delete?: undefined }
  | { relPath: string; delete: true };

/** Pages in the trash live at trash/<trash id>/<original wiki path>. */
export const TRASH_ROOT = 'trash';

export interface RevisionSummary {
  commitSha: string;
  authorName: string;
  authorEmail: string;
  committedAt: string;
  subject: string;
  trailers: Record<string, string[]>;
  changedFiles: string[];
}

export interface RevisionDetail extends RevisionSummary {
  body: string;
  diff: string;
}

export interface RemoteSyncResult {
  status: 'up_to_date' | 'pushed' | 'pulled';
  remote: string;
  branch: string;
  headSha: string;
  pulledCommits: number;
  pushedCommits: number;
}

const DEFAULT_WORKSPACE_POLICY_YAML = YAML.stringify({
  version: 1,
  default_workspace: 'default',
  allow_raw_capture: false,
  require_mutation_intent: true,
  enforce_human_locks: true,
  default_review_interval_days: 60,
  auto_sync_mode: 'direct_when_in_scope',
  scoped_task_policies: [
    {
      id: 'coding-agent-docs',
      description:
        'Allows coding agents working on an authorized issue/PR to create, update, and link documentation pages with explicit source references.',
      enabled: true,
      allowed_workspaces: ['*'],
      allowed_operations: ['create', 'update', 'link', 'supersede'],
    },
  ],
  allowed_page_types: [
    'architecture',
    'decision',
    'spec',
    'guide',
    'runbook',
    'note',
    'reference',
    'index',
  ],
});

const DEFAULT_TAXONOMY_YAML = YAML.stringify({
  version: 1,
  workspaces: [
    {
      slug: 'default',
      name: 'Default Workspace',
      description: 'General canonical knowledge pages',
    },
  ],
  naming_conventions: {
    path_pattern: 'wiki/<workspace>/<kebab-case-topic>.md',
    id_pattern: 'dst_<workspace>_<slug>',
  },
  tags: ['architecture', 'decision', 'spec', 'runbook'],
});

/**
 * Starter ontology for new wikis. It declares a few typed properties and the
 * relations agents most often need; nothing is required, so existing writing
 * habits keep working. Teams tighten it by editing _schema/ontology.yaml.
 */
const DEFAULT_ONTOLOGY_YAML = `# Typed vocabulary shared by people, chatbots and coding agents.
# Writes that break it are rejected with the allowed values (enforcement: warn commits them and reports instead).
version: 1
enforcement: reject
types:
  decision:
    description: A choice that was made, and why.
    properties:
      decision_status: { type: enum, values: [proposed, accepted, rejected, superseded] }
      decided_on: { type: date }
      owner: { type: string }
  spec:
    description: What something should do.
    properties:
      spec_status: { type: enum, values: [draft, review, approved, implemented] }
      owner: { type: string }
  architecture:
    description: How a system is built.
    properties:
      system: { type: string }
  runbook:
    description: Steps to operate or fix something.
    properties:
      service: { type: string }
      severity: { type: enum, values: [low, medium, high, critical] }
relations:
  depends_on:
    description: This page needs the other one to make sense or to work.
    from: ['*']
    to: ['*']
  implements:
    description: This page carries out a decision, spec or design.
    from: [spec, guide, runbook, architecture, note]
    to: [decision, spec, architecture]
  decided_in:
    description: The decision behind what this page describes.
    from: ['*']
    to: [decision]
  part_of:
    description: The larger system or index this page belongs to.
    from: ['*']
    to: [architecture, spec, index]
    max: 1
  documents:
    description: This guide or reference explains the other page.
    from: [guide, reference, runbook, note]
    to: ['*']
`;

const DEFAULT_PAGE_SCHEMA_JSON = JSON.stringify(
  {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    title: 'Distral Canonical Page Frontmatter',
    type: 'object',
    required: ['id', 'title', 'workspace', 'page_type', 'status', 'created_at', 'updated_at'],
    properties: {
      id: { type: 'string', pattern: '^dst_[a-z0-9][a-z0-9_-]{2,80}$' },
      title: { type: 'string', minLength: 1, maxLength: 200 },
      workspace: { type: 'string', minLength: 1, maxLength: 64 },
      page_type: {
        type: 'string',
        enum: ['architecture', 'decision', 'spec', 'guide', 'runbook', 'note', 'reference', 'index'],
      },
      status: { type: 'string', enum: ['draft', 'active', 'superseded', 'archived'] },
      tags: { type: 'array', items: { type: 'string' } },
      created_at: { type: 'string', format: 'date-time' },
      updated_at: { type: 'string', format: 'date-time' },
      sources: { type: 'array' },
      related: { type: 'array', items: { type: 'string' } },
      supersedes: { type: 'array', items: { type: 'string' } },
      superseded_by: { type: ['string', 'null'] },
      superseded_decisions: { type: 'array' },
      properties: { type: 'object', description: 'Typed properties declared in _schema/ontology.yaml' },
      relations: {
        type: 'array',
        description: 'Typed relations declared in _schema/ontology.yaml',
        items: {
          type: 'object',
          required: ['rel', 'to'],
          properties: { rel: { type: 'string', pattern: '^[a-z][a-z0-9_]{0,40}$' }, to: { type: 'string' } },
        },
      },
      verified_at: { type: 'string', format: 'date-time' },
      verified_by: { type: 'string' },
      review_interval_days: { type: 'integer', minimum: 1, maximum: 3650 },
      last_modified_by: { type: 'object' },
    },
  },
  null,
  2,
);

/**
 * Adds frontmatter fields that newer versions know about to a page-schema.json
 * that Distral wrote earlier. Only ever adds properties; anything the owner
 * changed or added stays as it is. Returns null when nothing needs adding or the
 * file isn't Distral's own schema.
 */
export function upgradePageSchemaJson(existing: string): string | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(existing);
  } catch {
    return null;
  }
  const defaults = JSON.parse(DEFAULT_PAGE_SCHEMA_JSON) as { title: string; properties: Record<string, unknown> };
  if (
    !parsed ||
    typeof parsed !== 'object' ||
    (parsed as { title?: unknown }).title !== defaults.title ||
    typeof (parsed as { properties?: unknown }).properties !== 'object' ||
    (parsed as { properties?: unknown }).properties === null
  ) {
    return null;
  }
  const schema = parsed as { properties: Record<string, unknown> };
  let added = false;
  for (const [key, value] of Object.entries(defaults.properties)) {
    if (!(key in schema.properties)) {
      schema.properties[key] = value;
      added = true;
    }
  }
  return added ? `${JSON.stringify(schema, null, 2)}\n` : null;
}

/** Everything in a commit message is one line per fact: a line break could write a `Distral-User:` line of its own. */
function oneLine(text: string): string {
  return text.replace(/[\r\n]+/g, ' ');
}

function parseTrailers(rawBody: string): { body: string; trailers: Record<string, string[]> } {
  const trailers: Record<string, string[]> = {};
  const lines = rawBody.split(/\r?\n/);
  const bodyLines: string[] = [];

  for (const line of lines) {
    const match = line.match(/^(Distral-[A-Za-z-]+):\s*(.+)$/);
    if (match) {
      const key = match[1]!;
      const value = match[2]!.trim();
      trailers[key] = trailers[key] ?? [];
      trailers[key]!.push(value);
    } else {
      bodyLines.push(line);
    }
  }

  return {
    body: bodyLines.join('\n').trim(),
    trailers,
  };
}

export class GitKnowledgeStore {
  readonly repoDir: string;
  private readonly git: SimpleGit;
  private writeQueue: Promise<void> = Promise.resolve();

  constructor(repoDir: string) {
    this.repoDir = path.resolve(repoDir);
    fsSync.mkdirSync(this.repoDir, { recursive: true });
    this.git = simpleGit(this.repoDir);
  }

  /**
   * Serializes mutating Git operations in-process to prevent index.lock races.
   */
  /** Called with how long each write waited for the single-writer lock, in seconds. */
  onWriteLockWait?: (seconds: number) => void;

  async withWriteLock<T>(fn: () => Promise<T>): Promise<T> {
    let release!: () => void;
    const prev = this.writeQueue;
    this.writeQueue = new Promise<void>((resolve) => {
      release = resolve;
    });
    const waitStart = process.hrtime.bigint();
    await prev;
    this.onWriteLockWait?.(Number(process.hrtime.bigint() - waitStart) / 1e9);
    try {
      return await fn();
    } finally {
      release();
    }
  }

  async init(): Promise<{ headSha: string }> {
    return this.withWriteLock(async () => {
      await fs.mkdir(this.repoDir, { recursive: true });
      const gitDirExists = await this.pathExists(path.join(this.repoDir, '.git'));
      if (!gitDirExists) {
        await this.git.init(['--initial-branch=main']);
      }

      await this.git.addConfig('user.name', 'Distral Docs');
      await this.git.addConfig('user.email', 'distral@local');
      // Print paths as they are; the default writes 船.md as "\350\210\271.md".
      await this.git.addConfig('core.quotePath', 'false');
      await this.recoverInterruptedWrite();

      const now = new Date().toISOString();
      const bootstrapFiles: Array<{ relPath: string; content: string }> = [];

      const policyPath = '_schema/workspace-policy.yaml';
      if (!(await this.pathExists(this.resolveSafePath(policyPath)))) {
        bootstrapFiles.push({ relPath: policyPath, content: DEFAULT_WORKSPACE_POLICY_YAML });
      }

      const taxonomyPath = '_schema/taxonomy.yaml';
      if (!(await this.pathExists(this.resolveSafePath(taxonomyPath)))) {
        bootstrapFiles.push({ relPath: taxonomyPath, content: DEFAULT_TAXONOMY_YAML });
      }

      const ontologyPath = '_schema/ontology.yaml';
      if (!(await this.pathExists(this.resolveSafePath(ontologyPath)))) {
        bootstrapFiles.push({ relPath: ontologyPath, content: DEFAULT_ONTOLOGY_YAML });
      }

      const pageSchemaPath = '_schema/page-schema.json';
      let upgradedPageSchema = false;
      if (!(await this.pathExists(this.resolveSafePath(pageSchemaPath)))) {
        bootstrapFiles.push({ relPath: pageSchemaPath, content: `${DEFAULT_PAGE_SCHEMA_JSON}\n` });
      } else {
        const upgraded = upgradePageSchemaJson(
          await fs.readFile(this.resolveSafePath(pageSchemaPath), 'utf8'),
        );
        if (upgraded) {
          bootstrapFiles.push({ relPath: pageSchemaPath, content: upgraded });
          upgradedPageSchema = true;
        }
      }

      if (bootstrapFiles.length > 0) {
        const onlySchemaUpgrade = upgradedPageSchema && bootstrapFiles.length === 1;
        const result = await this.commitFilesInternal(bootstrapFiles, {
          operation: 'init',
          summary: onlySchemaUpgrade
            ? 'Add newer frontmatter fields to _schema/page-schema.json'
            : 'Initialize canonical Distral repository schema',
          actor: 'system',
          client: 'distral-bootstrap',
          pageIds: [],
        });
        return { headSha: result.commitSha };
      }

      const headSha = await this.getHeadSha();
      return { headSha };
    });
  }

  /**
   * Cleans up after a server that was killed while writing. Git's own lock files
   * would block every later commit, and files written but not committed would be
   * a change nobody was told succeeded, so those paths go back to the last commit.
   * Only paths this store was writing are touched, never edits made by hand.
   */
  private async recoverInterruptedWrite(): Promise<void> {
    const gitDir = path.join(this.repoDir, '.git');
    // This process is the repository's only writer and hasn't written yet.
    for (const lock of ['index.lock', 'HEAD.lock', 'refs/heads/main.lock']) {
      await fs.rm(path.join(gitDir, lock), { force: true });
    }
    const journal = path.join(gitDir, WRITE_JOURNAL);
    let paths: string[];
    try {
      paths = JSON.parse(await fs.readFile(journal, 'utf8')) as string[];
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return;
      paths = []; // killed while writing the journal itself, before any page file changed
    }
    const succeeds = (args: string[]) =>
      this.git.raw(args).then(
        () => true,
        () => false,
      );
    // No commit yet means the very first one was interrupted: init writes those files again.
    const hasHead = await succeeds(['rev-parse', '--verify', '-q', 'HEAD']);
    for (const relPath of paths) {
      const absPath = this.resolveSafePath(relPath);
      if (hasHead) await this.git.raw(['reset', '-q', 'HEAD', '--', relPath]);
      if (hasHead && (await succeeds(['cat-file', '-e', `HEAD:${relPath}`]))) {
        await this.git.raw(['checkout', 'HEAD', '--', relPath]);
      } else {
        await fs.rm(absPath, { force: true });
        await this.removeEmptyParents(path.dirname(absPath));
      }
    }
    await fs.rm(journal, { force: true });
  }

  resolveSafePath(relPath: string): string {
    const clean = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
    if (!clean || clean.includes('\0')) {
      throw new ValidationError(`Invalid repository path "${relPath}"`);
    }
    const resolved = path.resolve(this.repoDir, clean);
    if (resolved !== this.repoDir && !resolved.startsWith(`${this.repoDir}${path.sep}`)) {
      throw new ValidationError(`Path "${relPath}" escapes repository root`);
    }
    return resolved;
  }

  async readRawRepoFile(relPath: string): Promise<string> {
    const absPath = this.resolveSafePath(relPath);
    try {
      return await fs.readFile(absPath, 'utf8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        throw new NotFoundError(`File not found: ${relPath}`, { path: relPath });
      }
      throw err;
    }
  }

  async pageExists(pagePath: string): Promise<boolean> {
    const normalized = normalizeWikiPath(pagePath);
    return this.pathExists(this.resolveSafePath(normalized));
  }

  async getHeadSha(): Promise<string> {
    const sha = (await this.git.revparse(['HEAD'])).trim();
    return sha;
  }

  async getFileRevision(relPath: string): Promise<string> {
    const logOut = await this.git.raw(['log', '-n', '1', '--format=%H', '--', relPath]);
    const sha = logOut.trim();
    if (sha) {
      return sha;
    }
    return this.getHeadSha();
  }

  async readFileAtRevision(commitSha: string, relPath: string): Promise<string> {
    if (!/^[a-f0-9]{7,40}\^?$/i.test(commitSha)) {
      throw new ValidationError(`Invalid commit SHA "${commitSha}"`);
    }
    const cleanRel = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
    this.resolveSafePath(cleanRel);
    try {
      return await this.git.show([`${commitSha}:${cleanRel}`]);
    } catch {
      throw new NotFoundError(`File "${cleanRel}" not found at revision ${commitSha}`, {
        commit_sha: commitSha,
        path: cleanRel,
      });
    }
  }

  /**
   * A page as it was at a commit, wherever it was then. Pages keep their id when
   * they move, so `pagePath` (where the page is now) is only tried first.
   */
  async readPageAtRevision(
    commitSha: string,
    page: { pagePath: string; pageId: string },
  ): Promise<{ pagePath: string; frontmatter: PageFrontmatter; body: string }> {
    const current = normalizeWikiPath(page.pagePath);
    const read = async (relPath: string) => {
      try {
        const parsed = parseCanonicalMarkdown(await this.readFileAtRevision(commitSha, relPath));
        return parsed.frontmatter.id === page.pageId ? { pagePath: relPath, ...parsed } : null;
      } catch (err) {
        if (err instanceof NotFoundError) return null;
        throw err;
      }
    };
    const samePath = await read(current);
    if (samePath) return samePath;
    // Exit code 1 (nothing found) rejects, which means the same here as an empty answer.
    const found = await this.git
      .raw(['grep', '-l', '-z', '-F', '-e', page.pageId, commitSha, '--', 'wiki/'])
      .catch(() => '');
    for (const match of found.split('\0')) {
      const relPath = match.slice(match.indexOf(':') + 1);
      const moved = relPath ? await read(relPath) : null;
      if (moved) return moved;
    }
    throw new NotFoundError(`Page "${current}" did not exist at revision ${commitSha}`, {
      commit_sha: commitSha,
      path: current,
    });
  }

  /**
   * The newest commit of every page and raw capture, read in one pass. Asking
   * Git file by file takes a process each, which is slow for a whole wiki.
   */
  async listFileRevisions(): Promise<Map<string, string>> {
    const revisions = new Map<string, string>();
    const log = await this.git.raw(['log', '--no-renames', '--format=%x1e%H', '--name-only', '--', 'wiki', 'raw']);
    for (const entry of log.split('\x1e')) {
      const [sha, ...files] = entry.split('\n').filter(Boolean);
      for (const file of files) if (!revisions.has(file)) revisions.set(file, sha!);
    }
    return revisions;
  }

  /** Ids of the pages in the trash. They come back with these ids when restored. */
  async listTrashedPageIds(): Promise<Set<string>> {
    const ids = new Set<string>();
    for (const file of await this.listTrashFiles()) {
      const raw = await fs.readFile(this.resolveSafePath(file), 'utf8').catch(() => '');
      const id = /^id:[ \t]*["']?([A-Za-z0-9_-]+)/m.exec(raw)?.[1];
      if (id) ids.add(id);
    }
    return ids;
  }

  /** A page without its revision, which is the slow part: for looking through many pages. */
  async readPageContent(pagePath: string): Promise<Omit<StoredPage, 'revision'>> {
    const normalized = normalizeWikiPath(pagePath);
    const absPath = this.resolveSafePath(normalized);
    let raw: string;
    try {
      raw = await fs.readFile(absPath, 'utf8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        throw new NotFoundError(`Page not found: ${normalized}`, { page_path: normalized });
      }
      throw err;
    }

    const parsed = parseCanonicalMarkdown(raw);
    return {
      pagePath: normalized,
      raw,
      frontmatter: parsed.frontmatter,
      body: parsed.body,
      contentHash: sha256(raw),
    };
  }

  async readPageFile(pagePath: string): Promise<StoredPage> {
    const page = await this.readPageContent(pagePath);
    return { ...page, revision: await this.getFileRevision(page.pagePath) };
  }

  async listWikiFiles(rootPath = 'wiki'): Promise<string[]> {
    const normalizedRoot = trimChar(rootPath.replace(/\\/g, '/'), '/') || 'wiki';
    const allowedRoot =
      normalizedRoot === 'wiki' ||
      normalizedRoot.startsWith('wiki/') ||
      normalizedRoot === 'docs' ||
      normalizedRoot.startsWith('docs/');
    if (!allowedRoot) {
      throw new ValidationError(`Root path "${rootPath}" must be inside wiki/ or docs/`);
    }
    const absRoot = this.resolveSafePath(normalizedRoot);
    if (!(await this.pathExists(absRoot))) {
      return [];
    }
    const files: string[] = [];
    await this.walkMarkdownFiles(absRoot, normalizedRoot, files);
    return files.sort();
  }

  /** Lists canonical Markdown pages across both `/wiki/` and `/docs/` zones. */
  async listCanonicalPageFiles(): Promise<string[]> {
    const [wikiFiles, docsFiles] = await Promise.all([
      this.listWikiFiles('wiki'),
      this.listWikiFiles('docs'),
    ]);
    return [...wikiFiles, ...docsFiles].sort();
  }

  async readSpecFile(specPath: string): Promise<{ specPath: string; content: string; contentHash: string }> {
    const normalized = normalizeSpecFilePath(specPath);
    const content = await this.readRawRepoFile(normalized);
    return { specPath: normalized, content, contentHash: sha256(content) };
  }

  async listSpecFiles(workspace?: string): Promise<string[]> {
    const rootRel = workspace ? `docs/${workspace}` : 'docs';
    const absRoot = this.resolveSafePath(rootRel);
    if (!(await this.pathExists(absRoot))) return [];
    const out: string[] = [];
    const walk = async (dirAbs: string, relPrefix: string): Promise<void> => {
      const entries = await fs.readdir(dirAbs, { withFileTypes: true });
      for (const entry of entries) {
        if (entry.name.startsWith('.')) continue;
        const entryAbs = path.join(dirAbs, entry.name);
        const entryRel = `${relPrefix}/${entry.name}`;
        if (entry.isDirectory()) {
          await walk(entryAbs, entryRel);
        } else if (entry.isFile() && /\.(ya?ml|json)$/i.test(entry.name)) {
          try {
            out.push(normalizeSpecFilePath(entryRel));
          } catch {
            // Skip invalid paths
          }
        }
      }
    };
    await walk(absRoot, rootRel);
    return out.sort();
  }

  async listFilesAtCommit(commitSha: string, prefix = ''): Promise<string[]> {
    if (!/^[a-f0-9]{7,40}$/i.test(commitSha)) {
      throw new ValidationError(`Invalid commit SHA "${commitSha}"`);
    }
    const args = ['ls-tree', '-r', '--name-only', commitSha];
    if (prefix) args.push('--', prefix);
    const raw = await this.git.raw(args).catch(() => '');
    return raw
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean)
      .sort();
  }

  async createTag(tagName: string, commitSha: string, message: string): Promise<void> {
    if (!/^[a-zA-Z0-9._/-]+$/.test(tagName) || tagName.includes('..')) {
      throw new ValidationError(`Invalid Git tag name "${tagName}"`);
    }
    if (!/^[a-f0-9]{7,40}$/i.test(commitSha)) {
      throw new ValidationError(`Invalid commit SHA "${commitSha}"`);
    }
    await this.git.raw(['tag', '-a', tagName, commitSha, '-m', message]);
  }

  async readPageFileAtCommit(pagePath: string, commitSha: string): Promise<StoredPage> {
    const normalized = normalizeWikiPath(pagePath);
    if (!/^[a-f0-9]{7,40}$/i.test(commitSha)) {
      throw new ValidationError(`Invalid commit SHA "${commitSha}"`);
    }
    let raw: string;
    try {
      raw = await this.git.raw(['show', `${commitSha}:${normalized}`]);
    } catch {
      throw new NotFoundError(`Page "${normalized}" not found at commit ${commitSha.slice(0, 12)}`);
    }
    const { frontmatter, body } = parseCanonicalMarkdown(raw);
    return {
      pagePath: normalized,
      raw,
      frontmatter,
      body,
      contentHash: sha256(raw),
      revision: commitSha,
    };
  }

  async listRawFiles(): Promise<string[]> {
    const absRaw = path.join(this.repoDir, 'raw');
    if (!(await this.pathExists(absRaw))) {
      return [];
    }
    const files: string[] = [];
    await this.walkMarkdownFiles(absRaw, 'raw', files);
    return files.sort();
  }

  async readAssetFile(assetPath: string): Promise<{
    assetPath: string;
    buffer: Buffer;
    size: number;
    contentHash: string;
  }> {
    const normalized = normalizeAssetPath(assetPath);
    const absPath = this.resolveSafePath(normalized);
    let buffer: Buffer;
    try {
      buffer = await fs.readFile(absPath);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        throw new NotFoundError(`Asset not found: ${normalized}`, { asset_path: normalized });
      }
      throw err;
    }
    return {
      assetPath: normalized,
      buffer,
      size: buffer.length,
      contentHash: createHash('sha256').update(buffer).digest('hex'),
    };
  }

  async listAssetFiles(workspace?: string): Promise<string[]> {
    const rootRel = workspace ? `assets/${workspace}` : 'assets';
    const absRoot = this.resolveSafePath(rootRel);
    if (!(await this.pathExists(absRoot))) {
      return [];
    }
    const files: string[] = [];
    const walk = async (dirAbs: string, relPrefix: string): Promise<void> => {
      const entries = await fs.readdir(dirAbs, { withFileTypes: true });
      for (const entry of entries) {
        if (entry.name.startsWith('.')) continue;
        const entryAbs = path.join(dirAbs, entry.name);
        const entryRel = `${relPrefix}/${entry.name}`;
        if (entry.isDirectory()) {
          await walk(entryAbs, entryRel);
        } else if (entry.isFile()) {
          try {
            files.push(normalizeAssetPath(entryRel));
          } catch {
            // Skip files outside valid asset extensions
          }
        }
      }
    };
    await walk(absRoot, rootRel);
    return files.sort();
  }

  async readRawCaptureFile(rawPath: string): Promise<StoredRawFile> {
    const clean = path.posix.normalize(rawPath.replace(/\\/g, '/').replace(/^\/+/, ''));
    if (!clean.startsWith('raw/') || !clean.endsWith('.md')) {
      throw new ValidationError(`Invalid raw capture path "${rawPath}"`);
    }
    const raw = await this.readRawRepoFile(clean);
    const revision = await this.getFileRevision(clean);
    const headingMatch = raw.match(/^#\s+(.+)$/m);
    const stat = await fs.stat(this.resolveSafePath(clean));
    return {
      rawPath: clean,
      raw,
      contentHash: sha256(raw),
      revision,
      title: headingMatch?.[1]?.trim() || path.basename(clean, '.md'),
      updatedAt: stat.mtime.toISOString(),
    };
  }

  /**
   * Executes an atomic multi-file Git commit. Rolls back uncommitted changes on failure.
   */
  async commitFilesAtomic(
    writes: FileChange[],
    meta: CommitMetadata,
  ): Promise<{ commitSha: string; changedFiles: string[] }> {
    return this.commitFilesInternal(writes, meta);
  }

  private async commitFilesInternal(
    writes: FileChange[],
    meta: CommitMetadata,
  ): Promise<{ commitSha: string; changedFiles: string[] }> {
    if (writes.length === 0) {
      throw new ValidationError('commitFilesAtomic requires at least one file');
    }

    const touchedPaths: string[] = [];
    const journal = path.join(this.repoDir, '.git', WRITE_JOURNAL);
    try {
      await fs.writeFile(
        journal,
        JSON.stringify(writes.map((w) => w.relPath.replace(/\\/g, '/').replace(/^\/+/, ''))),
      );
      for (const write of writes) {
        const cleanRel = write.relPath.replace(/\\/g, '/').replace(/^\/+/, '');
        const absPath = this.resolveSafePath(cleanRel);
        if (write.delete) {
          await fs.rm(absPath, { force: true });
          await this.removeEmptyParents(path.dirname(absPath));
          touchedPaths.push(cleanRel);
          continue;
        }
        await fs.mkdir(path.dirname(absPath), { recursive: true });
        if (Buffer.isBuffer(write.content)) {
          await fs.writeFile(absPath, write.content);
        } else {
          await fs.writeFile(absPath, write.content, 'utf8');
        }
        touchedPaths.push(cleanRel);
      }

      await this.git.add(touchedPaths);

      const status = await this.git.status();
      if (
        status.staged.length === 0 &&
        status.created.length === 0 &&
        status.modified.length === 0 &&
        status.deleted.length === 0 &&
        status.renamed.length === 0
      ) {
        const headSha = await this.getHeadSha();
        return { commitSha: headSha, changedFiles: touchedPaths };
      }

      const trailerLines = [
        `Distral-Operation: ${meta.operation}`,
        `Distral-Actor: ${oneLine(meta.actor)}`,
        `Distral-Client: ${oneLine(meta.client)}`,
      ];
      if (meta.subject && meta.subject !== meta.actor) {
        trailerLines.push(`Distral-User: ${oneLine(meta.subject)}`);
      }
      for (const pageId of meta.pageIds) {
        trailerLines.push(`Distral-Page-Id: ${pageId}`);
      }
      if (meta.intent) {
        trailerLines.push(`Distral-Intent: ${oneLine(meta.intent).slice(0, 240)}`);
      }
      for (const src of meta.sources ?? []) {
        trailerLines.push(`Distral-Source: ${src.type}:${oneLine(src.ref)}`);
      }

      const commitMessage = `${meta.operation}: ${oneLine(meta.summary)}\n\n${trailerLines.join('\n')}`;
      await this.git.commit(commitMessage, touchedPaths);
      const commitSha = await this.getHeadSha();

      return {
        commitSha,
        changedFiles: touchedPaths,
      };
    } catch (err) {
      await this.rollbackWorkingTree();
      throw err;
    } finally {
      await fs.rm(journal, { force: true });
    }
  }

  private async rollbackWorkingTree(): Promise<void> {
    try {
      const hasHead = await this.git
        .revparse(['--verify', 'HEAD'])
        .then(() => true)
        .catch(() => false);
      if (hasHead) {
        await this.git.reset(['--hard', 'HEAD']);
      }
      await this.git.clean('f', ['-d']);
    } catch {
      // Best-effort rollback
    }
  }

  /** Paths a commit changed. */
  async listChangedFiles(commitSha: string): Promise<string[]> {
    if (!/^[a-f0-9]{7,40}$/i.test(commitSha)) {
      throw new ValidationError(`Invalid commit SHA "${commitSha}"`);
    }
    const out = await this.git
      .raw(['diff-tree', '--no-commit-id', '--name-only', '-r', '--root', commitSha])
      .catch(() => {
        throw new NotFoundError(`Revision not found: ${commitSha}`, { commit_sha: commitSha });
      });
    return out
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
  }

  /** One commit with its diff. With `onlyFiles`, the diff covers just those files. */
  async getRevision(commitSha: string, onlyFiles?: string[]): Promise<RevisionDetail> {
    if (!/^[a-f0-9]{7,40}$/i.test(commitSha)) {
      throw new ValidationError(`Invalid commit SHA "${commitSha}"`);
    }
    let headerRaw: string;
    try {
      headerRaw = await this.git.raw([
        'show',
        '--no-patch',
        '--format=%H%x1f%an%x1f%ae%x1f%aI%x1f%s%x1f%b',
        commitSha,
      ]);
    } catch {
      throw new NotFoundError(`Revision not found: ${commitSha}`, { commit_sha: commitSha });
    }

    const [fullSha = commitSha, authorName = '', authorEmail = '', committedAt = '', subject = '', bodyRaw = ''] =
      headerRaw.split('\x1f');

    const filesRaw = await this.git.raw([
      'diff-tree',
      '--no-commit-id',
      '--name-only',
      '-r',
      '--root',
      fullSha.trim(),
    ]);
    const changedFiles = filesRaw
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);

    // --no-renames: a move out of a hidden workspace must not show where the page came from.
    const diff = await this.git.raw([
      'show',
      '--format=',
      ...(onlyFiles ? ['--no-renames'] : []),
      fullSha.trim(),
      ...(onlyFiles ? ['--', ...onlyFiles.map((f) => `:(literal)${f}`)] : []),
    ]);
    const parsedBody = parseTrailers(bodyRaw);

    return {
      commitSha: fullSha.trim(),
      authorName: authorName.trim(),
      authorEmail: authorEmail.trim(),
      committedAt: committedAt.trim(),
      subject: subject.trim(),
      body: parsedBody.body,
      trailers: parsedBody.trailers,
      changedFiles,
      diff: diff.trim(),
    };
  }

  /**
   * Commits, newest first. For one page, its history continues at the places it
   * was before a move or a stay in the trash, and stops where the page was
   * created: an older page that used the same address is a different page.
   */
  async listRevisions(options?: { pagePath?: string; limit?: number }): Promise<RevisionSummary[]> {
    const limit = Math.min(Math.max(options?.limit ?? 10, 1), 50);
    if (!options?.pagePath) return (await this.logCommits(limit)).map(({ added: _added, ...rev }) => rev);

    const revisions: RevisionSummary[] = [];
    let relPath: string | null = normalizeWikiPath(options.pagePath);
    let from = 'HEAD';
    while (relPath && revisions.length < limit) {
      const commits: Array<RevisionSummary & { added: boolean }> = await this.logCommits(
        limit - revisions.length,
        from,
        relPath,
      );
      const start = commits.findIndex((c) => c.added);
      const own = start === -1 ? commits : commits.slice(0, start + 1);
      revisions.push(...own.map(({ added: _added, ...rev }) => rev));
      if (start === -1) break;
      const arrival = commits[start]!;
      const previous = await this.pathBefore(arrival, relPath);
      // The commit that moved the page is already listed, so go on from the one before it.
      from = `${arrival.commitSha}^`;
      relPath = previous;
    }
    return revisions;
  }

  /** Where a page was before the commit that put it at `relPath`, or null if that commit created it. */
  private async pathBefore(commit: RevisionSummary, relPath: string): Promise<string | null> {
    const idIn = async (rev: string, file: string): Promise<string | null> => {
      try {
        return parseCanonicalMarkdown(await this.git.show([`${rev}:${file}`])).frontmatter.id;
      } catch {
        return null;
      }
    };
    const others = commit.changedFiles.filter(
      (f) =>
        f !== relPath &&
        f.endsWith('.md') &&
        (f.startsWith('wiki/') || f.startsWith('docs/') || f.startsWith(`${TRASH_ROOT}/`)),
    );
    if (others.length === 0) return null;
    const id = await idIn(commit.commitSha, relPath);
    if (!id) return null;
    for (const file of others) {
      if ((await idIn(`${commit.commitSha}^`, file)) !== id) continue;
      if ((await idIn(commit.commitSha, file)) !== id) return file;
    }
    return null;
  }

  /** `added` says whether the commit put a file at `relPath` that wasn't there before. */
  private async logCommits(
    limit: number,
    from = 'HEAD',
    relPath?: string,
  ): Promise<Array<RevisionSummary & { added: boolean }>> {
    const logRaw = await this.git
      .raw([
        'log',
        '-n',
        `${limit}`,
        '--no-renames',
        '--format=%x1e%H%x1f%an%x1f%ae%x1f%aI%x1f%s%x1f%b%x1f',
        ...(relPath ? ['--name-status'] : []),
        from,
        '--',
        ...(relPath ? [relPath] : []),
      ])
      .catch(() => '');
    const entries = logRaw
      .split('\x1e')
      .map((s) => s.trim())
      .filter(Boolean);

    return Promise.all(
      entries.map(async (entry) => {
        const [commitSha = '', authorName = '', authorEmail = '', committedAt = '', subject = '', bodyRaw = '', status = ''] =
          entry.split('\x1f');
        const filesRaw = await this.git
          .raw(['diff-tree', '--no-commit-id', '--name-only', '-r', '--root', commitSha])
          .catch(() => '');
        return {
          commitSha,
          authorName: authorName.trim(),
          authorEmail: authorEmail.trim(),
          committedAt: committedAt.trim(),
          subject: subject.trim(),
          trailers: parseTrailers(bodyRaw).trailers,
          changedFiles: filesRaw
            .split(/\r?\n/)
            .map((s) => s.trim())
            .filter(Boolean),
          added: status.trim().startsWith('A'),
        };
      }),
    );
  }

  /**
   * Optional two-way Git remote sync. Never force-pushes or auto-merges divergent histories;
   * surfaces REMOTE_DIVERGED with ahead/behind counts instead.
   */
  async syncRemote(options?: {
    remoteName?: string;
    remoteUrl?: string;
    branch?: string;
  }): Promise<RemoteSyncResult> {
    return this.withWriteLock(async () => {
      const remoteName = options?.remoteName ?? 'origin';
      const branch = options?.branch ?? 'main';

      if (options?.remoteUrl) {
        const remotes = await this.git.getRemotes();
        if (remotes.some((r) => r.name === remoteName)) {
          await this.git.remote(['set-url', remoteName, options.remoteUrl]);
        } else {
          await this.git.addRemote(remoteName, options.remoteUrl);
        }
      }

      const remotes = await this.git.getRemotes();
      if (!remotes.some((r) => r.name === remoteName)) {
        throw new ValidationError(`Git remote "${remoteName}" is not configured`);
      }

      await this.git.fetch(remoteName, branch).catch((err) => {
        const msg = err instanceof Error ? err.message : String(err);
        if (!msg.includes("couldn't find remote ref")) {
          throw err;
        }
      });

      const remoteRef = `refs/remotes/${remoteName}/${branch}`;
      const remoteExists = await this.git
        .revparse(['--verify', remoteRef])
        .then(() => true)
        .catch(() => false);

      if (!remoteExists) {
        await this.git.push(remoteName, branch, ['--set-upstream']);
        const headSha = await this.getHeadSha();
        return {
          status: 'pushed',
          remote: remoteName,
          branch,
          headSha,
          pulledCommits: 0,
          pushedCommits: 1,
        };
      }

      const countsRaw = (
        await this.git.raw(['rev-list', '--left-right', '--count', `HEAD...${remoteRef}`])
      ).trim();
      const [aheadStr = '0', behindStr = '0'] = countsRaw.split(/\s+/);
      const ahead = Number.parseInt(aheadStr, 10) || 0;
      const behind = Number.parseInt(behindStr, 10) || 0;

      if (ahead > 0 && behind > 0) {
        throw new RemoteSyncConflictError(
          `Local repository and ${remoteName}/${branch} have diverged (${ahead} ahead, ${behind} behind). Resolve manually via git rebase or merge without losing canonical history.`,
          {
            remote: remoteName,
            branch,
            ahead,
            behind,
            head_sha: await this.getHeadSha(),
            remote_sha: (await this.git.revparse([remoteRef])).trim(),
          },
        );
      }

      if (behind > 0 && ahead === 0) {
        await this.git.merge([remoteRef, '--ff-only']);
        const headSha = await this.getHeadSha();
        return {
          status: 'pulled',
          remote: remoteName,
          branch,
          headSha,
          pulledCommits: behind,
          pushedCommits: 0,
        };
      }

      if (ahead > 0 && behind === 0) {
        await this.git.push(remoteName, branch);
        const headSha = await this.getHeadSha();
        return {
          status: 'pushed',
          remote: remoteName,
          branch,
          headSha,
          pulledCommits: 0,
          pushedCommits: ahead,
        };
      }

      return {
        status: 'up_to_date',
        remote: remoteName,
        branch,
        headSha: await this.getHeadSha(),
        pulledCommits: 0,
        pushedCommits: 0,
      };
    });
  }

  /** Removes folders left empty by a delete, stopping at the top-level folder. */
  private async removeEmptyParents(absDir: string): Promise<void> {
    let dir = absDir;
    while (dir.startsWith(`${this.repoDir}${path.sep}`)) {
      const rel = path.relative(this.repoDir, dir);
      if (!rel.includes(path.sep)) return; // keep wiki/, trash/ themselves
      const entries = await fs.readdir(dir).catch(() => null);
      if (!entries || entries.length > 0) return;
      await fs.rmdir(dir).catch(() => undefined);
      dir = path.dirname(dir);
    }
  }

  /** Every page file in the trash, as trash/<trash id>/wiki/....md paths. */
  async listTrashFiles(): Promise<string[]> {
    const absTrash = path.join(this.repoDir, TRASH_ROOT);
    if (!(await this.pathExists(absTrash))) return [];
    const files: string[] = [];
    await this.walkMarkdownFiles(absTrash, TRASH_ROOT, files);
    return files.sort();
  }

  /** Reads a trashed page. `trashPath` must be trash/<trash id>/wiki/....md. */
  async readTrashedPage(trashPath: string): Promise<StoredPage> {
    const clean = trashPath.replace(/\\/g, '/').replace(/^\/+/, '');
    const parts = clean.split('/');
    if (
      parts.length < 4 ||
      parts[0] !== TRASH_ROOT ||
      !/^[A-Za-z0-9-]{6,64}$/.test(parts[1] ?? '') ||
      parts[2] !== 'wiki'
    ) {
      throw new ValidationError(`Invalid trash path "${trashPath}"`);
    }
    // Re-check the wiki part with the normal page rules.
    const wikiPart = normalizeWikiPath(parts.slice(2).join('/'));
    const relPath = `${TRASH_ROOT}/${parts[1]}/${wikiPart}`;
    let raw: string;
    try {
      raw = await fs.readFile(this.resolveSafePath(relPath), 'utf8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        throw new NotFoundError(`Not in the trash: ${relPath}`, { trash_path: relPath });
      }
      throw err;
    }
    const parsed = parseCanonicalMarkdown(raw);
    return {
      pagePath: relPath,
      raw,
      frontmatter: parsed.frontmatter,
      body: parsed.body,
      contentHash: sha256(raw),
      revision: await this.getFileRevision(relPath),
    };
  }

  private async walkMarkdownFiles(absDir: string, relPrefix: string, out: string[]): Promise<void> {
    const entries = await fs.readdir(absDir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      const entryAbs = path.join(absDir, entry.name);
      const entryRel = `${relPrefix}/${entry.name}`;
      if (entry.isDirectory()) {
        await this.walkMarkdownFiles(entryAbs, entryRel, out);
      } else if (entry.isFile() && entry.name.endsWith('.md')) {
        out.push(entryRel);
      }
    }
  }

  private async pathExists(targetPath: string): Promise<boolean> {
    try {
      await fs.access(targetPath);
      return true;
    } catch {
      return false;
    }
  }
}
