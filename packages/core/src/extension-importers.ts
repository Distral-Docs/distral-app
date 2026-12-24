import { posix } from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  EXTENSION_API_VERSION,
  ImportResponseSchema,
  type AuthPrincipal,
  type ImporterContribution,
  type ImportRequest,
} from '@distral/shared';
import type { ActiveExtension, ExtensionRegistry } from './extension-registry.js';
import { ExtensionCallError, type ExtensionCaller } from './extension-caller.js';
import type { ExtensionTokenIssuer } from './extension-mcp.js';
import type { ImportedExport, ImportedPage, ImportIssue, ImportSource } from './importers/model.js';
import { extname, type SourceTree } from './importers/source-tree.js';

/**
 * Importers that installed extensions contribute, as ordinary import sources.
 *
 * An extension importer handles single files by extension (`.opml`, `.enex`, ...). The person
 * uploads a ZIP as for any import; every file in it with a matching extension is sent to the
 * extension, one call per file, and the documents it answers with become pages. Everything after
 * that (paths, links between pages, images, the dry run and the report) is the same import code
 * the built-in sources use, so an extension only has to turn its format into Markdown.
 */

/** Import source ids for extension importers look like `ext:acme.opml/outline`. */
export const EXTENSION_IMPORT_SOURCE_PREFIX = 'ext:';
/** Time one file may take to convert. */
export const EXTENSION_IMPORT_TIMEOUT_MS = 60_000;
/** Largest answer for one file: 500 documents of up to 2 MB is more than any import needs. */
export const EXTENSION_IMPORT_MAX_RESPONSE_BYTES = 16 * 1024 * 1024;
/** Files sent to one importer in one import. More are reported as left out. */
export const EXTENSION_IMPORT_MAX_FILES = 2000;

export function extensionImportSourceId(extensionId: string, importer: string): string {
  return `${EXTENSION_IMPORT_SOURCE_PREFIX}${extensionId}/${importer}`;
}

export interface ExtensionImportDeps {
  registry: ExtensionRegistry;
  caller: ExtensionCaller;
  /** The server's public URL, sent as context.distral_url. */
  distralUrl: string;
  issueToken?: ExtensionTokenIssuer;
}

/**
 * The importers this person may use for an import into `workspace`: from enabled extensions that
 * were granted `import:files` and are allowed in that workspace.
 */
export function extensionImportSources(
  deps: ExtensionImportDeps,
  workspace: string,
  principal: AuthPrincipal,
): ImportSource[] {
  const out: ImportSource[] = [];
  for (const ext of deps.registry.active(workspace)) {
    if (!ext.manifest.runtime || !ext.granted_permissions.includes('import:files')) continue;
    for (const importer of ext.manifest.contributes.importers) {
      out.push(importSourceFor(deps, ext, importer, workspace, principal));
    }
  }
  return out;
}

/** Every importer of an enabled extension with `import:files`, for the list of sources. */
export function listExtensionImporters(registry: ExtensionRegistry): Array<{
  id: string;
  label: string;
  hint: string;
  extension_id: string;
  file_extensions: string[];
  workspaces: string[];
}> {
  const out = [];
  for (const ext of registry.active()) {
    if (!ext.manifest.runtime || !ext.granted_permissions.includes('import:files')) continue;
    for (const importer of ext.manifest.contributes.importers) {
      out.push({
        id: extensionImportSourceId(ext.id, importer.name),
        label: importer.title,
        hint: hintFor(ext, importer),
        extension_id: ext.id,
        file_extensions: importer.file_extensions,
        workspaces: ext.workspaces,
      });
    }
  }
  return out;
}

function hintFor(ext: ActiveExtension, importer: ImporterContribution): string {
  const kinds = importer.file_extensions.join(', ');
  const base = importer.description ?? `${kinds} files, converted by ${ext.manifest.name}.`;
  return `${base} Upload a ZIP of the ${kinds} files.`;
}

function matchingFiles(tree: SourceTree, importer: ImporterContribution): string[] {
  const wanted = new Set(importer.file_extensions);
  return tree.files().map((f) => f.path).filter((p) => wanted.has(extname(p)));
}

function importSourceFor(
  deps: ExtensionImportDeps,
  ext: ActiveExtension,
  importer: ImporterContribution,
  workspace: string,
  principal: AuthPrincipal,
): ImportSource {
  return {
    id: extensionImportSourceId(ext.id, importer.name),
    label: importer.title,
    hint: hintFor(ext, importer),
    detect(tree) {
      const total = tree.files().map((f) => f.path).filter((p) => !isNoise(p)).length;
      if (total === 0) return 0;
      const matched = matchingFiles(tree, importer).length;
      // Below the built-in importers' usual scores, so a Notion or Obsidian export that happens to
      // hold one .opml file still goes to the built-in importer.
      return matched === 0 ? 0 : 0.5 * (matched / total);
    },
    read: (tree) => readWithExtension(deps, ext, importer, tree, workspace, principal),
  };
}

/** Files that every ZIP tends to carry and nobody means to import. */
function isNoise(p: string): boolean {
  return p.startsWith('__MACOSX/') || posix.basename(p).startsWith('.');
}

async function readWithExtension(
  deps: ExtensionImportDeps,
  ext: ActiveExtension,
  importer: ImporterContribution,
  input: SourceTree,
  workspace: string,
  principal: AuthPrincipal,
): Promise<ImportedExport> {
  // Like the built-in importers, leave out one folder that wraps the whole export.
  const { tree } = input.unwrapped();
  const pages: ImportedPage[] = [];
  const issues: ImportIssue[] = [];
  const consumed: string[] = [];
  const usedKeys = new Set<string>();
  const name = ext.manifest.name;

  const runtime = ext.manifest.runtime;
  const secret = deps.registry.signingSecret(ext.id);
  if (!runtime || !secret || !deps.registry.isEnabled(ext.id)) {
    issues.push({ kind: 'warning', message: `${name} was switched off, so nothing was imported.` });
    return { source: extensionImportSourceId(ext.id, importer.name), sourceLabel: importer.title, pages, files: tree, issues };
  }

  const files = matchingFiles(tree, importer).sort();
  if (files.length === 0) {
    issues.push({
      kind: 'warning',
      message: `The export has no ${importer.file_extensions.join(', ')} files for ${importer.title}.`,
    });
  }
  for (const [index, filePath] of files.entries()) {
    if (index >= EXTENSION_IMPORT_MAX_FILES) {
      issues.push({ kind: 'skipped', sourcePath: filePath, message: `Only the first ${EXTENSION_IMPORT_MAX_FILES} files are sent to ${name}.` });
      continue;
    }
    const file = tree.get(filePath);
    if (!file) continue;
    const data = Buffer.from(file.data);
    consumed.push(filePath);
    if (data.length > importer.max_bytes) {
      issues.push({
        kind: 'skipped',
        sourcePath: filePath,
        message: `${posix.basename(filePath)} is larger than the ${Math.round(importer.max_bytes / (1024 * 1024))} MB ${name} accepts.`,
      });
      continue;
    }
    const requestId = `req_${randomUUID()}`;
    const payload: ImportRequest = {
      api_version: EXTENSION_API_VERSION,
      importer: importer.name,
      file: { filename: posix.basename(filePath), path: filePath, content_base64: data.toString('base64'), size: data.length },
      context: {
        request_id: requestId,
        workspace,
        actor: {
          subject: principal.subject,
          client: principal.clientId,
          type: principal.actorType === 'human' ? 'human' : 'agent',
        },
        distral_url: deps.distralUrl,
      },
    };
    const issued = deps.issueToken ? await deps.issueToken(ext) : null;
    if (issued) {
      payload.context.distral_token = issued.token;
      payload.context.distral_token_expires_at = issued.expires_at;
    }

    let body: unknown;
    try {
      const res = await deps.caller.post({
        extensionId: ext.id,
        baseUrl: runtime.base_url,
        endpoint: importer.endpoint,
        secret,
        payload,
        requestId,
        timeoutMs: EXTENSION_IMPORT_TIMEOUT_MS,
        maxResponseBytes: EXTENSION_IMPORT_MAX_RESPONSE_BYTES,
      });
      body = res.body;
    } catch (err) {
      const reason = err instanceof ExtensionCallError ? err.message : 'the call failed';
      issues.push({ kind: 'skipped', sourcePath: filePath, message: `${name} could not convert this file: ${reason} (request ${requestId}).` });
      continue;
    }
    const parsed = ImportResponseSchema.safeParse(body);
    if (!parsed.success) {
      issues.push({
        kind: 'skipped',
        sourcePath: filePath,
        message: `${name} answered in a shape Distral doesn't understand (request ${requestId}).`,
      });
      continue;
    }
    if (parsed.data.documents.length === 0) {
      issues.push({ kind: 'info', sourcePath: filePath, message: `${name} found nothing to import in this file.` });
      continue;
    }

    // Keys the extension chose are kept as written so its own links and parent_keys work. Two
    // files answering with the same key can't both have it: the later one gets the file's path
    // in front, and its links to that key still point at its own document.
    const keyMap = new Map<string, string>();
    const keys: string[] = [];
    for (const [i, doc] of parsed.data.documents.entries()) {
      const wanted = doc.key ?? `${filePath}#${i + 1}`;
      let key = wanted;
      if (usedKeys.has(key)) key = `${filePath}#${wanted}`;
      for (let n = 2; usedKeys.has(key); n += 1) key = `${filePath}#${wanted}~${n}`;
      usedKeys.add(key);
      keys.push(key);
      if (doc.key && !keyMap.has(doc.key)) keyMap.set(doc.key, key);
    }
    const dir = posix.dirname(filePath);
    const fileFolders = dir === '.' ? [] : dir.split('/').filter(Boolean);
    for (const [i, doc] of parsed.data.documents.entries()) {
      const key = keys[i]!;
      const parentKey = doc.parent_key ? keyMap.get(doc.parent_key) : undefined;
      if (doc.parent_key && !parentKey) {
        issues.push({
          kind: 'warning',
          sourcePath: filePath,
          message: `"${doc.title}" names a parent that isn't in ${name}'s answer, so it sits at the top of the file's folder.`,
        });
      }
      const body = rewriteKeys(doc.markdown, keyMap);
      pages.push({
        key,
        sourcePath: filePath,
        title: doc.title,
        body,
        ...(parentKey ? { parentKey } : { folders: [...fileFolders, ...(doc.folders ?? [])] }),
        order: i,
        ...(doc.tags.length > 0 ? { tags: doc.tags } : {}),
        ...(doc.page_type ? { pageType: doc.page_type } : {}),
      });
      for (const warning of doc.warnings) issues.push({ kind: 'warning', sourcePath: filePath, message: `${doc.title}: ${warning}` });
    }
  }

  return {
    source: extensionImportSourceId(ext.id, importer.name),
    sourceLabel: importer.title,
    pages,
    files: tree,
    consumed,
    issues,
  };
}

/** Points page-link markers at the keys the documents actually got. */
function rewriteKeys(markdown: string, keyMap: Map<string, string>): string {
  if (![...keyMap].some(([from, to]) => from !== to)) return markdown;
  return markdown.replace(/\[\[distral-import:(page|bare):([^\]|]+)/g, (whole, kind: string, encoded: string) => {
    let raw: string;
    try {
      raw = decodeURIComponent(encoded);
    } catch {
      return whole;
    }
    const to = keyMap.get(raw);
    return to && to !== raw ? `[[distral-import:${kind}:${encodeURIComponent(to)}` : whole;
  });
}
