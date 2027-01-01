import { z } from 'zod';
import {
  AuthorizationBasisSchema,
  CodePathPatternSchema,
  DevDocsMetadataSchema,
  PageIdSchema,
  PageStatusSchema,
  PageTypeSchema,
  PageVisibilitySchema,
  PageZoneSchema,
  PropertyValueSchema,
  SourceRefSchema,
  SupersededDecisionSchema,
  TypedRelationSchema,
} from './schemas.js';

export const LlmAssistProviderNameSchema = z.enum([
  'none',
  'ollama',
  'openai_compatible',
  'anthropic',
  'gemini',
]);
export type LlmAssistProviderName = z.infer<typeof LlmAssistProviderNameSchema>;

export const ProviderMetadataSchema = z.object({
  mode: z.enum(['deterministic', 'llm_assisted']),
  provider: LlmAssistProviderNameSchema.optional(),
  model: z.string().optional(),
  data_flow_disclosure: z.string(),
});
export type ProviderMetadata = z.infer<typeof ProviderMetadataSchema>;

export const ChangeOperationSchema = z.discriminatedUnion('operation', [
  z.object({
    operation: z.literal('create'),
    page_path: z.string().min(1),
    page_id: PageIdSchema.optional(),
    title: z.string().min(1).max(200),
    workspace: z.string().min(1).optional(),
    page_type: PageTypeSchema.default('note'),
    status: PageStatusSchema.default('active'),
    tags: z.array(z.string().min(1)).default([]),
    content_markdown: z.string().min(1),
    sources: z.array(SourceRefSchema).default([]),
    related: z.array(z.string().min(1)).default([]),
    code_paths: z.array(CodePathPatternSchema).optional(),
    properties: z.record(z.string(), PropertyValueSchema).optional(),
    relations: z.array(TypedRelationSchema).optional(),
    zone: PageZoneSchema.optional(),
    visibility: PageVisibilitySchema.optional(),
    dev_docs: DevDocsMetadataSchema.optional(),
    actor: z.string().min(1),
    client: z.string().min(1),
    authorization_basis: AuthorizationBasisSchema,
    change_summary: z.string().min(1).optional(),
  }),
  z.object({
    operation: z.literal('update'),
    page_path: z.string().min(1),
    expected_revision: z.string().min(7).optional(),
    expected_content_hash: z.string().min(16).optional(),
    title: z.string().min(1).max(200).optional(),
    page_type: PageTypeSchema.optional(),
    status: PageStatusSchema.optional(),
    tags: z.array(z.string().min(1)).optional(),
    content_markdown: z.string().min(1),
    sources: z.array(SourceRefSchema).default([]),
    append_sources: z.boolean().default(true),
    related: z.array(z.string().min(1)).optional(),
    code_paths: z.array(CodePathPatternSchema).optional(),
    properties: z.record(z.string(), PropertyValueSchema).optional(),
    relations: z.array(TypedRelationSchema).optional(),
    zone: PageZoneSchema.optional(),
    visibility: PageVisibilitySchema.optional(),
    dev_docs: DevDocsMetadataSchema.optional(),
    superseded_decisions: z.array(SupersededDecisionSchema).default([]),
    actor: z.string().min(1),
    client: z.string().min(1),
    authorization_basis: AuthorizationBasisSchema,
    change_summary: z.string().min(1).optional(),
  }),
  z.object({
    operation: z.literal('link'),
    action: z.enum(['link', 'unlink']).default('link'),
    source_path: z.string().min(1),
    target_path: z.string().min(1),
    expected_revision: z.string().min(7).optional(),
    expected_content_hash: z.string().min(16).optional(),
    sources: z.array(SourceRefSchema).default([]),
    actor: z.string().min(1),
    client: z.string().min(1),
    authorization_basis: AuthorizationBasisSchema,
  }),
  z.object({
    operation: z.literal('supersede'),
    source_path: z.string().min(1),
    target_path: z.string().min(1),
    expected_revision: z.string().min(7).optional(),
    expected_content_hash: z.string().min(16).optional(),
    target_expected_revision: z.string().min(7).optional(),
    target_expected_content_hash: z.string().min(16).optional(),
    decision_summary: z.string().optional(),
    rationale: z.string().optional(),
    sources: z.array(SourceRefSchema).default([]),
    actor: z.string().min(1),
    client: z.string().min(1),
    authorization_basis: AuthorizationBasisSchema,
  }),
]);
export type ChangeOperation = z.infer<typeof ChangeOperationSchema>;

export const RoutingCandidateSchema = z.object({
  page_path: z.string(),
  page_id: z.string(),
  title: z.string(),
  workspace: z.string(),
  score: z.number(),
  match_reasons: z.array(z.string()),
  current_revision: z.string(),
  current_content_hash: z.string(),
});
export type RoutingCandidate = z.infer<typeof RoutingCandidateSchema>;

export const RoutingSuggestionSchema = z.object({
  recommended_action: z.enum(['update_existing', 'review_overlap', 'create_new']),
  suggested_new_path: z.string(),
  workspace: z.string(),
  candidates: z.array(RoutingCandidateSchema),
});
export type RoutingSuggestion = z.infer<typeof RoutingSuggestionSchema>;

export const ConflictHunkSchema = z.object({
  section_heading: z.string(),
  reason: z.enum(['overlapping_section_edit', 'human_lock_violation']),
  base_content: z.string(),
  current_content: z.string(),
  incoming_content: z.string(),
});
export type ConflictHunk = z.infer<typeof ConflictHunkSchema>;

export const MergeNoteSchema = z.object({
  section_heading: z.string(),
  kind: z.enum(['kept_both_insertions', 'heading_renamed']),
  detail: z.string(),
});
export type MergeNote = z.infer<typeof MergeNoteSchema>;

export const ReconciliationResultSchema = z.object({
  status: z.enum(['clean_merge', 'conflicts_detected']),
  base_revision: z.string(),
  current_revision: z.string(),
  proposed_markdown: z.string(),
  unified_diff: z.string(),
  conflicts: z.array(ConflictHunkSchema),
  /** Non-conflicting decisions a reviewer may want to check (e.g. both insertions kept). */
  merge_notes: z.array(MergeNoteSchema).optional(),
  derived_mermaid_diagram: z.string().optional(),
  provider_metadata: ProviderMetadataSchema,
});
export type ReconciliationResult = z.infer<typeof ReconciliationResultSchema>;

export const ProposalStatusSchema = z.enum(['pending_review', 'approved', 'rejected']);
export type ProposalStatus = z.infer<typeof ProposalStatusSchema>;

export const ChangeProposalSchema = z.object({
  id: z.string(),
  status: ProposalStatusSchema,
  operation: z.enum(['create', 'update', 'link', 'supersede']),
  workspace: z.string(),
  target_path: z.string(),
  base_revision: z.string().nullable(),
  base_content_hash: z.string().nullable(),
  proposed_title: z.string(),
  proposed_markdown: z.string(),
  unified_diff: z.string(),
  conflicts: z.array(ConflictHunkSchema),
  derived_mermaid_diagram: z.string().nullable().default(null),
  routing_suggestion: RoutingSuggestionSchema.nullable().default(null),
  provider_metadata: ProviderMetadataSchema,
  payload: ChangeOperationSchema,
  created_at: z.string(),
  created_by: z.string(),
  resolved_at: z.string().nullable().default(null),
  resolved_by: z.string().nullable().default(null),
  resolution_note: z.string().nullable().default(null),
  committed_revision: z.string().nullable().default(null),
});
export type ChangeProposal = z.infer<typeof ChangeProposalSchema>;
