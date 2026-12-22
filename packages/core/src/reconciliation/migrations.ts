import type { Migration } from '../migrations.js';

/** Schema history for reconciliation in state.db. Append only; see migrations.ts. */
export const RECONCILIATION_MIGRATIONS: readonly Migration[] = [
  {
    version: 1,
    name: 'baseline reconciliation canonical model',
    up: (db) =>
      db.exec(`
        CREATE TABLE IF NOT EXISTS rec_entities (
          id TEXT PRIMARY KEY,
          workspace TEXT NOT NULL,
          entity_type TEXT NOT NULL CHECK (entity_type IN (
            'project', 'repository', 'service', 'database', 'infrastructure',
            'person', 'organization', 'decision', 'requirement', 'document'
          )),
          canonical_name TEXT NOT NULL,
          external_key TEXT,
          description TEXT NOT NULL DEFAULT '',
          wiki_page_path TEXT,
          metadata_json TEXT NOT NULL DEFAULT '{}',
          status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'merged', 'archived')),
          merged_into_entity_id TEXT REFERENCES rec_entities(id),
          version INTEGER NOT NULL DEFAULT 1,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );

        CREATE UNIQUE INDEX IF NOT EXISTS idx_rec_entities_ext_key
          ON rec_entities(workspace, external_key)
          WHERE external_key IS NOT NULL;
        CREATE INDEX IF NOT EXISTS idx_rec_entities_ws_type
          ON rec_entities(workspace, entity_type, status);
        CREATE INDEX IF NOT EXISTS idx_rec_entities_wiki_path
          ON rec_entities(wiki_page_path)
          WHERE wiki_page_path IS NOT NULL;

        CREATE TABLE IF NOT EXISTS rec_entity_aliases (
          id TEXT PRIMARY KEY,
          workspace TEXT NOT NULL,
          entity_id TEXT NOT NULL REFERENCES rec_entities(id) ON DELETE CASCADE,
          alias TEXT NOT NULL,
          alias_norm TEXT NOT NULL,
          alias_kind TEXT NOT NULL CHECK (alias_kind IN (
            'name', 'slug', 'repo_url', 'service_id', 'k8s_ref', 'custom'
          )),
          confidence_source TEXT NOT NULL,
          created_at TEXT NOT NULL
        );

        -- Intentionally NON-unique on alias_norm so ambiguous aliases across entities are detectable.
        CREATE INDEX IF NOT EXISTS idx_rec_aliases_lookup
          ON rec_entity_aliases(workspace, alias_norm);
        CREATE INDEX IF NOT EXISTS idx_rec_aliases_entity
          ON rec_entity_aliases(workspace, entity_id);

        CREATE TABLE IF NOT EXISTS rec_observations (
          id TEXT PRIMARY KEY,
          workspace TEXT NOT NULL,
          idempotency_key TEXT,
          content_sha256 TEXT NOT NULL,
          intake_mode TEXT NOT NULL CHECK (intake_mode IN ('structured', 'unstructured_raw', 'hybrid')),
          raw_payload_json TEXT NOT NULL,
          blob_ref TEXT,
          source_kind TEXT NOT NULL CHECK (source_kind IN (
            'mcp_client', 'ai_agent', 'human', 'git', 'external_integration', 'document'
          )),
          actor TEXT NOT NULL,
          subject TEXT NOT NULL,
          client TEXT NOT NULL,
          observed_at TEXT,
          recorded_at TEXT NOT NULL,
          status TEXT NOT NULL CHECK (status IN (
            'ingested', 'extraction_required', 'normalized', 'reconciled', 'needs_clarification', 'failed'
          )),
          pipeline_stage_reached TEXT NOT NULL CHECK (pipeline_stage_reached IN (
            'ingested', 'normalized', 'entity_resolved', 'claim_matched',
            'evidence_evaluated', 'conflict_resolved', 'projected'
          )),
          result_json TEXT
        );

        CREATE UNIQUE INDEX IF NOT EXISTS idx_rec_observations_idempotency
          ON rec_observations(workspace, client, idempotency_key)
          WHERE idempotency_key IS NOT NULL;
        CREATE INDEX IF NOT EXISTS idx_rec_observations_ws_status
          ON rec_observations(workspace, status, recorded_at DESC);

        CREATE TABLE IF NOT EXISTS rec_evidence (
          id TEXT PRIMARY KEY,
          workspace TEXT NOT NULL,
          observation_id TEXT REFERENCES rec_observations(id),
          derived_from_evidence_id TEXT REFERENCES rec_evidence(id),
          root_source_hash TEXT NOT NULL,
          origin_kind TEXT NOT NULL CHECK (origin_kind IN (
            'primary', 'secondary', 'derived', 'agent_restatement'
          )),
          evidence_kind TEXT NOT NULL CHECK (evidence_kind IN (
            'agent_observation', 'human_confirmation', 'git_commit', 'pull_request',
            'deployment_event', 'monitoring_event', 'document', 'external_integration', 'api_response'
          )),
          source_ref_json TEXT,
          excerpt TEXT NOT NULL DEFAULT '',
          content_sha256 TEXT NOT NULL,
          actor TEXT NOT NULL,
          subject TEXT NOT NULL,
          client TEXT NOT NULL,
          occurred_at TEXT,
          recorded_at TEXT NOT NULL,
          integrity_status TEXT NOT NULL CHECK (integrity_status IN ('verified_hash', 'signed', 'unverified')),
          dimensions_json TEXT
        );

        CREATE INDEX IF NOT EXISTS idx_rec_evidence_root_hash
          ON rec_evidence(workspace, root_source_hash);
        CREATE INDEX IF NOT EXISTS idx_rec_evidence_obs
          ON rec_evidence(workspace, observation_id)
          WHERE observation_id IS NOT NULL;

        CREATE TABLE IF NOT EXISTS rec_claims (
          id TEXT PRIMARY KEY,
          workspace TEXT NOT NULL,
          entity_id TEXT NOT NULL REFERENCES rec_entities(id),
          predicate TEXT NOT NULL,
          predicate_category TEXT NOT NULL CHECK (predicate_category IN (
            'runtime_state', 'code_fact', 'decision', 'ownership',
            'architecture', 'health', 'requirement', 'general'
          )),
          cardinality TEXT NOT NULL CHECK (cardinality IN ('single_valued', 'multi_valued')),
          value_json TEXT NOT NULL,
          value_hash TEXT NOT NULL,
          scope_key TEXT NOT NULL,
          scope_json TEXT NOT NULL DEFAULT '{}',
          state TEXT NOT NULL CHECK (state IN (
            'proposed', 'verified', 'disputed', 'superseded', 'obsolete', 'unknown'
          )),
          valid_from TEXT,
          valid_until TEXT,
          recorded_at TEXT NOT NULL,
          superseded_at TEXT,
          superseded_by_claim_id TEXT REFERENCES rec_claims(id),
          human_locked INTEGER NOT NULL DEFAULT 0 CHECK (human_locked IN (0, 1)),
          locked_by TEXT,
          locked_at TEXT,
          lock_reason TEXT,
          verified_by TEXT,
          verified_at TEXT,
          version INTEGER NOT NULL DEFAULT 1,
          updated_at TEXT NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_rec_claims_match
          ON rec_claims(workspace, entity_id, predicate, scope_key, state);
        CREATE INDEX IF NOT EXISTS idx_rec_claims_temporal
          ON rec_claims(workspace, valid_from, valid_until);
        CREATE INDEX IF NOT EXISTS idx_rec_claims_recorded
          ON rec_claims(workspace, recorded_at);

        CREATE TABLE IF NOT EXISTS rec_claim_evidence (
          claim_id TEXT NOT NULL REFERENCES rec_claims(id) ON DELETE CASCADE,
          evidence_id TEXT NOT NULL REFERENCES rec_evidence(id),
          stance TEXT NOT NULL CHECK (stance IN ('supports', 'contradicts', 'contextualizes')),
          evaluation_json TEXT,
          linked_at TEXT NOT NULL,
          PRIMARY KEY (claim_id, evidence_id, stance)
        );

        CREATE INDEX IF NOT EXISTS idx_rec_claim_evidence_evidence
          ON rec_claim_evidence(evidence_id);

        CREATE TABLE IF NOT EXISTS rec_relationships (
          id TEXT PRIMARY KEY,
          workspace TEXT NOT NULL,
          from_kind TEXT NOT NULL CHECK (from_kind IN ('entity', 'claim')),
          from_id TEXT NOT NULL,
          rel_type TEXT NOT NULL CHECK (rel_type IN (
            'supports', 'contradicts', 'supersedes', 'derived_from',
            'depends_on', 'refines', 'duplicates', 'related_to'
          )),
          to_kind TEXT NOT NULL CHECK (to_kind IN ('entity', 'claim')),
          to_id TEXT NOT NULL,
          rationale TEXT NOT NULL DEFAULT '',
          created_by TEXT NOT NULL,
          recorded_at TEXT NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_rec_rel_from
          ON rec_relationships(workspace, from_kind, from_id);
        CREATE INDEX IF NOT EXISTS idx_rec_rel_to
          ON rec_relationships(workspace, to_kind, to_id);

        CREATE TABLE IF NOT EXISTS rec_conflicts (
          id TEXT PRIMARY KEY,
          workspace TEXT NOT NULL,
          conflict_kind TEXT NOT NULL CHECK (conflict_kind IN (
            'contradiction', 'ambiguous_entity', 'human_lock_blocked', 'temporal_overlap'
          )),
          entity_id TEXT,
          predicate TEXT,
          scope_key TEXT,
          claim_ids_json TEXT NOT NULL DEFAULT '[]',
          candidate_entity_ids_json TEXT NOT NULL DEFAULT '[]',
          status TEXT NOT NULL CHECK (status IN (
            'open', 'under_review', 'resolved', 'dismissed', 'reopened'
          )),
          policy_id TEXT,
          proposal_id TEXT,
          resolution_summary TEXT,
          resolved_by TEXT,
          resolved_at TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_rec_conflicts_open
          ON rec_conflicts(workspace, status, created_at DESC);

        CREATE TABLE IF NOT EXISTS rec_events (
          seq INTEGER PRIMARY KEY AUTOINCREMENT,
          id TEXT UNIQUE NOT NULL,
          workspace TEXT NOT NULL,
          event_type TEXT NOT NULL CHECK (event_type IN (
            'observation_ingested', 'observation_progressed',
            'entity_created', 'entity_updated', 'entity_merged', 'entity_resolved',
            'claim_created', 'claim_deduped', 'evidence_attached',
            'claim_state_changed', 'claim_superseded', 'claim_locked', 'claim_unlocked',
            'conflict_opened', 'conflict_state_changed', 'conflict_resolved',
            'relationship_created', 'projection_queued', 'projection_synced'
          )),
          entity_id TEXT,
          claim_id TEXT,
          observation_id TEXT,
          conflict_id TEXT,
          policy_id TEXT,
          from_state TEXT,
          to_state TEXT,
          actor TEXT NOT NULL,
          subject TEXT NOT NULL,
          client TEXT NOT NULL,
          snapshot_json TEXT,
          details_json TEXT NOT NULL DEFAULT '{}',
          recorded_at TEXT NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_rec_events_claim_seq
          ON rec_events(workspace, claim_id, seq);
        CREATE INDEX IF NOT EXISTS idx_rec_events_time
          ON rec_events(workspace, recorded_at, seq);

        CREATE TABLE IF NOT EXISTS rec_outbox (
          id TEXT PRIMARY KEY,
          workspace TEXT NOT NULL,
          event_kind TEXT NOT NULL,
          target_id TEXT NOT NULL,
          payload_json TEXT NOT NULL DEFAULT '{}',
          status TEXT NOT NULL CHECK (status IN ('pending', 'processing', 'done', 'failed')),
          attempts INTEGER NOT NULL DEFAULT 0,
          next_attempt_at TEXT NOT NULL,
          last_error TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_rec_outbox_pending
          ON rec_outbox(status, next_attempt_at);
      `),
  },
];
