import YAML from 'yaml';
import {
  AuthorizationError,
  NotFoundError,
  OntologySchema,
  PolicyError,
  TaxonomySchema,
  ValidationError,
  WorkspacePolicySchema,
  type AuthPrincipal,
  type AuthorizationBasis,
  type Ontology,
  type Scope,
  type Taxonomy,
  type WorkspacePolicy,
} from '@distral/shared';
import type { GitKnowledgeStore } from './git-store.js';

export type MutationOperation = 'create' | 'update' | 'link' | 'supersede' | 'move' | 'delete';

/**
 * Optional extension point implemented by commercial packages (e.g. `@distral/ee-permissions`)
 * for per-path / group / attribute access control without coupling Apache-2.0 core to `ee/`.
 */
export interface PageAccessHook {
  canReadPath(principal: AuthPrincipal, workspace: string, pagePath: string): boolean;
  assertCanReadPath(principal: AuthPrincipal, workspace: string, pagePath: string): void;
  assertCanWritePath(principal: AuthPrincipal, workspace: string, pagePath: string): void;
}

export class PolicyEngine {
  private readonly store: GitKnowledgeStore;
  private pageAccessHook?: PageAccessHook;

  constructor(store: GitKnowledgeStore) {
    this.store = store;
  }

  setPageAccessHook(hook?: PageAccessHook): void {
    this.pageAccessHook = hook;
  }

  canReadPath(principal: AuthPrincipal, workspace: string, pagePath: string): boolean {
    if (!this.pageAccessHook) return true;
    return this.pageAccessHook.canReadPath(principal, workspace, pagePath);
  }

  assertCanReadPath(principal: AuthPrincipal, workspace: string, pagePath: string): void {
    this.pageAccessHook?.assertCanReadPath(principal, workspace, pagePath);
  }

  assertCanWritePath(principal: AuthPrincipal, workspace: string, pagePath: string): void {
    this.pageAccessHook?.assertCanWritePath(principal, workspace, pagePath);
  }

  async loadWorkspacePolicy(): Promise<WorkspacePolicy> {
    const raw = await this.store.readRawRepoFile('_schema/workspace-policy.yaml');
    const parsed = YAML.parse(raw);
    const res = WorkspacePolicySchema.safeParse(parsed);
    if (!res.success) {
      throw new ValidationError('Invalid _schema/workspace-policy.yaml', {
        issues: res.error.issues,
      });
    }
    return res.data;
  }

  /** The typed ontology, or null when the repository has no _schema/ontology.yaml. */
  async loadOntology(): Promise<Ontology | null> {
    let raw: string;
    try {
      raw = await this.store.readRawRepoFile('_schema/ontology.yaml');
    } catch (err) {
      if (err instanceof NotFoundError) return null;
      throw err;
    }
    const res = OntologySchema.safeParse(YAML.parse(raw));
    if (!res.success) {
      throw new ValidationError('Invalid _schema/ontology.yaml', { issues: res.error.issues });
    }
    return res.data;
  }

  async loadTaxonomy(): Promise<Taxonomy> {
    const raw = await this.store.readRawRepoFile('_schema/taxonomy.yaml');
    const parsed = YAML.parse(raw);
    const res = TaxonomySchema.safeParse(parsed);
    if (!res.success) {
      throw new ValidationError('Invalid _schema/taxonomy.yaml', {
        issues: res.error.issues,
      });
    }
    return res.data;
  }

  assertScope(principal: AuthPrincipal, required: Scope): void {
    if (!principal.scopes.includes(required)) {
      throw new AuthorizationError(
        'INSUFFICIENT_SCOPE',
        `Missing required scope "${required}"`,
        {
          required_scope: required,
          granted_scopes: principal.scopes,
        },
      );
    }
  }

  assertWorkspaceAccess(principal: AuthPrincipal, workspace: string): void {
    if (principal.workspaces.includes('*')) {
      return;
    }
    if (!principal.workspaces.includes(workspace)) {
      throw new AuthorizationError(
        'WORKSPACE_FORBIDDEN',
        `Principal does not have access to workspace "${workspace}"`,
        {
          requested_workspace: workspace,
          allowed_workspaces: principal.workspaces,
        },
      );
    }
  }

  /**
   * Writes need more than read access: a user granted read-only access to a
   * workspace can see it but not change it.
   */
  assertWorkspaceWrite(principal: AuthPrincipal, workspace: string, options: { proposal?: boolean } = {}): void {
    if (principal.pinnedSnapshotId) {
      throw new AuthorizationError(
        'SNAPSHOT_PIN_REQUIRED',
        'Snapshot-pinned credentials are read-only and cannot modify documentation.',
        { pinned_snapshot_id: principal.pinnedSnapshotId },
      );
    }
    this.assertWorkspaceAccess(principal, workspace);
    if (principal.proposeOnly && !options.proposal) {
      throw new AuthorizationError(
        'PROPOSALS_ONLY',
        'This credential can only suggest changes. Use propose_change; a person approves it.',
        { workspace },
      );
    }
    const writable = principal.writeWorkspaces ?? principal.workspaces;
    if (writable.includes('*') || writable.includes(workspace)) return;
    throw new AuthorizationError(
      'WORKSPACE_FORBIDDEN',
      `Principal can read workspace "${workspace}" but not change it`,
      {
        requested_workspace: workspace,
        writable_workspaces: writable,
      },
    );
  }

  assertMutationAuthorization(
    principal: AuthPrincipal,
    policy: WorkspacePolicy,
    operation: MutationOperation,
    workspace: string,
    basis?: AuthorizationBasis,
    options: { proposal?: boolean } = {},
  ): void {
    this.assertWorkspaceWrite(principal, workspace, options);
    if (!policy.require_mutation_intent) {
      return;
    }

    if (!basis) {
      throw new PolicyError(
        'AUTHORIZATION_POLICY_REQUIRED',
        'Mutations require explicit user_directed intent or an authorized scoped_task_policy.',
        { operation, workspace },
      );
    }

    if (basis.mode === 'user_directed') {
      if (basis.user_intent_summary.trim().length < 3) {
        throw new PolicyError(
          'AUTHORIZATION_POLICY_REQUIRED',
          'user_intent_summary must explain the user instruction authorizing this write.',
        );
      }
      return;
    }

    // scoped_task_policy
    if (principal.taskPolicyId && principal.taskPolicyId !== basis.policy_id) {
      throw new PolicyError(
        'POLICY_VIOLATION',
        `Credential is bound to task policy "${principal.taskPolicyId}", not "${basis.policy_id}".`,
        {
          bound_policy_id: principal.taskPolicyId,
          requested_policy_id: basis.policy_id,
        },
      );
    }

    const matched = policy.scoped_task_policies.find((p) => p.id === basis.policy_id);
    if (!matched || !matched.enabled) {
      throw new PolicyError(
        'AUTHORIZATION_POLICY_REQUIRED',
        `Scoped task policy "${basis.policy_id}" is not defined or disabled in _schema/workspace-policy.yaml.`,
        { policy_id: basis.policy_id },
      );
    }

    if (
      !matched.allowed_workspaces.includes('*') &&
      !matched.allowed_workspaces.includes(workspace)
    ) {
      throw new PolicyError(
        'POLICY_VIOLATION',
        `Scoped task policy "${basis.policy_id}" does not permit writes to workspace "${workspace}".`,
        { policy_id: basis.policy_id, workspace },
      );
    }

    if (!matched.allowed_operations.includes(operation)) {
      throw new PolicyError(
        'POLICY_VIOLATION',
        `Scoped task policy "${basis.policy_id}" does not permit operation "${operation}".`,
        { policy_id: basis.policy_id, operation },
      );
    }
  }
}
