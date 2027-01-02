import { randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  DistralError,
  NotFoundError,
  OntologyViolationError,
  ValidationError,
  type AuthPrincipal,
  type AuthorizationBasis,
  type PropertyValue,
} from '@distral/shared';
import type { KnowledgeService } from '../knowledge-service.js';
import { readExport, sourceTreeFromZip } from './registry.js';
import type { ImportIssue, ImportSource } from './model.js';
import { planImport, renderPageBody, type ImportPlan, type ImportReport } from './plan.js';
import { looksLikeZip } from './zip-reader.js';
import type { FetchLike } from './api/http.js';
import { fetchNotionWorkspace } from './api/notion-api.js';
import { fetchConfluenceSpace } from './api/confluence-api.js';
import type { SnapshotBuilder } from './api/snapshot.js';

/**
 * Imports that run on the server, in steps a browser or the import command
 * can follow:
 *
 * 1. `create`: say how big the export is and where it goes.
 * 2. `appendUpload`: send the ZIP in parts small enough for a normal request.
 * 3. `plan`: read the export and work out every page and image. This is the
 *    dry run; nothing in the wiki changes.
 * 4. `start`: create the pages, in the background. `get` reports progress.
 *
 * Instead of 1 and 2, `fetchFromApi` fetches the pages from Notion or Confluence
 * with the person's token, in the background. The token is used for that fetch
 * only and is never written anywhere; a fetch a restart cuts off must be started again.
 *
 * Each session lives in its own folder beside the repository (never in Git)
 * and is removed a day after it was last touched, or when it is cancelled. Only
 * the person who created a session can see or use it. A run that a restart
 * interrupted can be started again; pages it already created are skipped.
 */

export const IMPORT_SESSION_TTL_MS = 24 * 60 * 60 * 1000;
export const DEFAULT_MAX_IMPORT_BYTES = 512 * 1024 * 1024;
/** Parts must fit inside the API's 4 MB request limit. */
export const IMPORT_CHUNK_BYTES = 3 * 1024 * 1024;
const MAX_OPEN_SESSIONS_PER_PERSON = 5;
/** One `[key, path]` line per page created, written as each page is made. */
const CREATED_LOG = 'created.jsonl';

export type ImportSessionState = 'fetching' | 'uploading' | 'uploaded' | 'planned' | 'running' | 'done' | 'failed' | 'interrupted';

export interface ImportSessionView {
  id: string;
  state: ImportSessionState;
  workspace: string;
  source: string;
  folder: string | null;
  filename: string;
  size: number;
  received: number;
  chunk_size: number;
  created_at: string;
  updated_at: string;
  report: ImportReport | null;
  progress: { done: number; total: number; current: string | null };
  /** Pages created so far, by path. */
  created: string[];
  /** Problems while running (the plan's report lists the rest). */
  run_issues: ImportIssue[];
  error: string | null;
}

interface StoredSession {
  id: string;
  owner: string;
  state: ImportSessionState;
  workspace: string;
  source: string;
  folder: string | null;
  filename: string;
  size: number;
  received: number;
  createdAt: string;
  updatedAt: string;
  report: ImportReport | null;
  progress: { done: number; total: number; current: string | null };
  createdPages: Record<string, string>;
  runIssues: ImportIssue[];
  error: string | null;
}

export interface ImportSessionOptions {
  dir: string;
  knowledge: KnowledgeService;
  maxBytes?: number;
  now?: () => Date;
  /** Importers beyond the built-in ones (from installed extensions), for the workspace being imported into. */
  extraSources?: (workspace: string, principal: AuthPrincipal) => ImportSource[];
  /** For fetches from Notion or Confluence; tests replace it. */
  fetch?: FetchLike;
  /** Confluence hosts allowed besides `*.atlassian.net`, e.g. a Data Center site. */
  confluenceHosts?: string[];
}

export type ApiImportInput =
  | { provider: 'notion'; workspace: string; folder?: string; token: string }
  | { provider: 'confluence'; workspace: string; folder?: string; siteUrl: string; email: string; token: string; spaceKey: string };

export interface CreateImportSessionInput {
  workspace: string;
  source?: string;
  folder?: string;
  filename: string;
  size: number;
}

export class ImportSessionService {
  readonly dir: string;
  readonly maxBytes: number;
  private readonly knowledge: KnowledgeService;
  private readonly now: () => Date;
  private readonly running = new Map<string, Promise<void>>();
  private readonly fetches = new Map<string, AbortController>();
  /** The last step asked for on each session; steps on one session run one after another. */
  private readonly steps = new Map<string, Promise<unknown>>();
  private readonly fetchImpl: FetchLike | undefined;
  private readonly confluenceHosts: string[];

  constructor(options: ImportSessionOptions) {
    this.dir = path.resolve(options.dir);
    this.knowledge = options.knowledge;
    this.maxBytes = options.maxBytes ?? DEFAULT_MAX_IMPORT_BYTES;
    this.now = options.now ?? (() => new Date());
    this.extraSources = options.extraSources ?? (() => []);
    this.fetchImpl = options.fetch;
    this.confluenceHosts = options.confluenceHosts ?? [];
  }

  /** Importers beyond the built-in ones that this person may use in `workspace`. */
  readonly extraSources: (workspace: string, principal: AuthPrincipal) => ImportSource[];

  /**
   * Runs a step that reads the session, works on it and saves it. Two at once
   * (a double click, a retried part) would both start from the same state.
   */
  private async exclusive<T>(id: string, step: () => Promise<T>): Promise<T> {
    const before = this.steps.get(id) ?? Promise.resolve();
    const mine = before.catch(() => undefined).then(step);
    this.steps.set(id, mine);
    try {
      return await mine;
    } finally {
      if (this.steps.get(id) === mine) this.steps.delete(id);
    }
  }

  // ---- Session files --------------------------------------------------------------------------

  private sessionDir(id: string): string {
    if (!/^imp_[a-f0-9]{24}$/.test(id)) throw new NotFoundError('Import not found');
    return path.join(this.dir, id);
  }

  private async load(principal: AuthPrincipal, id: string): Promise<StoredSession> {
    let session = await this.read(id);
    // A fetch or run may have ended between the read and now: read again before calling it cut off.
    if ((session.state === 'fetching' || session.state === 'running') && !this.running.has(id)) session = await this.read(id);
    if (session.owner !== principal.subject) throw new NotFoundError('Import not found');
    if (session.state === 'running' && !this.running.has(id)) session.state = 'interrupted';
    if (session.state === 'fetching' && !this.running.has(id)) {
      session.state = 'failed';
      session.error ??= 'The fetch stopped when the server restarted. Start it again; the token was not kept.';
    }
    return session;
  }

  private async read(id: string): Promise<StoredSession> {
    let session: StoredSession;
    try {
      session = JSON.parse(await fs.readFile(path.join(this.sessionDir(id), 'session.json'), 'utf8')) as StoredSession;
    } catch {
      throw new NotFoundError('Import not found');
    }
    // Pages created since the last save, so a restart never makes a second copy of them.
    const log = await fs.readFile(path.join(this.sessionDir(id), CREATED_LOG), 'utf8').catch(() => '');
    for (const line of log.split('\n')) {
      try {
        const [key, createdPath] = JSON.parse(line) as [string, string];
        session.createdPages[key] = createdPath;
      } catch {
        // Empty, or cut off while it was being written.
      }
    }
    return session;
  }

  private async save(session: StoredSession): Promise<void> {
    session.updatedAt = this.now().toISOString();
    const file = path.join(this.sessionDir(session.id), 'session.json');
    const tmp = `${file}.${randomBytes(4).toString('hex')}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(session));
    await fs.rename(tmp, file);
  }

  private view(s: StoredSession): ImportSessionView {
    return {
      id: s.id,
      state: s.state,
      workspace: s.workspace,
      source: s.source,
      folder: s.folder,
      filename: s.filename,
      size: s.size,
      received: s.received,
      chunk_size: IMPORT_CHUNK_BYTES,
      created_at: s.createdAt,
      updated_at: s.updatedAt,
      report: s.report,
      progress: s.progress,
      created: Object.values(s.createdPages),
      run_issues: s.runIssues,
      error: s.error,
    };
  }

  /** Removes sessions nobody has touched for a day. Returns how many went. */
  async sweep(): Promise<number> {
    let names: string[];
    try {
      names = await fs.readdir(this.dir);
    } catch {
      return 0;
    }
    let removed = 0;
    const cutoff = this.now().getTime() - IMPORT_SESSION_TTL_MS;
    for (const name of names) {
      if (!/^imp_[a-f0-9]{24}$/.test(name) || this.running.has(name)) continue;
      try {
        const stat = await fs.stat(path.join(this.dir, name, 'session.json'));
        if (stat.mtimeMs >= cutoff) continue;
      } catch {
        // A folder without a readable session file is left over from a failed create.
      }
      await fs.rm(path.join(this.dir, name), { recursive: true, force: true });
      removed += 1;
    }
    return removed;
  }

  // ---- Steps ----------------------------------------------------------------------------------

  async create(principal: AuthPrincipal, input: CreateImportSessionInput): Promise<ImportSessionView> {
    const workspace = this.checkTarget(principal, input.workspace);
    if (!Number.isInteger(input.size) || input.size <= 0) throw new ValidationError('The export is empty.');
    if (input.size > this.maxBytes) {
      throw new ValidationError(
        `This export is ${Math.ceil(input.size / 1024 / 1024)} MB; this server takes exports up to ${Math.round(this.maxBytes / 1024 / 1024)} MB. Export a smaller part, such as one space or one top-level page.`,
      );
    }
    const session = await this.newSession(principal, {
      state: 'uploading',
      workspace,
      source: input.source ?? 'auto',
      folder: input.folder,
      filename: input.filename,
      size: input.size,
    });
    await fs.writeFile(path.join(this.sessionDir(session.id), 'upload.zip'), Buffer.alloc(0));
    await this.save(session);
    return this.view(session);
  }

  /**
   * Fetches pages from Notion or Confluence with the person's token, in the
   * background, into the session's upload. Poll `get` until the state is
   * `uploaded`, then `plan` as for an upload.
   */
  async fetchFromApi(principal: AuthPrincipal, input: ApiImportInput): Promise<ImportSessionView> {
    const workspace = this.checkTarget(principal, input.workspace);
    if (!input.token?.trim()) throw new ValidationError('Give the token.');
    const label = input.provider === 'notion' ? 'Notion workspace' : `Confluence space ${input.spaceKey.trim()}`;
    const session = await this.newSession(principal, {
      state: 'fetching',
      workspace,
      source: 'api-snapshot',
      folder: input.folder,
      filename: label,
      size: 0,
    });
    await fs.writeFile(path.join(this.sessionDir(session.id), 'upload.zip'), Buffer.alloc(0));
    await this.save(session);
    const abort = new AbortController();
    this.fetches.set(session.id, abort);
    const job = this.runFetch(session, input, abort.signal).finally(() => {
      this.running.delete(session.id);
      this.fetches.delete(session.id);
    });
    this.running.set(session.id, job);
    return this.view(session);
  }

  private async runFetch(session: StoredSession, input: ApiImportInput, signal: AbortSignal): Promise<void> {
    let lastSave = 0;
    // Saves one after another, so a progress save can never land after the final one.
    let saving: Promise<void> = Promise.resolve();
    const onProgress = (p: { pages: number; total: number }) => {
      session.progress = { done: p.pages, total: p.total, current: null };
      const now = Date.now();
      if (now - lastSave > 1000) {
        lastSave = now;
        saving = saving.then(() => this.save(session)).catch(() => undefined);
      }
    };
    const common = {
      signal,
      onProgress,
      maxBytes: this.maxBytes,
      ...(this.fetchImpl ? { fetch: this.fetchImpl } : {}),
    };
    try {
      let snapshot: SnapshotBuilder;
      if (input.provider === 'notion') {
        snapshot = await fetchNotionWorkspace({ ...common, token: input.token });
      } else {
        snapshot = await fetchConfluenceSpace({
          ...common,
          siteUrl: input.siteUrl,
          email: input.email,
          token: input.token,
          spaceKey: input.spaceKey,
          extraHosts: this.confluenceHosts,
        });
      }
      const zip = await snapshot.toZip();
      if (zip.length > this.maxBytes) {
        throw new ValidationError(`The fetched pages come to ${Math.ceil(zip.length / 1024 / 1024)} MB; this server takes up to ${Math.round(this.maxBytes / 1024 / 1024)} MB. Import a smaller part.`);
      }
      await fs.writeFile(path.join(this.sessionDir(session.id), 'upload.zip'), zip);
      session.size = zip.length;
      session.received = zip.length;
      session.state = 'uploaded';
      session.error = null;
    } catch (err) {
      if (signal.aborted) return;
      session.state = 'failed';
      session.error = messageOf(err);
    }
    await saving;
    await this.save(session).catch(() => undefined);
  }

  private checkTarget(principal: AuthPrincipal, rawWorkspace: string): string {
    this.knowledge.policy.assertScope(principal, 'knowledge:write');
    const workspace = rawWorkspace.trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(workspace)) throw new ValidationError(`Invalid workspace "${rawWorkspace}"`);
    this.knowledge.policy.assertWorkspaceWrite(principal, workspace);
    return workspace;
  }

  private async newSession(
    principal: AuthPrincipal,
    init: { state: ImportSessionState; workspace: string; source: string; folder?: string | undefined; filename: string; size: number },
  ): Promise<StoredSession> {
    await this.sweep();
    const mine = await this.listOwn(principal);
    if (mine.filter((s) => s.state !== 'done').length >= MAX_OPEN_SESSIONS_PER_PERSON) {
      throw new ValidationError('You have several imports open already. Finish or cancel one first.');
    }
    const id = `imp_${randomBytes(12).toString('hex')}`;
    await fs.mkdir(this.sessionDir(id), { recursive: true });
    const now = this.now().toISOString();
    return {
      id,
      owner: principal.subject,
      state: init.state,
      workspace: init.workspace,
      source: init.source,
      folder: init.folder?.trim() || null,
      filename: init.filename.slice(0, 200),
      size: init.size,
      received: 0,
      createdAt: now,
      updatedAt: now,
      report: null,
      progress: { done: 0, total: 0, current: null },
      createdPages: {},
      runIssues: [],
      error: null,
    };
  }

  private async listOwn(principal: AuthPrincipal): Promise<StoredSession[]> {
    let names: string[] = [];
    try {
      names = await fs.readdir(this.dir);
    } catch {
      return [];
    }
    const out: StoredSession[] = [];
    for (const name of names) {
      try {
        out.push(await this.load(principal, name));
      } catch {
        // Not this person's, or not a session.
      }
    }
    return out;
  }

  async get(principal: AuthPrincipal, id: string): Promise<ImportSessionView> {
    return this.view(await this.load(principal, id));
  }

  /** Adds one part of the ZIP. `offset` must equal the bytes received so far, so a retried part is never added twice. */
  async appendUpload(principal: AuthPrincipal, id: string, offset: number, data: Buffer): Promise<ImportSessionView> {
    return this.exclusive(id, async () => {
      const session = await this.load(principal, id);
      if (session.state !== 'uploading') throw new ValidationError('This import has already been uploaded.');
      if (offset !== session.received) {
        throw new DistralError('UPLOAD_OFFSET_MISMATCH', `Expected the part at byte ${session.received}.`, 409, {
          received: session.received,
        });
      }
      if (data.length === 0 || data.length > IMPORT_CHUNK_BYTES) {
        throw new ValidationError(`Each part must be between 1 byte and ${IMPORT_CHUNK_BYTES} bytes.`);
      }
      if (session.received + data.length > session.size) throw new ValidationError('More data than the export size given.');
      await fs.appendFile(path.join(this.sessionDir(id), 'upload.zip'), data);
      session.received += data.length;
      if (session.received === session.size) session.state = 'uploaded';
      await this.save(session);
      return this.view(session);
    });
  }

  private async buildPlan(principal: AuthPrincipal, session: StoredSession) {
    const zip = await fs.readFile(path.join(this.sessionDir(session.id), 'upload.zip'));
    if (!looksLikeZip(zip)) throw new ValidationError('The upload is not a ZIP file.');
    const { tree, skipped } = sourceTreeFromZip(zip);
    const exp = await readExport(tree, session.source, undefined, this.extraSources(session.workspace, principal));
    exp.issues.unshift(...skipped.map((s) => ({ kind: 'skipped' as const, sourcePath: s.path, message: s.reason })));
    const existing = (await this.knowledge.store.listWikiFiles(`wiki/${session.workspace}`).catch(() => [] as string[])).filter(
      (p) => !Object.values(session.createdPages).includes(p),
    );
    const plan = planImport(exp, {
      workspace: session.workspace,
      ...(session.folder ? { folder: session.folder } : {}),
      existingPaths: existing,
    });
    // Pages already created by an earlier, interrupted run keep the path they got.
    for (const page of plan.pages) {
      const done = session.createdPages[page.key];
      if (done) page.path = done;
    }
    this.knowledge.policy.assertWorkspaceWrite(principal, session.workspace);
    return { plan, files: exp.files };
  }

  /** The dry run: reads the export and reports what the import would create. Changes nothing. */
  async plan(principal: AuthPrincipal, id: string): Promise<{ session: ImportSessionView; pages: Array<{ path: string; title: string; source_path: string; images: number }> }> {
    return this.exclusive(id, async () => {
      const session = await this.load(principal, id);
      if (session.state === 'uploading') throw new ValidationError('The export has not finished uploading.');
      if (session.state === 'fetching') throw new ValidationError('The pages are still being fetched.');
      if (session.received === 0) throw new ValidationError(session.error ?? 'Nothing was uploaded.');
      if (session.state === 'running') throw new ValidationError('This import is running.');
      const { plan } = await this.buildPlan(principal, session);
      session.report = plan.report;
      if (session.state === 'uploaded') session.state = 'planned';
      session.progress = { done: Object.keys(session.createdPages).length, total: plan.pages.length, current: null };
      await this.save(session);
      return {
        session: this.view(session),
        pages: plan.pages.map((p) => ({ path: p.path, title: p.title, source_path: p.sourcePath, images: p.assetKeys.length })),
      };
    });
  }

  /** Starts creating the pages in the background. Poll `get` for progress. */
  async start(principal: AuthPrincipal, id: string): Promise<ImportSessionView> {
    return this.exclusive(id, async () => {
      const session = await this.load(principal, id);
      if (!['planned', 'interrupted', 'failed'].includes(session.state)) {
        throw new ValidationError(
          session.state === 'done' ? 'This import has finished.' : session.state === 'running' ? 'This import is running.' : 'Run the dry run first.',
        );
      }
      this.knowledge.policy.assertScope(principal, 'knowledge:write');
      const { plan, files } = await this.buildPlan(principal, session);
      session.state = 'running';
      session.error = null;
      session.report = plan.report;
      session.progress = { done: Object.keys(session.createdPages).length, total: plan.pages.length, current: null };
      await this.save(session);
      const run = this.run(principal, session, plan, files).finally(() => this.running.delete(id));
      this.running.set(id, run);
      return this.view(session);
    });
  }

  /** For tests and shutdown: resolves when the session's run has ended. */
  async waitForRun(id: string): Promise<void> {
    await this.running.get(id);
  }

  async cancel(principal: AuthPrincipal, id: string): Promise<void> {
    return this.exclusive(id, async () => {
      const session = await this.load(principal, id);
      const fetching = this.fetches.get(id);
      if (fetching) {
        fetching.abort();
        await this.running.get(id)?.catch(() => undefined);
      } else if (this.running.has(id)) {
        throw new ValidationError('This import is running; wait for it to finish.');
      }
      await fs.rm(this.sessionDir(session.id), { recursive: true, force: true });
    });
  }

  private async run(
    principal: AuthPrincipal,
    session: StoredSession,
    plan: ImportPlan,
    files: { get(path: string): { data: Uint8Array } | undefined },
  ): Promise<void> {
    try {
      let sinceSave = 0;
      await executeImportPlan(this.knowledge, principal, plan, files, {
        intent: `Import from ${plan.report.sourceLabel} (${session.filename})`,
        alreadyCreated: session.createdPages,
        issues: session.runIssues,
        onPage: async (page, createdPath) => {
          if (createdPath) {
            session.createdPages[page.key] = createdPath;
            await fs.appendFile(path.join(this.sessionDir(session.id), CREATED_LOG), `${JSON.stringify([page.key, createdPath])}\n`);
          }
          session.progress.done += 1;
          session.progress.current = page.path;
          sinceSave += 1;
          if (sinceSave >= 10) {
            sinceSave = 0;
            await this.save(session);
          }
        },
      });
      session.progress.current = null;
      session.state = 'done';
      await this.save(session);
    } catch (err) {
      session.state = 'failed';
      session.error = messageOf(err);
      session.progress.current = null;
      await this.save(session).catch(() => undefined);
    }
  }
}

/**
 * Creates the pages of a plan, uploading the images they use first. Pages in
 * `alreadyCreated` (by key) are skipped. Problems with one page or image are
 * added to `issues` and the rest carry on. Used by import sessions and by the
 * `import_documents` MCP tool.
 */
export async function executeImportPlan(
  knowledge: KnowledgeService,
  principal: AuthPrincipal,
  plan: ImportPlan,
  files: { get(path: string): { data: Uint8Array } | undefined },
  options: {
    intent: string;
    /** The basis a caller already gave, such as an assistant's tool call; else the intent counts as the user's. */
    authorization?: AuthorizationBasis;
    actor?: string;
    client?: string;
    alreadyCreated?: Record<string, string>;
    issues: ImportIssue[];
    onPage?: (page: ImportPlan['pages'][number], createdPath: string | null) => void | Promise<void>;
  },
): Promise<{ created: Record<string, string> }> {
  const actor = options.actor ?? principal.subject;
  const client = options.client ?? 'distral-import';
  const label = plan.report.sourceLabel;
  const basis: AuthorizationBasis = options.authorization ?? { mode: 'user_directed', user_intent_summary: options.intent };
  const done = options.alreadyCreated ?? {};
  const created: Record<string, string> = {};
  const todo = plan.pages.filter((p) => !done[p.key]);
  const neededAssets = new Set(todo.flatMap((p) => p.assetKeys));
  const urls = new Map<string, string>();
  for (const asset of plan.assets) {
    if (!neededAssets.has(asset.key)) continue;
    const file = files.get(asset.key);
    if (!file) continue;
    try {
      const res = await knowledge.uploadAsset(principal, {
        workspace: plan.workspace,
        filename: asset.filename,
        data: Buffer.from(file.data.buffer, file.data.byteOffset, file.data.byteLength),
        actor,
        client,
        authorization_basis: basis,
      });
      urls.set(asset.key, res.url);
    } catch (err) {
      options.issues.push({ kind: 'warning', sourcePath: asset.sourcePath, message: `"${asset.filename}" could not be uploaded: ${messageOf(err)}` });
    }
  }

  for (const page of todo) {
    const properties: Record<string, PropertyValue> = { ...page.properties };
    if (page.createdAt) properties.source_created = page.createdAt;
    if (page.updatedAt) properties.source_updated = page.updatedAt;
    if (page.author) properties.source_author = page.author;
    const input = {
      page_path: page.path,
      title: page.title,
      workspace: plan.workspace,
      page_type: page.pageType,
      tags: page.tags,
      content_markdown: renderPageBody(page, urls) || `*(This page was empty in ${label}.)*`,
      sources: page.sources,
      properties,
      actor,
      client,
      authorization_basis: basis,
      change_summary: `Imported "${page.title}" from ${label}`,
    };
    let createdPath: string | null = null;
    try {
      const res = await createWithFallbacks(knowledge, principal, input, page.sourcePath, options.issues);
      createdPath = res.page_path;
      created[page.key] = res.page_path;
    } catch (err) {
      options.issues.push({ kind: 'warning', sourcePath: page.sourcePath, message: `The page could not be created: ${messageOf(err)}` });
    }
    await options.onPage?.(page, createdPath);
  }
  return { created };
}

async function createWithFallbacks(
  knowledge: KnowledgeService,
  principal: AuthPrincipal,
  input: Parameters<KnowledgeService['createPage']>[1],
  sourcePath: string,
  issues: ImportIssue[],
) {
  try {
    return await knowledge.createPage(principal, input);
  } catch (err) {
    if (err instanceof ValidationError && err.details?.diagram_issues) {
      // A diagram Mermaid can't draw: keep its text as plain code rather than lose the page.
      const plain = input.content_markdown.replace(/^([ ]{0,3}(?:`{3,}|~{3,})[ \t]*)mermaid\b/gim, '$1text');
      if (plain !== input.content_markdown) {
        issues.push({ kind: 'warning', sourcePath, message: "A diagram on this page can't be drawn, so the page's diagrams were kept as plain text." });
        return await createWithFallbacks(knowledge, principal, { ...input, content_markdown: plain }, sourcePath, issues);
      }
    }
    if (err instanceof OntologyViolationError && input.properties && Object.keys(input.properties).length) {
      // The wiki's ontology rejects some properties: keep them readable in the page instead.
      const table = Object.entries(input.properties)
        .map(([k, v]) => `| ${escapeCell(k)} | ${escapeCell(Array.isArray(v) ? v.join(', ') : String(v))} |`)
        .join('\n');
      issues.push({
        kind: 'warning',
        sourcePath,
        message: "This wiki's ontology didn't accept the page's properties, so they were added to the page as a table instead.",
      });
      return await knowledge.createPage(principal, {
        ...input,
        properties: {},
        content_markdown: `${input.content_markdown}\n\n| Property | Value |\n| --- | --- |\n${table}`,
      });
    }
    throw err;
  }
}

function escapeCell(text: string): string {
  return text.replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/\n+/g, ' ');
}

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
