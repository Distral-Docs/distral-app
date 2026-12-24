import { ValidationError, type AuthPrincipal, type AuthorizationBasis } from '@distral/shared';
import type { KnowledgeService } from '../knowledge-service.js';
import type { ImportIssue } from './model.js';
import { planImport, type ImportReport } from './plan.js';
import { executeImportPlan } from './sessions.js';
import { SourceTree, normalizeSourcePath, type SourceFile } from './source-tree.js';
import { readMarkdownFolder } from './sources/markdown.js';

/** Limits for documents handed over in one call, such as an assistant's tool call. */
export const DOCUMENT_IMPORT_LIMITS = { maxDocuments: 200, maxTotalBytes: 3 * 1024 * 1024 };

export interface ImportDocument {
  /** Path inside the set, which becomes the page tree: `guides/setup.md`. */
  path: string;
  content: string;
  /** Read by the file extension when left out. */
  format?: 'markdown' | 'html';
}

export interface ImportDocumentsInput {
  workspace: string;
  folder?: string;
  sourceLabel?: string;
  documents: ImportDocument[];
  dryRun: boolean;
  authorization: AuthorizationBasis;
  actor?: string;
  client?: string;
}

export interface ImportDocumentsResult {
  dry_run: boolean;
  report: ImportReport;
  pages: Array<{ source_path: string; path: string; title: string; created: boolean }>;
}

/**
 * Imports a set of Markdown or HTML documents given as text: links between them become
 * Distral links, folders become the page tree, and nothing that exists is overwritten.
 * With `dryRun` it only reports what it would create.
 */
export async function importDocuments(
  knowledge: KnowledgeService,
  principal: AuthPrincipal,
  input: ImportDocumentsInput,
): Promise<ImportDocumentsResult> {
  if (!input.documents.length) throw new ValidationError('Give at least one document.');
  if (input.documents.length > DOCUMENT_IMPORT_LIMITS.maxDocuments) {
    throw new ValidationError(`Give at most ${DOCUMENT_IMPORT_LIMITS.maxDocuments} documents in one call; for more, upload an export instead.`);
  }
  const encoder = new TextEncoder();
  const files: SourceFile[] = [];
  const seen = new Set<string>();
  let total = 0;
  for (const doc of input.documents) {
    const normalized = normalizeSourcePath(doc.path);
    if (!normalized) throw new ValidationError(`"${doc.path}" is not a usable relative path.`);
    const path = withExtension(normalized, doc.format);
    if (seen.has(path.toLowerCase())) throw new ValidationError(`Two documents have the path "${path}".`);
    seen.add(path.toLowerCase());
    const data = encoder.encode(doc.content);
    total += data.byteLength;
    if (total > DOCUMENT_IMPORT_LIMITS.maxTotalBytes) {
      throw new ValidationError('The documents are over 3 MB together; upload an export instead.');
    }
    files.push({ path, data });
  }
  knowledge.policy.assertWorkspaceWrite(principal, input.workspace);

  const exp = readMarkdownFolder(new SourceTree(files), {
    source: 'documents',
    sourceLabel: input.sourceLabel?.trim() || 'Documents',
    keepWrapper: true,
  });
  const existing = await knowledge.store.listWikiFiles(`wiki/${input.workspace}`).catch(() => [] as string[]);
  const plan = planImport(exp, {
    workspace: input.workspace,
    ...(input.folder ? { folder: input.folder } : {}),
    existingPaths: existing,
  });

  if (input.dryRun) {
    return {
      dry_run: true,
      report: plan.report,
      pages: plan.pages.map((p) => ({ source_path: p.sourcePath, path: p.path, title: p.title, created: false })),
    };
  }

  const issues: ImportIssue[] = plan.report.issues;
  const intent =
    input.authorization.mode === 'user_directed' ? input.authorization.user_intent_summary : `Import of ${plan.report.sourceLabel}`;
  const { created } = await executeImportPlan(knowledge, principal, plan, exp.files, {
    intent,
    authorization: input.authorization,
    issues,
    ...(input.actor ? { actor: input.actor } : {}),
    ...(input.client ? { client: input.client } : {}),
  });
  plan.report.pages = Object.keys(created).length;
  return {
    dry_run: false,
    report: plan.report,
    pages: plan.pages.map((p) => ({
      source_path: p.sourcePath,
      path: created[p.key] ?? p.path,
      title: p.title,
      created: Boolean(created[p.key]),
    })),
  };
}

function withExtension(path: string, format: ImportDocument['format']): string {
  const lower = path.toLowerCase();
  const isHtml = lower.endsWith('.html') || lower.endsWith('.htm');
  const isMarkdown = /\.(md|mdx|markdown|mdown|txt)$/.test(lower);
  if (format === 'html') return isHtml ? path : `${path}.html`;
  if (format === 'markdown') return isMarkdown ? path : `${path}.md`;
  return isHtml || isMarkdown ? path : `${path}.md`;
}
