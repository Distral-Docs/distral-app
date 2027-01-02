import { z } from 'zod';

export const PageTypeSchema = z.enum([
  'architecture',
  'decision',
  'spec',
  'guide',
  'runbook',
  'note',
  'reference',
  'index',
]);
export type PageType = z.infer<typeof PageTypeSchema>;

export const PageStatusSchema = z.enum(['draft', 'active', 'superseded', 'archived']);
export type PageStatus = z.infer<typeof PageStatusSchema>;

/** The top folder of a page: `wiki/` for the team, `docs/` for developer documentation. */
export const PageZoneSchema = z.enum(['wiki', 'docs']);
export type PageZone = z.infer<typeof PageZoneSchema>;

/** `public` pages are published without sign-in when the server has public docs on. */
export const PageVisibilitySchema = z.enum(['private', 'public']);
export type PageVisibility = z.infer<typeof PageVisibilitySchema>;

export const HttpMethodSchema = z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']);

/** What a page documents: an operation of an OpenAPI file under `docs/`, and where it goes in the public docs. */
export const DevDocsMetadataSchema = z.object({
  section: z.string().min(1).max(120).optional(),
  version: z.string().min(1).max(64).optional(),
  /** `false` leaves a public page out of /llms.txt. */
  llms_include: z.boolean().optional(),
  spec_source: z.string().min(1).max(260).optional(),
  operation_id: z.string().min(1).max(200).optional(),
  method: HttpMethodSchema.optional(),
  path: z.string().min(1).max(260).optional(),
});
export type DevDocsMetadata = z.infer<typeof DevDocsMetadataSchema>;

/** `_schema/api-navigation.yaml`: the title and the order of the public docs. */
export const ApiNavigationSchema = z.object({
  title: z.string().min(1).max(120).optional(),
  description: z.string().max(400).optional(),
  groups: z
    .array(z.object({ title: z.string().min(1).max(120), pages: z.array(z.string().min(1).max(260)).default([]) }))
    .default([]),
});
export type ApiNavigation = z.infer<typeof ApiNavigationSchema>;

export const SourceRefSchema = z.object({
  type: z.enum(['linear_issue', 'pr', 'url', 'raw_capture', 'commit', 'other']),
  ref: z.string().min(1),
  title: z.string().min(1).optional(),
  url: z.string().url().optional(),
});
export type SourceRef = z.infer<typeof SourceRefSchema>;

export const SupersededDecisionSchema = z.object({
  date: z.string().min(1),
  replaced: z.string().min(1),
  with: z.string().min(1),
  rationale: z.string().min(1).optional(),
  source: z.string().min(1).optional(),
});
export type SupersededDecision = z.infer<typeof SupersededDecisionSchema>;

export const ActorAttributionSchema = z.object({
  actor: z.string().min(1),
  client: z.string().min(1),
  task_ref: z.string().min(1).optional(),
});
export type ActorAttribution = z.infer<typeof ActorAttributionSchema>;

export const PageIdSchema = z
  .string()
  .regex(/^dst_[a-z0-9][a-z0-9_-]{2,80}$/, 'Page ID must match ^dst_[a-z0-9][a-z0-9_-]{2,80}$');

/** A typed property value on a page: plain scalars or a list of strings. */
export const PropertyValueSchema = z.union([z.string(), z.number(), z.boolean(), z.array(z.string())]);
export type PropertyValue = z.infer<typeof PropertyValueSchema>;

export const RelationNameSchema = z
  .string()
  .regex(/^[a-z][a-z0-9_]{0,40}$/, 'Relation names are lower_snake_case, e.g. depends_on');

/** A typed edge from this page to another page, e.g. { rel: depends_on, to: wiki/auth/tokens.md }. */
export const TypedRelationSchema = z.object({
  rel: RelationNameSchema,
  to: z.string().min(1),
});
export type TypedRelation = z.infer<typeof TypedRelationSchema>;

export const CodePathPatternSchema = z.string().trim().min(1).max(260);

export const AutoSyncModeSchema = z.enum(['off', 'propose', 'direct_when_in_scope']);
export type AutoSyncMode = z.infer<typeof AutoSyncModeSchema>;

export const PageFrontmatterSchema = z.object({
  id: PageIdSchema,
  title: z.string().min(1).max(200),
  workspace: z.string().min(1).max(64).default('default'),
  page_type: PageTypeSchema.default('note'),
  status: PageStatusSchema.default('active'),
  tags: z.array(z.string().min(1)).default([]),
  created_at: z.string().datetime(),
  updated_at: z.string().datetime(),
  sources: z.array(SourceRefSchema).default([]),
  related: z.array(z.string().min(1)).default([]),
  code_paths: z.array(CodePathPatternSchema).default([]),
  supersedes: z.array(z.string().min(1)).default([]),
  superseded_by: z.string().min(1).nullable().default(null),
  superseded_decisions: z.array(SupersededDecisionSchema).default([]),
  properties: z.record(z.string(), PropertyValueSchema).default({}),
  relations: z.array(TypedRelationSchema).default([]),
  verified_at: z.string().datetime().optional(),
  verified_by: z.string().min(1).max(120).optional(),
  review_interval_days: z.number().int().min(1).max(3650).optional(),
  visibility: PageVisibilitySchema.optional(),
  dev_docs: DevDocsMetadataSchema.optional(),
  last_modified_by: ActorAttributionSchema.optional(),
  /** Set only on pages in the trash: when, by whom, and from which path. */
  deleted_at: z.string().datetime().optional(),
  deleted_by: z.string().min(1).max(200).optional(),
  deleted_from: z.string().min(1).optional(),
});
export type PageFrontmatter = z.infer<typeof PageFrontmatterSchema>;

export const AuthorizationBasisSchema = z.discriminatedUnion('mode', [
  z.object({
    mode: z.literal('user_directed'),
    user_intent_summary: z
      .string()
      .trim()
      .min(3, 'user_intent_summary must describe the explicit user instruction'),
  }),
  z.object({
    mode: z.literal('scoped_task_policy'),
    policy_id: z.string().min(1),
    task_ref: z.string().min(1),
  }),
]);
export type AuthorizationBasis = z.infer<typeof AuthorizationBasisSchema>;

export const ScopedTaskPolicySchema = z.object({
  id: z.string().min(1),
  description: z.string().min(1),
  enabled: z.boolean().default(true),
  allowed_workspaces: z.array(z.string().min(1)).min(1),
  allowed_operations: z
    .array(z.enum(['create', 'update', 'link', 'supersede', 'move', 'delete']))
    .min(1),
});
export type ScopedTaskPolicy = z.infer<typeof ScopedTaskPolicySchema>;

export const WorkspacePolicySchema = z.object({
  version: z.number().int().positive(),
  default_workspace: z.string().min(1).default('default'),
  allow_raw_capture: z.boolean().default(false),
  require_mutation_intent: z.boolean().default(true),
  enforce_human_locks: z.boolean().default(true),
  default_review_interval_days: z.number().int().min(1).max(3650).default(60),
  auto_sync_mode: AutoSyncModeSchema.default('direct_when_in_scope'),
  scoped_task_policies: z.array(ScopedTaskPolicySchema).default([]),
  allowed_page_types: z.array(PageTypeSchema).default([
    'architecture',
    'decision',
    'spec',
    'guide',
    'runbook',
    'note',
    'reference',
    'index',
  ]),
  reconciliation: z
    .object({
      auto_create_entity_pages: z.boolean().default(false),
      auto_verify_on_corroboration: z.boolean().default(false),
    })
    .default({
      auto_create_entity_pages: false,
      auto_verify_on_corroboration: false,
    }),
});
export type WorkspacePolicy = z.infer<typeof WorkspacePolicySchema>;

export const TaxonomySchema = z.object({
  version: z.number().int().positive(),
  workspaces: z
    .array(
      z.object({
        slug: z.string().min(1),
        name: z.string().min(1),
        description: z.string().optional(),
      }),
    )
    .default([]),
  naming_conventions: z.record(z.string(), z.string()).default({}),
  tags: z.array(z.string()).default([]),
});
export type Taxonomy = z.infer<typeof TaxonomySchema>;

const PropertyNameSchema = z.string().regex(/^[a-z][a-z0-9_]{0,40}$/, 'Property names are lower_snake_case');

export const PropertyDefinitionSchema = z.object({
  type: z.enum(['string', 'number', 'boolean', 'date', 'enum', 'string_list', 'page_ref']),
  description: z.string().optional(),
  values: z.array(z.string().min(1)).optional(),
});
export type PropertyDefinition = z.infer<typeof PropertyDefinitionSchema>;

const TypeRefSchema = z.union([PageTypeSchema, z.literal('*')]);

export const OntologyTypeSchema = z.object({
  description: z.string().optional(),
  properties: z.record(PropertyNameSchema, PropertyDefinitionSchema).default({}),
  required_properties: z.array(PropertyNameSchema).default([]),
  /** When false, properties not declared above are rejected. */
  additional_properties: z.boolean().default(true),
  /** Headings (any level) the page body must contain, matched case-insensitively. */
  required_sections: z.array(z.string().min(1)).default([]),
});
export type OntologyType = z.infer<typeof OntologyTypeSchema>;

export const OntologyRelationSchema = z.object({
  description: z.string().optional(),
  from: z.array(TypeRefSchema).min(1).default(['*']),
  to: z.array(TypeRefSchema).min(1).default(['*']),
  /** Name of the reverse relation, shown on the target page (informational). */
  inverse: RelationNameSchema.optional(),
  /** Most edges of this relation one page may have. */
  max: z.number().int().positive().optional(),
});
export type OntologyRelation = z.infer<typeof OntologyRelationSchema>;

/** _schema/ontology.yaml: the typed vocabulary every writer (human, chatbot or coding agent) shares. */
export const OntologySchema = z.object({
  version: z.number().int().positive(),
  /** reject: a write that breaks the ontology fails with the issues listed. warn: it commits and returns them. */
  enforcement: z.enum(['reject', 'warn']).default('reject'),
  types: z.partialRecord(PageTypeSchema, OntologyTypeSchema).default({}),
  relations: z.record(RelationNameSchema, OntologyRelationSchema).default({}),
});
export type Ontology = z.infer<typeof OntologySchema>;

/**
 * `admin` manages access tokens and `evidence:operational` allows CI/CD or deploy
 * integrations to auto-verify operational claims (runtime state, health, code facts).
 * Neither scope is ever granted through OAuth: only the local admin's password sign-in
 * and operator-minted PATs can carry them.
 */
export const ScopeSchema = z.enum([
  'knowledge:read',
  'knowledge:write',
  'raw:write',
  'evidence:operational',
  'admin',
]);
export type Scope = z.infer<typeof ScopeSchema>;

export const UserRoleSchema = z.enum(['owner', 'admin', 'editor', 'viewer']);
export type UserRole = z.infer<typeof UserRoleSchema>;

export interface AuthPrincipal {
  subject: string;
  clientId: string;
  /** What the app called itself when it registered, e.g. "Gemini CLI". For display only: apps choose it. */
  clientName?: string;
  scopes: Scope[];
  /** Workspaces this credential may read. `*` means all. */
  workspaces: string[];
  /**
   * Workspaces this credential may write. When absent, the same as
   * `workspaces` (the behaviour before per-workspace grants existed).
   */
  writeWorkspaces?: string[];
  /** Set when the credential belongs to a known user (see the users table). */
  userId?: string;
  role?: UserRole;
  authType: 'oauth' | 'pat';
  taskPolicyId?: string;
  /** The snapshot this credential reads, and the only thing it can read. Such a credential never writes. */
  pinnedSnapshotId?: string;
  actorType?: 'agent' | 'human';
  /** When an OAuth access token was issued, in seconds. */
  issuedAt?: number;
  /**
   * Set for credentials that may only suggest changes (an extension granted
   * pages:propose but not pages:write): direct writes are refused, proposals allowed.
   */
  proposeOnly?: boolean;
}
