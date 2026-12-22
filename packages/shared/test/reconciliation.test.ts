import { describe, expect, it } from 'vitest';
import {
  CLAIM_STATE_TRANSITIONS,
  CONFLICT_STATE_TRANSITIONS,
  ClaimSchema,
  ConflictSchema,
  EntitySchema,
  EvidenceSchema,
  HumanLockViolationError,
  InvalidStateTransitionError,
  ObservationSchema,
  RelationshipSchema,
  assertValidClaimTransition,
  assertValidConflictTransition,
  canTransitionClaimState,
  canTransitionConflictState,
  canonicalizeJson,
  canonicalizeScopeKey,
  computeRootSourceHash,
  computeValueHash,
  normalizeAlias,
  sha256,
  type ClaimState,
  type ConflictState,
} from '@distral/shared';

const NOW = '2026-12-21T12:00:00.000Z';

describe('reconciliation canonical schemas', () => {
  it('validates entity, observation, evidence, claim, relationship, and conflict records', () => {
    expect(
      EntitySchema.parse({
        id: 'ent_prod_api',
        workspace: 'eng',
        entity_type: 'service',
        canonical_name: 'Production API',
        version: 1,
        created_at: NOW,
        updated_at: NOW,
      }).status,
    ).toBe('active');

    const contentHash = sha256('hello');
    expect(
      ObservationSchema.parse({
        id: 'obs_1',
        workspace: 'eng',
        content_sha256: contentHash,
        intake_mode: 'unstructured_raw',
        raw_payload: { text: 'Migrating to Cloud SQL' },
        source_kind: 'ai_agent',
        actor: 'claude',
        subject: 'alice',
        client: 'claude-desktop',
        recorded_at: NOW,
        status: 'extraction_required',
        pipeline_stage_reached: 'ingested',
      }).status,
    ).toBe('extraction_required');

    expect(
      EvidenceSchema.parse({
        id: 'evd_1',
        workspace: 'eng',
        root_source_hash: contentHash,
        origin_kind: 'primary',
        evidence_kind: 'deployment_event',
        content_sha256: contentHash,
        actor: 'ci',
        subject: 'ci-bot',
        client: 'github-actions',
        recorded_at: NOW,
        integrity_status: 'verified_hash',
      }).origin_kind,
    ).toBe('primary');

    expect(
      ClaimSchema.parse({
        id: 'clm_1',
        workspace: 'eng',
        entity_id: 'ent_prod_api',
        predicate: 'runs_in_production_on',
        predicate_category: 'runtime_state',
        cardinality: 'single_valued',
        value: 'Cloud SQL',
        value_hash: computeValueHash('Cloud SQL'),
        scope_key: canonicalizeScopeKey({ env: 'production' }),
        scope: { env: 'production' },
        state: 'proposed',
        recorded_at: NOW,
        human_locked: false,
        version: 1,
        updated_at: NOW,
      }).scope_key,
    ).toBe('env=production');

    expect(
      RelationshipSchema.parse({
        id: 'rel_1',
        workspace: 'eng',
        from_kind: 'claim',
        from_id: 'clm_2',
        rel_type: 'supersedes',
        to_kind: 'claim',
        to_id: 'clm_1',
        created_by: 'admin',
        recorded_at: NOW,
      }).rel_type,
    ).toBe('supersedes');

    expect(
      ConflictSchema.parse({
        id: 'cnf_1',
        workspace: 'eng',
        conflict_kind: 'contradiction',
        entity_id: 'ent_prod_api',
        predicate: 'runs_in_production_on',
        scope_key: 'env=production',
        claim_ids: ['clm_1', 'clm_2'],
        candidate_entity_ids: [],
        status: 'open',
        created_at: NOW,
        updated_at: NOW,
      }).status,
    ).toBe('open');
  });

  it('rejects invalid predicate names', () => {
    expect(() =>
      ClaimSchema.parse({
        id: 'clm_bad',
        workspace: 'eng',
        entity_id: 'ent_1',
        predicate: 'Runs-On!',
        predicate_category: 'runtime_state',
        cardinality: 'single_valued',
        value: 'pg',
        value_hash: computeValueHash('pg'),
        scope_key: 'global',
        scope: {},
        state: 'proposed',
        recorded_at: NOW,
        human_locked: false,
        version: 1,
        updated_at: NOW,
      }),
    ).toThrow();
  });
});

describe('deterministic canonicalizers and lineage hashing', () => {
  it('produces identical canonical JSON and hashes regardless of key order', () => {
    const a = { b: 1, a: { z: true, y: [1, { d: 4, c: 3 }] }, omitted: undefined };
    const b = { a: { y: [1, { c: 3, d: 4 }], z: true }, b: 1 };
    expect(canonicalizeJson(a)).toBe(canonicalizeJson(b));
    expect(computeValueHash(a)).toBe(computeValueHash(b));
  });

  it('canonicalizes scopes and aliases deterministically', () => {
    expect(canonicalizeScopeKey()).toBe('global');
    expect(canonicalizeScopeKey({})).toBe('global');
    expect(canonicalizeScopeKey({ Region: ' US-Central1 ', env: 'Production' })).toBe(
      'env=production;region=us-central1',
    );
    expect(normalizeAlias('  Production   API  ')).toBe('production api');
  });

  it('inherits parent root_source_hash and fingerprints sourceRef consistently', () => {
    const refHash1 = computeRootSourceHash({
      sourceRef: { type: 'commit', ref: 'ABC1234', url: 'https://example.com/c/abc' },
      contentSha256: sha256('agent 1 summary'),
    });
    const refHash2 = computeRootSourceHash({
      sourceRef: { type: 'commit', ref: 'abc1234', url: 'https://example.com/c/abc' },
      contentSha256: sha256('agent 2 restatement'),
    });
    expect(refHash1).toBe(refHash2);

    const inherited = computeRootSourceHash({
      sourceRef: { type: 'other', ref: 'restatement-99' },
      contentSha256: sha256('different text'),
      parentRootSourceHash: refHash1,
    });
    expect(inherited).toBe(refHash1);

    const fallbackHash = sha256('standalone observation');
    expect(computeRootSourceHash({ contentSha256: fallbackHash })).toBe(fallbackHash);
  });
});

describe('independent claim and conflict state machines', () => {
  it('enforces every allowed and disallowed claim state transition', () => {
    const allStates = Object.keys(CLAIM_STATE_TRANSITIONS) as ClaimState[];
    for (const from of allStates) {
      const allowed = CLAIM_STATE_TRANSITIONS[from];
      for (const to of allStates) {
        expect(canTransitionClaimState(from, to)).toBe(allowed.includes(to));
        if (allowed.includes(to)) {
          expect(() => assertValidClaimTransition(from, to)).not.toThrow();
        } else {
          expect(() => assertValidClaimTransition(from, to)).toThrow(InvalidStateTransitionError);
        }
      }
    }
  });

  it('blocks non-human supersession or obsolescence of human-locked claims', () => {
    expect(() =>
      assertValidClaimTransition('verified', 'superseded', { humanLocked: true, isHuman: false }),
    ).toThrow(HumanLockViolationError);
    expect(() =>
      assertValidClaimTransition('verified', 'obsolete', { humanLocked: true, isHuman: false }),
    ).toThrow(HumanLockViolationError);
    // Disputing a locked claim is still allowed so uncertainty stays visible.
    expect(() =>
      assertValidClaimTransition('verified', 'disputed', { humanLocked: true, isHuman: false }),
    ).not.toThrow();
    // Humans may supersede or retire locked claims.
    expect(() =>
      assertValidClaimTransition('verified', 'superseded', { humanLocked: true, isHuman: true }),
    ).not.toThrow();
    expect(() =>
      assertValidClaimTransition('verified', 'obsolete', { humanLocked: true, isHuman: true }),
    ).not.toThrow();
  });

  it('enforces every allowed and disallowed conflict state transition', () => {
    const allStates = Object.keys(CONFLICT_STATE_TRANSITIONS) as ConflictState[];
    for (const from of allStates) {
      const allowed = CONFLICT_STATE_TRANSITIONS[from];
      for (const to of allStates) {
        expect(canTransitionConflictState(from, to)).toBe(allowed.includes(to));
        if (allowed.includes(to)) {
          expect(() => assertValidConflictTransition(from, to)).not.toThrow();
        } else {
          expect(() => assertValidConflictTransition(from, to)).toThrow(InvalidStateTransitionError);
        }
      }
    }
  });
});
