import fs from 'node:fs';
import path from 'node:path';
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import {
  EXTENSION_MANIFEST_FILE,
  EXTENSION_PERMISSIONS,
  NotFoundError,
  ValidationError,
  hasCodeContributions,
  namespacedToolName,
  parseExtensionManifest,
  type AuthPrincipal,
  type ExtensionContributions,
  type ExtensionManifest,
  type ExtensionManifestIssue,
  type ExtensionPermission,
} from '@distral/shared';
import type { AuditStore } from './audit-store.js';
import { migrate, type Migration } from './migrations.js';

/**
 * Installed extensions and what an admin allowed each one to do.
 *
 * Extensions come from two places: manifests in a folder on the server
 * (EXTENSIONS_DIR, read at startup and on reload), and manifests an admin adds
 * through the API. Either way nothing is active until an admin enables it,
 * chooses the workspaces it applies to and grants permissions. A grant can be
 * smaller than what the manifest asks for; contributions that need a permission
 * that wasn't granted stay off. When a new version asks for more, the new
 * permissions stay ungranted until an admin grants them.
 *
 * Every change is written to the audit log. Extension code never runs here:
 * this registry only decides what Distral will offer and call.
 */

/** Schema history for the extensions table. Append only; see migrations.ts. */
export const EXTENSION_MIGRATIONS: readonly Migration[] = [
  {
    version: 1,
    name: 'baseline (extensions)',
    up: (db) =>
      db.exec(`
      CREATE TABLE IF NOT EXISTS extensions (
        id TEXT PRIMARY KEY,
        manifest_json TEXT NOT NULL,
        source TEXT NOT NULL CHECK (source IN ('directory', 'admin')),
        source_path TEXT,
        enabled INTEGER NOT NULL DEFAULT 0,
        granted_permissions TEXT NOT NULL DEFAULT '[]',
        workspaces TEXT NOT NULL DEFAULT '["*"]',
        signing_secret TEXT,
        installed_at TEXT NOT NULL,
        installed_by TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        enabled_at TEXT,
        enabled_by TEXT
      );
      `),
  },
];

export type ExtensionSource = 'directory' | 'admin';

export interface ExtensionProblem {
  /** The file that couldn't be loaded, relative to the extensions folder. */
  file: string;
  issues: ExtensionManifestIssue[];
}

export interface ExtensionContributionSummary {
  kind: keyof ExtensionContributions;
  name: string;
  title: string;
  /** False when the extension is off, or a permission it needs wasn't granted. */
  active: boolean;
  /** Permissions this contribution needs that weren't granted. */
  missing_permissions: ExtensionPermission[];
  /** For MCP tools: the name assistants see. */
  listed_as?: string;
}

export interface ExtensionSummary {
  id: string;
  name: string;
  version: string;
  description: string;
  publisher: ExtensionManifest['publisher'];
  homepage: string | null;
  license: string | null;
  source: ExtensionSource;
  source_path: string | null;
  enabled: boolean;
  workspaces: string[];
  requested_permissions: ExtensionPermission[];
  granted_permissions: ExtensionPermission[];
  /** The runtime's host, shown so admins know where calls go. Null for declarative-only extensions. */
  runtime_host: string | null;
  has_signing_secret: boolean;
  contributions: ExtensionContributionSummary[];
  installed_at: string;
  installed_by: string;
  updated_at: string;
  enabled_at: string | null;
  enabled_by: string | null;
}

/** An enabled extension as other parts of Distral see it: only what was granted. */
export interface ActiveExtension {
  id: string;
  manifest: ExtensionManifest;
  granted_permissions: ExtensionPermission[];
  workspaces: string[];
}

interface ExtensionRow {
  id: string;
  manifest_json: string;
  source: ExtensionSource;
  source_path: string | null;
  enabled: number;
  granted_permissions: string;
  workspaces: string;
  signing_secret: string | null;
  installed_at: string;
  installed_by: string;
  updated_at: string;
  enabled_at: string | null;
  enabled_by: string | null;
}

const WORKSPACE_RE = /^(\*|[a-z0-9][a-z0-9_-]{0,63})$/;

/** Contributions that run in the extension's service, and the permissions each one needs. */
function contributionPermissions(kind: keyof ExtensionContributions, item: unknown): ExtensionPermission[] {
  if (kind === 'importers') return ['import:files'];
  if (kind === 'event_handlers') {
    const handler = item as { include_content?: boolean };
    return handler.include_content ? ['events:metadata', 'events:content'] : ['events:metadata'];
  }
  return [];
}

function summarizeContributions(
  manifest: ExtensionManifest,
  enabled: boolean,
  granted: ReadonlySet<ExtensionPermission>,
): ExtensionContributionSummary[] {
  const out: ExtensionContributionSummary[] = [];
  const c = manifest.contributes;
  const push = (kind: keyof ExtensionContributions, item: { name: string; title: string }, extra?: Partial<ExtensionContributionSummary>) => {
    const missing = contributionPermissions(kind, item).filter((p) => !granted.has(p));
    out.push({ kind, name: item.name, title: item.title, active: enabled && missing.length === 0, missing_permissions: missing, ...extra });
  };
  for (const t of c.templates) push('templates', t);
  if (c.ontology) {
    const types = Object.keys(c.ontology.types).length;
    const relations = Object.keys(c.ontology.relations).length;
    push('ontology', {
      name: 'ontology',
      title: `${types} page type${types === 1 ? '' : 's'}, ${relations} relation${relations === 1 ? '' : 's'}`,
    });
  }
  for (const p of c.prompts) push('prompts', p);
  for (const t of c.mcp_tools) push('mcp_tools', t, { listed_as: namespacedToolName(manifest.id, t.name) });
  for (const i of c.importers) push('importers', i);
  for (const h of c.event_handlers) push('event_handlers', h);
  for (const b of c.blocks) push('blocks', b);
  return out;
}

function runtimeHost(manifest: ExtensionManifest): string | null {
  if (!manifest.runtime) return null;
  try {
    return new URL(manifest.runtime.base_url).host;
  } catch {
    return null;
  }
}

/** Finds manifests in a folder: `<name>/distral-extension.json` and `<name>.distral-extension.json`. */
function findManifestFiles(dir: string): string[] {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const files: string[] = [];
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (entry.name.startsWith('.')) continue;
    if (entry.isDirectory()) {
      const candidate = path.join(dir, entry.name, EXTENSION_MANIFEST_FILE);
      if (fs.existsSync(candidate)) files.push(candidate);
    } else if (entry.isFile() && entry.name.endsWith(`.${EXTENSION_MANIFEST_FILE}`)) {
      files.push(path.join(dir, entry.name));
    }
  }
  return files;
}

/** Largest manifest file read from disk or accepted through the API. */
export const MAX_EXTENSION_MANIFEST_BYTES = 512 * 1024;

/**
 * Reads and parses one manifest file. The size is checked on the opened file and the
 * same descriptor is read, so a file swapped between the check and the read can't
 * get past the limit.
 */
function readManifestFile(file: string): { ok: true; value: unknown } | { ok: false; message: string } {
  let fd: number;
  try {
    fd = fs.openSync(file, 'r');
  } catch (err) {
    return { ok: false, message: `Couldn't open it: ${(err as NodeJS.ErrnoException).code ?? (err as Error).message}` };
  }
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile()) return { ok: false, message: 'Not a regular file' };
    if (stat.size > MAX_EXTENSION_MANIFEST_BYTES) {
      return { ok: false, message: `Larger than ${MAX_EXTENSION_MANIFEST_BYTES / 1024} KB` };
    }
    const buf = Buffer.alloc(MAX_EXTENSION_MANIFEST_BYTES + 1);
    const n = fs.readSync(fd, buf, 0, buf.length, 0);
    if (n > MAX_EXTENSION_MANIFEST_BYTES) return { ok: false, message: `Larger than ${MAX_EXTENSION_MANIFEST_BYTES / 1024} KB` };
    try {
      return { ok: true, value: JSON.parse(buf.subarray(0, n).toString('utf8')) };
    } catch (err) {
      return { ok: false, message: `Not valid JSON: ${(err as Error).message}` };
    }
  } finally {
    fs.closeSync(fd);
  }
}

export class ExtensionRegistry {
  private readonly db: DatabaseSync;
  private readonly audit: AuditStore | undefined;
  private readonly distralVersion: string;
  private readonly key: Buffer;
  private problems: ExtensionProblem[] = [];

  constructor(deps: {
    db: DatabaseSync;
    audit?: AuditStore;
    /** The running Distral version, checked against each manifest's engines.distral. */
    distralVersion: string;
    /** Server secret that signing secrets are encrypted with at rest. */
    secretKeyMaterial: string;
  }) {
    this.db = deps.db;
    this.audit = deps.audit;
    this.distralVersion = deps.distralVersion;
    this.key = createHash('sha256').update('distral-extension-secrets\0').update(deps.secretKeyMaterial).digest();
  }

  init(): void {
    migrate(this.db, 'extensions', EXTENSION_MIGRATIONS);
  }

  // -------------------------------------------------------------------------
  // Loading
  // -------------------------------------------------------------------------

  /**
   * Reads every manifest in `dir`. New ones are added switched off; changed ones
   * are updated in place and keep their grants. Folder extensions whose file is
   * gone are removed. Files that don't validate are reported, not loaded.
   */
  loadDirectory(dir: string | undefined): { loaded: string[]; removed: string[]; problems: ExtensionProblem[] } {
    const problems: ExtensionProblem[] = [];
    const loaded: string[] = [];
    const seen = new Set<string>();
    const files = dir ? findManifestFiles(dir) : [];
    for (const file of files) {
      const rel = dir ? path.relative(dir, file) : file;
      const read = readManifestFile(file);
      if (!read.ok) {
        problems.push({ file: rel, issues: [{ path: '(file)', message: read.message }] });
        continue;
      }
      const input = read.value;
      const res = parseExtensionManifest(input, { distralVersion: this.distralVersion });
      if (!res.ok) {
        problems.push({ file: rel, issues: res.issues });
        continue;
      }
      const id = res.manifest.id;
      if (seen.has(id)) {
        problems.push({ file: rel, issues: [{ path: 'id', message: `Another file in the folder already uses "${id}"` }] });
        continue;
      }
      const existing = this.getRow(id);
      if (existing && existing.source === 'admin') {
        problems.push({ file: rel, issues: [{ path: 'id', message: `"${id}" was already added by an admin; remove one of the two` }] });
        continue;
      }
      seen.add(id);
      this.upsert(res.manifest, 'directory', rel, 'system:extensions-dir');
      loaded.push(id);
    }
    const removed: string[] = [];
    for (const row of this.rows()) {
      if (row.source === 'directory' && !seen.has(row.id)) {
        this.db.prepare('DELETE FROM extensions WHERE id = ?').run(row.id);
        removed.push(row.id);
        this.record('system:extensions-dir', 'extension:remove', row.id, `Removed ${row.id}: its manifest is no longer in the extensions folder`);
      }
    }
    this.problems = problems;
    return { loaded, removed, problems };
  }

  /** Problems from the last folder load. */
  listProblems(): ExtensionProblem[] {
    return this.problems;
  }

  /** Checks a manifest without installing it. */
  validate(input: unknown): ReturnType<typeof parseExtensionManifest> {
    return parseExtensionManifest(input, { distralVersion: this.distralVersion });
  }

  // -------------------------------------------------------------------------
  // Admin actions
  // -------------------------------------------------------------------------

  /** Adds (or updates) an extension from a manifest an admin supplied. It starts switched off. */
  install(principal: AuthPrincipal, input: unknown): ExtensionSummary {
    const res = this.validate(input);
    if (!res.ok) {
      throw new ValidationError('The manifest has problems', { issues: res.issues });
    }
    const existing = this.getRow(res.manifest.id);
    if (existing && existing.source === 'directory') {
      throw new ValidationError(
        `"${res.manifest.id}" comes from the server's extensions folder; update the file there instead`,
      );
    }
    this.upsert(res.manifest, 'admin', null, principal.subject);
    return this.get(res.manifest.id);
  }

  /**
   * Switches an extension on for the given workspaces with the given permissions.
   * Returns a signing secret when one was just created (the only time it is shown).
   */
  enable(
    principal: AuthPrincipal,
    id: string,
    options: { permissions: string[]; workspaces: string[] },
  ): { extension: ExtensionSummary; signing_secret: string | null } {
    const row = this.requireRow(id);
    const manifest = this.manifestOf(row);
    const requested = new Set(manifest.permissions);
    const permissions: ExtensionPermission[] = [];
    for (const p of options.permissions) {
      if (!(p in EXTENSION_PERMISSIONS)) throw new ValidationError(`Unknown permission "${p}"`);
      if (!requested.has(p as ExtensionPermission)) {
        throw new ValidationError(`"${manifest.name}" doesn't ask for "${p}", so it can't be granted`);
      }
      if (!permissions.includes(p as ExtensionPermission)) permissions.push(p as ExtensionPermission);
    }
    if (permissions.includes('events:content') && !permissions.includes('events:metadata')) {
      throw new ValidationError('"events:content" can only be granted together with "events:metadata"');
    }
    const workspaces = [...new Set(options.workspaces.map((w) => w.trim()).filter(Boolean))];
    if (workspaces.length === 0) throw new ValidationError('Choose at least one workspace, or * for all');
    for (const w of workspaces) {
      if (!WORKSPACE_RE.test(w)) throw new ValidationError(`"${w}" is not a workspace name`);
    }
    if (workspaces.includes('*') && workspaces.length > 1) {
      throw new ValidationError('Use * alone for every workspace, or list workspaces without it');
    }

    let secret: string | null = null;
    let stored = row.signing_secret;
    if (hasCodeContributions(manifest.contributes) && !stored) {
      secret = `dst_ext_${randomBytes(32).toString('base64url')}`;
      stored = this.encrypt(secret);
    }
    const now = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE extensions SET enabled = 1, granted_permissions = ?, workspaces = ?, signing_secret = ?,
           enabled_at = ?, enabled_by = ?, updated_at = ? WHERE id = ?`,
      )
      .run(JSON.stringify(permissions), JSON.stringify(workspaces), stored, now, principal.subject, now, id);
    this.record(
      principal.subject,
      'extension:enable',
      id,
      `Enabled ${id} ${manifest.version} for ${workspaces.join(', ')} with ${permissions.length ? permissions.join(', ') : 'no permissions'}`,
    );
    return { extension: this.get(id), signing_secret: secret };
  }

  disable(principal: AuthPrincipal, id: string): ExtensionSummary {
    this.requireRow(id);
    this.db
      .prepare('UPDATE extensions SET enabled = 0, updated_at = ? WHERE id = ?')
      .run(new Date().toISOString(), id);
    this.record(principal.subject, 'extension:disable', id, `Disabled ${id}`);
    return this.get(id);
  }

  /** Makes a new signing secret; the old one stops working at once. */
  rotateSecret(principal: AuthPrincipal, id: string): string {
    const row = this.requireRow(id);
    if (!hasCodeContributions(this.manifestOf(row).contributes)) {
      throw new ValidationError(`${id} has nothing that runs in its own service, so it has no signing secret`);
    }
    const secret = `dst_ext_${randomBytes(32).toString('base64url')}`;
    this.db
      .prepare('UPDATE extensions SET signing_secret = ?, updated_at = ? WHERE id = ?')
      .run(this.encrypt(secret), new Date().toISOString(), id);
    this.record(principal.subject, 'extension:rotate-secret', id, `Made a new signing secret for ${id}`);
    return secret;
  }

  /** Removes an extension an admin added. Folder extensions are removed by deleting their file. */
  uninstall(principal: AuthPrincipal, id: string): void {
    const row = this.requireRow(id);
    if (row.source === 'directory') {
      throw new ValidationError(
        `${id} comes from the server's extensions folder (${row.source_path}); delete that file to remove it, or disable it here`,
      );
    }
    this.db.prepare('DELETE FROM extensions WHERE id = ?').run(id);
    this.record(principal.subject, 'extension:remove', id, `Removed ${id}`);
  }

  // -------------------------------------------------------------------------
  // Reading
  // -------------------------------------------------------------------------

  list(): ExtensionSummary[] {
    return this.rows().map((row) => this.summarize(row));
  }

  get(id: string): ExtensionSummary {
    return this.summarize(this.requireRow(id));
  }

  /** Enabled extensions that apply to `workspace`, with only what was granted. */
  active(workspace?: string): ActiveExtension[] {
    return this.rows()
      .filter((row) => row.enabled === 1)
      .map((row) => ({
        id: row.id,
        manifest: this.manifestOf(row),
        granted_permissions: JSON.parse(row.granted_permissions) as ExtensionPermission[],
        workspaces: JSON.parse(row.workspaces) as string[],
      }))
      .filter((ext) => !workspace || ext.workspaces.includes('*') || ext.workspaces.includes(workspace));
  }

  /** The signing secret for calls to an enabled extension's runtime, or null. */
  signingSecret(id: string): string | null {
    const row = this.getRow(id);
    if (!row || row.enabled !== 1 || !row.signing_secret) return null;
    return this.decrypt(row.signing_secret);
  }

  // -------------------------------------------------------------------------
  // Internals
  // -------------------------------------------------------------------------

  private rows(): ExtensionRow[] {
    return this.db.prepare('SELECT * FROM extensions ORDER BY id').all() as unknown as ExtensionRow[];
  }

  private getRow(id: string): ExtensionRow | undefined {
    return this.db.prepare('SELECT * FROM extensions WHERE id = ?').get(id) as unknown as ExtensionRow | undefined;
  }

  private requireRow(id: string): ExtensionRow {
    const row = this.getRow(id);
    if (!row) throw new NotFoundError(`No extension "${id}" is installed`);
    return row;
  }

  private manifestOf(row: ExtensionRow): ExtensionManifest {
    // Stored manifests were validated on the way in; parse again so defaults added in later
    // versions of the schema are filled in.
    const res = parseExtensionManifest(JSON.parse(row.manifest_json), { allowReservedPublisher: true });
    if (!res.ok) throw new ValidationError(`The stored manifest for ${row.id} no longer validates`, { issues: res.issues });
    return res.manifest;
  }

  private upsert(manifest: ExtensionManifest, source: ExtensionSource, sourcePath: string | null, actor: string): void {
    const now = new Date().toISOString();
    const json = JSON.stringify(manifest);
    const existing = this.getRow(manifest.id);
    if (!existing) {
      this.db
        .prepare(
          `INSERT INTO extensions (id, manifest_json, source, source_path, installed_at, installed_by, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(manifest.id, json, source, sourcePath, now, actor, now);
      this.record(actor, 'extension:install', manifest.id, `Added ${manifest.id} ${manifest.version} (switched off)`);
      return;
    }
    if (existing.manifest_json === json && existing.source_path === sourcePath) return;
    // A new version keeps its grants, minus anything it no longer asks for.
    const stillRequested = new Set(manifest.permissions);
    const granted = (JSON.parse(existing.granted_permissions) as ExtensionPermission[]).filter((p) => stillRequested.has(p));
    // A runtime that moved to another host gets a new secret only when an admin re-enables it.
    const moved = runtimeHost(this.manifestOf(existing)) !== runtimeHost(manifest);
    const keepEnabled = existing.enabled === 1 && !moved;
    this.db
      .prepare(
        `UPDATE extensions SET manifest_json = ?, source_path = ?, granted_permissions = ?, enabled = ?,
           signing_secret = ?, updated_at = ? WHERE id = ?`,
      )
      .run(json, sourcePath, JSON.stringify(granted), keepEnabled ? 1 : 0, moved ? null : existing.signing_secret, now, manifest.id);
    this.record(
      actor,
      'extension:update',
      manifest.id,
      moved && existing.enabled === 1
        ? `Updated ${manifest.id} to ${manifest.version}; switched off because its service moved to another host`
        : `Updated ${manifest.id} to ${manifest.version}`,
    );
  }

  private summarize(row: ExtensionRow): ExtensionSummary {
    const manifest = this.manifestOf(row);
    const granted = JSON.parse(row.granted_permissions) as ExtensionPermission[];
    const enabled = row.enabled === 1;
    return {
      id: row.id,
      name: manifest.name,
      version: manifest.version,
      description: manifest.description,
      publisher: manifest.publisher,
      homepage: manifest.homepage ?? null,
      license: manifest.license ?? null,
      source: row.source,
      source_path: row.source_path,
      enabled,
      workspaces: JSON.parse(row.workspaces) as string[],
      requested_permissions: manifest.permissions,
      granted_permissions: granted,
      runtime_host: runtimeHost(manifest),
      has_signing_secret: Boolean(row.signing_secret),
      contributions: summarizeContributions(manifest, enabled, new Set(granted)),
      installed_at: row.installed_at,
      installed_by: row.installed_by,
      updated_at: row.updated_at,
      enabled_at: row.enabled_at,
      enabled_by: row.enabled_by,
    };
  }

  private record(actor: string, operation: string, id: string, summary: string): void {
    this.audit?.record({
      actor,
      client: 'web',
      subject: actor,
      operation,
      workspace: '*',
      pageIds: [],
      pagePaths: [],
      sources: [{ type: 'other', ref: `extension:${id}` }],
      outcome: 'committed',
      summary,
    });
  }

  private encrypt(plain: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv);
    const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
    return `v1:${iv.toString('base64url')}:${cipher.getAuthTag().toString('base64url')}:${data.toString('base64url')}`;
  }

  private decrypt(stored: string): string {
    const [v, iv, tag, data] = stored.split(':');
    if (v !== 'v1' || !iv || !tag || data === undefined) throw new Error('Unreadable extension secret');
    const decipher = createDecipheriv('aes-256-gcm', this.key, Buffer.from(iv, 'base64url'));
    decipher.setAuthTag(Buffer.from(tag, 'base64url'));
    return Buffer.concat([decipher.update(Buffer.from(data, 'base64url')), decipher.final()]).toString('utf8');
  }
}

/** The permissions catalog as the admin API returns it. */
export function describeExtensionPermissions(): Array<{ key: ExtensionPermission; description: string }> {
  return (Object.keys(EXTENSION_PERMISSIONS) as ExtensionPermission[]).map((key) => ({
    key,
    description: EXTENSION_PERMISSIONS[key],
  }));
}

