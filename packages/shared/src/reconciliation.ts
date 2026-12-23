import { z } from 'zod';
import {
  HumanLockViolationError,
  InvalidStateTransitionError,
  ValidationError,
} from './errors.js';
import { sha256 } from './markdown.js';
import { AuthorizationBasisSchema, SourceRefSchema, type SourceRef } from './schemas.js';
import { trimChar } from './text.js';

// ---- Entities & Aliases ----

export const EntityTypeSchema = z.enum([
  'project',
  'repository',
  'service',
  'database',
  'infrastructure',
  'person',
  'organization',
  'decision',
  'requirement',
  'document',
]);
export type EntityType = z.infer<typeof EntityTypeSchema>;

export const EntityStatusSchema = z.enum(['active', 'merged', 'archived']);
export type EntityStatus = z.infer<typeof EntityStatusSchema>;

export const EntityAliasKindSchema = z.enum([
  'name',
  'slug',
  'repo_url',
  'service_id',
  'k8s_ref',
  'custom',
]);
export type EntityAliasKind = z.infer<typeof EntityAliasKindSchema>;

export const EntitySchema = z.object({
  id: z.string().min(1),
  workspace: z.string().min(1).max(64),
  entity_type: EntityTypeSchema,
  canonical_name: z.string().min(1).max(200),
  external_key: z.string().min(1).max(240).nullable().default(null),
  description: z.string().max(4000).default(''),
  wiki_page_path: z.string().min(1).nullable().default(null),
  metadata: z.record(z.string(), z.unknown()).default({}),
  status: EntityStatusSchema.default('active'),
  merged_into_entity_id: z.string().min(1).nullable().default(null),
  version: z.number().int().positive(),
  created_at: z.string().datetime(),
  updated_at: z.string().datetime(),
});
export type Entity = z.infer<typeof EntitySchema>;

export const EntityAliasSchema = z.object({
  id: z.string().min(1),
  workspace: z.string().min(1).max(64),
  entity_id: z.string().min(1),
  alias: z.string().min(1).max(240),
  alias_norm: z.string().min(1).max(240),
  alias_kind: EntityAliasKindSchema,
  confidence_source: z.string().min(1).max(120),
  created_at: z.string().datetime(),
});
export type EntityAlias = z.infer<typeof EntityAliasSchema>;

// ---- Observations (conditional pipeline states) ----

export const ObservationSourceKindSchema = z.enum([
  'mcp_client',
  'ai_agent',
  'human',
  'git',
  'external_integration',
  'document',
]);
export type ObservationSourceKind = z.infer<typeof ObservationSourceKindSchema>;

export const ObservationIntakeModeSchema = z.enum(['structured', 'unstructured_raw', 'hybrid']);
export type ObservationIntakeMode = z.infer<typeof ObservationIntakeModeSchema>;

export const ObservationStatusSchema = z.enum([
  'ingested',
  'extraction_required',
  'normalized',
  'reconciled',
  'needs_clarification',
  'failed',
]);
export type ObservationStatus = z.infer<typeof ObservationStatusSchema>;

export const PipelineStageSchema = z.enum([
  'ingested',
  'normalized',
  'entity_resolved',
  'claim_matched',
  'evidence_evaluated',
  'conflict_resolved',
  'projected',
]);
export type PipelineStage = z.infer<typeof PipelineStageSchema>;

export const ObservationSchema = z.object({
  id: z.string().min(1),
  workspace: z.string().min(1).max(64),
  idempotency_key: z.string().min(1).max(200).nullable().default(null),
  content_sha256: z.string().regex(/^[a-f0-9]{64}$/),
  intake_mode: ObservationIntakeModeSchema,
  raw_payload: z.unknown(),
  blob_ref: z.string().min(1).nullable().default(null),
  source_kind: ObservationSourceKindSchema,
  actor: z.string().min(1).max(160),
  subject: z.string().min(1).max(160),
  client: z.string().min(1).max(160),
  observed_at: z.string().datetime().nullable().default(null),
  recorded_at: z.string().datetime(),
  status: ObservationStatusSchema,
  pipeline_stage_reached: PipelineStageSchema,
  result: z.record(z.string(), z.unknown()).nullable().default(null),
});
export type Observation = z.infer<typeof ObservationSchema>;

// ---- Evidence & Lineage ----

export const EvidenceKindSchema = z.enum([
  'agent_observation',
  'human_confirmation',
  'git_commit',
  'pull_request',
  'deployment_event',
  'monitoring_event',
  'document',
  'external_integration',
  'api_response',
]);
export type EvidenceKind = z.infer<typeof EvidenceKindSchema>;

export const EvidenceOriginKindSchema = z.enum([
  'primary',
  'secondary',
  'derived',
  'agent_restatement',
]);
export type EvidenceOriginKind = z.infer<typeof EvidenceOriginKindSchema>;

export const EvidenceIntegrityStatusSchema = z.enum(['verified_hash', 'signed', 'unverified']);
export type EvidenceIntegrityStatus = z.infer<typeof EvidenceIntegrityStatusSchema>;

export const EvidenceStanceSchema = z.enum(['supports', 'contradicts', 'contextualizes']);
export type EvidenceStance = z.infer<typeof EvidenceStanceSchema>;

export const EvidenceDimensionsSchema = z.object({
  authority: z.enum(['authoritative', 'high', 'medium', 'low']),
  directness: z.enum(['direct', 'indirect', 'inferred']),
  recency: z.object({
    bucket: z.enum(['fresh', 'aging', 'stale']),
    age_days: z.number().nullable(),
  }),
  corroboration: z.object({
    independent_lineages: z.number().int().nonnegative(),
    distinct_actors: z.number().int().nonnegative(),
    distinct_clients: z.number().int().nonnegative(),
  }),
  integrity: z.object({
    status: EvidenceIntegrityStatusSchema,
    has_external_ref: z.boolean(),
  }),
});
export type EvidenceDimensions = z.infer<typeof EvidenceDimensionsSchema>;

export const EvidenceSchema = z.object({
  id: z.string().min(1),
  workspace: z.string().min(1).max(64),
  observation_id: z.string().min(1).nullable().default(null),
  derived_from_evidence_id: z.string().min(1).nullable().default(null),
  root_source_hash: z.string().regex(/^[a-f0-9]{64}$/),
  origin_kind: EvidenceOriginKindSchema,
  evidence_kind: EvidenceKindSchema,
  source_ref: SourceRefSchema.nullable().default(null),
  excerpt: z.string().max(16000).default(''),
  content_sha256: z.string().regex(/^[a-f0-9]{64}$/),
  actor: z.string().min(1).max(160),
  subject: z.string().min(1).max(160),
  client: z.string().min(1).max(160),
  occurred_at: z.string().datetime().nullable().default(null),
  recorded_at: z.string().datetime(),
  integrity_status: EvidenceIntegrityStatusSchema,
  dimensions: EvidenceDimensionsSchema.nullable().default(null),
});
export type Evidence = z.infer<typeof EvidenceSchema>;

// ---- Claims (bi-temporal + human lock) ----

export const PredicateNameSchema = z
  .string()
  .regex(/^[a-z][a-z0-9_]{1,63}$/, 'Predicate must be lower_snake_case (2-64 chars)');
export type PredicateName = z.infer<typeof PredicateNameSchema>;

export const PredicateCategorySchema = z.enum([
  'runtime_state',
  'code_fact',
  'decision',
  'ownership',
  'architecture',
  'health',
  'requirement',
  'general',
]);
export type PredicateCategory = z.infer<typeof PredicateCategorySchema>;

export const ClaimCardinalitySchema = z.enum(['single_valued', 'multi_valued']);
export type ClaimCardinality = z.infer<typeof ClaimCardinalitySchema>;

export const ClaimStateSchema = z.enum([
  'proposed',
  'verified',
  'disputed',
  'superseded',
  'obsolete',
  'unknown',
]);
export type ClaimState = z.infer<typeof ClaimStateSchema>;

export const ClaimScopeSchema = z.record(
  z.string().regex(/^[a-z][a-z0-9_]{0,31}$/),
  z.string().min(1).max(120),
);
export type ClaimScope = z.infer<typeof ClaimScopeSchema>;

export const ClaimSchema = z.object({
  id: z.string().min(1),
  workspace: z.string().min(1).max(64),
  entity_id: z.string().min(1),
  predicate: PredicateNameSchema,
  predicate_category: PredicateCategorySchema,
  cardinality: ClaimCardinalitySchema,
  value: z.unknown(),
  value_hash: z.string().regex(/^[a-f0-9]{64}$/),
  scope_key: z.string().min(1).max(512),
  scope: ClaimScopeSchema,
  state: ClaimStateSchema,
  valid_from: z.string().datetime().nullable().default(null),
  valid_until: z.string().datetime().nullable().default(null),
  recorded_at: z.string().datetime(),
  superseded_at: z.string().datetime().nullable().default(null),
  superseded_by_claim_id: z.string().min(1).nullable().default(null),
  human_locked: z.boolean(),
  locked_by: z.string().min(1).nullable().default(null),
  locked_at: z.string().datetime().nullable().default(null),
  lock_reason: z.string().max(1000).nullable().default(null),
  verified_by: z.string().min(1).nullable().default(null),
  verified_at: z.string().datetime().nullable().default(null),
  version: z.number().int().positive(),
  updated_at: z.string().datetime(),
});
export type Claim = z.infer<typeof ClaimSchema>;

// ---- Relationships ----

export const RelationshipObjectKindSchema = z.enum(['entity', 'claim']);
export type RelationshipObjectKind = z.infer<typeof RelationshipObjectKindSchema>;

export const RelationshipTypeSchema = z.enum([
  'supports',
  'contradicts',
  'supersedes',
  'derived_from',
  'depends_on',
  'refines',
  'duplicates',
  'related_to',
]);
export type RelationshipType = z.infer<typeof RelationshipTypeSchema>;

export const RelationshipSchema = z.object({
  id: z.string().min(1),
  workspace: z.string().min(1).max(64),
  from_kind: RelationshipObjectKindSchema,
  from_id: z.string().min(1),
  rel_type: RelationshipTypeSchema,
  to_kind: RelationshipObjectKindSchema,
  to_id: z.string().min(1),
  rationale: z.string().max(2000).default(''),
  created_by: z.string().min(1).max(160),
  recorded_at: z.string().datetime(),
});
export type Relationship = z.infer<typeof RelationshipSchema>;

// ---- Conflicts (independent lifecycle) ----

export const ConflictKindSchema = z.enum([
  'contradiction',
  'ambiguous_entity',
  'human_lock_blocked',
  'temporal_overlap',
]);
export type ConflictKind = z.infer<typeof ConflictKindSchema>;

export const ConflictStateSchema = z.enum([
  'open',
  'under_review',
  'resolved',
  'dismissed',
  'reopened',
]);
export type ConflictState = z.infer<typeof ConflictStateSchema>;

export const ConflictSchema = z.object({
  id: z.string().min(1),
  workspace: z.string().min(1).max(64),
  conflict_kind: ConflictKindSchema,
  entity_id: z.string().min(1).nullable().default(null),
  predicate: PredicateNameSchema.nullable().default(null),
  scope_key: z.string().min(1).max(512).nullable().default(null),
  claim_ids: z.array(z.string().min(1)),
  candidate_entity_ids: z.array(z.string().min(1)),
  status: ConflictStateSchema,
  policy_id: z.string().min(1).nullable().default(null),
  proposal_id: z.string().min(1).nullable().default(null),
  resolution_summary: z.string().max(4000).nullable().default(null),
  resolved_by: z.string().min(1).nullable().default(null),
  resolved_at: z.string().datetime().nullable().default(null),
  created_at: z.string().datetime(),
  updated_at: z.string().datetime(),
});
export type Conflict = z.infer<typeof ConflictSchema>;

// ---- Append-only Events & Outbox ----

export const ReconciliationEventTypeSchema = z.enum([
  'observation_ingested',
  'observation_progressed',
  'entity_created',
  'entity_updated',
  'entity_merged',
  'entity_resolved',
  'claim_created',
  'claim_deduped',
  'evidence_attached',
  'claim_state_changed',
  'claim_superseded',
  'claim_locked',
  'claim_unlocked',
  'conflict_opened',
  'conflict_state_changed',
  'conflict_resolved',
  'relationship_created',
  'projection_queued',
  'projection_synced',
]);
export type ReconciliationEventType = z.infer<typeof ReconciliationEventTypeSchema>;

export const ClaimBeliefSnapshotSchema = z.object({
  claim_id: z.string().min(1),
  entity_id: z.string().min(1),
  predicate: PredicateNameSchema,
  predicate_category: PredicateCategorySchema,
  cardinality: ClaimCardinalitySchema,
  value: z.unknown(),
  value_hash: z.string().regex(/^[a-f0-9]{64}$/),
  scope_key: z.string().min(1).max(512),
  scope: ClaimScopeSchema,
  state: ClaimStateSchema,
  valid_from: z.string().datetime().nullable(),
  valid_until: z.string().datetime().nullable(),
  recorded_at: z.string().datetime(),
  superseded_at: z.string().datetime().nullable(),
  superseded_by_claim_id: z.string().min(1).nullable(),
  human_locked: z.boolean(),
  verified_by: z.string().min(1).nullable(),
  verified_at: z.string().datetime().nullable(),
  version: z.number().int().positive(),
});
export type ClaimBeliefSnapshot = z.infer<typeof ClaimBeliefSnapshotSchema>;

export const ReconciliationEventSchema = z.object({
  seq: z.number().int().positive(),
  id: z.string().min(1),
  workspace: z.string().min(1).max(64),
  event_type: ReconciliationEventTypeSchema,
  entity_id: z.string().min(1).nullable().default(null),
  claim_id: z.string().min(1).nullable().default(null),
  observation_id: z.string().min(1).nullable().default(null),
  conflict_id: z.string().min(1).nullable().default(null),
  policy_id: z.string().min(1).nullable().default(null),
  from_state: z.string().min(1).nullable().default(null),
  to_state: z.string().min(1).nullable().default(null),
  actor: z.string().min(1).max(160),
  subject: z.string().min(1).max(160),
  client: z.string().min(1).max(160),
  snapshot: ClaimBeliefSnapshotSchema.nullable().default(null),
  details: z.record(z.string(), z.unknown()).default({}),
  recorded_at: z.string().datetime(),
});
export type ReconciliationEvent = z.infer<typeof ReconciliationEventSchema>;

export const OutboxStatusSchema = z.enum(['pending', 'processing', 'done', 'failed']);
export type OutboxStatus = z.infer<typeof OutboxStatusSchema>;

export const OutboxEventSchema = z.object({
  id: z.string().min(1),
  workspace: z.string().min(1).max(64),
  event_kind: z.string().min(1).max(80),
  target_id: z.string().min(1).max(160),
  payload: z.record(z.string(), z.unknown()),
  status: OutboxStatusSchema,
  attempts: z.number().int().nonnegative(),
  next_attempt_at: z.string().datetime(),
  last_error: z.string().nullable().default(null),
  created_at: z.string().datetime(),
  updated_at: z.string().datetime(),
});
export type OutboxEvent = z.infer<typeof OutboxEventSchema>;

// ---- Independent State Machines ----

export const CLAIM_STATE_TRANSITIONS: Readonly<Record<ClaimState, readonly ClaimState[]>> = {
  proposed: ['verified', 'disputed', 'superseded', 'obsolete', 'unknown'],
  verified: ['disputed', 'superseded', 'obsolete'],
  disputed: ['verified', 'superseded', 'obsolete', 'unknown'],
  unknown: ['proposed', 'verified', 'obsolete'],
  superseded: [],
  obsolete: [],
};

export function canTransitionClaimState(from: ClaimState, to: ClaimState): boolean {
  return CLAIM_STATE_TRANSITIONS[from].includes(to);
}

export function assertValidClaimTransition(
  from: ClaimState,
  to: ClaimState,
  options?: { humanLocked?: boolean; isHuman?: boolean },
): void {
  if (!canTransitionClaimState(from, to)) {
    throw new InvalidStateTransitionError(
      `Invalid claim state transition from "${from}" to "${to}".`,
      { from_state: from, to_state: to, allowed: CLAIM_STATE_TRANSITIONS[from] },
    );
  }
  if (options?.humanLocked && !options.isHuman && (to === 'superseded' || to === 'obsolete')) {
    throw new HumanLockViolationError(
      `Claim is human-locked and cannot transition to "${to}" without human authorization.`,
      { from_state: from, to_state: to },
    );
  }
}

export const CONFLICT_STATE_TRANSITIONS: Readonly<Record<ConflictState, readonly ConflictState[]>> = {
  open: ['under_review', 'resolved', 'dismissed'],
  under_review: ['open', 'resolved', 'dismissed'],
  resolved: ['reopened'],
  dismissed: ['reopened'],
  reopened: ['under_review', 'resolved', 'dismissed'],
};

export function canTransitionConflictState(from: ConflictState, to: ConflictState): boolean {
  return CONFLICT_STATE_TRANSITIONS[from].includes(to);
}

export function assertValidConflictTransition(from: ConflictState, to: ConflictState): void {
  if (!canTransitionConflictState(from, to)) {
    throw new InvalidStateTransitionError(
      `Invalid conflict state transition from "${from}" to "${to}".`,
      { from_state: from, to_state: to, allowed: CONFLICT_STATE_TRANSITIONS[from] },
    );
  }
}

// ---- Deterministic Canonicalizers & Lineage Helpers ----

function normalizeForCanonicalJson(value: unknown): unknown {
  if (value === null || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => normalizeForCanonicalJson(item));
  }
  const obj = value as Record<string, unknown>;
  const sorted: Record<string, unknown> = {};
  for (const key of Object.keys(obj).sort()) {
    if (obj[key] !== undefined) {
      sorted[key] = normalizeForCanonicalJson(obj[key]);
    }
  }
  return sorted;
}

export function canonicalizeJson(value: unknown): string {
  return JSON.stringify(normalizeForCanonicalJson(value));
}

export function computeValueHash(value: unknown): string {
  return sha256(canonicalizeJson(value));
}

export function canonicalizeScopeKey(scope?: Record<string, string>): string {
  if (!scope) return 'global';
  const entries = Object.entries(scope)
    .map(([k, v]) => [k.trim().toLowerCase(), v.trim().toLowerCase()] as const)
    .filter(([k, v]) => k.length > 0 && v.length > 0)
    .sort(([a], [b]) => a.localeCompare(b));
  if (entries.length === 0) return 'global';
  return entries.map(([k, v]) => `${k}=${v}`).join(';');
}

export function normalizeAlias(alias: string): string {
  return alias.trim().replace(/\s+/g, ' ').toLowerCase();
}

export function computeRootSourceHash(input: {
  sourceRef?: SourceRef | null;
  contentSha256: string;
  parentRootSourceHash?: string | null;
}): string {
  if (input.parentRootSourceHash) {
    return input.parentRootSourceHash;
  }
  if (input.sourceRef) {
    return sha256(
      canonicalizeJson({
        type: input.sourceRef.type,
        ref: input.sourceRef.ref.trim().toLowerCase(),
        url: input.sourceRef.url?.trim() ?? null,
      }),
    );
  }
  return input.contentSha256;
}

export function makeClaimBeliefSnapshot(claim: Claim): ClaimBeliefSnapshot {
  return {
    claim_id: claim.id,
    entity_id: claim.entity_id,
    predicate: claim.predicate,
    predicate_category: claim.predicate_category,
    cardinality: claim.cardinality,
    value: claim.value,
    value_hash: claim.value_hash,
    scope_key: claim.scope_key,
    scope: claim.scope,
    state: claim.state,
    valid_from: claim.valid_from,
    valid_until: claim.valid_until,
    recorded_at: claim.recorded_at,
    superseded_at: claim.superseded_at,
    superseded_by_claim_id: claim.superseded_by_claim_id,
    human_locked: claim.human_locked,
    verified_by: claim.verified_by,
    verified_at: claim.verified_at,
    version: claim.version,
  };
}

// ---- M002: Observation Intake & Normalization Contracts ----

export const ObservationEntityRefInputSchema = z.object({
  entity_id: z.string().min(1).max(160).optional(),
  external_key: z.string().min(1).max(240).optional(),
  entity_type: EntityTypeSchema.optional(),
  canonical_name: z.string().trim().min(1).max(200),
  aliases: z.array(z.string().trim().min(1).max(240)).max(50).optional(),
  wiki_page_path: z.string().min(1).max(512).optional(),
  description: z.string().max(4000).optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});
export type ObservationEntityRefInput = z.infer<typeof ObservationEntityRefInputSchema>;

export const ObservationEvidenceInputSchema = z.object({
  evidence_kind: EvidenceKindSchema,
  origin_kind: EvidenceOriginKindSchema.optional(),
  derived_from_evidence_id: z.string().min(1).max(160).optional(),
  source_ref: SourceRefSchema.optional(),
  excerpt: z.string().max(16000).optional(),
  occurred_at: z.string().datetime().optional(),
  integrity_status: EvidenceIntegrityStatusSchema.optional(),
});
export type ObservationEvidenceInput = z.infer<typeof ObservationEvidenceInputSchema>;

export const ObservationClaimInputSchema = z.object({
  entity: ObservationEntityRefInputSchema,
  predicate: z.string().trim().min(1).max(120),
  predicate_category: PredicateCategorySchema.optional(),
  cardinality: ClaimCardinalitySchema.optional(),
  value: z.unknown(),
  scope: ClaimScopeSchema.optional(),
  valid_from: z.string().datetime().nullable().optional(),
  valid_until: z.string().datetime().nullable().optional(),
  stance: EvidenceStanceSchema.optional(),
  evidence: z.array(ObservationEvidenceInputSchema).max(50).optional(),
});
export type ObservationClaimInput = z.infer<typeof ObservationClaimInputSchema>;

export const IngestObservationInputSchema = z.object({
  workspace: z.string().trim().min(1).max(64).optional(),
  idempotency_key: z.string().trim().min(1).max(200).optional(),
  source_kind: ObservationSourceKindSchema,
  actor: z.string().trim().min(1).max(160),
  client: z.string().trim().min(1).max(160).optional(),
  observed_at: z.string().datetime().optional(),
  raw_text: z.string().max(500_000).optional(),
  raw_metadata: z.record(z.string(), z.unknown()).optional(),
  entities: z.array(ObservationEntityRefInputSchema).max(100).optional(),
  claims: z.array(ObservationClaimInputSchema).max(200).optional(),
  evidence: z.array(ObservationEvidenceInputSchema).max(100).optional(),
  authorization_basis: AuthorizationBasisSchema,
});
export type IngestObservationInput = z.infer<typeof IngestObservationInputSchema>;

export const ExtractionInstructionsSchema = z.object({
  required: z.literal(true),
  reason: z.string().min(1),
  observation_id: z.string().min(1),
  parent_evidence_id: z.string().min(1),
  expected_fields: z.array(z.string().min(1)),
  guidance: z.array(z.string().min(1)),
});
export type ExtractionInstructions = z.infer<typeof ExtractionInstructionsSchema>;

export const NormalizedEntityCandidateSchema = z.object({
  match_key: z.string().min(1),
  entity_id: z.string().min(1).nullable(),
  external_key: z.string().min(1).nullable(),
  entity_type: EntityTypeSchema.nullable(),
  canonical_name: z.string().min(1),
  aliases: z.array(z.string().min(1)),
  normalized_aliases: z.array(z.string().min(1)),
  wiki_page_path: z.string().min(1).nullable(),
  description: z.string(),
  metadata: z.record(z.string(), z.unknown()),
});
export type NormalizedEntityCandidate = z.infer<typeof NormalizedEntityCandidateSchema>;

export const NormalizedEvidenceCandidateSchema = z.object({
  evidence_kind: EvidenceKindSchema,
  origin_kind: EvidenceOriginKindSchema,
  derived_from_evidence_id: z.string().min(1).nullable(),
  source_ref: SourceRefSchema.nullable(),
  excerpt: z.string(),
  occurred_at: z.string().datetime(),
  integrity_status: EvidenceIntegrityStatusSchema,
  content_sha256: z.string().regex(/^[a-f0-9]{64}$/),
});
export type NormalizedEvidenceCandidate = z.infer<typeof NormalizedEvidenceCandidateSchema>;

export const NormalizedClaimCandidateSchema = z.object({
  dedupe_key: z.string().min(1),
  entity_match_key: z.string().min(1),
  predicate: PredicateNameSchema,
  predicate_category: PredicateCategorySchema,
  cardinality: ClaimCardinalitySchema,
  value: z.unknown(),
  value_hash: z.string().regex(/^[a-f0-9]{64}$/),
  scope: ClaimScopeSchema,
  scope_key: z.string().min(1),
  valid_from: z.string().datetime().nullable(),
  valid_until: z.string().datetime().nullable(),
  stance: EvidenceStanceSchema,
  evidence: z.array(NormalizedEvidenceCandidateSchema),
});
export type NormalizedClaimCandidate = z.infer<typeof NormalizedClaimCandidateSchema>;

export const NormalizedObservationSchema = z.object({
  intake_mode: ObservationIntakeModeSchema,
  entities: z.array(NormalizedEntityCandidateSchema),
  claims: z.array(NormalizedClaimCandidateSchema),
  evidence: z.array(NormalizedEvidenceCandidateSchema),
});
export type NormalizedObservation = z.infer<typeof NormalizedObservationSchema>;

export function normalizePredicateName(raw: string): string {
  const normalized = trimChar(
    raw
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_'),
    '_',
  );
  const parsed = PredicateNameSchema.safeParse(normalized);
  if (!parsed.success) {
    throw new ValidationError(
      `Invalid predicate "${raw}": normalized to "${normalized}", which must match ^[a-z][a-z0-9_]{1,63}$.`,
      { raw_predicate: raw, normalized_predicate: normalized },
    );
  }
  return parsed.data;
}

// ---- M004: 5D Evidence Evaluation, Explainability, Governance & Projection Contracts ----

export const EvaluatedEvidenceItemSchema = z.object({
  evidence: EvidenceSchema,
  stance: EvidenceStanceSchema,
  linked_at: z.string().datetime(),
  dimensions: EvidenceDimensionsSchema,
});
export type EvaluatedEvidenceItem = z.infer<typeof EvaluatedEvidenceItemSchema>;

export const ClaimEvidenceProfileSchema = z.object({
  supporting_total: z.number().int().nonnegative(),
  supporting_independent_lineages: z.number().int().nonnegative(),
  supporting_distinct_actors: z.number().int().nonnegative(),
  supporting_distinct_clients: z.number().int().nonnegative(),
  contradicting_total: z.number().int().nonnegative(),
  contradicting_independent_lineages: z.number().int().nonnegative(),
  contextualizing_total: z.number().int().nonnegative(),
  highest_supporting_authority: z.enum(['authoritative', 'high', 'medium', 'low']).nullable(),
  has_direct_authoritative_support: z.boolean(),
  has_echo_chamber_warning: z.boolean(),
  items: z.array(EvaluatedEvidenceItemSchema),
});
export type ClaimEvidenceProfile = z.infer<typeof ClaimEvidenceProfileSchema>;

export const SupersessionLinkSummarySchema = z.object({
  claim_id: z.string().min(1),
  value: z.unknown(),
  state: ClaimStateSchema,
  valid_from: z.string().datetime().nullable(),
  valid_until: z.string().datetime().nullable(),
  superseded_at: z.string().datetime().nullable(),
  policy_id: z.string().min(1).nullable(),
  reason: z.string().nullable(),
});
export type SupersessionLinkSummary = z.infer<typeof SupersessionLinkSummarySchema>;

export const ClaimExplanationSchema = z.object({
  claim: ClaimSchema,
  entity: EntitySchema,
  entity_aliases: z.array(EntityAliasSchema),
  summary: z.string().min(1),
  evidence_profile: ClaimEvidenceProfileSchema,
  contributing_sources: z.array(
    z.object({
      actor: z.string().min(1),
      client: z.string().min(1),
      source_kind: ObservationSourceKindSchema.nullable(),
      observation_id: z.string().min(1).nullable(),
      recorded_at: z.string().datetime(),
    }),
  ),
  original_observations: z.array(
    z.object({
      id: z.string().min(1),
      intake_mode: ObservationIntakeModeSchema,
      source_kind: ObservationSourceKindSchema,
      actor: z.string().min(1),
      client: z.string().min(1),
      observed_at: z.string().datetime().nullable(),
      recorded_at: z.string().datetime(),
      content_sha256: z.string().regex(/^[a-f0-9]{64}$/),
      status: ObservationStatusSchema,
      pipeline_stage_reached: PipelineStageSchema,
    }),
  ),
  supersession_chain: z.object({
    previous_claims: z.array(SupersessionLinkSummarySchema),
    superseded_by: SupersessionLinkSummarySchema.nullable(),
  }),
  relationships: z.array(RelationshipSchema),
  policies_applied: z.array(
    z.object({
      seq: z.number().int().positive(),
      event_type: ReconciliationEventTypeSchema,
      policy_id: z.string().min(1),
      from_state: z.string().min(1).nullable(),
      to_state: z.string().min(1).nullable(),
      actor: z.string().min(1),
      recorded_at: z.string().datetime(),
      details: z.record(z.string(), z.unknown()),
    }),
  ),
  human_governance: z.object({
    human_locked: z.boolean(),
    locked_by: z.string().min(1).nullable(),
    locked_at: z.string().datetime().nullable(),
    lock_reason: z.string().nullable(),
    verified_by: z.string().min(1).nullable(),
    verified_at: z.string().datetime().nullable(),
    human_approved: z.boolean(),
  }),
  uncertainties: z.object({
    open_conflicts: z.array(ConflictSchema),
    warnings: z.array(z.string().min(1)),
  }),
  timeline: z.array(ReconciliationEventSchema),
});
export type ClaimExplanation = z.infer<typeof ClaimExplanationSchema>;

export const HistoricalBeliefReportSchema = z.object({
  workspace: z.string().min(1),
  as_of_recorded: z.string().datetime(),
  beliefs: z.array(ClaimBeliefSnapshotSchema),
});
export type HistoricalBeliefReport = z.infer<typeof HistoricalBeliefReportSchema>;

export const BeliefDiffEntrySchema = z.object({
  claim_id: z.string().min(1),
  before: ClaimBeliefSnapshotSchema,
  after: ClaimBeliefSnapshotSchema,
});
export type BeliefDiffEntry = z.infer<typeof BeliefDiffEntrySchema>;

export const BeliefDiffReportSchema = z.object({
  workspace: z.string().min(1),
  from_recorded_at: z.string().datetime(),
  to_recorded_at: z.string().datetime(),
  added: z.array(ClaimBeliefSnapshotSchema),
  removed: z.array(ClaimBeliefSnapshotSchema),
  changed: z.array(BeliefDiffEntrySchema),
  events_between: z.array(ReconciliationEventSchema),
});
export type BeliefDiffReport = z.infer<typeof BeliefDiffReportSchema>;

export const ProjectionOutcomeSchema = z.object({
  entity_id: z.string().min(1),
  workspace: z.string().min(1),
  wiki_page_path: z.string().min(1).nullable(),
  action: z.enum([
    'created',
    'updated',
    'unchanged',
    'skipped_unlinked',
    'skipped_missing_page',
  ]),
  commit_sha: z.string().min(1).nullable(),
  reason: z.string().optional(),
});
export type ProjectionOutcome = z.infer<typeof ProjectionOutcomeSchema>;
