import YAML from 'yaml';
import { z } from 'zod';
import { NotFoundError, ValidationError, type AuthPrincipal, type PageFrontmatter } from '@distral/shared';
import type { GitKnowledgeStore } from './git-store.js';

export const ReadPolicyRuleSchema = z.object({
  id: z.string().min(1).max(120),
  description: z.string().max(400).optional(),
  effect: z.enum(['allow', 'deny']).default('deny'),
  /** Match specific actors/roles/subjects/clients/tags/zones/paths. All present fields must match. */
  match: z
    .object({
      roles: z.array(z.string().min(1)).optional(),
      subjects: z.array(z.string().min(1)).optional(),
      actor_types: z.array(z.enum(['agent', 'human'])).optional(),
      client_prefixes: z.array(z.string().min(1)).optional(),
      workspaces: z.array(z.string().min(1)).optional(),
      zones: z.array(z.enum(['wiki', 'docs'])).optional(),
      statuses: z.array(z.string().min(1)).optional(),
      tags: z.array(z.string().min(1)).optional(),
      path_prefixes: z.array(z.string().min(1)).optional(),
      /** Require that the page has `visibility === 'public'`. */
      visibility: z.enum(['private', 'public']).optional(),
      /** Require that the page's frontmatter property equals one of the values. */
      properties: z.record(z.string(), z.array(z.union([z.string(), z.number(), z.boolean()]))).optional(),
    })
    .default({}),
});

export const ReadPolicyDocumentSchema = z.object({
  version: z.literal(1).default(1),
  /** When true, only allow rules permit access if any allow rule is defined. */
  default_effect: z.enum(['allow', 'deny']).default('allow'),
  rules: z.array(ReadPolicyRuleSchema).default([]),
});

export type ReadPolicyRule = z.infer<typeof ReadPolicyRuleSchema>;
export type ReadPolicyDocument = z.infer<typeof ReadPolicyDocumentSchema>;

export interface ReadPolicyDecision {
  allowed: boolean;
  policy_id?: string;
  violated_rule?: string;
}

const POLICY_PATHS = ['.distral/policies.yaml', '_schema/read-policies.yaml'] as const;

export async function loadReadPolicy(store: GitKnowledgeStore): Promise<ReadPolicyDocument | null> {
  for (const rel of POLICY_PATHS) {
    try {
      const raw = await store.readRawRepoFile(rel);
      const parsed = ReadPolicyDocumentSchema.safeParse(YAML.parse(raw));
      if (!parsed.success) {
        throw new ValidationError(`Invalid ${rel}`, { issues: parsed.error.issues });
      }
      return parsed.data;
    } catch (err) {
      if (err instanceof NotFoundError) continue;
      throw err;
    }
  }
  return null;
}

function matchesRule(
  rule: ReadPolicyRule,
  principal: AuthPrincipal,
  page: {
    page_path: string;
    workspace: string;
    zone?: 'wiki' | 'docs';
    status?: string;
    visibility?: 'private' | 'public';
    tags?: string[];
    properties?: PageFrontmatter['properties'];
  },
): boolean {
  const m = rule.match;
  if (m.roles?.length && (!principal.role || !m.roles.includes(principal.role))) return false;
  if (m.subjects?.length && !m.subjects.includes(principal.subject)) return false;
  if (m.actor_types?.length && !m.actor_types.includes(principal.actorType ?? 'agent')) return false;
  if (m.client_prefixes?.length && !m.client_prefixes.some((p) => principal.clientId.startsWith(p))) return false;
  if (m.workspaces?.length && !m.workspaces.includes('*') && !m.workspaces.includes(page.workspace)) return false;
  if (m.zones?.length) {
    const zone = page.zone ?? (page.page_path.startsWith('docs/') ? 'docs' : 'wiki');
    if (!m.zones.includes(zone)) return false;
  }
  if (m.statuses?.length && (!page.status || !m.statuses.includes(page.status))) return false;
  if (m.visibility && (page.visibility ?? 'private') !== m.visibility) return false;
  if (m.tags?.length) {
    const pageTags = new Set(page.tags ?? []);
    if (!m.tags.some((t) => pageTags.has(t))) return false;
  }
  if (m.path_prefixes?.length && !m.path_prefixes.some((p) => page.page_path.startsWith(p))) return false;
  if (m.properties) {
    const props = page.properties ?? {};
    for (const [k, allowedVals] of Object.entries(m.properties)) {
      const val = props[k];
      if (Array.isArray(val)) {
        if (!val.some((item) => allowedVals.includes(item))) return false;
      } else if (val === undefined || !allowedVals.includes(val)) {
        return false;
      }
    }
  }
  return true;
}

/**
 * Evaluates declarative `.distral/policies.yaml` (or `_schema/read-policies.yaml`) read rules.
 * Deny rules take precedence over allow rules.
 */
export function evaluateReadPolicy(
  policy: ReadPolicyDocument | null,
  principal: AuthPrincipal,
  page: {
    page_path: string;
    workspace: string;
    zone?: 'wiki' | 'docs';
    status?: string;
    visibility?: 'private' | 'public';
    tags?: string[];
    properties?: PageFrontmatter['properties'];
  },
): ReadPolicyDecision {
  if (!policy || policy.rules.length === 0) return { allowed: true };

  // First deny rule wins.
  for (const rule of policy.rules) {
    if (rule.effect === 'deny' && matchesRule(rule, principal, page)) {
      return {
        allowed: false,
        policy_id: rule.id,
        violated_rule: rule.description ?? `Denied by policy rule "${rule.id}"`,
      };
    }
  }

  if (policy.default_effect === 'deny') {
    const allowedByRule = policy.rules.some((r) => r.effect === 'allow' && matchesRule(r, principal, page));
    if (!allowedByRule) {
      return {
        allowed: false,
        policy_id: 'default_deny',
        violated_rule: 'No allow rule matched under default_effect: deny',
      };
    }
  }

  return { allowed: true };
}
