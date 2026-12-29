import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import type { AuthPrincipal, AuthorizationBasis } from '@distral/shared';
import {
  migrate,
  type CommentService,
  type KnowledgeService,
  type LlmAssistProvider,
  type Migration,
  type ProposalService,
  type ReconciliationPipeline,
} from '@distral/core';
import { logger } from '../observability/logger.js';
import { extractConfigClaimsFromFiles } from '../sync/config-extractor.js';

export const GITHUB_SYNC_COMMENT_MARKER = '<!-- distral-docs-sync -->';

const GITHUB_SYNC_MIGRATIONS: readonly Migration[] = [
  {
    version: 1,
    name: 'github sync deliveries idempotency table',
    up: (db) =>
      db.exec(`
      CREATE TABLE IF NOT EXISTS github_sync_deliveries (
        delivery_id TEXT PRIMARY KEY,
        repo TEXT NOT NULL,
        event TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      `),
  },
];

export const GitHubSyncFileSchema = z.object({
  path: z.string().min(1).max(500),
  status: z.enum(['added', 'modified', 'removed', 'renamed']).optional(),
  patch: z.string().max(24_000).optional(),
});

export const CiClaimSchema = z.object({
  entity: z.string().min(1).max(200).optional(),
  predicate: z.string().min(1).max(120),
  value: z.unknown(),
  scope: z.record(z.string(), z.string()).optional(),
});

export const CiMetadataSchema = z.object({
  pipeline_name: z.string().min(1).max(200),
  build_number: z.string().min(1).max(64).optional(),
  build_url: z.string().url().max(1000).optional(),
  status: z.enum(['success', 'failure', 'aborted', 'unstable']).default('success'),
  environment: z.string().min(1).max(64).optional(),
  version: z.string().min(1).max(128).optional(),
  entity_name: z.string().min(1).max(200).optional(),
  claims: z.array(CiClaimSchema).max(50).optional(),
});

export const ChangeSyncEventSchema = z.object({
  provider: z.enum(['github', 'gitlab', 'jenkins', 'ci']).default('github'),
  delivery_id: z.string().min(1).max(128).optional(),
  event: z.enum(['push', 'pull_request', 'merge_request', 'ci_build', 'ci_deploy']),
  action: z.string().max(64).optional(),
  merged: z.boolean().optional(),
  repo: z.string().min(1).max(200),
  branch: z.string().max(200).optional(),
  default_branch: z.string().max(200).optional(),
  commit_sha: z.string().max(64).optional(),
  pr_number: z.number().int().positive().optional(),
  pr_title: z.string().max(500).optional(),
  pr_url: z.string().url().max(1000).optional(),
  commit_url: z.string().url().max(1000).optional(),
  actor: z.string().max(200).optional(),
  workspace: z.string().min(1).max(64).optional(),
  include_search_fallback: z.boolean().optional(),
  include_ontology_relations: z.boolean().optional(),
  files: z.array(GitHubSyncFileSchema).max(200).default([]),
  ci: CiMetadataSchema.optional(),
});

export const CiSyncEventSchema = z.object({
  provider: z.enum(['jenkins', 'ci', 'github', 'gitlab']).default('jenkins'),
  event: z.enum(['ci_build', 'ci_deploy']).optional(),
  delivery_id: z.string().min(1).max(128).optional(),
  repo: z.string().min(1).max(200),
  branch: z.string().max(200).optional(),
  commit_sha: z.string().max(64).optional(),
  commit_url: z.string().url().max(1000).optional(),
  actor: z.string().max(200).optional(),
  workspace: z.string().min(1).max(64).optional(),
  files: z.array(GitHubSyncFileSchema).max(200).default([]),
  include_search_fallback: z.boolean().optional(),
  include_ontology_relations: z.boolean().optional(),
  ci: CiMetadataSchema,
});

export const GitHubSyncEventSchema = ChangeSyncEventSchema;
export type ChangeSyncEvent = z.infer<typeof ChangeSyncEventSchema>;
export type GitHubSyncEvent = ChangeSyncEvent;
export type CiSyncEvent = z.infer<typeof CiSyncEventSchema>;

export interface GitHubSyncAffectedPage {
  page_path: string;
  page_id: string;
  title: string;
  workspace: string;
  page_type: string;
  revision: string;
  matched_by: 'code_path' | 'ontology_relation' | 'search';
  matched_patterns: string[];
  matched_files: string[];
  relation?: string;
  via_page?: string;
}

export interface GitHubSyncAction {
  page_path: string;
  title: string;
  action: 'proposed_llm_draft' | 'commented_deterministic' | 'skipped_no_doc_change' | 'skipped_duplicate' | 'error';
  proposal_id?: string;
  comment_id?: string;
  url?: string;
  summary: string;
}

export interface SyncReconciliationSummary {
  observation_id: string;
  deduplicated: boolean;
  claims_count: number;
  conflict_ids: string[];
}

export interface GitHubSyncResult {
  mode: 'skipped' | 'pr_check' | 'sync';
  duplicate?: boolean;
  skipped?: boolean;
  reason?: string;
  affected: GitHubSyncAffectedPage[];
  actions: GitHubSyncAction[];
  reconciliation?: SyncReconciliationSummary;
  check_title?: string;
  check_summary_markdown?: string;
  pr_comment_markdown?: string;
}
export type ChangeSyncResult = GitHubSyncResult;

const NOISE_FILENAMES = new Set([
  'package-lock.json',
  'yarn.lock',
  'pnpm-lock.yaml',
  'bun.lockb',
  'bun.lock',
  'Cargo.lock',
  'poetry.lock',
  'composer.lock',
]);
const NOISE_PREFIXES = ['.git/', 'node_modules/', 'dist/', 'build/', '.next/', 'coverage/'];
const MAX_SYNC_PAGES = 5;
const VALID_PREDICATE_RE = /^[a-z][a-z0-9_]{1,119}$/;

function isNoiseFile(filePath: string): boolean {
  const norm = filePath.replace(/\\/g, '/').replace(/^\.\//, '');
  if (!norm) return true;
  if (NOISE_PREFIXES.some((p) => norm.startsWith(p))) return true;
  const base = path.posix.basename(norm);
  return NOISE_FILENAMES.has(base) || base.endsWith('.map') || base.endsWith('.snap');
}

function toLowerSnake(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

function buildRefLabel(input: ChangeSyncEvent): string {
  if (input.pr_number) {
    return input.provider === 'gitlab'
      ? `${input.repo}!${input.pr_number}`
      : `${input.repo}#${input.pr_number}`;
  }
  if (input.ci?.pipeline_name) {
    return input.ci.build_number
      ? `${input.ci.pipeline_name}#${input.ci.build_number}`
      : input.ci.pipeline_name;
  }
  if (input.commit_sha) return `${input.repo}@${input.commit_sha.slice(0, 7)}`;
  return input.repo;
}

function sourceTypeForEvent(input: ChangeSyncEvent): 'pr' | 'commit' | 'url' | 'other' {
  if (input.pr_number) return 'pr';
  if (input.commit_sha) return 'commit';
  if (input.ci?.build_url) return 'url';
  return 'other';
}

function pageUrl(baseUrl: string, pagePath: string, proposalId?: string): string {
  const params = new URLSearchParams({ page: pagePath });
  if (proposalId) params.set('proposal', proposalId);
  return `${baseUrl.replace(/\/+$/, '')}/?${params.toString()}`;
}

function providerLabel(provider: ChangeSyncEvent['provider']): string {
  if (provider === 'gitlab') return 'GitLab';
  if (provider === 'jenkins') return 'Jenkins';
  if (provider === 'ci') return 'CI';
  return 'GitHub';
}

export interface GitHubSyncServiceDeps {
  db: DatabaseSync;
  knowledge: KnowledgeService;
  proposals: ProposalService;
  comments: CommentService;
  assist: LlmAssistProvider;
  baseUrl: string;
  reconciliationPipeline?: ReconciliationPipeline;
}

export class ChangeSyncService {
  private readonly db: DatabaseSync;
  private readonly knowledge: KnowledgeService;
  private readonly proposals: ProposalService;
  private readonly comments: CommentService;
  private readonly assist: LlmAssistProvider;
  private readonly baseUrl: string;
  private readonly reconciliationPipeline?: ReconciliationPipeline;

  constructor(deps: GitHubSyncServiceDeps) {
    this.db = deps.db;
    this.knowledge = deps.knowledge;
    this.proposals = deps.proposals;
    this.comments = deps.comments;
    this.assist = deps.assist;
    this.baseUrl = deps.baseUrl;
    this.reconciliationPipeline = deps.reconciliationPipeline;
  }

  init(): void {
    migrate(this.db, 'github_sync', GITHUB_SYNC_MIGRATIONS);
  }

  private hasSeenDelivery(deliveryId: string): boolean {
    const row = this.db
      .prepare('SELECT 1 FROM github_sync_deliveries WHERE delivery_id = ?')
      .get(deliveryId);
    return Boolean(row);
  }

  private recordDelivery(deliveryId: string, repo: string, event: string): boolean {
    const res = this.db
      .prepare(
        'INSERT OR IGNORE INTO github_sync_deliveries (delivery_id, repo, event, created_at) VALUES (?, ?, ?, ?)',
      )
      .run(deliveryId, repo, event, new Date().toISOString());
    return Number(res.changes) > 0;
  }

  private async authorizationBasisForWorkspace(
    workspace: string,
    refLabel: string,
    operation: 'create' | 'update' = 'update',
  ): Promise<AuthorizationBasis> {
    const wsPolicy = await this.knowledge.policy.loadWorkspacePolicy();
    const candidates = wsPolicy.scoped_task_policies.filter(
      (p) =>
        p.enabled &&
        p.allowed_operations.includes(operation) &&
        (p.allowed_workspaces.includes('*') || p.allowed_workspaces.includes(workspace)),
    );
    const preferred = candidates.find((p) => p.id === 'coding-agent-docs') ?? candidates[0];
    if (preferred) {
      return {
        mode: 'scoped_task_policy',
        policy_id: preferred.id,
        task_ref: refLabel,
      };
    }
    return {
      mode: 'user_directed',
      user_intent_summary: `Ontology sync proposal for ${refLabel}`,
    };
  }

  private formatPrCheckComment(
    affected: GitHubSyncAffectedPage[],
    refLabel: string,
    provider: ChangeSyncEvent['provider'],
  ): string {
    const noun = provider === 'gitlab' ? 'MR' : 'PR';
    const lines = [
      GITHUB_SYNC_COMMENT_MARKER,
      '### Distral Docs — Affected documentation',
      '',
      `This change (\`${refLabel}\`) touches files mapped to **${affected.length}** canonical page${affected.length === 1 ? '' : 's'}:`,
      '',
      '| Page | Matched via | Changed files |',
      '| --- | --- | --- |',
      ...affected.map((p) => {
        const url = pageUrl(this.baseUrl, p.page_path);
        const via =
          p.matched_by === 'ontology_relation' && p.relation && p.via_page
            ? `\`${p.relation}\` → \`${p.via_page}\``
            : p.matched_patterns.length
              ? p.matched_patterns.map((x) => `\`${x}\``).join(', ')
              : `_${p.matched_by}_`;
        const files = p.matched_files.slice(0, 5).map((x) => `\`${x}\``).join(', ');
        return `| [${p.title}](${url}) | ${via} | ${files} |`;
      }),
      '',
      `_Proposals will be staged in Distral Docs automatically when this ${noun} is merged._`,
    ];
    return lines.join('\n');
  }

  private formatSyncComment(
    actions: GitHubSyncAction[],
    refLabel: string,
    reconciliation?: SyncReconciliationSummary,
  ): string {
    const lines = [
      GITHUB_SYNC_COMMENT_MARKER,
      '### Distral Docs — Sync summary',
      '',
      `Synced \`${refLabel}\`:`,
      '',
      ...actions.map((a) => {
        const link = a.url ? `[${a.title}](${a.url})` : a.title;
        if (a.action === 'proposed_llm_draft') {
          return `- **Proposal staged:** ${link} — ${a.summary}`;
        }
        if (a.action === 'commented_deterministic') {
          return `- **Review comment posted:** ${link} — ${a.summary}`;
        }
        if (a.action === 'skipped_no_doc_change') {
          return `- **Up to date:** ${link} — ${a.summary}`;
        }
        if (a.action === 'skipped_duplicate') {
          return `- **Already noted:** ${link}`;
        }
        return `- **Sync failed:** ${link} — ${a.summary}`;
      }),
    ];
    if (reconciliation && reconciliation.conflict_ids.length > 0) {
      lines.push(
        '',
        `> **Reconciliation conflicts detected (${reconciliation.conflict_ids.length}):** ${reconciliation.conflict_ids.map((id) => `\`${id}\``).join(', ')}`,
      );
    }
    return lines.join('\n');
  }

  private async reconcileEventFacts(
    principal: AuthPrincipal,
    input: ChangeSyncEvent,
    meaningfulFiles: Array<{ path: string; status?: 'added' | 'modified' | 'removed' | 'renamed'; patch?: string }>,
    affected: GitHubSyncAffectedPage[],
    refLabel: string,
    actor: string,
    sourceUrl?: string,
  ): Promise<{ summary?: SyncReconciliationSummary; conflictDescriptions: string[] }> {
    if (!this.reconciliationPipeline) return { conflictDescriptions: [] };

    const sourceRef = {
      type: sourceTypeForEvent(input),
      ref: refLabel,
      ...(input.pr_title ? { title: input.pr_title } : {}),
      ...(sourceUrl ? { url: sourceUrl } : {}),
    };
    const evidenceKind: 'git_commit' | 'external_integration' =
      input.provider === 'jenkins' || input.provider === 'ci' ? 'external_integration' : 'git_commit';

    const directPage = affected.find((p) => p.matched_by === 'code_path') ?? affected[0];
    const defaultEntity = directPage
      ? {
          canonical_name: directPage.title,
          wiki_page_path: directPage.page_path,
          external_key: input.repo,
        }
      : {
          canonical_name: input.ci?.entity_name || input.repo,
          external_key: input.repo,
        };

    const claims: Array<{
      entity: { canonical_name: string; wiki_page_path?: string; external_key?: string };
      predicate: string;
      value: unknown;
      scope?: Record<string, string>;
      evidence: Array<{ evidence_kind: 'git_commit' | 'external_integration'; source_ref: typeof sourceRef; excerpt: string }>;
    }> = [];

    for (const extracted of extractConfigClaimsFromFiles(meaningfulFiles)) {
      claims.push({
        entity: defaultEntity,
        predicate: extracted.predicate,
        value: extracted.value,
        ...(input.ci?.environment ? { scope: { env: input.ci.environment } } : {}),
        evidence: [
          {
            evidence_kind: evidenceKind,
            source_ref: sourceRef,
            excerpt: `${extracted.filePath}: ${extracted.excerpt}`,
          },
        ],
      });
    }

    if (input.ci && input.ci.status === 'success') {
      const ciEntity = input.ci.entity_name
        ? { canonical_name: input.ci.entity_name, external_key: input.repo }
        : defaultEntity;
      const ciScope = input.ci.environment ? { env: input.ci.environment } : undefined;
      const ciExcerpt = `${input.ci.pipeline_name}${input.ci.build_number ? ` #${input.ci.build_number}` : ''} (${input.ci.status})`;
      const ciEvidence = [{ evidence_kind: 'external_integration' as const, source_ref: sourceRef, excerpt: ciExcerpt }];

      if (input.ci.version) {
        claims.push({
          entity: ciEntity,
          predicate: 'deployed_version',
          value: input.ci.version,
          ...(ciScope ? { scope: ciScope } : {}),
          evidence: ciEvidence,
        });
      }
      claims.push({
        entity: ciEntity,
        predicate: 'ci_build_status',
        value: input.ci.status,
        ...(ciScope ? { scope: ciScope } : {}),
        evidence: ciEvidence,
      });
      for (const claim of input.ci.claims ?? []) {
        const pred = toLowerSnake(claim.predicate);
        if (!VALID_PREDICATE_RE.test(pred)) continue;
        claims.push({
          entity: claim.entity
            ? { canonical_name: claim.entity, external_key: input.repo }
            : ciEntity,
          predicate: pred,
          value: claim.value,
          ...(claim.scope ? { scope: claim.scope } : ciScope ? { scope: ciScope } : {}),
          evidence: ciEvidence,
        });
      }
    }

    if (claims.length === 0) return { conflictDescriptions: [] };

    try {
      const wsPolicy = await this.knowledge.policy.loadWorkspacePolicy();
      const workspace = input.workspace ?? directPage?.workspace ?? wsPolicy.default_workspace;
      const authorization_basis = await this.authorizationBasisForWorkspace(workspace, refLabel, 'create');
      const ingestPrincipal: AuthPrincipal = principal.proposeOnly
        ? { ...principal, proposeOnly: false }
        : principal;
      const idempotencyKey = `sync:${input.provider}:${input.delivery_id || `${refLabel}:${input.ci?.build_number ?? input.commit_sha ?? ''}`}`;

      const reconciled = await this.reconciliationPipeline.ingestAndReconcile(ingestPrincipal, {
        workspace,
        idempotency_key: idempotencyKey.slice(0, 200),
        source_kind: input.provider === 'jenkins' || input.provider === 'ci' ? 'external_integration' : 'git',
        actor,
        client: `${input.provider}-sync`,
        raw_text: `${providerLabel(input.provider)} sync event ${refLabel}${input.pr_title ? ` — ${input.pr_title}` : ''}`,
        claims,
        authorization_basis,
      });

      const conflictDescriptions = reconciled.conflicts.map(
        (c) => `Contradiction on "${c.predicate}" (${c.id}, scope ${c.scope_key})`,
      );
      return {
        summary: {
          observation_id: reconciled.observation.id,
          deduplicated: reconciled.deduplicated,
          claims_count: reconciled.claims.length || claims.length,
          conflict_ids: reconciled.conflicts.map((c) => c.id),
        },
        conflictDescriptions,
      };
    } catch (err) {
      logger.warn('ontology sync reconciliation failed', {
        provider: input.provider,
        ref: refLabel,
        err,
      });
      return { conflictDescriptions: [] };
    }
  }

  async handleEvent(principal: AuthPrincipal, input: ChangeSyncEvent): Promise<GitHubSyncResult> {
    if (input.delivery_id && this.hasSeenDelivery(input.delivery_id)) {
      return { mode: 'skipped', duplicate: true, affected: [], actions: [] };
    }

    const autoSyncMode = await this.knowledge.getAutoSyncMode();
    if (autoSyncMode === 'off') {
      return {
        mode: 'skipped',
        skipped: true,
        reason: 'auto_sync_off',
        affected: [],
        actions: [],
      };
    }

    const dedupedFiles = new Map<string, { path: string; status?: 'added' | 'modified' | 'removed' | 'renamed'; patch?: string }>();
    for (const f of input.files) {
      if (isNoiseFile(f.path)) continue;
      if (!dedupedFiles.has(f.path)) dedupedFiles.set(f.path, f);
    }
    const meaningfulFiles = [...dedupedFiles.values()];
    if (meaningfulFiles.length === 0 && !input.ci) {
      return {
        mode: 'skipped',
        skipped: true,
        reason: 'no_meaningful_files',
        affected: [],
        actions: [],
      };
    }

    if (input.delivery_id && !this.recordDelivery(input.delivery_id, input.repo, input.event)) {
      return { mode: 'skipped', duplicate: true, affected: [], actions: [] };
    }

    const affected =
      meaningfulFiles.length > 0
        ? (
            await this.knowledge.findAffectedPages(principal, {
              files: meaningfulFiles.map((f) => f.path),
              repo: input.repo,
              workspace: input.workspace,
              limit: 8,
              include_search_fallback: input.include_search_fallback ?? false,
              include_ontology_relations: input.include_ontology_relations ?? true,
            })
          ).affected
        : [];
    const refLabel = buildRefLabel(input);
    const isReviewEvent = input.event === 'pull_request' || input.event === 'merge_request';

    // Open PR/MR: never mutate Distral Docs; return check + comment summary.
    if (isReviewEvent && !input.merged) {
      if (affected.length === 0) {
        return {
          mode: 'pr_check',
          affected: [],
          actions: [],
          check_title: 'No canonical Distral Docs affected',
          check_summary_markdown: `Checked ${meaningfulFiles.length} changed file(s) in \`${refLabel}\` against \`code_paths\` and ontology relations; no canonical pages matched.`,
        };
      }
      const prComment = this.formatPrCheckComment(affected, refLabel, input.provider);
      return {
        mode: 'pr_check',
        affected,
        actions: [],
        check_title: `${affected.length} Distral Docs page${affected.length === 1 ? '' : 's'} may need updating`,
        check_summary_markdown: prComment,
        pr_comment_markdown: prComment,
      };
    }

    const sourceUrl = input.pr_url ?? input.commit_url ?? input.ci?.build_url;
    const actor = input.actor ? `${input.provider}:${input.actor}` : `${input.provider}-sync`;

    const { summary: reconciliation, conflictDescriptions } = await this.reconcileEventFacts(
      principal,
      input,
      meaningfulFiles,
      affected,
      refLabel,
      actor,
      sourceUrl,
    );

    if (affected.length === 0) {
      return {
        mode: 'sync',
        affected: [],
        actions: [],
        ...(reconciliation ? { reconciliation } : {}),
      };
    }

    const sources: Array<{
      type: 'pr' | 'commit' | 'url' | 'other';
      ref: string;
      title?: string;
      url?: string;
    }> = [
      {
        type: sourceTypeForEvent(input),
        ref: refLabel,
        ...(input.pr_title ? { title: input.pr_title } : {}),
        ...(sourceUrl ? { url: sourceUrl } : {}),
      },
    ];
    const ontology = await this.knowledge.policy.loadOntology().catch(() => null);
    const fileMap = dedupedFiles;
    const targetPages = affected.slice(0, MAX_SYNC_PAGES);

    const settled = await Promise.allSettled(
      targetPages.map(async (page): Promise<GitHubSyncAction> => {
        const current = await this.knowledge.readPage(principal, { page_path: page.page_path });
        const matchedFiles = page.matched_files
          .map((p) => fileMap.get(p))
          .filter((f): f is { path: string; status?: 'added' | 'modified' | 'removed' | 'renamed'; patch?: string } => Boolean(f));
        const hasPatches = matchedFiles.some((f) => Boolean(f.patch?.trim()));

        // Path A: Ontology-aware LLM-drafted update staged as a reviewable proposal.
        if (this.assist.isEnabled() && hasPatches) {
          try {
            const typeDef = ontology?.types[current.frontmatter.page_type];
            const draft = await this.assist.draftDocUpdateFromDiff({
              pagePath: page.page_path,
              pageTitle: page.title,
              currentMarkdown: current.content_markdown,
              repo: input.repo,
              refLabel,
              commitTitle: input.pr_title,
              changedFiles: matchedFiles,
              ontologyContext: {
                pageType: current.frontmatter.page_type,
                properties: current.frontmatter.properties,
                relations: current.frontmatter.relations,
                requiredSections: typeDef?.required_sections,
                ...(page.matched_by === 'ontology_relation' && page.relation && page.via_page
                  ? { viaOntologyRelation: { relation: page.relation, viaPage: page.via_page } }
                  : {}),
                ...(conflictDescriptions.length > 0 ? { detectedConflicts: conflictDescriptions } : {}),
              },
            });
            if (draft.needs_update && draft.proposed_markdown) {
              const authorization_basis = await this.authorizationBasisForWorkspace(page.workspace, refLabel);
              const proposal = await this.proposals.proposeChange(principal, {
                operation: 'update',
                page_path: page.page_path,
                content_markdown: draft.proposed_markdown,
                expected_revision: current.revision,
                change_summary: `${providerLabel(input.provider)} sync (${refLabel}): ${draft.summary}`,
                sources,
                actor,
                client: `${input.provider}-sync`,
                authorization_basis,
              });
              return {
                page_path: page.page_path,
                title: page.title,
                action: 'proposed_llm_draft',
                proposal_id: proposal.id,
                url: pageUrl(this.baseUrl, page.page_path, proposal.id),
                summary: draft.summary,
              };
            }
            if (!draft.needs_update && !draft.lock_violation) {
              return {
                page_path: page.page_path,
                title: page.title,
                action: 'skipped_no_doc_change',
                url: pageUrl(this.baseUrl, page.page_path),
                summary: draft.summary,
              };
            }
            logger.warn('sync llm draft rejected; falling back to deterministic comment', {
              provider: input.provider,
              page_path: page.page_path,
              ref: refLabel,
              lock_violation: Boolean(draft.lock_violation),
            });
          } catch (err) {
            logger.warn('sync llm draft failed; falling back to deterministic comment', {
              provider: input.provider,
              page_path: page.page_path,
              ref: refLabel,
              err,
            });
          }
        }

        // Path B: Deterministic fallback review comment (idempotent per refLabel).
        const marker = `<!-- distral-github-sync:${refLabel} -->`;
        const existingThreads = this.comments.listComments(principal, { page_path: page.page_path });
        const duplicateThread = existingThreads.find((t) => t.body.includes(marker));
        if (duplicateThread) {
          return {
            page_path: page.page_path,
            title: page.title,
            action: 'skipped_duplicate',
            comment_id: duplicateThread.id,
            url: pageUrl(this.baseUrl, page.page_path),
            summary: `Already notified for ${refLabel}`,
          };
        }

        const refDisplay = sourceUrl ? `[${refLabel}](${sourceUrl})` : `\`${refLabel}\``;
        const filesList = page.matched_files.map((f) => `- \`${f}\``).join('\n');
        const reasonText =
          page.matched_by === 'ontology_relation' && page.relation && page.via_page
            ? `impacts this page via ontology relation \`${page.relation}\` → \`${page.via_page}\``
            : `modified files matching this page's \`code_paths\` (${
                page.matched_patterns.length ? page.matched_patterns.map((p) => `\`${p}\``).join(', ') : page.matched_by
              })`;
        const conflictSection =
          conflictDescriptions.length > 0
            ? ['', '**Detected reconciliation conflicts:**', ...conflictDescriptions.map((d) => `- ${d}`)]
            : [];
        const body = [
          marker,
          `${providerLabel(input.provider)} change ${refDisplay}${input.pr_title ? ` — ${input.pr_title}` : ''} ${reasonText}:`,
          '',
          filesList,
          ...conflictSection,
          '',
          'Please review this page to confirm it reflects the latest repository state.',
        ].join('\n');

        const commentPrincipal: AuthPrincipal =
          (principal.clientId === 'github-app' || principal.clientId === 'gitlab-webhook') && principal.proposeOnly
            ? { ...principal, proposeOnly: false }
            : principal;
        const comment = await this.comments.createComment(commentPrincipal, {
          page_path: page.page_path,
          body,
        });
        return {
          page_path: page.page_path,
          title: page.title,
          action: 'commented_deterministic',
          comment_id: comment.id,
          url: pageUrl(this.baseUrl, page.page_path),
          summary:
            page.matched_by === 'ontology_relation' && page.relation && page.via_page
              ? `Flagged via ${page.relation} → ${page.via_page}`
              : `Flagged ${page.matched_files.length} changed file${page.matched_files.length === 1 ? '' : 's'} for review`,
        };
      }),
    );

    const actions: GitHubSyncAction[] = settled.map((res, idx) => {
      if (res.status === 'fulfilled') return res.value;
      const page = targetPages[idx]!;
      logger.warn('sync page failed', { provider: input.provider, page_path: page.page_path, ref: refLabel, err: res.reason });
      return {
        page_path: page.page_path,
        title: page.title,
        action: 'error',
        url: pageUrl(this.baseUrl, page.page_path),
        summary: res.reason instanceof Error ? res.reason.message : 'Unexpected sync error',
      };
    });

    const prComment = actions.length > 0 ? this.formatSyncComment(actions, refLabel, reconciliation) : undefined;
    return {
      mode: 'sync',
      affected,
      actions,
      ...(reconciliation ? { reconciliation } : {}),
      ...(prComment ? { pr_comment_markdown: prComment } : {}),
    };
  }
}

export { ChangeSyncService as GitHubSyncService };
