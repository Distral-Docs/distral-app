import {
  IngestObservationInputSchema,
  NotFoundError,
  PolicyError,
  ValidationError,
  canonicalizeJson,
  sha256,
  type AuthPrincipal,
  type Evidence,
  type EvidenceKind,
  type ExtractionInstructions,
  type NormalizedObservation,
  type Observation,
  type ObservationSourceKind,
  type SourceRef,
} from '@distral/shared';
import type { AuditStore } from '../audit-store.js';
import type { PolicyEngine } from '../policy.js';
import { EvidenceBlobStore, MAX_INLINE_PAYLOAD_BYTES } from './evidence-blobs.js';
import { normalizeObservationInput } from './normalize.js';
import type { ReconciliationStore } from './store.js';

export interface IngestObservationResult {
  observation: Observation;
  deduplicated: boolean;
  evidence_ids: string[];
  parent_evidence_id: string | null;
  claim_evidence_ids: Record<string, string[]>;
  normalized: NormalizedObservation;
  extraction_required: boolean;
  extraction_instructions: ExtractionInstructions | null;
  offloaded: boolean;
}

export interface ObservationStatusResult {
  observation: Observation;
  evidence: Evidence[];
  extraction_required: boolean;
  extraction_instructions: ExtractionInstructions | null;
}

export interface ObservationRawPayloadResult {
  payload: unknown;
  content_sha256: string;
  integrity_verified: boolean;
  offloaded: boolean;
}

function defaultEvidenceKindForSource(
  sourceKind: ObservationSourceKind,
  isHuman: boolean,
): EvidenceKind {
  switch (sourceKind) {
    case 'human':
      return isHuman ? 'human_confirmation' : 'agent_observation';
    case 'git':
      return 'git_commit';
    case 'document':
      return 'document';
    case 'external_integration':
      return 'external_integration';
    case 'mcp_client':
    case 'ai_agent':
    default:
      return 'agent_observation';
  }
}

function buildExtractionInstructions(
  observationId: string,
  parentEvidenceId: string,
): ExtractionInstructions {
  return {
    required: true,
    reason:
      'Observation contains unstructured input with no extracted claims. Distral does not require a built-in LLM; submit structured claims derived from this observation to advance reconciliation.',
    observation_id: observationId,
    parent_evidence_id: parentEvidenceId,
    expected_fields: [
      'claims[].entity.canonical_name',
      'claims[].predicate (lower_snake_case)',
      'claims[].value',
      'claims[].scope (e.g. { env: "production" })',
      'claims[].evidence[].derived_from_evidence_id',
    ],
    guidance: [
      `Attach derived_from_evidence_id: "${parentEvidenceId}" to extracted claim evidence so Distral preserves root source lineage and avoids double-counting restatements.`,
      'Do not guess uncertain entity identities or dates; omit valid_from/valid_until when unknown.',
      'Re-submit extracted claims via structured observation ingestion to proceed past ingestion.',
    ],
  };
}

/**
 * Stages 1 & 2 of the Knowledge Reconciliation Pipeline:
 * immutable ingestion, anti-spoofing, idempotency, optional >64 KiB blob offload,
 * deterministic normalization, and extraction-required handoff for raw inputs.
 */
export class IngestionService {
  private readonly store: ReconciliationStore;
  private readonly policy: PolicyEngine;
  private readonly audit: AuditStore;
  private readonly blobs?: EvidenceBlobStore;
  private readonly maxInlineBytes: number;

  constructor(deps: {
    store: ReconciliationStore;
    policy: PolicyEngine;
    audit: AuditStore;
    blobs?: EvidenceBlobStore;
    maxInlineBytes?: number;
  }) {
    this.store = deps.store;
    this.policy = deps.policy;
    this.audit = deps.audit;
    this.blobs = deps.blobs;
    this.maxInlineBytes = deps.maxInlineBytes ?? MAX_INLINE_PAYLOAD_BYTES;
  }

  private buildDeduplicatedResult(
    existing: Observation,
    workspace: string,
    fallbackNormalized: NormalizedObservation,
  ): IngestObservationResult {
    const storedEvidence = this.store.listEvidenceForObservation(workspace, existing.id);
    const resultObj = existing.result ?? {};
    const extractionInstructions =
      existing.status === 'extraction_required' &&
      resultObj.extraction_instructions &&
      typeof resultObj.extraction_instructions === 'object'
        ? (resultObj.extraction_instructions as ExtractionInstructions)
        : null;
    return {
      observation: existing,
      deduplicated: true,
      evidence_ids: storedEvidence.map((e) => e.id),
      parent_evidence_id:
        typeof resultObj.parent_evidence_id === 'string'
          ? resultObj.parent_evidence_id
          : (storedEvidence[0]?.id ?? null),
      claim_evidence_ids:
        resultObj.claim_evidence_ids && typeof resultObj.claim_evidence_ids === 'object'
          ? (resultObj.claim_evidence_ids as Record<string, string[]>)
          : {},
      normalized:
        resultObj.normalized && typeof resultObj.normalized === 'object'
          ? (resultObj.normalized as NormalizedObservation)
          : fallbackNormalized,
      extraction_required: existing.status === 'extraction_required',
      extraction_instructions: extractionInstructions,
      offloaded: existing.blob_ref !== null,
    };
  }

  async ingestObservation(
    principal: AuthPrincipal,
    rawInput: unknown,
  ): Promise<IngestObservationResult> {
    const input = IngestObservationInputSchema.parse(rawInput);

    this.policy.assertScope(principal, 'knowledge:write');
    const wsPolicy = await this.policy.loadWorkspacePolicy();
    const workspace = input.workspace ?? wsPolicy.default_workspace;
    this.policy.assertWorkspaceWrite(principal, workspace);
    this.policy.assertMutationAuthorization(
      principal,
      wsPolicy,
      'create',
      workspace,
      input.authorization_basis,
    );

    const isHuman = principal.actorType === 'human';
    const client = input.client?.trim() || principal.clientId;
    const now = new Date().toISOString();

    // Anti-spoofing: agents may never submit human_confirmation evidence.
    const allInputEvidence = [
      ...(input.evidence ?? []),
      ...(input.claims ?? []).flatMap((c) => c.evidence ?? []),
    ];
    for (const ev of allInputEvidence) {
      if (ev.evidence_kind === 'human_confirmation' && !isHuman) {
        throw new PolicyError(
          'POLICY_VIOLATION',
          'Only a human actor can submit human_confirmation evidence.',
          { evidence_kind: ev.evidence_kind, actor_type: principal.actorType ?? 'agent' },
        );
      }
    }

    // Validate and normalize before checking blobs or writing anything.
    const normalized = normalizeObservationInput(input, {
      workspace,
      recordedAt: now,
      actor: input.actor,
      client,
    });

    const rawPayload = {
      source_kind: input.source_kind,
      observed_at: input.observed_at ?? null,
      raw_text: input.raw_text ?? null,
      raw_metadata: input.raw_metadata ?? null,
      entities: input.entities ?? [],
      claims: input.claims ?? [],
      evidence: input.evidence ?? [],
    };
    const canonicalRaw = canonicalizeJson(rawPayload);
    const fullSha256 = sha256(canonicalRaw);

    // Check idempotency BEFORE writing any blob file or database rows.
    if (input.idempotency_key) {
      const existing = this.store.findObservationByIdempotencyKey(
        workspace,
        client,
        input.idempotency_key,
      );
      if (existing) {
        if (existing.content_sha256 !== fullSha256) {
          throw new ValidationError(
            `Idempotency key "${input.idempotency_key}" was already used with a different observation payload.`,
            {
              idempotency_key: input.idempotency_key,
              existing_sha256: existing.content_sha256,
              incoming_sha256: fullSha256,
            },
          );
        }
        return this.buildDeduplicatedResult(existing, workspace, normalized);
      }
    }

    // Optional content-addressed blob offload for large payloads (> maxInlineBytes).
    let storedRawPayload: unknown = rawPayload;
    let blobRef: string | null = null;
    let offloaded = false;
    const byteLength = Buffer.byteLength(canonicalRaw, 'utf8');
    if (byteLength > this.maxInlineBytes && this.blobs) {
      const written = await this.blobs.writeCanonicalJson(canonicalRaw);
      blobRef = written.blobRef;
      offloaded = true;
      storedRawPayload = {
        _blob_offloaded: true,
        content_sha256: written.contentSha256,
        byte_length: written.byteLength,
      };
    }

    return this.store.inTransaction(() => {
      const inserted = this.store.insertObservation({
        workspace,
        idempotencyKey: input.idempotency_key ?? null,
        intakeMode: normalized.intake_mode,
        rawPayload: storedRawPayload,
        blobRef,
        contentSha256Override: fullSha256,
        sourceKind: input.source_kind,
        actor: input.actor,
        subject: principal.subject,
        client,
        observedAt: input.observed_at ?? null,
        recordedAt: now,
        status: normalized.intake_mode === 'unstructured_raw' ? 'extraction_required' : 'ingested',
        pipelineStageReached: 'ingested',
      });

      if (inserted.deduplicated) {
        if (inserted.observation.content_sha256 !== fullSha256) {
          throw new ValidationError(
            `Idempotency key "${input.idempotency_key}" was already used with a different observation payload.`,
            {
              idempotency_key: input.idempotency_key,
              existing_sha256: inserted.observation.content_sha256,
              incoming_sha256: fullSha256,
            },
          );
        }
        return this.buildDeduplicatedResult(inserted.observation, workspace, normalized);
      }

      const obs = inserted.observation;
      const evidenceIds: string[] = [];
      const collectedSources: SourceRef[] = [];
      let parentEvidenceId: string | null = null;
      const claimEvidenceIds: Record<string, string[]> = {};

      if (normalized.intake_mode === 'unstructured_raw') {
        const rawExcerpt = (input.raw_text ?? canonicalRaw).slice(0, 16000);
        const primaryRawEvidence = this.store.insertEvidence({
          workspace,
          observationId: obs.id,
          originKind: 'primary',
          evidenceKind: defaultEvidenceKindForSource(input.source_kind, isHuman),
          excerpt: rawExcerpt,
          contentSha256: fullSha256,
          actor: input.actor,
          subject: principal.subject,
          client,
          occurredAt: input.observed_at ?? now,
          recordedAt: now,
          integrityStatus: 'verified_hash',
        });
        parentEvidenceId = primaryRawEvidence.id;
        evidenceIds.push(primaryRawEvidence.id);
      }

      const obsLevelEvidenceIds: string[] = [];
      for (const ev of normalized.evidence) {
        const persisted = this.store.insertEvidence({
          workspace,
          observationId: obs.id,
          derivedFromEvidenceId: ev.derived_from_evidence_id,
          originKind: ev.origin_kind,
          evidenceKind: ev.evidence_kind,
          sourceRef: ev.source_ref,
          excerpt: ev.excerpt,
          contentSha256: ev.content_sha256,
          actor: input.actor,
          subject: principal.subject,
          client,
          occurredAt: ev.occurred_at,
          recordedAt: now,
          integrityStatus: ev.integrity_status,
        });
        evidenceIds.push(persisted.id);
        obsLevelEvidenceIds.push(persisted.id);
        if (ev.source_ref) collectedSources.push(ev.source_ref);
      }

      if (normalized.intake_mode !== 'unstructured_raw') {
        for (const claim of normalized.claims) {
          const ids: string[] = [...obsLevelEvidenceIds];
          for (const ev of claim.evidence) {
            const persisted = this.store.insertEvidence({
              workspace,
              observationId: obs.id,
              derivedFromEvidenceId: ev.derived_from_evidence_id,
              originKind: ev.origin_kind,
              evidenceKind: ev.evidence_kind,
              sourceRef: ev.source_ref,
              excerpt: ev.excerpt,
              contentSha256: ev.content_sha256,
              actor: input.actor,
              subject: principal.subject,
              client,
              occurredAt: ev.occurred_at,
              recordedAt: now,
              integrityStatus: ev.integrity_status,
            });
            evidenceIds.push(persisted.id);
            ids.push(persisted.id);
            if (ev.source_ref) collectedSources.push(ev.source_ref);
          }

          if (ids.length === 0) {
            const fallbackEv = this.store.insertEvidence({
              workspace,
              observationId: obs.id,
              originKind: 'primary',
              evidenceKind: defaultEvidenceKindForSource(input.source_kind, isHuman),
              excerpt: `${claim.predicate}: ${canonicalizeJson(claim.value)}`.slice(0, 16000),
              contentSha256: fullSha256,
              actor: input.actor,
              subject: principal.subject,
              client,
              occurredAt: input.observed_at ?? now,
              recordedAt: now,
              integrityStatus: 'verified_hash',
            });
            evidenceIds.push(fallbackEv.id);
            ids.push(fallbackEv.id);
          }
          claimEvidenceIds[claim.dedupe_key] = ids;
        }
      }

      let updatedObs: Observation;
      let extractionInstructions: ExtractionInstructions | null = null;
      if (normalized.intake_mode === 'unstructured_raw') {
        extractionInstructions = buildExtractionInstructions(obs.id, parentEvidenceId!);
        updatedObs = this.store.updateObservationProgress(workspace, obs.id, {
          status: 'extraction_required',
          pipelineStageReached: 'ingested',
          result: {
            extraction_instructions: extractionInstructions,
            parent_evidence_id: parentEvidenceId,
            evidence_ids: evidenceIds,
          },
          actor: input.actor,
          subject: principal.subject,
          client,
          recordedAt: now,
        });
      } else {
        updatedObs = this.store.updateObservationProgress(workspace, obs.id, {
          status: 'normalized',
          pipelineStageReached: 'normalized',
          result: {
            normalized,
            evidence_ids: evidenceIds,
            claim_evidence_ids: claimEvidenceIds,
          },
          actor: input.actor,
          subject: principal.subject,
          client,
          recordedAt: now,
        });
      }

      this.audit.record({
        actor: input.actor,
        client,
        subject: principal.subject,
        operation: 'reconciliation_ingest',
        workspace,
        pageIds: [],
        pagePaths: [],
        sources: collectedSources,
        outcome: 'committed',
        summary:
          normalized.intake_mode === 'unstructured_raw'
            ? `Ingested raw observation ${obs.id} (extraction_required)`
            : `Ingested and normalized ${normalized.intake_mode} observation ${obs.id} (${normalized.claims.length} claim candidate(s))`,
      });

      return {
        observation: updatedObs,
        deduplicated: false,
        evidence_ids: evidenceIds,
        parent_evidence_id: parentEvidenceId,
        claim_evidence_ids: claimEvidenceIds,
        normalized,
        extraction_required: normalized.intake_mode === 'unstructured_raw',
        extraction_instructions: extractionInstructions,
        offloaded,
      };
    });
  }

  async getObservationStatus(
    principal: AuthPrincipal,
    input: { workspace: string; observationId: string },
  ): Promise<ObservationStatusResult> {
    this.policy.assertScope(principal, 'knowledge:read');
    this.policy.assertWorkspaceAccess(principal, input.workspace);
    const observation = this.store.getObservation(input.workspace, input.observationId);
    if (!observation) {
      throw new NotFoundError(`Observation not found: ${input.observationId}`, {
        observation_id: input.observationId,
      });
    }
    const evidence = this.store.listEvidenceForObservation(input.workspace, observation.id);
    const extractionInstructions =
      observation.status === 'extraction_required' &&
      observation.result?.extraction_instructions &&
      typeof observation.result.extraction_instructions === 'object'
        ? (observation.result.extraction_instructions as ExtractionInstructions)
        : null;
    return {
      observation,
      evidence,
      extraction_required: observation.status === 'extraction_required',
      extraction_instructions: extractionInstructions,
    };
  }

  async readObservationRawPayload(
    principal: AuthPrincipal,
    input: { workspace: string; observationId: string },
  ): Promise<ObservationRawPayloadResult> {
    this.policy.assertScope(principal, 'knowledge:read');
    this.policy.assertWorkspaceAccess(principal, input.workspace);
    const observation = this.store.getObservation(input.workspace, input.observationId);
    if (!observation) {
      throw new NotFoundError(`Observation not found: ${input.observationId}`, {
        observation_id: input.observationId,
      });
    }
    if (observation.blob_ref) {
      if (!this.blobs) {
        throw new ValidationError(
          `Observation "${observation.id}" is offloaded to "${observation.blob_ref}", but no EvidenceBlobStore is configured.`,
        );
      }
      const res = await this.blobs.readAndVerify(observation.blob_ref, observation.content_sha256);
      return {
        payload: JSON.parse(res.raw) as unknown,
        content_sha256: observation.content_sha256,
        integrity_verified: res.integrityVerified,
        offloaded: true,
      };
    }

    const actualSha256 = sha256(canonicalizeJson(observation.raw_payload));
    return {
      payload: observation.raw_payload,
      content_sha256: observation.content_sha256,
      integrity_verified: actualSha256 === observation.content_sha256,
      offloaded: false,
    };
  }
}
