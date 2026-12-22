import {
  NotFoundError,
  normalizeAlias,
  type Entity,
  type NormalizedEntityCandidate,
} from '@distral/shared';
import type { ReconciliationStore } from './store.js';

export type EntityResolutionResult =
  | {
      outcome: 'resolved';
      entity: Entity;
      created: boolean;
      match_reason: 'entity_id' | 'external_key' | 'alias_or_name' | 'created';
    }
  | {
      outcome: 'ambiguous';
      candidate_entity_ids: string[];
      matched_aliases: string[];
    };

function followMergedEntity(
  store: ReconciliationStore,
  workspace: string,
  start: Entity,
): Entity {
  let current = start;
  const visited = new Set<string>([current.id]);
  while (current.status === 'merged' && current.merged_into_entity_id) {
    if (visited.has(current.merged_into_entity_id)) {
      break;
    }
    const next = store.getEntity(workspace, current.merged_into_entity_id);
    if (!next) break;
    visited.add(next.id);
    current = next;
  }
  return current;
}

function registerAliases(
  store: ReconciliationStore,
  workspace: string,
  entityId: string,
  candidate: NormalizedEntityCandidate,
  confidenceSource: string,
  createdAt: string,
): void {
  for (const alias of candidate.aliases) {
    store.addEntityAliasIfMissing({
      workspace,
      entityId,
      alias,
      aliasKind: 'name',
      confidenceSource,
      createdAt,
    });
  }
}

/**
 * Deterministic Stage 3 entity resolver.
 * Never auto-merges when multiple active entities match; returns `ambiguous` instead.
 */
export function resolveEntityCandidate(
  store: ReconciliationStore,
  workspace: string,
  candidate: NormalizedEntityCandidate,
  ctx: { actor: string; subject: string; client: string; observationId?: string | null; recordedAt?: string },
): EntityResolutionResult {
  const now = ctx.recordedAt ?? new Date().toISOString();

  // 1. Explicit entity_id match
  if (candidate.entity_id) {
    const direct = store.getEntity(workspace, candidate.entity_id);
    if (!direct) {
      throw new NotFoundError(
        `Entity not found in workspace "${workspace}": ${candidate.entity_id}`,
        { entity_id: candidate.entity_id },
      );
    }
    const resolved = followMergedEntity(store, workspace, direct);
    registerAliases(store, workspace, resolved.id, candidate, ctx.client, now);
    store.appendEvent({
      workspace,
      eventType: 'entity_resolved',
      entityId: resolved.id,
      observationId: ctx.observationId ?? null,
      actor: ctx.actor,
      subject: ctx.subject,
      client: ctx.client,
      details: { match_reason: 'entity_id', candidate_match_key: candidate.match_key },
      recordedAt: now,
    });
    return { outcome: 'resolved', entity: resolved, created: false, match_reason: 'entity_id' };
  }

  // 2. Exact external_key match within workspace
  if (candidate.external_key) {
    const byKey = store.findEntityByExternalKey(workspace, candidate.external_key);
    if (byKey) {
      const resolved = followMergedEntity(store, workspace, byKey);
      registerAliases(store, workspace, resolved.id, candidate, ctx.client, now);
      store.appendEvent({
        workspace,
        eventType: 'entity_resolved',
        entityId: resolved.id,
        observationId: ctx.observationId ?? null,
        actor: ctx.actor,
        subject: ctx.subject,
        client: ctx.client,
        details: {
          match_reason: 'external_key',
          external_key: candidate.external_key,
          candidate_match_key: candidate.match_key,
        },
        recordedAt: now,
      });
      return {
        outcome: 'resolved',
        entity: resolved,
        created: false,
        match_reason: 'external_key',
      };
    }
  }

  // 3. Alias and canonical-name match (following merged redirects, excluding archived)
  const matchedById = new Map<string, Entity>();
  const matchedAliases = new Set<string>();
  const searchTerms = new Set<string>([
    normalizeAlias(candidate.canonical_name),
    ...candidate.normalized_aliases,
  ]);

  for (const term of searchTerms) {
    if (!term) continue;
    const viaAlias = store.findEntitiesByAlias(workspace, term);
    const viaName = store.findEntitiesByCanonicalName(workspace, term);
    for (const hit of [...viaAlias, ...viaName]) {
      const canonical = followMergedEntity(store, workspace, hit);
      if (canonical.status === 'archived') continue;
      matchedById.set(canonical.id, canonical);
      matchedAliases.add(term);
    }
  }

  let matches = [...matchedById.values()];
  if (matches.length > 1 && candidate.entity_type) {
    const byType = matches.filter((m) => m.entity_type === candidate.entity_type);
    if (byType.length > 0) {
      matches = byType;
    }
  }

  if (matches.length === 1) {
    const resolved = matches[0]!;
    registerAliases(store, workspace, resolved.id, candidate, ctx.client, now);
    store.appendEvent({
      workspace,
      eventType: 'entity_resolved',
      entityId: resolved.id,
      observationId: ctx.observationId ?? null,
      actor: ctx.actor,
      subject: ctx.subject,
      client: ctx.client,
      details: {
        match_reason: 'alias_or_name',
        matched_aliases: [...matchedAliases].sort(),
        candidate_match_key: candidate.match_key,
      },
      recordedAt: now,
    });
    return {
      outcome: 'resolved',
      entity: resolved,
      created: false,
      match_reason: 'alias_or_name',
    };
  }

  if (matches.length > 1) {
    return {
      outcome: 'ambiguous',
      candidate_entity_ids: matches.map((m) => m.id).sort(),
      matched_aliases: [...matchedAliases].sort(),
    };
  }

  // 4. No existing match — create new canonical entity with its aliases
  const created = store.createEntity({
    workspace,
    entityType: candidate.entity_type ?? 'project',
    canonicalName: candidate.canonical_name,
    externalKey: candidate.external_key,
    description: candidate.description,
    wikiPagePath: candidate.wiki_page_path,
    metadata: candidate.metadata,
    actor: ctx.actor,
    subject: ctx.subject,
    client: ctx.client,
    recordedAt: now,
  });
  registerAliases(store, workspace, created.id, candidate, ctx.client, now);
  return { outcome: 'resolved', entity: created, created: true, match_reason: 'created' };
}
