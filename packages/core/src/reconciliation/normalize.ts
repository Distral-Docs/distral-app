import {
  ValidationError,
  canonicalizeJson,
  canonicalizeScopeKey,
  computeValueHash,
  normalizeAlias,
  normalizePredicateName,
  normalizeWikiPath,
  sha256,
  type ClaimCardinality,
  type ClaimScope,
  type EvidenceOriginKind,
  type IngestObservationInput,
  type NormalizedClaimCandidate,
  type NormalizedEntityCandidate,
  type NormalizedEvidenceCandidate,
  type NormalizedObservation,
  type ObservationEntityRefInput,
  type ObservationEvidenceInput,
  type ObservationIntakeMode,
  type PredicateCategory,
} from '@distral/shared';

const MULTI_VALUED_PREDICATES = new Set([
  'tags',
  'depends_on',
  'aliases',
  'contributors',
  'members',
  'endpoints',
  'owners',
  'consumers',
]);

export function inferPredicateCategory(predicate: string): PredicateCategory {
  if (/^(health|status|uptime|availability|service_health)/.test(predicate) || /_health/.test(predicate)) {
    return 'health';
  }
  if (/^(runs_|deployed_|hosted_|runtime_|serving_|active_region|database_engine)/.test(predicate) || /in_production|production_on/.test(predicate)) {
    return 'runtime_state';
  }
  if (/^(decided_|decision_|approved_|selected_|planned_|migration_target)/.test(predicate)) {
    return 'decision';
  }
  if (/^(owner|owned_by|maintainer|team|lead|steward)/.test(predicate)) {
    return 'ownership';
  }
  if (/^(repo|repository|branch|commit|pr_|file_|module_|package_|dependency|depends_on|uses_library)/.test(predicate)) {
    return 'code_fact';
  }
  if (/^(architecture|protocol|auth_protocol|topology|tier|interface|api_style)/.test(predicate)) {
    return 'architecture';
  }
  if (/^(requires|requirement|must_|sla_|slo_|constraint)/.test(predicate)) {
    return 'requirement';
  }
  return 'general';
}

function inferClaimCardinality(predicate: string): ClaimCardinality {
  if (MULTI_VALUED_PREDICATES.has(predicate)) return 'multi_valued';
  return 'single_valued';
}

function normalizeScope(scope?: ClaimScope): { scope: ClaimScope; scopeKey: string } {
  if (!scope) return { scope: {}, scopeKey: 'global' };
  const normalized: ClaimScope = {};
  for (const key of Object.keys(scope).sort()) {
    const k = key.trim().toLowerCase();
    const v = scope[key]!.trim().toLowerCase();
    if (k && v) {
      normalized[k] = v;
    }
  }
  return {
    scope: normalized,
    scopeKey: canonicalizeScopeKey(normalized),
  };
}

function normalizeEntityCandidate(ref: ObservationEntityRefInput): NormalizedEntityCandidate {
  const canonicalName = ref.canonical_name.trim();
  const externalKey = ref.external_key?.trim() || null;
  const entityId = ref.entity_id?.trim() || null;
  const wikiPagePath = ref.wiki_page_path ? normalizeWikiPath(ref.wiki_page_path) : null;

  const aliasByNorm = new Map<string, string>();
  for (const rawAlias of [canonicalName, ...(ref.aliases ?? [])]) {
    const trimmed = rawAlias.trim();
    if (!trimmed) continue;
    const norm = normalizeAlias(trimmed);
    if (norm && !aliasByNorm.has(norm)) {
      aliasByNorm.set(norm, trimmed);
    }
  }

  const matchKey = entityId
    ? `id:${entityId}`
    : externalKey
      ? `ext:${externalKey}`
      : `alias:${normalizeAlias(canonicalName)}`;

  return {
    match_key: matchKey,
    entity_id: entityId,
    external_key: externalKey,
    entity_type: ref.entity_type ?? null,
    canonical_name: canonicalName,
    aliases: [...aliasByNorm.values()],
    normalized_aliases: [...aliasByNorm.keys()],
    wiki_page_path: wikiPagePath,
    description: ref.description ?? '',
    metadata: ref.metadata ?? {},
  };
}

function mergeEntityCandidate(
  existing: NormalizedEntityCandidate,
  incoming: NormalizedEntityCandidate,
): NormalizedEntityCandidate {
  const aliasByNorm = new Map<string, string>();
  for (const alias of [...existing.aliases, ...incoming.aliases]) {
    const norm = normalizeAlias(alias);
    if (norm && !aliasByNorm.has(norm)) aliasByNorm.set(norm, alias);
  }
  return {
    ...existing,
    entity_id: existing.entity_id ?? incoming.entity_id,
    external_key: existing.external_key ?? incoming.external_key,
    entity_type: existing.entity_type ?? incoming.entity_type,
    aliases: [...aliasByNorm.values()],
    normalized_aliases: [...aliasByNorm.keys()],
    wiki_page_path: existing.wiki_page_path ?? incoming.wiki_page_path,
    description: existing.description || incoming.description,
    metadata: { ...incoming.metadata, ...existing.metadata },
  };
}

function normalizeEvidenceCandidate(
  ev: ObservationEvidenceInput,
  fallbackOccurredAt: string,
): NormalizedEvidenceCandidate {
  const derivedFrom = ev.derived_from_evidence_id?.trim() || null;
  if (derivedFrom && ev.origin_kind === 'primary') {
    throw new ValidationError(
      'Evidence referencing derived_from_evidence_id cannot declare origin_kind "primary".',
      { derived_from_evidence_id: derivedFrom, origin_kind: ev.origin_kind },
    );
  }

  let originKind: EvidenceOriginKind;
  if (ev.origin_kind) {
    originKind = ev.origin_kind;
  } else if (derivedFrom) {
    originKind = ev.evidence_kind === 'agent_observation' ? 'agent_restatement' : 'derived';
  } else if (ev.evidence_kind === 'agent_observation' && ev.source_ref) {
    originKind = 'secondary';
  } else {
    originKind = 'primary';
  }

  const excerpt = ev.excerpt ?? '';
  const sourceRef = ev.source_ref ?? null;
  const occurredAt = ev.occurred_at ?? fallbackOccurredAt;
  const integrityStatus = ev.integrity_status ?? 'verified_hash';
  const contentSha256 = sha256(
    canonicalizeJson({
      evidence_kind: ev.evidence_kind,
      source_ref: sourceRef,
      excerpt,
    }),
  );

  return {
    evidence_kind: ev.evidence_kind,
    origin_kind: originKind,
    derived_from_evidence_id: derivedFrom,
    source_ref: sourceRef,
    excerpt,
    occurred_at: occurredAt,
    integrity_status: integrityStatus,
    content_sha256: contentSha256,
  };
}

function evidenceDedupeKey(ev: NormalizedEvidenceCandidate): string {
  return canonicalizeJson({
    derived_from_evidence_id: ev.derived_from_evidence_id,
    evidence_kind: ev.evidence_kind,
    origin_kind: ev.origin_kind,
    source_ref: ev.source_ref,
    content_sha256: ev.content_sha256,
  });
}

function mergeEvidenceList(
  target: NormalizedEvidenceCandidate[],
  additions: NormalizedEvidenceCandidate[],
): NormalizedEvidenceCandidate[] {
  const seen = new Set(target.map(evidenceDedupeKey));
  const out = [...target];
  for (const ev of additions) {
    const key = evidenceDedupeKey(ev);
    if (!seen.has(key)) {
      seen.add(key);
      out.push(ev);
    }
  }
  return out;
}

/**
 * Pure, deterministic Stage 2 normalizer.
 * Never touches SQLite, Git, disk, or any LLM.
 */
export function normalizeObservationInput(
  input: IngestObservationInput,
  ctx: { workspace: string; recordedAt: string; actor: string; client: string },
): NormalizedObservation {
  const hasClaims = Boolean(input.claims && input.claims.length > 0);
  const hasRawText = Boolean(input.raw_text && input.raw_text.trim().length > 0);
  const hasRawMeta = Boolean(input.raw_metadata && Object.keys(input.raw_metadata).length > 0);
  const hasEntities = Boolean(input.entities && input.entities.length > 0);

  const intakeMode: ObservationIntakeMode = hasClaims
    ? hasRawText
      ? 'hybrid'
      : 'structured'
    : 'unstructured_raw';

  if (intakeMode === 'unstructured_raw' && !hasRawText && !hasRawMeta && !hasEntities) {
    throw new ValidationError(
      'Observation must provide structured claims, raw_text, raw_metadata, or entity references.',
    );
  }

  const fallbackOccurredAt = input.observed_at ?? ctx.recordedAt;

  // Normalize and merge entity candidates from both top-level entities and claim refs.
  const entityMap = new Map<string, NormalizedEntityCandidate>();
  const registerEntity = (ref: ObservationEntityRefInput): NormalizedEntityCandidate => {
    const candidate = normalizeEntityCandidate(ref);
    const prev = entityMap.get(candidate.match_key);
    const merged = prev ? mergeEntityCandidate(prev, candidate) : candidate;
    entityMap.set(candidate.match_key, merged);
    return merged;
  };
  for (const ref of input.entities ?? []) {
    registerEntity(ref);
  }

  // Normalize observation-level evidence.
  const obsEvidence = mergeEvidenceList(
    [],
    (input.evidence ?? []).map((ev) => normalizeEvidenceCandidate(ev, fallbackOccurredAt)),
  );

  // Normalize and deduplicate claim candidates while preserving all attached evidence.
  const claimMap = new Map<string, NormalizedClaimCandidate>();
  for (const rawClaim of input.claims ?? []) {
    const entity = registerEntity(rawClaim.entity);
    const predicate = normalizePredicateName(rawClaim.predicate);
    const predicateCategory = rawClaim.predicate_category ?? inferPredicateCategory(predicate);
    const cardinality = rawClaim.cardinality ?? inferClaimCardinality(predicate);
    const { scope, scopeKey } = normalizeScope(rawClaim.scope);
    const validFrom = rawClaim.valid_from ?? null;
    const validUntil = rawClaim.valid_until ?? null;

    if (validFrom && validUntil && Date.parse(validUntil) < Date.parse(validFrom)) {
      throw new ValidationError(
        `Invalid temporal bounds for claim "${predicate}": valid_until (${validUntil}) precedes valid_from (${validFrom}).`,
        { predicate, valid_from: validFrom, valid_until: validUntil },
      );
    }

    const valueHash = computeValueHash(rawClaim.value);
    const stance = rawClaim.stance ?? 'supports';
    const claimEvidence = mergeEvidenceList(
      [],
      (rawClaim.evidence ?? []).map((ev) => normalizeEvidenceCandidate(ev, fallbackOccurredAt)),
    );

    const dedupeKey = canonicalizeJson({
      entity: entity.match_key,
      predicate,
      scope_key: scopeKey,
      value_hash: valueHash,
      valid_from: validFrom,
      valid_until: validUntil,
      stance,
    });

    const existing = claimMap.get(dedupeKey);
    if (existing) {
      existing.evidence = mergeEvidenceList(existing.evidence, claimEvidence);
    } else {
      claimMap.set(dedupeKey, {
        dedupe_key: dedupeKey,
        entity_match_key: entity.match_key,
        predicate,
        predicate_category: predicateCategory,
        cardinality,
        value: rawClaim.value,
        value_hash: valueHash,
        scope,
        scope_key: scopeKey,
        valid_from: validFrom,
        valid_until: validUntil,
        stance,
        evidence: claimEvidence,
      });
    }
  }

  return {
    intake_mode: intakeMode,
    entities: [...entityMap.values()],
    claims: [...claimMap.values()],
    evidence: obsEvidence,
  };
}
