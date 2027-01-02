import {
  HumanLockViolationError,
  NotFoundError,
  ValidationError,
  findHumanLockBlocks,
  inferWorkspaceFromPath,
  normalizeWikiPath,
  serializeCanonicalMarkdown,
  slugifyTitle,
  validateHumanLocksPreserved,
  type Claim,
  type ClaimEvidenceProfile,
  type Conflict,
  type Entity,
  type EntityAlias,
  type OutboxEvent,
  type PageFrontmatter,
  type ProjectionOutcome,
} from '@distral/shared';
import type { AuditStore } from '../audit-store.js';
import type { KnowledgeService } from '../knowledge-service.js';
import { summarizeClaimEvidenceProfile } from './evidence-eval.js';
import type { ReconciliationStore } from './store.js';

const END_MARKER = '<!-- distral:reconciled:end -->';
const ACTIVE_CONFLICT_STATUSES = new Set<Conflict['status']>(['open', 'under_review', 'reopened']);

export function reconciledStartMarker(entityId: string): string {
  return `<!-- distral:reconciled:start entity=${entityId} -->`;
}

function escapeMarkdownText(text: string): string {
  return text
    .replace(/--!?>/g, (match) => `${match.slice(0, -1)}&gt;`)
    .replace(/\r?\n/g, ' ')
    .trim();
}

function escapeMarkdownCell(value: unknown): string {
  const raw = typeof value === 'string' ? value : JSON.stringify(value);
  return escapeMarkdownText(raw).replace(/\\/g, '\\\\').replace(/\|/g, '\\|');
}

function slugifyEntityName(entity: Pick<Entity, 'id' | 'canonical_name'>): string {
  return slugifyTitle(entity.canonical_name, 60) || entity.id.slice(0, 20);
}

/**
 * Pure, linear-time marker splicer for Option A reconciled sections.
 * Never uses backtracking regexes; strictly preserves human prose and `<!-- human:lock -->` blocks.
 */
export function spliceReconciledSection(
  existingBody: string,
  entityId: string,
  renderedBlock: string,
): string {
  const startMarker = reconciledStartMarker(entityId);
  const startIdx = existingBody.indexOf(startMarker);

  let nextBody: string;
  if (startIdx !== -1) {
    const endIdx = existingBody.indexOf(END_MARKER, startIdx + startMarker.length);
    if (endIdx === -1) {
      throw new ValidationError(
        `Malformed reconciled projection section for entity "${entityId}": missing end marker.`,
        { entity_id: entityId },
      );
    }
    const replaceEnd = endIdx + END_MARKER.length;
    const locks = findHumanLockBlocks(existingBody);
    for (const lock of locks) {
      if (lock.index < replaceEnd && lock.end > startIdx) {
        throw new HumanLockViolationError(
          `Reconciled projection section for entity "${entityId}" overlaps a <!-- human:lock --> block.`,
          { entity_id: entityId },
        );
      }
    }
    nextBody =
      existingBody.slice(0, startIdx) + renderedBlock + existingBody.slice(replaceEnd);
  } else {
    const trimmed = existingBody.trimEnd();
    nextBody = trimmed ? `${trimmed}\n\n${renderedBlock}\n` : `${renderedBlock}\n`;
  }

  const lockCheck = validateHumanLocksPreserved(existingBody, nextBody);
  if (!lockCheck.valid) {
    throw new HumanLockViolationError(
      `Reconciled projection for entity "${entityId}" failed human-lock preservation check.`,
      { entity_id: entityId, violated_block_indices: lockCheck.violatedBlocks },
    );
  }
  return nextBody;
}

/**
 * Deterministic Markdown renderer for an entity's reconciled knowledge block.
 * Omits wall-clock timestamps so re-projecting unchanged state is byte-identical.
 */
export function renderEntityProjectionMarkdown(params: {
  entity: Entity;
  aliases: EntityAlias[];
  currentClaims: Claim[];
  evidenceProfilesByClaimId: Map<string, ClaimEvidenceProfile>;
  openConflicts: Conflict[];
  supersededClaims: Claim[];
}): string {
  const {
    entity,
    aliases,
    currentClaims,
    evidenceProfilesByClaimId,
    openConflicts,
    supersededClaims,
  } = params;

  const lines: string[] = [
    reconciledStartMarker(entity.id),
    '## Reconciled Knowledge',
    '',
    `- **Entity:** ${escapeMarkdownText(entity.canonical_name)} (\`${entity.id}\`, type: \`${entity.entity_type}\`)`,
  ];

  const sortedAliases = [...aliases].map((a) => a.alias).sort((a, b) => a.localeCompare(b));
  if (sortedAliases.length > 0) {
    lines.push(`- **Aliases:** ${sortedAliases.map((a) => escapeMarkdownText(a)).join(', ')}`);
  }

  lines.push('');

  const sortedCurrent = [...currentClaims].sort(
    (a, b) =>
      a.scope_key.localeCompare(b.scope_key) ||
      a.predicate.localeCompare(b.predicate) ||
      a.state.localeCompare(b.state) ||
      a.id.localeCompare(b.id),
  );

  if (sortedCurrent.length === 0) {
    lines.push('_No active reconciled claims recorded._');
  } else {
    lines.push('| Predicate | Value | Scope | State | Valid From | Evidence |');
    lines.push('| --- | --- | --- | --- | --- | --- |');
    for (const claim of sortedCurrent) {
      const profile = evidenceProfilesByClaimId.get(claim.id);
      const lineages = profile?.supporting_independent_lineages ?? 0;
      const authority = profile?.highest_supporting_authority ?? 'none';
      const stateLabel = claim.human_locked ? `${claim.state} (locked)` : claim.state;
      const validFrom = claim.valid_from ?? '-';
      lines.push(
        `| \`${escapeMarkdownCell(claim.predicate)}\` | ${escapeMarkdownCell(claim.value)} | \`${escapeMarkdownCell(claim.scope_key)}\` | ${escapeMarkdownCell(stateLabel)} | ${escapeMarkdownCell(validFrom)} | ${lineages} independent lineage(s), ${authority} |`,
      );
    }
  }

  if (openConflicts.length > 0) {
    lines.push('');
    lines.push('### Open Conflicts');
    lines.push('');
    const sortedConflicts = [...openConflicts].sort((a, b) => a.id.localeCompare(b.id));
    for (const conflict of sortedConflicts) {
      const pred = conflict.predicate ? `\`${escapeMarkdownText(conflict.predicate)}\`` : 'entity';
      const scope = conflict.scope_key ? ` (${escapeMarkdownText(conflict.scope_key)})` : '';
      lines.push(
        `- **${escapeMarkdownText(conflict.conflict_kind)}** on ${pred}${scope} — status: \`${conflict.status}\`, claims: ${conflict.claim_ids.map((id) => `\`${id}\``).join(', ') || 'none'}`,
      );
    }
  }

  if (supersededClaims.length > 0) {
    const sortedSup = [...supersededClaims].sort(
      (a, b) =>
        (a.superseded_at ?? '').localeCompare(b.superseded_at ?? '') ||
        a.id.localeCompare(b.id),
    );
    lines.push('');
    lines.push(`<details><summary>Superseded History (${sortedSup.length})</summary>`);
    lines.push('');
    lines.push('| Predicate | Value | Scope | Valid Until | Superseded By |');
    lines.push('| --- | --- | --- | --- | --- |');
    for (const claim of sortedSup) {
      lines.push(
        `| \`${escapeMarkdownCell(claim.predicate)}\` | ${escapeMarkdownCell(claim.value)} | \`${escapeMarkdownCell(claim.scope_key)}\` | ${escapeMarkdownCell(claim.valid_until ?? '-')} | ${escapeMarkdownCell(claim.superseded_by_claim_id ?? '-')} |`,
      );
    }
    lines.push('');
    lines.push('</details>');
  }

  lines.push(END_MARKER);
  return lines.join('\n');
}

/**
 * Stage 7 Option A Markdown/Git projector backed by `rec_outbox`.
 * Projects canonical `state.db` beliefs into explicitly linked wiki pages inside
 * fenced markers while preserving human prose, locks, and clean Git history.
 */
export class KnowledgeProjector {
  private readonly store: ReconciliationStore;
  private readonly knowledge: KnowledgeService;
  private readonly audit: AuditStore;

  constructor(deps: {
    store: ReconciliationStore;
    knowledge: KnowledgeService;
    audit: AuditStore;
  }) {
    this.store = deps.store;
    this.knowledge = deps.knowledge;
    this.audit = deps.audit;
  }

  async projectEntity(
    workspace: string,
    entityId: string,
    options?: { allowAutoCreate?: boolean; actor?: string; client?: string },
  ): Promise<ProjectionOutcome> {
    const actor = options?.actor ?? 'distral-projector';
    const client = options?.client ?? 'distral-reconciliation';
    const entity = this.store.getEntity(workspace, entityId);
    if (!entity) {
      throw new NotFoundError(`Entity not found in workspace "${workspace}": ${entityId}`, {
        workspace,
        entity_id: entityId,
      });
    }

    const workspacePolicy = await this.knowledge.policy.loadWorkspacePolicy();
    const allowAutoCreate =
      options?.allowAutoCreate ?? workspacePolicy.reconciliation.auto_create_entity_pages;

    let targetPath = entity.wiki_page_path;
    if (!targetPath) {
      if (!allowAutoCreate) {
        return {
          entity_id: entity.id,
          workspace,
          wiki_page_path: null,
          action: 'skipped_unlinked',
          commit_sha: null,
          reason:
            'Entity is not linked to a wiki page and auto_create_entity_pages is disabled.',
        };
      }
      targetPath = normalizeWikiPath(`wiki/${workspace}/entities/${slugifyEntityName(entity)}.md`);
      this.store.updateEntity({
        workspace,
        id: entity.id,
        expectedVersion: entity.version,
        wikiPagePath: targetPath,
        actor,
        subject: actor,
        client,
      });
    } else {
      targetPath = normalizeWikiPath(targetPath);
    }

    const pathWorkspace = inferWorkspaceFromPath(targetPath);
    if (pathWorkspace !== workspace) {
      throw new ValidationError(
        `Entity "${entity.id}" wiki_page_path "${targetPath}" belongs to workspace "${pathWorkspace}", not "${workspace}".`,
        { workspace, path_workspace: pathWorkspace, wiki_page_path: targetPath },
      );
    }

    const aliases = this.store.listEntityAliases(workspace, entity.id);
    const currentClaims = this.store.queryCurrentClaims(workspace, { entityId: entity.id });
    const allClaims = this.store.listClaims({
      allowedWorkspaces: [workspace],
      workspace,
      entityId: entity.id,
      includeSuperseded: true,
      limit: 500,
    });
    const supersededClaims = allClaims.filter((c) => c.state === 'superseded');
    const openConflicts = this.store
      .listConflicts({
        allowedWorkspaces: [workspace],
        workspace,
        entityId: entity.id,
        limit: 200,
      })
      .filter((c) => ACTIVE_CONFLICT_STATUSES.has(c.status));

    const evidenceProfilesByClaimId = new Map<string, ClaimEvidenceProfile>();
    for (const claim of currentClaims) {
      const links = this.store.listEvidenceForClaim(workspace, claim.id);
      evidenceProfilesByClaimId.set(
        claim.id,
        summarizeClaimEvidenceProfile({ claim, evidenceLinks: links }),
      );
    }

    const renderedBlock = renderEntityProjectionMarkdown({
      entity,
      aliases,
      currentClaims,
      evidenceProfilesByClaimId,
      openConflicts,
      supersededClaims,
    });

    const now = new Date().toISOString();
    return this.knowledge.store.withWriteLock(async () => {
      const exists = await this.knowledge.store.pageExists(targetPath);
      if (exists) {
        const current = await this.knowledge.store.readPageFile(targetPath);
        // Nobody has read these facts for publishing, and a public page shows all it says.
        if (current.frontmatter.visibility === 'public') {
          throw new ValidationError(
            `"${targetPath}" is public, so reconciled facts are not written into it. Make it private first.`,
            { wiki_page_path: targetPath },
          );
        }
        const nextBody = spliceReconciledSection(current.body, entity.id, renderedBlock);
        if (nextBody.trimEnd() === current.body.trimEnd()) {
          return {
            entity_id: entity.id,
            workspace,
            wiki_page_path: targetPath,
            action: 'unchanged' as const,
            commit_sha: null,
          };
        }

        const nextFrontmatter: PageFrontmatter = {
          ...current.frontmatter,
          updated_at: now,
          last_modified_by: { actor, client },
        };
        const raw = serializeCanonicalMarkdown(nextFrontmatter, nextBody);
        const committed = await this.knowledge.store.commitFilesAtomic(
          [{ relPath: targetPath, content: raw }],
          {
            operation: 'update',
            summary: `Project reconciled knowledge for ${entity.canonical_name}`,
            actor,
            subject: actor,
            client,
            pageIds: [current.frontmatter.id],
            intent: `Stage 7 reconciliation projection for ${entity.id}`,
          },
        );
        const saved = await this.knowledge.store.readPageFile(targetPath);
        await this.knowledge.index.indexWikiPage({
          pagePath: saved.pagePath,
          frontmatter: saved.frontmatter,
          body: saved.body,
          contentHash: saved.contentHash,
          revision: committed.commitSha,
        });
        this.store.appendEvent({
          workspace,
          eventType: 'projection_synced',
          entityId: entity.id,
          actor,
          subject: actor,
          client,
          details: {
            wiki_page_path: targetPath,
            action: 'updated',
            commit_sha: committed.commitSha,
          },
          recordedAt: now,
        });
        this.audit.record({
          actor,
          client,
          subject: actor,
          operation: 'reconciliation_project',
          workspace,
          pageIds: [saved.frontmatter.id],
          pagePaths: [targetPath],
          sources: [],
          commitSha: committed.commitSha,
          outcome: 'committed',
          summary: `Projected entity ${entity.id} into ${targetPath}`,
        });
        return {
          entity_id: entity.id,
          workspace,
          wiki_page_path: targetPath,
          action: 'updated' as const,
          commit_sha: committed.commitSha,
        };
      }

      if (!allowAutoCreate) {
        return {
          entity_id: entity.id,
          workspace,
          wiki_page_path: targetPath,
          action: 'skipped_missing_page' as const,
          commit_sha: null,
          reason: `Linked wiki page "${targetPath}" does not exist and auto_create_entity_pages is disabled.`,
        };
      }

      const pageId = await this.knowledge.newPageId(targetPath);
      const frontmatter: PageFrontmatter = {
        id: pageId,
        title: entity.canonical_name,
        workspace,
        page_type: 'reference',
        status: 'active',
        tags: ['entity', entity.entity_type],
        created_at: now,
        updated_at: now,
        sources: [],
        related: [],
        code_paths: [],
        supersedes: [],
        superseded_by: null,
        superseded_decisions: [],
        properties: {},
        relations: [],
        last_modified_by: { actor, client },
      };
      const bodyParts = [`# ${escapeMarkdownText(entity.canonical_name)}`];
      if (entity.description.trim()) {
        bodyParts.push('', entity.description.trim());
      }
      bodyParts.push('', renderedBlock);
      const raw = serializeCanonicalMarkdown(frontmatter, bodyParts.join('\n'));
      const committed = await this.knowledge.store.commitFilesAtomic(
        [{ relPath: targetPath, content: raw }],
        {
          operation: 'create',
          summary: `Create entity projection page for ${entity.canonical_name}`,
          actor,
          subject: actor,
          client,
          pageIds: [pageId],
          intent: `Stage 7 reconciliation auto-create for ${entity.id}`,
        },
      );
      const saved = await this.knowledge.store.readPageFile(targetPath);
      await this.knowledge.index.indexWikiPage({
        pagePath: saved.pagePath,
        frontmatter: saved.frontmatter,
        body: saved.body,
        contentHash: saved.contentHash,
        revision: committed.commitSha,
      });
      this.store.appendEvent({
        workspace,
        eventType: 'projection_synced',
        entityId: entity.id,
        actor,
        subject: actor,
        client,
        details: {
          wiki_page_path: targetPath,
          action: 'created',
          commit_sha: committed.commitSha,
        },
        recordedAt: now,
      });
      this.audit.record({
        actor,
        client,
        subject: actor,
        operation: 'reconciliation_project',
        workspace,
        pageIds: [saved.frontmatter.id],
        pagePaths: [targetPath],
        sources: [],
        commitSha: committed.commitSha,
        outcome: 'committed',
        summary: `Created entity projection page ${targetPath} for ${entity.id}`,
      });
      return {
        entity_id: entity.id,
        workspace,
        wiki_page_path: targetPath,
        action: 'created' as const,
        commit_sha: committed.commitSha,
      };
    });
  }

  async processPendingOutbox(options?: {
    limit?: number;
    maxAttempts?: number;
    staleProcessingMs?: number;
    now?: string;
    allowAutoCreate?: boolean;
  }): Promise<{
    processed: number;
    succeeded: number;
    retried: number;
    failed: number;
    outcomes: ProjectionOutcome[];
  }> {
    const now = options?.now ?? new Date().toISOString();
    const nowMs = Date.parse(now);
    const maxAttempts = options?.maxAttempts ?? 5;
    const staleProcessingMs = options?.staleProcessingMs ?? 60_000;

    if (staleProcessingMs > 0 && !Number.isNaN(nowMs)) {
      const staleBeforeIso = new Date(nowMs - staleProcessingMs).toISOString();
      this.store.resetStaleProcessingOutbox(staleBeforeIso, now);
    }

    const pending = this.store.listPendingOutbox(options?.limit ?? 50, now);
    const groups = new Map<string, { workspace: string; targetId: string; rows: OutboxEvent[] }>();

    for (const row of pending) {
      if (row.event_kind !== 'project_entity') continue;
      const key = `${row.workspace}\0${row.target_id}`;
      const existing = groups.get(key);
      if (existing) {
        existing.rows.push(row);
      } else {
        groups.set(key, { workspace: row.workspace, targetId: row.target_id, rows: [row] });
      }
    }

    let processed = 0;
    let succeeded = 0;
    let retried = 0;
    let failed = 0;
    const outcomes: ProjectionOutcome[] = [];

    for (const group of groups.values()) {
      const claimed = group.rows.map((row) =>
        this.store.markOutboxStatus(row.id, 'processing', { updatedAt: now }),
      );
      processed += claimed.length;
      try {
        const outcome = await this.projectEntity(group.workspace, group.targetId, {
          allowAutoCreate: options?.allowAutoCreate,
        });
        outcomes.push(outcome);
        for (const row of claimed) {
          this.store.markOutboxStatus(row.id, 'done', { lastError: null, updatedAt: now });
          succeeded += 1;
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        for (const row of claimed) {
          if (row.attempts >= maxAttempts) {
            this.store.markOutboxStatus(row.id, 'failed', {
              lastError: message,
              updatedAt: now,
            });
            failed += 1;
          } else {
            const backoffMs = Math.min(60_000, 1000 * 2 ** row.attempts);
            const nextAttemptAt = new Date(
              (Number.isNaN(nowMs) ? Date.now() : nowMs) + backoffMs,
            ).toISOString();
            this.store.markOutboxStatus(row.id, 'pending', {
              lastError: message,
              nextAttemptAt,
              updatedAt: now,
            });
            retried += 1;
          }
        }
      }
    }

    return { processed, succeeded, retried, failed, outcomes };
  }

  async rebuildWorkspaceProjections(
    workspace: string,
    options?: { allowAutoCreate?: boolean },
  ): Promise<ProjectionOutcome[]> {
    const entities = this.store.listEntities({
      allowedWorkspaces: [workspace],
      workspace,
      status: 'active',
      limit: 500,
    });
    const outcomes: ProjectionOutcome[] = [];
    for (const entity of entities) {
      if (!entity.wiki_page_path && !options?.allowAutoCreate) continue;
      outcomes.push(
        await this.projectEntity(workspace, entity.id, {
          allowAutoCreate: options?.allowAutoCreate,
        }),
      );
    }
    return outcomes;
  }
}
