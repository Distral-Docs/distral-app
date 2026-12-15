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
  supersedes: z.array(z.string().min(1)).default([]),
  superseded_by: z.string().min(1).nullable().default(null),
  superseded_decisions: z.array(SupersededDecisionSchema).default([]),
  last_modified_by: ActorAttributionSchema.optional(),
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
  allowed_operations: z.array(z.enum(['create', 'update', 'link', 'supersede'])).min(1),
});
export type ScopedTaskPolicy = z.infer<typeof ScopedTaskPolicySchema>;

export const WorkspacePolicySchema = z.object({
  version: z.number().int().positive(),
  default_workspace: z.string().min(1).default('default'),
  allow_raw_capture: z.boolean().default(false),
  require_mutation_intent: z.boolean().default(true),
  enforce_human_locks: z.boolean().default(true),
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

export const ScopeSchema = z.enum(['knowledge:read', 'knowledge:write', 'raw:write']);
export type Scope = z.infer<typeof ScopeSchema>;

export interface AuthPrincipal {
  subject: string;
  clientId: string;
  scopes: Scope[];
  workspaces: string[];
  authType: 'oauth' | 'pat';
  taskPolicyId?: string;
  actorType?: 'agent' | 'human';
}
