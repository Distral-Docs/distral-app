import { Hono, type Context } from 'hono';
import { z } from 'zod';
import {
  AuthorizationError,
  ClaimStateSchema,
  ConflictKindSchema,
  ConflictStateSchema,
  EntityStatusSchema,
  EntityTypeSchema,
  PolicyError,
  ValidationError,
  type AuthPrincipal,
} from '@distral/shared';
import type {
  IngestionService,
  KnowledgeExplainer,
  KnowledgeProjector,
  KnowledgeService,
  ReconciliationGovernanceService,
  ReconciliationPipeline,
  ReconciliationStore,
} from '@distral/core';

function parseLimit(raw: string | undefined, fallback = 50): number {
  if (!raw) return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 1) {
    throw new ValidationError(`Invalid limit "${raw}": expected positive integer.`);
  }
  return Math.min(Math.floor(n), 200);
}

const ClaimLockBodySchema = z.object({
  workspace: z.string().trim().min(1).max(64).optional(),
  expected_version: z.number().int().positive(),
  reason: z.string().max(1000).optional(),
});

const ClaimUnlockBodySchema = z.object({
  workspace: z.string().trim().min(1).max(64).optional(),
  expected_version: z.number().int().positive(),
});

const ClaimVerifyBodySchema = z.object({
  workspace: z.string().trim().min(1).max(64).optional(),
  expected_version: z.number().int().positive(),
  note: z.string().max(4000).optional(),
  supersede_competitors: z.boolean().optional(),
});

const ClaimRejectBodySchema = z.object({
  workspace: z.string().trim().min(1).max(64).optional(),
  expected_version: z.number().int().positive(),
  reason: z.string().trim().min(1).max(4000),
});

const ConflictResolveBodySchema = z.object({
  workspace: z.string().trim().min(1).max(64).optional(),
  action: z.enum(['resolve', 'dismiss']),
  winning_claim_id: z.string().min(1).optional(),
  resolution_summary: z.string().trim().min(1).max(4000),
});

const WikiLinkBodySchema = z.object({
  workspace: z.string().trim().min(1).max(64).optional(),
  expected_version: z.number().int().positive(),
  wiki_page_path: z.string().trim().min(1).max(512).nullable(),
});

const ProjectBodySchema = z.object({
  workspace: z.string().trim().min(1).max(64).optional(),
  entity_id: z.string().min(1).optional(),
  rebuild: z.boolean().optional(),
  allow_auto_create: z.boolean().optional(),
});

/**
 * Authenticated REST routes mounted under `/api/reconciliation`.
 * Human-only governance and projection triggers enforce `actorType === 'human'`.
 */
export function createReconciliationRoutes(deps: {
  knowledge: KnowledgeService;
  reconciliation: ReconciliationStore;
  ingestion: IngestionService;
  reconciliationPipeline: ReconciliationPipeline;
  knowledgeExplainer: KnowledgeExplainer;
  reconciliationGovernance: ReconciliationGovernanceService;
  knowledgeProjector: KnowledgeProjector;
  getPrincipal: (c: Context) => AuthPrincipal;
  handleApiError: (c: Context, err: unknown) => Response;
}): Hono {
  const {
    knowledge,
    reconciliation,
    ingestion,
    reconciliationPipeline,
    knowledgeExplainer,
    reconciliationGovernance,
    knowledgeProjector,
    getPrincipal,
    handleApiError,
  } = deps;
  const app = new Hono();

  const resolveWorkspace = async (explicit?: string): Promise<string> => {
    if (explicit && explicit.trim()) return explicit.trim();
    const policy = await knowledge.policy.loadWorkspacePolicy();
    return policy.default_workspace;
  };

  app.get('/entities', (c) => {
    try {
      const principal = getPrincipal(c);
      knowledge.policy.assertScope(principal, 'knowledge:read');
      const workspace = c.req.query('workspace')?.trim() || undefined;
      if (workspace) knowledge.policy.assertWorkspaceAccess(principal, workspace);
      const entityTypeRaw = c.req.query('entity_type');
      const entityType = entityTypeRaw ? EntityTypeSchema.parse(entityTypeRaw) : undefined;
      const statusRaw = c.req.query('status');
      const status = statusRaw ? EntityStatusSchema.parse(statusRaw) : undefined;
      const q = c.req.query('q')?.trim().toLowerCase() || undefined;
      const limit = parseLimit(c.req.query('limit'), 50);

      const fetchLimit = q ? Math.min(Math.max(limit * 4, 200), 500) : limit;
      const allEntities = reconciliation.listEntities({
        allowedWorkspaces: knowledge.wholeWorkspaces(principal),
        workspace,
        entityType,
        status,
        limit: fetchLimit,
      });
      const aliasesByEntityId: Record<string, string[]> = {};
      const filtered = allEntities.filter((entity) => {
        const aliases = reconciliation
          .listEntityAliases(entity.workspace, entity.id)
          .map((a) => a.alias);
        aliasesByEntityId[entity.id] = aliases;
        if (!q) return true;
        return (
          entity.canonical_name.toLowerCase().includes(q) ||
          (entity.external_key?.toLowerCase().includes(q) ?? false) ||
          entity.description.toLowerCase().includes(q) ||
          aliases.some((alias) => alias.toLowerCase().includes(q))
        );
      });
      const entities = filtered.slice(0, limit);
      const trimmedAliases: Record<string, string[]> = {};
      for (const ent of entities) {
        trimmedAliases[ent.id] = aliasesByEntityId[ent.id] ?? [];
      }
      return c.json({ entities, aliases_by_entity_id: trimmedAliases, total: entities.length });
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  app.get('/entities/:entityId', async (c) => {
    try {
      const principal = getPrincipal(c);
      const workspace = await resolveWorkspace(c.req.query('workspace'));
      const includeSuperseded = c.req.query('include_superseded') === 'true';
      const asOfRaw = c.req.query('as_of') || undefined;
      const asOf = asOfRaw ? z.string().datetime().parse(asOfRaw) : undefined;
      return c.json(
        knowledgeExplainer.explainEntity(principal, {
          workspace,
          entityId: c.req.param('entityId'),
          includeSuperseded,
          asOf,
        }),
      );
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  app.get('/claims', async (c) => {
    try {
      const principal = getPrincipal(c);
      knowledge.policy.assertScope(principal, 'knowledge:read');
      const workspaceParam = c.req.query('workspace')?.trim() || undefined;
      const entityId = c.req.query('entity_id') || undefined;
      const predicate = c.req.query('predicate') || undefined;
      const scopeKey = c.req.query('scope_key') || undefined;
      const includeSuperseded = c.req.query('include_superseded') === 'true';
      const asOfRecordedRaw = c.req.query('as_of_recorded') || undefined;
      const asOfRecorded = asOfRecordedRaw
        ? z.string().datetime().parse(asOfRecordedRaw)
        : undefined;
      const asOfValidRaw = c.req.query('as_of_valid') || undefined;
      const asOfValid = asOfValidRaw ? z.string().datetime().parse(asOfValidRaw) : undefined;

      if (asOfRecorded) {
        const workspace = await resolveWorkspace(workspaceParam);
        return c.json(
          knowledgeExplainer.reconstructBelief(principal, {
            workspace,
            asOfRecorded,
            entityId,
            predicate,
            scopeKey,
            includeSuperseded,
          }),
        );
      }

      if (asOfValid) {
        const workspace = await resolveWorkspace(workspaceParam);
        knowledge.policy.assertWorkspaceAccess(principal, workspace);
        const claims = reconciliation.queryClaimsValidAt(workspace, asOfValid, {
          entityId,
          predicate,
          scopeKey,
          includeSuperseded,
        });
        return c.json({ workspace, as_of_valid: asOfValid, claims, total: claims.length });
      }

      if (workspaceParam) knowledge.policy.assertWorkspaceAccess(principal, workspaceParam);
      const stateRaw = c.req.query('state');
      const state = stateRaw ? ClaimStateSchema.parse(stateRaw) : undefined;
      const limit = parseLimit(c.req.query('limit'), 50);
      const claims = reconciliation.listClaims({
        allowedWorkspaces: knowledge.wholeWorkspaces(principal),
        workspace: workspaceParam,
        entityId,
        predicate,
        scopeKey,
        state,
        includeSuperseded,
        limit,
      });
      return c.json({ claims, total: claims.length });
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  app.get('/claims/:claimId/explain', async (c) => {
    try {
      const principal = getPrincipal(c);
      const workspace = await resolveWorkspace(c.req.query('workspace'));
      const asOfRaw = c.req.query('as_of') || undefined;
      const asOf = asOfRaw ? z.string().datetime().parse(asOfRaw) : undefined;
      return c.json(
        knowledgeExplainer.explainClaim(principal, {
          workspace,
          claimId: c.req.param('claimId'),
          asOf,
        }),
      );
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  app.get('/beliefs/diff', async (c) => {
    try {
      const principal = getPrincipal(c);
      const workspace = await resolveWorkspace(c.req.query('workspace'));
      const fromRecordedAt = z.string().datetime().parse(c.req.query('from_recorded_at'));
      const toRecordedAt = z.string().datetime().parse(c.req.query('to_recorded_at'));
      return c.json(
        knowledgeExplainer.diffBeliefs(principal, {
          workspace,
          fromRecordedAt,
          toRecordedAt,
          entityId: c.req.query('entity_id') || undefined,
          predicate: c.req.query('predicate') || undefined,
          scopeKey: c.req.query('scope_key') || undefined,
        }),
      );
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  app.get('/conflicts', (c) => {
    try {
      const principal = getPrincipal(c);
      knowledge.policy.assertScope(principal, 'knowledge:read');
      const workspace = c.req.query('workspace')?.trim() || undefined;
      if (workspace) knowledge.policy.assertWorkspaceAccess(principal, workspace);
      const statusRaw = c.req.query('status');
      const status = statusRaw ? ConflictStateSchema.parse(statusRaw) : undefined;
      const conflictKindRaw = c.req.query('conflict_kind');
      const conflictKind = conflictKindRaw ? ConflictKindSchema.parse(conflictKindRaw) : undefined;
      const entityId = c.req.query('entity_id') || undefined;
      const limit = parseLimit(c.req.query('limit'), 50);

      const conflicts = reconciliation.listConflicts({
        allowedWorkspaces: knowledge.wholeWorkspaces(principal),
        workspace,
        status,
        entityId,
        conflictKind,
        limit,
      });
      return c.json({ conflicts, total: conflicts.length });
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  app.get('/observations/:observationId', async (c) => {
    try {
      const principal = getPrincipal(c);
      const workspace = await resolveWorkspace(c.req.query('workspace'));
      return c.json(
        ingestion.getObservationStatus(principal, {
          workspace,
          observationId: c.req.param('observationId'),
        }),
      );
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  app.post('/observations', async (c) => {
    try {
      const principal = getPrincipal(c);
      const rawBody = (await c.req.json()) as Record<string, unknown>;
      if (!rawBody || typeof rawBody !== 'object' || Array.isArray(rawBody)) {
        throw new ValidationError('Request body must be a JSON object.');
      }
      const { reconcile, ...payload } = rawBody;
      const result =
        reconcile === false
          ? await ingestion.ingestObservation(principal, payload)
          : await reconciliationPipeline.ingestAndReconcile(principal, payload);
      return c.json(result, result.deduplicated ? 200 : 201);
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  // ---- Human-only governance endpoints ----

  app.post('/claims/:claimId/lock', async (c) => {
    try {
      const principal = getPrincipal(c);
      const body = ClaimLockBodySchema.parse(await c.req.json());
      const workspace = await resolveWorkspace(body.workspace);
      const claim = reconciliationGovernance.lockClaim(principal, {
        workspace,
        claimId: c.req.param('claimId'),
        expectedVersion: body.expected_version,
        reason: body.reason,
      });
      return c.json({ claim });
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  app.post('/claims/:claimId/unlock', async (c) => {
    try {
      const principal = getPrincipal(c);
      const body = ClaimUnlockBodySchema.parse(await c.req.json());
      const workspace = await resolveWorkspace(body.workspace);
      const claim = reconciliationGovernance.unlockClaim(principal, {
        workspace,
        claimId: c.req.param('claimId'),
        expectedVersion: body.expected_version,
      });
      return c.json({ claim });
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  app.post('/claims/:claimId/verify', async (c) => {
    try {
      const principal = getPrincipal(c);
      const body = ClaimVerifyBodySchema.parse(await c.req.json());
      const workspace = await resolveWorkspace(body.workspace);
      return c.json(
        reconciliationGovernance.verifyClaim(principal, {
          workspace,
          claimId: c.req.param('claimId'),
          expectedVersion: body.expected_version,
          note: body.note,
          supersedeCompetitors: body.supersede_competitors,
        }),
      );
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  app.post('/claims/:claimId/reject', async (c) => {
    try {
      const principal = getPrincipal(c);
      const body = ClaimRejectBodySchema.parse(await c.req.json());
      const workspace = await resolveWorkspace(body.workspace);
      const claim = reconciliationGovernance.rejectClaim(principal, {
        workspace,
        claimId: c.req.param('claimId'),
        expectedVersion: body.expected_version,
        reason: body.reason,
      });
      return c.json({ claim });
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  app.post('/conflicts/:conflictId/resolve', async (c) => {
    try {
      const principal = getPrincipal(c);
      const body = ConflictResolveBodySchema.parse(await c.req.json());
      const workspace = await resolveWorkspace(body.workspace);
      return c.json(
        reconciliationGovernance.resolveConflict(principal, {
          workspace,
          conflictId: c.req.param('conflictId'),
          action: body.action,
          winningClaimId: body.winning_claim_id,
          resolutionSummary: body.resolution_summary,
        }),
      );
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  app.put('/entities/:entityId/wiki-link', async (c) => {
    try {
      const principal = getPrincipal(c);
      const body = WikiLinkBodySchema.parse(await c.req.json());
      const workspace = await resolveWorkspace(body.workspace);
      const entity = reconciliationGovernance.linkEntityToWikiPage(principal, {
        workspace,
        entityId: c.req.param('entityId'),
        expectedVersion: body.expected_version,
        wikiPagePath: body.wiki_page_path,
      });
      return c.json({ entity });
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  // ---- Human-only projection trigger endpoint ----

  app.post('/project', async (c) => {
    try {
      const principal = getPrincipal(c);
      if (principal.actorType !== 'human') {
        throw new PolicyError(
          'POLICY_VIOLATION',
          'Human governance operations require a human actor.',
          { actor_type: principal.actorType ?? 'unknown' },
        );
      }
      knowledge.policy.assertScope(principal, 'knowledge:write');
      const body = ProjectBodySchema.parse((await c.req.json().catch(() => ({}))) ?? {});

      if (body.entity_id) {
        const workspace = await resolveWorkspace(body.workspace);
        knowledge.policy.assertWorkspaceWrite(principal, workspace);
        const outcome = await knowledgeProjector.projectEntity(workspace, body.entity_id, {
          allowAutoCreate: body.allow_auto_create,
          actor: principal.subject,
          client: principal.clientId,
        });
        return c.json({ outcome });
      }

      if (body.rebuild === true) {
        const workspace = await resolveWorkspace(body.workspace);
        knowledge.policy.assertWorkspaceWrite(principal, workspace);
        const outcomes = await knowledgeProjector.rebuildWorkspaceProjections(workspace, {
          allowAutoCreate: body.allow_auto_create,
        });
        return c.json({ outcomes });
      }

      const writable = principal.writeWorkspaces ?? principal.workspaces;
      if (!principal.workspaces.includes('*') || !writable.includes('*')) {
        throw new AuthorizationError(
          'WORKSPACE_FORBIDDEN',
          'Draining the global projection outbox requires wildcard workspace write access.',
        );
      }
      return c.json(
        await knowledgeProjector.processPendingOutbox({
          allowAutoCreate: body.allow_auto_create,
        }),
      );
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  return app;
}
