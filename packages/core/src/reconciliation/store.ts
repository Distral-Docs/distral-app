import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import {
  ClaimBeliefSnapshotSchema,
  ClaimCardinalitySchema,
  ClaimScopeSchema,
  ClaimStateSchema,
  ConflictKindSchema,
  ConflictStateSchema,
  EntityAliasKindSchema,
  EntityStatusSchema,
  EntityTypeSchema,
  EvidenceDimensionsSchema,
  EvidenceIntegrityStatusSchema,
  EvidenceKindSchema,
  EvidenceOriginKindSchema,
  EvidenceStanceSchema,
  NotFoundError,
  ObservationIntakeModeSchema,
  ObservationSourceKindSchema,
  ObservationStatusSchema,
  PipelineStageSchema,
  PolicyError,
  PredicateCategorySchema,
  PredicateNameSchema,
  RelationshipObjectKindSchema,
  RelationshipTypeSchema,
  SourceRefSchema,
  ValidationError,
  VersionConflictError,
  assertValidClaimTransition,
  assertValidConflictTransition,
  canonicalizeJson,
  canonicalizeScopeKey,
  computeRootSourceHash,
  computeValueHash,
  makeClaimBeliefSnapshot,
  normalizeAlias,
  sha256,
  type Claim,
  type ClaimBeliefSnapshot,
  type ClaimCardinality,
  type ClaimScope,
  type ClaimState,
  type Conflict,
  type ConflictKind,
  type ConflictState,
  type Entity,
  type EntityAlias,
  type EntityAliasKind,
  type EntityStatus,
  type EntityType,
  type Evidence,
  type EvidenceDimensions,
  type EvidenceIntegrityStatus,
  type EvidenceKind,
  type EvidenceOriginKind,
  type EvidenceStance,
  type Observation,
  type ObservationIntakeMode,
  type ObservationSourceKind,
  type ObservationStatus,
  type OutboxEvent,
  type OutboxStatus,
  type PipelineStage,
  type PredicateCategory,
  type ReconciliationEvent,
  type ReconciliationEventType,
  type Relationship,
  type RelationshipObjectKind,
  type RelationshipType,
  type SourceRef,
} from '@distral/shared';
import { migrate } from '../migrations.js';
import { RECONCILIATION_MIGRATIONS } from './migrations.js';

type DbRow = Record<string, unknown>;

export interface CreateEntityInput {
  id?: string;
  workspace: string;
  entityType: EntityType;
  canonicalName: string;
  externalKey?: string | null;
  description?: string;
  wikiPagePath?: string | null;
  metadata?: Record<string, unknown>;
  actor: string;
  subject: string;
  client: string;
  recordedAt?: string;
}

export interface UpdateEntityInput {
  workspace: string;
  id: string;
  expectedVersion: number;
  canonicalName?: string;
  description?: string;
  wikiPagePath?: string | null;
  metadata?: Record<string, unknown>;
  status?: EntityStatus;
  mergedIntoEntityId?: string | null;
  actor: string;
  subject: string;
  client: string;
  recordedAt?: string;
}

export interface AddEntityAliasInput {
  workspace: string;
  entityId: string;
  alias: string;
  aliasKind: EntityAliasKind;
  confidenceSource: string;
  createdAt?: string;
}

export interface InsertObservationInput {
  id?: string;
  workspace: string;
  idempotencyKey?: string | null;
  intakeMode: ObservationIntakeMode;
  rawPayload: unknown;
  blobRef?: string | null;
  contentSha256Override?: string;
  sourceKind: ObservationSourceKind;
  actor: string;
  subject: string;
  client: string;
  observedAt?: string | null;
  recordedAt?: string;
  status?: ObservationStatus;
  pipelineStageReached?: PipelineStage;
  result?: Record<string, unknown> | null;
}

export interface InsertEvidenceInput {
  id?: string;
  workspace: string;
  observationId?: string | null;
  derivedFromEvidenceId?: string | null;
  originKind: EvidenceOriginKind;
  evidenceKind: EvidenceKind;
  sourceRef?: SourceRef | null;
  excerpt?: string;
  contentSha256?: string;
  actor: string;
  subject: string;
  client: string;
  occurredAt?: string | null;
  recordedAt?: string;
  integrityStatus?: EvidenceIntegrityStatus;
  dimensions?: EvidenceDimensions | null;
}

export interface AttachEvidenceInput {
  workspace: string;
  claimId: string;
  evidenceId: string;
  stance: EvidenceStance;
  evaluation?: EvidenceDimensions | null;
  actor: string;
  subject: string;
  client: string;
  policyId?: string | null;
  linkedAt?: string;
}

export interface ClaimLineageSummary {
  total_evidence: number;
  independent_lineages: number;
  distinct_actors: number;
  distinct_clients: number;
  root_source_hashes: string[];
}

export interface CreateClaimInput {
  id?: string;
  workspace: string;
  entityId: string;
  predicate: string;
  predicateCategory?: PredicateCategory;
  cardinality?: ClaimCardinality;
  value: unknown;
  scope?: ClaimScope;
  state?: ClaimState;
  validFrom?: string | null;
  validUntil?: string | null;
  recordedAt?: string;
  humanLocked?: boolean;
  lockedBy?: string | null;
  lockedAt?: string | null;
  lockReason?: string | null;
  verifiedBy?: string | null;
  verifiedAt?: string | null;
  policyId?: string | null;
  observationId?: string | null;
  actor: string;
  subject: string;
  client: string;
  details?: Record<string, unknown>;
}

export interface TransitionClaimStateInput {
  workspace: string;
  claimId: string;
  expectedVersion: number;
  toState: ClaimState;
  isHuman?: boolean;
  supersededByClaimId?: string | null;
  validUntil?: string | null;
  verifiedBy?: string | null;
  verifiedAt?: string | null;
  policyId?: string | null;
  conflictId?: string | null;
  observationId?: string | null;
  actor: string;
  subject: string;
  client: string;
  details?: Record<string, unknown>;
  recordedAt?: string;
}

export interface SetClaimHumanLockInput {
  workspace: string;
  claimId: string;
  expectedVersion: number;
  locked: boolean;
  isHuman: boolean;
  reason?: string | null;
  actor: string;
  subject: string;
  client: string;
  recordedAt?: string;
}

export interface CreateRelationshipInput {
  id?: string;
  workspace: string;
  fromKind: RelationshipObjectKind;
  fromId: string;
  relType: RelationshipType;
  toKind: RelationshipObjectKind;
  toId: string;
  rationale?: string;
  createdBy: string;
  subject: string;
  client: string;
  recordedAt?: string;
}

export interface CreateConflictInput {
  id?: string;
  workspace: string;
  conflictKind: ConflictKind;
  entityId?: string | null;
  predicate?: string | null;
  scopeKey?: string | null;
  claimIds?: string[];
  candidateEntityIds?: string[];
  status?: ConflictState;
  policyId?: string | null;
  proposalId?: string | null;
  actor: string;
  subject: string;
  client: string;
  details?: Record<string, unknown>;
  createdAt?: string;
}

export interface TransitionConflictStateInput {
  workspace: string;
  conflictId: string;
  toState: ConflictState;
  resolutionSummary?: string | null;
  proposalId?: string | null;
  policyId?: string | null;
  actor: string;
  subject: string;
  client: string;
  details?: Record<string, unknown>;
  recordedAt?: string;
}

export interface AppendEventInput {
  id?: string;
  workspace: string;
  eventType: ReconciliationEventType;
  entityId?: string | null;
  claimId?: string | null;
  observationId?: string | null;
  conflictId?: string | null;
  policyId?: string | null;
  fromState?: string | null;
  toState?: string | null;
  actor: string;
  subject: string;
  client: string;
  snapshot?: ClaimBeliefSnapshot | null;
  details?: Record<string, unknown>;
  recordedAt?: string;
}

export interface EnqueueOutboxInput {
  id?: string;
  workspace: string;
  eventKind: string;
  targetId: string;
  payload?: Record<string, unknown>;
  nextAttemptAt?: string;
  createdAt?: string;
}

export interface TemporalClaimFilter {
  entityId?: string;
  predicate?: string;
  scopeKey?: string;
  includeSuperseded?: boolean;
}

function buildWorkspaceFilter(
  allowedWorkspaces: string[],
  explicitWorkspace?: string,
): { clauses: string[]; params: Array<string | number>; empty: boolean } {
  if (explicitWorkspace) {
    if (!allowedWorkspaces.includes('*') && !allowedWorkspaces.includes(explicitWorkspace)) {
      return { clauses: [], params: [], empty: true };
    }
    return { clauses: ['workspace = ?'], params: [explicitWorkspace], empty: false };
  }
  if (allowedWorkspaces.includes('*')) {
    return { clauses: [], params: [], empty: false };
  }
  if (allowedWorkspaces.length === 0) {
    return { clauses: [], params: [], empty: true };
  }
  const placeholders = allowedWorkspaces.map(() => '?').join(',');
  return {
    clauses: [`workspace IN (${placeholders})`],
    params: [...allowedWorkspaces],
    empty: false,
  };
}

function rowToEntity(r: DbRow): Entity {
  return {
    id: String(r.id),
    workspace: String(r.workspace),
    entity_type: String(r.entity_type) as EntityType,
    canonical_name: String(r.canonical_name),
    external_key: r.external_key ? String(r.external_key) : null,
    description: String(r.description),
    wiki_page_path: r.wiki_page_path ? String(r.wiki_page_path) : null,
    metadata: JSON.parse(String(r.metadata_json)) as Record<string, unknown>,
    status: String(r.status) as EntityStatus,
    merged_into_entity_id: r.merged_into_entity_id ? String(r.merged_into_entity_id) : null,
    version: Number(r.version),
    created_at: String(r.created_at),
    updated_at: String(r.updated_at),
  };
}

function rowToAlias(r: DbRow): EntityAlias {
  return {
    id: String(r.id),
    workspace: String(r.workspace),
    entity_id: String(r.entity_id),
    alias: String(r.alias),
    alias_norm: String(r.alias_norm),
    alias_kind: String(r.alias_kind) as EntityAliasKind,
    confidence_source: String(r.confidence_source),
    created_at: String(r.created_at),
  };
}

function rowToObservation(r: DbRow): Observation {
  return {
    id: String(r.id),
    workspace: String(r.workspace),
    idempotency_key: r.idempotency_key ? String(r.idempotency_key) : null,
    content_sha256: String(r.content_sha256),
    intake_mode: String(r.intake_mode) as ObservationIntakeMode,
    raw_payload: JSON.parse(String(r.raw_payload_json)) as unknown,
    blob_ref: r.blob_ref ? String(r.blob_ref) : null,
    source_kind: String(r.source_kind) as ObservationSourceKind,
    actor: String(r.actor),
    subject: String(r.subject),
    client: String(r.client),
    observed_at: r.observed_at ? String(r.observed_at) : null,
    recorded_at: String(r.recorded_at),
    status: String(r.status) as ObservationStatus,
    pipeline_stage_reached: String(r.pipeline_stage_reached) as PipelineStage,
    result: r.result_json ? (JSON.parse(String(r.result_json)) as Record<string, unknown>) : null,
  };
}

function rowToEvidence(r: DbRow): Evidence {
  return {
    id: String(r.id),
    workspace: String(r.workspace),
    observation_id: r.observation_id ? String(r.observation_id) : null,
    derived_from_evidence_id: r.derived_from_evidence_id ? String(r.derived_from_evidence_id) : null,
    root_source_hash: String(r.root_source_hash),
    origin_kind: String(r.origin_kind) as EvidenceOriginKind,
    evidence_kind: String(r.evidence_kind) as EvidenceKind,
    source_ref: r.source_ref_json ? (JSON.parse(String(r.source_ref_json)) as SourceRef) : null,
    excerpt: String(r.excerpt),
    content_sha256: String(r.content_sha256),
    actor: String(r.actor),
    subject: String(r.subject),
    client: String(r.client),
    occurred_at: r.occurred_at ? String(r.occurred_at) : null,
    recorded_at: String(r.recorded_at),
    integrity_status: String(r.integrity_status) as EvidenceIntegrityStatus,
    dimensions: r.dimensions_json
      ? (JSON.parse(String(r.dimensions_json)) as EvidenceDimensions)
      : null,
  };
}

function rowToClaim(r: DbRow): Claim {
  return {
    id: String(r.id),
    workspace: String(r.workspace),
    entity_id: String(r.entity_id),
    predicate: String(r.predicate),
    predicate_category: String(r.predicate_category) as PredicateCategory,
    cardinality: String(r.cardinality) as ClaimCardinality,
    value: JSON.parse(String(r.value_json)) as unknown,
    value_hash: String(r.value_hash),
    scope_key: String(r.scope_key),
    scope: JSON.parse(String(r.scope_json)) as ClaimScope,
    state: String(r.state) as ClaimState,
    valid_from: r.valid_from ? String(r.valid_from) : null,
    valid_until: r.valid_until ? String(r.valid_until) : null,
    recorded_at: String(r.recorded_at),
    superseded_at: r.superseded_at ? String(r.superseded_at) : null,
    superseded_by_claim_id: r.superseded_by_claim_id ? String(r.superseded_by_claim_id) : null,
    human_locked: Number(r.human_locked) === 1,
    locked_by: r.locked_by ? String(r.locked_by) : null,
    locked_at: r.locked_at ? String(r.locked_at) : null,
    lock_reason: r.lock_reason ? String(r.lock_reason) : null,
    verified_by: r.verified_by ? String(r.verified_by) : null,
    verified_at: r.verified_at ? String(r.verified_at) : null,
    version: Number(r.version),
    updated_at: String(r.updated_at),
  };
}

function rowToRelationship(r: DbRow): Relationship {
  return {
    id: String(r.id),
    workspace: String(r.workspace),
    from_kind: String(r.from_kind) as RelationshipObjectKind,
    from_id: String(r.from_id),
    rel_type: String(r.rel_type) as RelationshipType,
    to_kind: String(r.to_kind) as RelationshipObjectKind,
    to_id: String(r.to_id),
    rationale: String(r.rationale),
    created_by: String(r.created_by),
    recorded_at: String(r.recorded_at),
  };
}

function rowToConflict(r: DbRow): Conflict {
  return {
    id: String(r.id),
    workspace: String(r.workspace),
    conflict_kind: String(r.conflict_kind) as ConflictKind,
    entity_id: r.entity_id ? String(r.entity_id) : null,
    predicate: r.predicate ? String(r.predicate) : null,
    scope_key: r.scope_key ? String(r.scope_key) : null,
    claim_ids: JSON.parse(String(r.claim_ids_json)) as string[],
    candidate_entity_ids: JSON.parse(String(r.candidate_entity_ids_json)) as string[],
    status: String(r.status) as ConflictState,
    policy_id: r.policy_id ? String(r.policy_id) : null,
    proposal_id: r.proposal_id ? String(r.proposal_id) : null,
    resolution_summary: r.resolution_summary ? String(r.resolution_summary) : null,
    resolved_by: r.resolved_by ? String(r.resolved_by) : null,
    resolved_at: r.resolved_at ? String(r.resolved_at) : null,
    created_at: String(r.created_at),
    updated_at: String(r.updated_at),
  };
}

function rowToEvent(r: DbRow): ReconciliationEvent {
  return {
    seq: Number(r.seq),
    id: String(r.id),
    workspace: String(r.workspace),
    event_type: String(r.event_type) as ReconciliationEventType,
    entity_id: r.entity_id ? String(r.entity_id) : null,
    claim_id: r.claim_id ? String(r.claim_id) : null,
    observation_id: r.observation_id ? String(r.observation_id) : null,
    conflict_id: r.conflict_id ? String(r.conflict_id) : null,
    policy_id: r.policy_id ? String(r.policy_id) : null,
    from_state: r.from_state ? String(r.from_state) : null,
    to_state: r.to_state ? String(r.to_state) : null,
    actor: String(r.actor),
    subject: String(r.subject),
    client: String(r.client),
    snapshot: r.snapshot_json
      ? (JSON.parse(String(r.snapshot_json)) as ClaimBeliefSnapshot)
      : null,
    details: JSON.parse(String(r.details_json)) as Record<string, unknown>,
    recorded_at: String(r.recorded_at),
  };
}

function rowToOutbox(r: DbRow): OutboxEvent {
  return {
    id: String(r.id),
    workspace: String(r.workspace),
    event_kind: String(r.event_kind),
    target_id: String(r.target_id),
    payload: JSON.parse(String(r.payload_json)) as Record<string, unknown>,
    status: String(r.status) as OutboxStatus,
    attempts: Number(r.attempts),
    next_attempt_at: String(r.next_attempt_at),
    last_error: r.last_error ? String(r.last_error) : null,
    created_at: String(r.created_at),
    updated_at: String(r.updated_at),
  };
}

export class ReconciliationStore {
  private readonly db: DatabaseSync;
  private txDepth = 0;

  constructor(deps: { db: DatabaseSync }) {
    this.db = deps.db;
  }

  init(): void {
    migrate(this.db, 'reconciliation', RECONCILIATION_MIGRATIONS);
  }

  inTransaction<T>(fn: () => T): T {
    if (this.txDepth === 0) {
      this.db.exec('BEGIN IMMEDIATE');
      this.txDepth = 1;
      try {
        const result = fn();
        this.db.exec('COMMIT');
        return result;
      } catch (err) {
        this.db.exec('ROLLBACK');
        throw err;
      } finally {
        this.txDepth = 0;
      }
    }

    const sp = `rec_sp_${this.txDepth}`;
    this.txDepth += 1;
    this.db.exec(`SAVEPOINT ${sp}`);
    try {
      const result = fn();
      this.db.exec(`RELEASE SAVEPOINT ${sp}`);
      return result;
    } catch (err) {
      this.db.exec(`ROLLBACK TO SAVEPOINT ${sp}`);
      this.db.exec(`RELEASE SAVEPOINT ${sp}`);
      throw err;
    } finally {
      this.txDepth -= 1;
    }
  }

  // ---- Entities & Aliases ----

  createEntity(input: CreateEntityInput): Entity {
    const entityType = EntityTypeSchema.parse(input.entityType);
    const id = input.id ?? `ent_${randomUUID()}`;
    const now = input.recordedAt ?? new Date().toISOString();
    const externalKey = input.externalKey?.trim() || null;

    return this.inTransaction(() => {
      this.db
        .prepare(
          `INSERT INTO rec_entities (
            id, workspace, entity_type, canonical_name, external_key,
            description, wiki_page_path, metadata_json, status,
            merged_into_entity_id, version, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'active', NULL, 1, ?, ?)`,
        )
        .run(
          id,
          input.workspace,
          entityType,
          input.canonicalName.trim(),
          externalKey,
          input.description ?? '',
          input.wikiPagePath ?? null,
          JSON.stringify(input.metadata ?? {}),
          now,
          now,
        );

      const entity = this.getEntity(input.workspace, id)!;
      this.appendEvent({
        workspace: input.workspace,
        eventType: 'entity_created',
        entityId: id,
        toState: entity.status,
        actor: input.actor,
        subject: input.subject,
        client: input.client,
        details: {
          entity_type: entity.entity_type,
          canonical_name: entity.canonical_name,
          external_key: entity.external_key,
        },
        recordedAt: now,
      });
      return entity;
    });
  }

  getEntity(workspace: string, id: string): Entity | null {
    const row = this.db
      .prepare('SELECT * FROM rec_entities WHERE workspace = ? AND id = ?')
      .get(workspace, id) as DbRow | undefined;
    return row ? rowToEntity(row) : null;
  }

  findEntityByExternalKey(workspace: string, externalKey: string): Entity | null {
    const row = this.db
      .prepare('SELECT * FROM rec_entities WHERE workspace = ? AND external_key = ?')
      .get(workspace, externalKey.trim()) as DbRow | undefined;
    return row ? rowToEntity(row) : null;
  }

  listEntities(options: {
    allowedWorkspaces: string[];
    workspace?: string;
    entityType?: EntityType;
    status?: EntityStatus;
    limit?: number;
  }): Entity[] {
    const ws = buildWorkspaceFilter(options.allowedWorkspaces, options.workspace);
    if (ws.empty) return [];
    const clauses = [...ws.clauses];
    const params = [...ws.params];
    if (options.entityType) {
      clauses.push('entity_type = ?');
      params.push(EntityTypeSchema.parse(options.entityType));
    }
    if (options.status) {
      clauses.push('status = ?');
      params.push(EntityStatusSchema.parse(options.status));
    }
    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const limit = Math.min(Math.max(options.limit ?? 100, 1), 500);
    const rows = this.db
      .prepare(`SELECT * FROM rec_entities ${whereSql} ORDER BY canonical_name ASC, id ASC LIMIT ?`)
      .all(...params, limit) as DbRow[];
    return rows.map(rowToEntity);
  }

  updateEntity(input: UpdateEntityInput): Entity {
    const now = input.recordedAt ?? new Date().toISOString();
    return this.inTransaction(() => {
      const current = this.getEntity(input.workspace, input.id);
      if (!current) {
        throw new NotFoundError(`Entity not found: ${input.id}`, { entity_id: input.id });
      }
      if (current.version !== input.expectedVersion) {
        throw new VersionConflictError(
          `Entity "${input.id}" version conflict: expected ${input.expectedVersion}, current ${current.version}.`,
          {
            entity_id: input.id,
            expected_version: input.expectedVersion,
            current_version: current.version,
          },
        );
      }

      const nextStatus = input.status ? EntityStatusSchema.parse(input.status) : current.status;
      const nextCanonicalName =
        input.canonicalName !== undefined ? input.canonicalName.trim() : current.canonical_name;
      const nextDescription =
        input.description !== undefined ? input.description : current.description;
      const nextWikiPath =
        input.wikiPagePath !== undefined ? input.wikiPagePath : current.wiki_page_path;
      const nextMetadata = input.metadata !== undefined ? input.metadata : current.metadata;
      const nextMergedInto =
        input.mergedIntoEntityId !== undefined
          ? input.mergedIntoEntityId
          : current.merged_into_entity_id;

      if (nextMergedInto && !this.getEntity(input.workspace, nextMergedInto)) {
        throw new NotFoundError(`Merge target entity not found: ${nextMergedInto}`, {
          entity_id: nextMergedInto,
        });
      }

      const res = this.db
        .prepare(
          `UPDATE rec_entities
           SET canonical_name = ?,
               description = ?,
               wiki_page_path = ?,
               metadata_json = ?,
               status = ?,
               merged_into_entity_id = ?,
               version = version + 1,
               updated_at = ?
           WHERE workspace = ? AND id = ? AND version = ?`,
        )
        .run(
          nextCanonicalName,
          nextDescription,
          nextWikiPath,
          JSON.stringify(nextMetadata),
          nextStatus,
          nextMergedInto,
          now,
          input.workspace,
          input.id,
          input.expectedVersion,
        );
      if (Number(res.changes) === 0) {
        throw new VersionConflictError(`Entity "${input.id}" changed concurrently.`);
      }

      const updated = this.getEntity(input.workspace, input.id)!;
      this.appendEvent({
        workspace: input.workspace,
        eventType: nextStatus === 'merged' && current.status !== 'merged' ? 'entity_merged' : 'entity_updated',
        entityId: input.id,
        fromState: current.status,
        toState: updated.status,
        actor: input.actor,
        subject: input.subject,
        client: input.client,
        details: {
          version: updated.version,
          merged_into_entity_id: updated.merged_into_entity_id,
          wiki_page_path: updated.wiki_page_path,
        },
        recordedAt: now,
      });
      return updated;
    });
  }

  addEntityAlias(input: AddEntityAliasInput): EntityAlias {
    const aliasKind = EntityAliasKindSchema.parse(input.aliasKind);
    const id = `eal_${randomUUID()}`;
    const alias = input.alias.trim();
    const aliasNorm = normalizeAlias(alias);
    if (!aliasNorm) {
      throw new ValidationError('Entity alias must be non-empty.');
    }
    const createdAt = input.createdAt ?? new Date().toISOString();

    return this.inTransaction(() => {
      const entity = this.getEntity(input.workspace, input.entityId);
      if (!entity) {
        throw new NotFoundError(`Entity not found: ${input.entityId}`, {
          entity_id: input.entityId,
        });
      }
      this.db
        .prepare(
          `INSERT INTO rec_entity_aliases (id, workspace, entity_id, alias, alias_norm, alias_kind, confidence_source, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          input.workspace,
          input.entityId,
          alias,
          aliasNorm,
          aliasKind,
          input.confidenceSource,
          createdAt,
        );
      return {
        id,
        workspace: input.workspace,
        entity_id: input.entityId,
        alias,
        alias_norm: aliasNorm,
        alias_kind: aliasKind,
        confidence_source: input.confidenceSource,
        created_at: createdAt,
      };
    });
  }

  listEntityAliases(workspace: string, entityId: string): EntityAlias[] {
    const rows = this.db
      .prepare('SELECT * FROM rec_entity_aliases WHERE workspace = ? AND entity_id = ? ORDER BY created_at ASC')
      .all(workspace, entityId) as DbRow[];
    return rows.map(rowToAlias);
  }

  findEntitiesByAlias(workspace: string, alias: string): Entity[] {
    const aliasNorm = normalizeAlias(alias);
    if (!aliasNorm) return [];
    const rows = this.db
      .prepare(
        `SELECT DISTINCT e.*
         FROM rec_entity_aliases a
         JOIN rec_entities e ON e.id = a.entity_id AND e.workspace = a.workspace
         WHERE a.workspace = ? AND a.alias_norm = ?
         ORDER BY e.canonical_name ASC, e.id ASC`,
      )
      .all(workspace, aliasNorm) as DbRow[];
    return rows.map(rowToEntity);
  }

  findEntitiesByCanonicalName(workspace: string, name: string): Entity[] {
    const targetNorm = normalizeAlias(name);
    if (!targetNorm) return [];
    const rows = this.db
      .prepare('SELECT * FROM rec_entities WHERE workspace = ? ORDER BY canonical_name ASC, id ASC')
      .all(workspace) as DbRow[];
    return rows
      .map(rowToEntity)
      .filter((entity) => normalizeAlias(entity.canonical_name) === targetNorm);
  }

  addEntityAliasIfMissing(input: AddEntityAliasInput): EntityAlias | null {
    const aliasNorm = normalizeAlias(input.alias);
    if (!aliasNorm) return null;
    const existing = this.db
      .prepare(
        'SELECT 1 FROM rec_entity_aliases WHERE workspace = ? AND entity_id = ? AND alias_norm = ? LIMIT 1',
      )
      .get(input.workspace, input.entityId, aliasNorm);
    if (existing) return null;
    return this.addEntityAlias(input);
  }

  /** Keeps Option A entity-to-wiki-page links synchronized when pages move. */
  followMovedPage(fromPath: string, toPath: string): number {
    const res = this.db
      .prepare('UPDATE rec_entities SET wiki_page_path = ? WHERE wiki_page_path = ?')
      .run(toPath, fromPath);
    return Number(res.changes);
  }

  // ---- Observations (immutable raw payload + conditional status) ----

  insertObservation(input: InsertObservationInput): { observation: Observation; deduplicated: boolean } {
    const intakeMode = ObservationIntakeModeSchema.parse(input.intakeMode);
    const sourceKind = ObservationSourceKindSchema.parse(input.sourceKind);
    const defaultStatus: ObservationStatus =
      intakeMode === 'unstructured_raw' ? 'extraction_required' : 'ingested';
    const status = ObservationStatusSchema.parse(input.status ?? defaultStatus);
    const stage = PipelineStageSchema.parse(input.pipelineStageReached ?? 'ingested');

    if (intakeMode === 'unstructured_raw' && status === 'reconciled') {
      throw new ValidationError(
        'Unstructured raw observations cannot be marked "reconciled" before extraction and reconciliation stages complete.',
        { intake_mode: intakeMode, status, pipeline_stage_reached: stage },
      );
    }
    if (status === 'reconciled' && stage !== 'conflict_resolved' && stage !== 'projected') {
      throw new ValidationError(
        'Observations cannot be marked "reconciled" without reaching conflict_resolved or projected.',
        { intake_mode: intakeMode, status, pipeline_stage_reached: stage },
      );
    }

    const idempotencyKey = input.idempotencyKey?.trim() || null;
    const rawJson = canonicalizeJson(input.rawPayload);
    const contentSha256 = input.contentSha256Override ?? sha256(rawJson);
    const recordedAt = input.recordedAt ?? new Date().toISOString();
    const id = input.id ?? `obs_${randomUUID()}`;

    return this.inTransaction(() => {
      if (idempotencyKey) {
        const existing = this.db
          .prepare(
            'SELECT * FROM rec_observations WHERE workspace = ? AND client = ? AND idempotency_key = ?',
          )
          .get(input.workspace, input.client, idempotencyKey) as DbRow | undefined;
        if (existing) {
          return { observation: rowToObservation(existing), deduplicated: true };
        }
      }

      this.db
        .prepare(
          `INSERT INTO rec_observations (
            id, workspace, idempotency_key, content_sha256, intake_mode,
            raw_payload_json, blob_ref, source_kind, actor, subject, client,
            observed_at, recorded_at, status, pipeline_stage_reached, result_json
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          input.workspace,
          idempotencyKey,
          contentSha256,
          intakeMode,
          rawJson,
          input.blobRef ?? null,
          sourceKind,
          input.actor,
          input.subject,
          input.client,
          input.observedAt ?? null,
          recordedAt,
          status,
          stage,
          input.result ? JSON.stringify(input.result) : null,
        );

      const observation = this.getObservation(input.workspace, id)!;
      this.appendEvent({
        workspace: input.workspace,
        eventType: 'observation_ingested',
        observationId: id,
        toState: status,
        actor: input.actor,
        subject: input.subject,
        client: input.client,
        details: {
          intake_mode: intakeMode,
          source_kind: sourceKind,
          content_sha256: contentSha256,
          pipeline_stage_reached: stage,
        },
        recordedAt,
      });
      return { observation, deduplicated: false };
    });
  }

  getObservation(workspace: string, id: string): Observation | null {
    const row = this.db
      .prepare('SELECT * FROM rec_observations WHERE workspace = ? AND id = ?')
      .get(workspace, id) as DbRow | undefined;
    return row ? rowToObservation(row) : null;
  }

  findObservationByIdempotencyKey(
    workspace: string,
    client: string,
    idempotencyKey: string,
  ): Observation | null {
    const key = idempotencyKey.trim();
    if (!key) return null;
    const row = this.db
      .prepare(
        'SELECT * FROM rec_observations WHERE workspace = ? AND client = ? AND idempotency_key = ?',
      )
      .get(workspace, client, key) as DbRow | undefined;
    return row ? rowToObservation(row) : null;
  }

  updateObservationProgress(
    workspace: string,
    id: string,
    input: {
      status: ObservationStatus;
      pipelineStageReached: PipelineStage;
      result?: Record<string, unknown> | null;
      actor: string;
      subject: string;
      client: string;
      recordedAt?: string;
    },
  ): Observation {
    const status = ObservationStatusSchema.parse(input.status);
    const stage = PipelineStageSchema.parse(input.pipelineStageReached);
    const recordedAt = input.recordedAt ?? new Date().toISOString();

    return this.inTransaction(() => {
      const current = this.getObservation(workspace, id);
      if (!current) {
        throw new NotFoundError(`Observation not found: ${id}`, { observation_id: id });
      }
      if (
        status === 'reconciled' &&
        stage !== 'conflict_resolved' &&
        stage !== 'projected'
      ) {
        throw new ValidationError(
          'Observations cannot transition to "reconciled" without reaching conflict_resolved or projected.',
          { observation_id: id, status, pipeline_stage_reached: stage },
        );
      }

      this.db
        .prepare(
          `UPDATE rec_observations
           SET status = ?, pipeline_stage_reached = ?, result_json = ?
           WHERE workspace = ? AND id = ?`,
        )
        .run(
          status,
          stage,
          input.result !== undefined ? (input.result ? JSON.stringify(input.result) : null) : current.result ? JSON.stringify(current.result) : null,
          workspace,
          id,
        );

      const updated = this.getObservation(workspace, id)!;
      this.appendEvent({
        workspace,
        eventType: 'observation_progressed',
        observationId: id,
        fromState: current.status,
        toState: status,
        actor: input.actor,
        subject: input.subject,
        client: input.client,
        details: {
          pipeline_stage_reached: stage,
        },
        recordedAt,
      });
      return updated;
    });
  }

  // ---- Evidence & Lineage (immutable) ----

  insertEvidence(input: InsertEvidenceInput): Evidence {
    const originKind = EvidenceOriginKindSchema.parse(input.originKind);
    const evidenceKind = EvidenceKindSchema.parse(input.evidenceKind);
    const integrityStatus = EvidenceIntegrityStatusSchema.parse(
      input.integrityStatus ?? 'verified_hash',
    );
    const sourceRef = input.sourceRef ? SourceRefSchema.parse(input.sourceRef) : null;
    const excerpt = input.excerpt ?? '';
    const dimensions = input.dimensions ? EvidenceDimensionsSchema.parse(input.dimensions) : null;
    const contentSha256 = input.contentSha256 ?? sha256(excerpt);
    const recordedAt = input.recordedAt ?? new Date().toISOString();
    const id = input.id ?? `evd_${randomUUID()}`;

    return this.inTransaction(() => {
      if (input.observationId) {
        const obs = this.getObservation(input.workspace, input.observationId);
        if (!obs) {
          throw new NotFoundError(`Observation not found in workspace: ${input.observationId}`, {
            observation_id: input.observationId,
          });
        }
      }

      let parentRootSourceHash: string | null = null;
      if (input.derivedFromEvidenceId) {
        const parent = this.getEvidence(input.workspace, input.derivedFromEvidenceId);
        if (!parent) {
          throw new NotFoundError(
            `Parent evidence not found in workspace: ${input.derivedFromEvidenceId}`,
            { derived_from_evidence_id: input.derivedFromEvidenceId },
          );
        }
        parentRootSourceHash = parent.root_source_hash;
      }

      const rootSourceHash = computeRootSourceHash({
        sourceRef,
        contentSha256,
        parentRootSourceHash,
      });

      this.db
        .prepare(
          `INSERT INTO rec_evidence (
            id, workspace, observation_id, derived_from_evidence_id, root_source_hash,
            origin_kind, evidence_kind, source_ref_json, excerpt, content_sha256,
            actor, subject, client, occurred_at, recorded_at, integrity_status, dimensions_json
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          input.workspace,
          input.observationId ?? null,
          input.derivedFromEvidenceId ?? null,
          rootSourceHash,
          originKind,
          evidenceKind,
          sourceRef ? JSON.stringify(sourceRef) : null,
          excerpt,
          contentSha256,
          input.actor,
          input.subject,
          input.client,
          input.occurredAt ?? null,
          recordedAt,
          integrityStatus,
          dimensions ? JSON.stringify(dimensions) : null,
        );

      return this.getEvidence(input.workspace, id)!;
    });
  }

  getEvidence(workspace: string, id: string): Evidence | null {
    const row = this.db
      .prepare('SELECT * FROM rec_evidence WHERE workspace = ? AND id = ?')
      .get(workspace, id) as DbRow | undefined;
    return row ? rowToEvidence(row) : null;
  }

  attachEvidenceToClaim(input: AttachEvidenceInput): boolean {
    const stance = EvidenceStanceSchema.parse(input.stance);
    const evaluation = input.evaluation ? EvidenceDimensionsSchema.parse(input.evaluation) : null;
    const linkedAt = input.linkedAt ?? new Date().toISOString();

    return this.inTransaction(() => {
      const claim = this.getClaim(input.workspace, input.claimId);
      if (!claim) {
        throw new NotFoundError(`Claim not found in workspace: ${input.claimId}`, {
          claim_id: input.claimId,
        });
      }
      const evidence = this.getEvidence(input.workspace, input.evidenceId);
      if (!evidence) {
        throw new NotFoundError(`Evidence not found in workspace: ${input.evidenceId}`, {
          evidence_id: input.evidenceId,
        });
      }

      const res = this.db
        .prepare(
          `INSERT OR IGNORE INTO rec_claim_evidence (claim_id, evidence_id, stance, evaluation_json, linked_at)
           VALUES (?, ?, ?, ?, ?)`,
        )
        .run(
          input.claimId,
          input.evidenceId,
          stance,
          evaluation ? JSON.stringify(evaluation) : null,
          linkedAt,
        );

      if (Number(res.changes) === 0) {
        return false;
      }

      this.appendEvent({
        workspace: input.workspace,
        eventType: 'evidence_attached',
        entityId: claim.entity_id,
        claimId: claim.id,
        observationId: evidence.observation_id,
        policyId: input.policyId ?? null,
        actor: input.actor,
        subject: input.subject,
        client: input.client,
        details: {
          evidence_id: evidence.id,
          stance,
          root_source_hash: evidence.root_source_hash,
          origin_kind: evidence.origin_kind,
        },
        recordedAt: linkedAt,
      });
      return true;
    });
  }

  listEvidenceForClaim(
    workspace: string,
    claimId: string,
  ): Array<{ evidence: Evidence; stance: EvidenceStance; evaluation: EvidenceDimensions | null; linked_at: string }> {
    const rows = this.db
      .prepare(
        `SELECT e.*, ce.stance AS ce_stance, ce.evaluation_json AS ce_evaluation_json, ce.linked_at AS ce_linked_at
         FROM rec_claim_evidence ce
         JOIN rec_evidence e ON e.id = ce.evidence_id
         WHERE e.workspace = ? AND ce.claim_id = ?
         ORDER BY ce.linked_at ASC, e.id ASC`,
      )
      .all(workspace, claimId) as DbRow[];

    return rows.map((r) => ({
      evidence: rowToEvidence(r),
      stance: String(r.ce_stance) as EvidenceStance,
      evaluation: r.ce_evaluation_json
        ? (JSON.parse(String(r.ce_evaluation_json)) as EvidenceDimensions)
        : null,
      linked_at: String(r.ce_linked_at),
    }));
  }

  /**
   * True when a person confirmed this claim, by submitting `human_confirmation` evidence for it or
   * through governance. It stays true while the claim is disputed. It doesn't rely on `verified_by`,
   * which is only a label.
   */
  isClaimHumanVerified(workspace: string, claimId: string): boolean {
    const row = this.db
      .prepare(
        `SELECT 1 AS found
         FROM rec_claim_evidence ce
         JOIN rec_evidence e ON e.id = ce.evidence_id
         WHERE e.workspace = ? AND ce.claim_id = ?
           AND ce.stance = 'supports' AND e.evidence_kind = 'human_confirmation'
         UNION ALL
         SELECT 1 AS found
         FROM rec_events
         WHERE workspace = ? AND claim_id = ? AND to_state = 'verified'
           AND policy_id IN ('pol_human_confirmation_verified', 'pol_human_supersession', 'pol_human_resolution')
         LIMIT 1`,
      )
      .get(workspace, claimId, workspace, claimId);
    return row !== undefined;
  }

  listEvidenceForObservation(workspace: string, observationId: string): Evidence[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM rec_evidence
         WHERE workspace = ? AND observation_id = ?
         ORDER BY recorded_at ASC, id ASC`,
      )
      .all(workspace, observationId) as DbRow[];
    return rows.map(rowToEvidence);
  }

  getClaimLineageSummary(
    workspace: string,
    claimId: string,
    stance?: EvidenceStance,
  ): ClaimLineageSummary {
    const claim = this.getClaim(workspace, claimId);
    if (!claim) {
      throw new NotFoundError(`Claim not found in workspace: ${claimId}`, { claim_id: claimId });
    }
    const stanceSql = stance ? 'AND ce.stance = ?' : '';
    const params: Array<string> = [workspace, claimId];
    if (stance) params.push(EvidenceStanceSchema.parse(stance));

    const rows = this.db
      .prepare(
        `SELECT e.root_source_hash, e.actor, e.client
         FROM rec_claim_evidence ce
         JOIN rec_evidence e ON e.id = ce.evidence_id
         WHERE e.workspace = ? AND ce.claim_id = ? ${stanceSql}`,
      )
      .all(...params) as Array<{ root_source_hash: string; actor: string; client: string }>;

    const rootHashes = new Set<string>();
    const actors = new Set<string>();
    const clients = new Set<string>();
    for (const r of rows) {
      rootHashes.add(r.root_source_hash);
      actors.add(r.actor);
      clients.add(r.client);
    }

    return {
      total_evidence: rows.length,
      independent_lineages: rootHashes.size,
      distinct_actors: actors.size,
      distinct_clients: clients.size,
      root_source_hashes: [...rootHashes].sort(),
    };
  }

  // ---- Claims, Lifecycle & Bi-Temporal Reconstruction ----

  createClaim(input: CreateClaimInput): Claim {
    const predicate = PredicateNameSchema.parse(input.predicate);
    const predicateCategory = PredicateCategorySchema.parse(input.predicateCategory ?? 'general');
    const cardinality = ClaimCardinalitySchema.parse(input.cardinality ?? 'single_valued');
    const scope = ClaimScopeSchema.parse(input.scope ?? {});
    const scopeKey = canonicalizeScopeKey(scope);
    const valueJson = canonicalizeJson(input.value);
    const valueHash = computeValueHash(input.value);
    const state = ClaimStateSchema.parse(input.state ?? 'proposed');
    const recordedAt = input.recordedAt ?? new Date().toISOString();
    const id = input.id ?? `clm_${randomUUID()}`;
    const humanLocked = input.humanLocked === true ? 1 : 0;

    return this.inTransaction(() => {
      const entity = this.getEntity(input.workspace, input.entityId);
      if (!entity) {
        throw new NotFoundError(`Entity not found in workspace: ${input.entityId}`, {
          entity_id: input.entityId,
        });
      }

      this.db
        .prepare(
          `INSERT INTO rec_claims (
            id, workspace, entity_id, predicate, predicate_category, cardinality,
            value_json, value_hash, scope_key, scope_json, state,
            valid_from, valid_until, recorded_at, superseded_at, superseded_by_claim_id,
            human_locked, locked_by, locked_at, lock_reason, verified_by, verified_at,
            version, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?, ?, ?, ?, ?, 1, ?)`,
        )
        .run(
          id,
          input.workspace,
          input.entityId,
          predicate,
          predicateCategory,
          cardinality,
          valueJson,
          valueHash,
          scopeKey,
          JSON.stringify(scope),
          state,
          input.validFrom ?? null,
          input.validUntil ?? null,
          recordedAt,
          humanLocked,
          input.lockedBy ?? null,
          input.lockedAt ?? null,
          input.lockReason ?? null,
          input.verifiedBy ?? null,
          input.verifiedAt ?? null,
          recordedAt,
        );

      const claim = this.getClaim(input.workspace, id)!;
      this.appendEvent({
        workspace: input.workspace,
        eventType: 'claim_created',
        entityId: claim.entity_id,
        claimId: claim.id,
        observationId: input.observationId ?? null,
        policyId: input.policyId ?? null,
        toState: claim.state,
        actor: input.actor,
        subject: input.subject,
        client: input.client,
        snapshot: makeClaimBeliefSnapshot(claim),
        details: input.details ?? {},
        recordedAt,
      });
      return claim;
    });
  }

  getClaim(workspace: string, id: string): Claim | null {
    const row = this.db
      .prepare('SELECT * FROM rec_claims WHERE workspace = ? AND id = ?')
      .get(workspace, id) as DbRow | undefined;
    return row ? rowToClaim(row) : null;
  }

  listClaims(options: {
    allowedWorkspaces: string[];
    workspace?: string;
    entityId?: string;
    predicate?: string;
    scopeKey?: string;
    state?: ClaimState;
    includeSuperseded?: boolean;
    limit?: number;
  }): Claim[] {
    const ws = buildWorkspaceFilter(options.allowedWorkspaces, options.workspace);
    if (ws.empty) return [];
    const clauses = [...ws.clauses];
    const params = [...ws.params];
    if (options.entityId) {
      clauses.push('entity_id = ?');
      params.push(options.entityId);
    }
    if (options.predicate) {
      clauses.push('predicate = ?');
      params.push(options.predicate);
    }
    if (options.scopeKey) {
      clauses.push('scope_key = ?');
      params.push(options.scopeKey);
    }
    if (options.state) {
      clauses.push('state = ?');
      params.push(options.state);
    } else if (!options.includeSuperseded) {
      clauses.push("state NOT IN ('superseded', 'obsolete')");
    }
    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const limit = Math.min(Math.max(options.limit ?? 100, 1), 500);
    const rows = this.db
      .prepare(`SELECT * FROM rec_claims ${whereSql} ORDER BY recorded_at DESC, id ASC LIMIT ?`)
      .all(...params, limit) as DbRow[];
    return rows.map(rowToClaim);
  }

  listClaimsSupersededBy(workspace: string, claimId: string): Claim[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM rec_claims
         WHERE workspace = ? AND superseded_by_claim_id = ?
         ORDER BY recorded_at ASC, id ASC`,
      )
      .all(workspace, claimId) as DbRow[];
    return rows.map(rowToClaim);
  }

  transitionClaimState(input: TransitionClaimStateInput): Claim {
    const recordedAt = input.recordedAt ?? new Date().toISOString();
    return this.inTransaction(() => {
      const current = this.getClaim(input.workspace, input.claimId);
      if (!current) {
        throw new NotFoundError(`Claim not found in workspace: ${input.claimId}`, {
          claim_id: input.claimId,
        });
      }
      if (current.version !== input.expectedVersion) {
        throw new VersionConflictError(
          `Claim "${input.claimId}" version conflict: expected ${input.expectedVersion}, current ${current.version}.`,
          {
            claim_id: input.claimId,
            expected_version: input.expectedVersion,
            current_version: current.version,
          },
        );
      }

      assertValidClaimTransition(current.state, input.toState, {
        humanLocked: current.human_locked,
        isHuman: input.isHuman === true,
      });

      let supersededAt = current.superseded_at;
      let supersededBy = current.superseded_by_claim_id;
      let validUntil = input.validUntil !== undefined ? input.validUntil : current.valid_until;
      let verifiedBy = current.verified_by;
      let verifiedAt = current.verified_at;

      if (input.toState === 'superseded') {
        supersededAt = recordedAt;
        if (input.supersededByClaimId !== undefined) {
          if (input.supersededByClaimId && !this.getClaim(input.workspace, input.supersededByClaimId)) {
            throw new NotFoundError(
              `Superseding claim not found in workspace: ${input.supersededByClaimId}`,
              { superseded_by_claim_id: input.supersededByClaimId },
            );
          }
          supersededBy = input.supersededByClaimId;
        }
      } else if (input.toState === 'verified') {
        verifiedBy = input.verifiedBy ?? input.actor;
        verifiedAt = input.verifiedAt ?? recordedAt;
      }

      const res = this.db
        .prepare(
          `UPDATE rec_claims
           SET state = ?,
               superseded_at = ?,
               superseded_by_claim_id = ?,
               valid_until = ?,
               verified_by = ?,
               verified_at = ?,
               version = version + 1,
               updated_at = ?
           WHERE workspace = ? AND id = ? AND version = ?`,
        )
        .run(
          input.toState,
          supersededAt,
          supersededBy,
          validUntil,
          verifiedBy,
          verifiedAt,
          recordedAt,
          input.workspace,
          input.claimId,
          input.expectedVersion,
        );

      if (Number(res.changes) === 0) {
        throw new VersionConflictError(`Claim "${input.claimId}" changed concurrently.`);
      }

      const updated = this.getClaim(input.workspace, input.claimId)!;
      this.appendEvent({
        workspace: input.workspace,
        eventType: input.toState === 'superseded' ? 'claim_superseded' : 'claim_state_changed',
        entityId: updated.entity_id,
        claimId: updated.id,
        observationId: input.observationId ?? null,
        conflictId: input.conflictId ?? null,
        policyId: input.policyId ?? null,
        fromState: current.state,
        toState: updated.state,
        actor: input.actor,
        subject: input.subject,
        client: input.client,
        snapshot: makeClaimBeliefSnapshot(updated),
        details: input.details ?? {},
        recordedAt,
      });
      return updated;
    });
  }

  setClaimHumanLock(input: SetClaimHumanLockInput): Claim {
    if (!input.isHuman) {
      throw new PolicyError(
        'POLICY_VIOLATION',
        'Only a human actor can lock or unlock a claim.',
        { claim_id: input.claimId },
      );
    }
    const recordedAt = input.recordedAt ?? new Date().toISOString();
    return this.inTransaction(() => {
      const current = this.getClaim(input.workspace, input.claimId);
      if (!current) {
        throw new NotFoundError(`Claim not found in workspace: ${input.claimId}`, {
          claim_id: input.claimId,
        });
      }
      if (current.version !== input.expectedVersion) {
        throw new VersionConflictError(
          `Claim "${input.claimId}" version conflict: expected ${input.expectedVersion}, current ${current.version}.`,
          {
            claim_id: input.claimId,
            expected_version: input.expectedVersion,
            current_version: current.version,
          },
        );
      }

      const res = this.db
        .prepare(
          `UPDATE rec_claims
           SET human_locked = ?,
               locked_by = ?,
               locked_at = ?,
               lock_reason = ?,
               version = version + 1,
               updated_at = ?
           WHERE workspace = ? AND id = ? AND version = ?`,
        )
        .run(
          input.locked ? 1 : 0,
          input.locked ? input.actor : null,
          input.locked ? recordedAt : null,
          input.locked ? (input.reason ?? null) : null,
          recordedAt,
          input.workspace,
          input.claimId,
          input.expectedVersion,
        );
      if (Number(res.changes) === 0) {
        throw new VersionConflictError(`Claim "${input.claimId}" changed concurrently.`);
      }

      const updated = this.getClaim(input.workspace, input.claimId)!;
      this.appendEvent({
        workspace: input.workspace,
        eventType: input.locked ? 'claim_locked' : 'claim_unlocked',
        entityId: updated.entity_id,
        claimId: updated.id,
        fromState: current.state,
        toState: updated.state,
        actor: input.actor,
        subject: input.subject,
        client: input.client,
        snapshot: makeClaimBeliefSnapshot(updated),
        details: {
          human_locked: updated.human_locked,
          lock_reason: updated.lock_reason,
        },
        recordedAt,
      });
      return updated;
    });
  }

  queryCurrentClaims(
    workspace: string,
    filter?: { entityId?: string; predicate?: string; scopeKey?: string; now?: string },
  ): Claim[] {
    const now = filter?.now ?? new Date().toISOString();
    const clauses = [
      'workspace = ?',
      "state IN ('verified', 'disputed', 'proposed')",
      'superseded_at IS NULL',
      '(valid_until IS NULL OR valid_until > ?)',
    ];
    const params: Array<string> = [workspace, now];
    if (filter?.entityId) {
      clauses.push('entity_id = ?');
      params.push(filter.entityId);
    }
    if (filter?.predicate) {
      clauses.push('predicate = ?');
      params.push(filter.predicate);
    }
    if (filter?.scopeKey) {
      clauses.push('scope_key = ?');
      params.push(filter.scopeKey);
    }
    const rows = this.db
      .prepare(`SELECT * FROM rec_claims WHERE ${clauses.join(' AND ')} ORDER BY recorded_at DESC, id ASC`)
      .all(...params) as DbRow[];
    return rows.map(rowToClaim);
  }

  /**
   * Reconstructs exact claim belief states at `asOfRecorded` using the append-only
   * `rec_events` ledger. Ties sharing identical timestamps are resolved causally by `seq DESC`.
   */
  reconstructBeliefAt(
    workspace: string,
    asOfRecorded: string,
    filter?: TemporalClaimFilter,
  ): ClaimBeliefSnapshot[] {
    const rows = this.db
      .prepare(
        `SELECT claim_id, snapshot_json
         FROM rec_events
         WHERE workspace = ? AND claim_id IS NOT NULL AND snapshot_json IS NOT NULL AND recorded_at <= ?
         ORDER BY seq DESC`,
      )
      .all(workspace, asOfRecorded) as Array<{ claim_id: string; snapshot_json: string }>;

    const latestByClaim = new Map<string, ClaimBeliefSnapshot>();
    for (const row of rows) {
      if (latestByClaim.has(row.claim_id)) continue;
      const snap = JSON.parse(row.snapshot_json) as ClaimBeliefSnapshot;
      latestByClaim.set(row.claim_id, snap);
    }

    const results: ClaimBeliefSnapshot[] = [];
    for (const snap of latestByClaim.values()) {
      if (filter?.entityId && snap.entity_id !== filter.entityId) continue;
      if (filter?.predicate && snap.predicate !== filter.predicate) continue;
      if (filter?.scopeKey && snap.scope_key !== filter.scopeKey) continue;
      if (!filter?.includeSuperseded && (snap.state === 'superseded' || snap.state === 'obsolete')) {
        continue;
      }
      results.push(snap);
    }
    return results.sort((a, b) => a.claim_id.localeCompare(b.claim_id));
  }

  queryClaimsValidAt(workspace: string, asOfValid: string, filter?: TemporalClaimFilter): Claim[] {
    const clauses = [
      'workspace = ?',
      '(valid_from IS NULL OR valid_from <= ?)',
      '(valid_until IS NULL OR valid_until > ?)',
      "state != 'obsolete'",
    ];
    const params: Array<string> = [workspace, asOfValid, asOfValid];
    if (filter?.entityId) {
      clauses.push('entity_id = ?');
      params.push(filter.entityId);
    }
    if (filter?.predicate) {
      clauses.push('predicate = ?');
      params.push(filter.predicate);
    }
    if (filter?.scopeKey) {
      clauses.push('scope_key = ?');
      params.push(filter.scopeKey);
    }
    if (filter?.includeSuperseded === false) {
      clauses.push("state != 'superseded'");
    }
    const rows = this.db
      .prepare(`SELECT * FROM rec_claims WHERE ${clauses.join(' AND ')} ORDER BY valid_from ASC, id ASC`)
      .all(...params) as DbRow[];
    return rows.map(rowToClaim);
  }

  // ---- Relationships ----

  createRelationship(input: CreateRelationshipInput): Relationship {
    const fromKind = RelationshipObjectKindSchema.parse(input.fromKind);
    const toKind = RelationshipObjectKindSchema.parse(input.toKind);
    const relType = RelationshipTypeSchema.parse(input.relType);
    const id = input.id ?? `rel_${randomUUID()}`;
    const recordedAt = input.recordedAt ?? new Date().toISOString();

    return this.inTransaction(() => {
      const fromExists =
        fromKind === 'entity'
          ? this.getEntity(input.workspace, input.fromId)
          : this.getClaim(input.workspace, input.fromId);
      if (!fromExists) {
        throw new NotFoundError(
          `Relationship source ${fromKind} not found in workspace: ${input.fromId}`,
          { from_kind: fromKind, from_id: input.fromId },
        );
      }
      const toExists =
        toKind === 'entity'
          ? this.getEntity(input.workspace, input.toId)
          : this.getClaim(input.workspace, input.toId);
      if (!toExists) {
        throw new NotFoundError(
          `Relationship target ${toKind} not found in workspace: ${input.toId}`,
          { to_kind: toKind, to_id: input.toId },
        );
      }

      this.db
        .prepare(
          `INSERT INTO rec_relationships (
            id, workspace, from_kind, from_id, rel_type, to_kind, to_id,
            rationale, created_by, recorded_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          input.workspace,
          fromKind,
          input.fromId,
          relType,
          toKind,
          input.toId,
          input.rationale ?? '',
          input.createdBy,
          recordedAt,
        );

      this.appendEvent({
        workspace: input.workspace,
        eventType: 'relationship_created',
        entityId: fromKind === 'entity' ? input.fromId : toKind === 'entity' ? input.toId : null,
        claimId: fromKind === 'claim' ? input.fromId : toKind === 'claim' ? input.toId : null,
        actor: input.createdBy,
        subject: input.subject,
        client: input.client,
        details: {
          relationship_id: id,
          from_kind: fromKind,
          from_id: input.fromId,
          rel_type: relType,
          to_kind: toKind,
          to_id: input.toId,
        },
        recordedAt,
      });

      return {
        id,
        workspace: input.workspace,
        from_kind: fromKind,
        from_id: input.fromId,
        rel_type: relType,
        to_kind: toKind,
        to_id: input.toId,
        rationale: input.rationale ?? '',
        created_by: input.createdBy,
        recorded_at: recordedAt,
      };
    });
  }

  listRelationshipsForObject(
    workspace: string,
    kind: RelationshipObjectKind,
    id: string,
  ): Relationship[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM rec_relationships
         WHERE workspace = ? AND ((from_kind = ? AND from_id = ?) OR (to_kind = ? AND to_id = ?))
         ORDER BY recorded_at ASC, id ASC`,
      )
      .all(workspace, kind, id, kind, id) as DbRow[];
    return rows.map(rowToRelationship);
  }

  // ---- Conflicts (independent lifecycle) ----

  createConflict(input: CreateConflictInput): Conflict {
    const id = input.id ?? `cnf_${randomUUID()}`;
    const conflictKind = ConflictKindSchema.parse(input.conflictKind);
    const status = ConflictStateSchema.parse(input.status ?? 'open');
    const createdAt = input.createdAt ?? new Date().toISOString();

    return this.inTransaction(() => {
      this.db
        .prepare(
          `INSERT INTO rec_conflicts (
            id, workspace, conflict_kind, entity_id, predicate, scope_key,
            claim_ids_json, candidate_entity_ids_json, status, policy_id,
            proposal_id, resolution_summary, resolved_by, resolved_at, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, ?, ?)`,
        )
        .run(
          id,
          input.workspace,
          conflictKind,
          input.entityId ?? null,
          input.predicate ?? null,
          input.scopeKey ?? null,
          JSON.stringify(input.claimIds ?? []),
          JSON.stringify(input.candidateEntityIds ?? []),
          status,
          input.policyId ?? null,
          input.proposalId ?? null,
          createdAt,
          createdAt,
        );

      const conflict = this.getConflict(input.workspace, id)!;
      this.appendEvent({
        workspace: input.workspace,
        eventType: 'conflict_opened',
        entityId: conflict.entity_id,
        claimId: conflict.claim_ids[0] ?? null,
        conflictId: conflict.id,
        policyId: conflict.policy_id,
        toState: conflict.status,
        actor: input.actor,
        subject: input.subject,
        client: input.client,
        details: {
          conflict_kind: conflict.conflict_kind,
          claim_ids: conflict.claim_ids,
          candidate_entity_ids: conflict.candidate_entity_ids,
          ...(input.details ?? {}),
        },
        recordedAt: createdAt,
      });
      return conflict;
    });
  }

  getConflict(workspace: string, id: string): Conflict | null {
    const row = this.db
      .prepare('SELECT * FROM rec_conflicts WHERE workspace = ? AND id = ?')
      .get(workspace, id) as DbRow | undefined;
    return row ? rowToConflict(row) : null;
  }

  listConflicts(options: {
    allowedWorkspaces: string[];
    workspace?: string;
    status?: ConflictState;
    entityId?: string;
    conflictKind?: ConflictKind;
    limit?: number;
  }): Conflict[] {
    const ws = buildWorkspaceFilter(options.allowedWorkspaces, options.workspace);
    if (ws.empty) return [];
    const clauses = [...ws.clauses];
    const params = [...ws.params];
    if (options.status) {
      clauses.push('status = ?');
      params.push(options.status);
    }
    if (options.entityId) {
      clauses.push('entity_id = ?');
      params.push(options.entityId);
    }
    if (options.conflictKind) {
      clauses.push('conflict_kind = ?');
      params.push(options.conflictKind);
    }
    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const limit = Math.min(Math.max(options.limit ?? 100, 1), 500);
    const rows = this.db
      .prepare(`SELECT * FROM rec_conflicts ${whereSql} ORDER BY created_at DESC, id ASC LIMIT ?`)
      .all(...params, limit) as DbRow[];
    return rows.map(rowToConflict);
  }

  transitionConflictState(input: TransitionConflictStateInput): Conflict {
    const recordedAt = input.recordedAt ?? new Date().toISOString();
    return this.inTransaction(() => {
      const current = this.getConflict(input.workspace, input.conflictId);
      if (!current) {
        throw new NotFoundError(`Conflict not found in workspace: ${input.conflictId}`, {
          conflict_id: input.conflictId,
        });
      }
      assertValidConflictTransition(current.status, input.toState);

      const isResolved = input.toState === 'resolved' || input.toState === 'dismissed';
      const resolvedBy = isResolved ? input.actor : input.toState === 'reopened' ? null : current.resolved_by;
      const resolvedAt = isResolved ? recordedAt : input.toState === 'reopened' ? null : current.resolved_at;
      const resolutionSummary =
        input.resolutionSummary !== undefined
          ? input.resolutionSummary
          : input.toState === 'reopened'
            ? null
            : current.resolution_summary;
      const proposalId = input.proposalId !== undefined ? input.proposalId : current.proposal_id;
      const policyId = input.policyId !== undefined ? input.policyId : current.policy_id;

      this.db
        .prepare(
          `UPDATE rec_conflicts
           SET status = ?,
               resolution_summary = ?,
               resolved_by = ?,
               resolved_at = ?,
               proposal_id = ?,
               policy_id = ?,
               updated_at = ?
           WHERE workspace = ? AND id = ?`,
        )
        .run(
          input.toState,
          resolutionSummary,
          resolvedBy,
          resolvedAt,
          proposalId,
          policyId,
          recordedAt,
          input.workspace,
          input.conflictId,
        );

      const updated = this.getConflict(input.workspace, input.conflictId)!;
      this.appendEvent({
        workspace: input.workspace,
        eventType: input.toState === 'resolved' ? 'conflict_resolved' : 'conflict_state_changed',
        entityId: updated.entity_id,
        claimId: updated.claim_ids[0] ?? null,
        conflictId: updated.id,
        policyId: updated.policy_id,
        fromState: current.status,
        toState: updated.status,
        actor: input.actor,
        subject: input.subject,
        client: input.client,
        details: {
          resolution_summary: updated.resolution_summary,
          ...(input.details ?? {}),
        },
        recordedAt,
      });
      return updated;
    });
  }

  addClaimsToConflict(input: {
    workspace: string;
    conflictId: string;
    claimIds: string[];
    actor: string;
    subject: string;
    client: string;
    recordedAt?: string;
  }): Conflict {
    const recordedAt = input.recordedAt ?? new Date().toISOString();
    return this.inTransaction(() => {
      const current = this.getConflict(input.workspace, input.conflictId);
      if (!current) {
        throw new NotFoundError(`Conflict not found in workspace: ${input.conflictId}`, {
          conflict_id: input.conflictId,
        });
      }
      const merged = [...current.claim_ids];
      const seen = new Set(merged);
      const addedClaimIds: string[] = [];
      for (const claimId of input.claimIds) {
        if (!claimId || seen.has(claimId)) continue;
        seen.add(claimId);
        merged.push(claimId);
        addedClaimIds.push(claimId);
      }
      if (addedClaimIds.length === 0) {
        return current;
      }

      this.db
        .prepare(
          `UPDATE rec_conflicts
           SET claim_ids_json = ?,
               updated_at = ?
           WHERE workspace = ? AND id = ?`,
        )
        .run(JSON.stringify(merged), recordedAt, input.workspace, input.conflictId);

      const updated = this.getConflict(input.workspace, input.conflictId)!;
      this.appendEvent({
        workspace: input.workspace,
        eventType: 'conflict_state_changed',
        entityId: updated.entity_id,
        claimId: addedClaimIds[0] ?? updated.claim_ids[0] ?? null,
        conflictId: updated.id,
        policyId: updated.policy_id,
        fromState: current.status,
        toState: updated.status,
        actor: input.actor,
        subject: input.subject,
        client: input.client,
        details: { added_claim_ids: addedClaimIds },
        recordedAt,
      });
      return updated;
    });
  }

  // ---- Append-only Events & Outbox ----

  appendEvent(input: AppendEventInput): ReconciliationEvent {
    const id = input.id ?? `rev_${randomUUID()}`;
    const recordedAt = input.recordedAt ?? new Date().toISOString();
    const snapshot = input.snapshot ? ClaimBeliefSnapshotSchema.parse(input.snapshot) : null;
    const res = this.db
      .prepare(
        `INSERT INTO rec_events (
          id, workspace, event_type, entity_id, claim_id, observation_id,
          conflict_id, policy_id, from_state, to_state, actor, subject,
          client, snapshot_json, details_json, recorded_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.workspace,
        input.eventType,
        input.entityId ?? null,
        input.claimId ?? null,
        input.observationId ?? null,
        input.conflictId ?? null,
        input.policyId ?? null,
        input.fromState ?? null,
        input.toState ?? null,
        input.actor,
        input.subject,
        input.client,
        snapshot ? JSON.stringify(snapshot) : null,
        JSON.stringify(input.details ?? {}),
        recordedAt,
      );
    const seq = Number(res.lastInsertRowid);
    return {
      seq,
      id,
      workspace: input.workspace,
      event_type: input.eventType,
      entity_id: input.entityId ?? null,
      claim_id: input.claimId ?? null,
      observation_id: input.observationId ?? null,
      conflict_id: input.conflictId ?? null,
      policy_id: input.policyId ?? null,
      from_state: input.fromState ?? null,
      to_state: input.toState ?? null,
      actor: input.actor,
      subject: input.subject,
      client: input.client,
      snapshot,
      details: input.details ?? {},
      recorded_at: recordedAt,
    };
  }

  listEvents(options: {
    workspace: string;
    claimId?: string;
    entityId?: string;
    observationId?: string;
    conflictId?: string;
    limit?: number;
  }): ReconciliationEvent[] {
    const clauses = ['workspace = ?'];
    const params: Array<string | number> = [options.workspace];
    if (options.claimId) {
      clauses.push('claim_id = ?');
      params.push(options.claimId);
    }
    if (options.entityId) {
      clauses.push('entity_id = ?');
      params.push(options.entityId);
    }
    if (options.observationId) {
      clauses.push('observation_id = ?');
      params.push(options.observationId);
    }
    if (options.conflictId) {
      clauses.push('conflict_id = ?');
      params.push(options.conflictId);
    }
    const limit = Math.min(Math.max(options.limit ?? 200, 1), 1000);
    const rows = this.db
      .prepare(`SELECT * FROM rec_events WHERE ${clauses.join(' AND ')} ORDER BY seq ASC LIMIT ?`)
      .all(...params, limit) as DbRow[];
    return rows.map(rowToEvent);
  }

  enqueueOutbox(input: EnqueueOutboxInput): OutboxEvent {
    const id = input.id ?? `obx_${randomUUID()}`;
    const createdAt = input.createdAt ?? new Date().toISOString();
    const nextAttemptAt = input.nextAttemptAt ?? createdAt;
    const payload = input.payload ?? {};

    this.db
      .prepare(
        `INSERT INTO rec_outbox (
          id, workspace, event_kind, target_id, payload_json,
          status, attempts, next_attempt_at, last_error, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, 'pending', 0, ?, NULL, ?, ?)`,
      )
      .run(
        id,
        input.workspace,
        input.eventKind,
        input.targetId,
        JSON.stringify(payload),
        nextAttemptAt,
        createdAt,
        createdAt,
      );

    return {
      id,
      workspace: input.workspace,
      event_kind: input.eventKind,
      target_id: input.targetId,
      payload,
      status: 'pending',
      attempts: 0,
      next_attempt_at: nextAttemptAt,
      last_error: null,
      created_at: createdAt,
      updated_at: createdAt,
    };
  }

  listPendingOutbox(limit = 50, now = new Date().toISOString()): OutboxEvent[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM rec_outbox
         WHERE status = 'pending' AND next_attempt_at <= ?
         ORDER BY created_at ASC, id ASC
         LIMIT ?`,
      )
      .all(now, Math.min(Math.max(limit, 1), 500)) as DbRow[];
    return rows.map(rowToOutbox);
  }

  markOutboxStatus(
    id: string,
    status: OutboxStatus,
    options?: { lastError?: string | null; nextAttemptAt?: string; updatedAt?: string },
  ): OutboxEvent {
    const updatedAt = options?.updatedAt ?? new Date().toISOString();
    const incrementAttempt = status === 'processing' ? 1 : 0;
    const res = this.db
      .prepare(
        `UPDATE rec_outbox
         SET status = ?,
             attempts = attempts + ?,
             last_error = ?,
             next_attempt_at = COALESCE(?, next_attempt_at),
             updated_at = ?
         WHERE id = ?`,
      )
      .run(
        status,
        incrementAttempt,
        options?.lastError ?? null,
        options?.nextAttemptAt ?? null,
        updatedAt,
        id,
      );
    if (Number(res.changes) === 0) {
      throw new NotFoundError(`Outbox event not found: ${id}`, { outbox_id: id });
    }
    const row = this.db.prepare('SELECT * FROM rec_outbox WHERE id = ?').get(id) as DbRow;
    return rowToOutbox(row);
  }

  resetStaleProcessingOutbox(
    staleBeforeIso: string,
    now = new Date().toISOString(),
  ): number {
    const res = this.db
      .prepare(
        `UPDATE rec_outbox
         SET status = 'pending',
             next_attempt_at = ?,
             updated_at = ?
         WHERE status = 'processing' AND updated_at <= ?`,
      )
      .run(now, now, staleBeforeIso);
    return Number(res.changes);
  }

  listOutboxForTarget(
    workspace: string,
    eventKind: string,
    targetId: string,
    status?: OutboxStatus,
  ): OutboxEvent[] {
    const clauses = ['workspace = ?', 'event_kind = ?', 'target_id = ?'];
    const params: Array<string> = [workspace, eventKind, targetId];
    if (status) {
      clauses.push('status = ?');
      params.push(status);
    }
    const rows = this.db
      .prepare(
        `SELECT * FROM rec_outbox WHERE ${clauses.join(' AND ')} ORDER BY created_at ASC, id ASC`,
      )
      .all(...params) as DbRow[];
    return rows.map(rowToOutbox);
  }
}
