import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import {
  AuthorizationError,
  ChangeOperationSchema,
  ConflictError,
  LlmAssistProviderNameSchema,
  NotFoundError,
  PolicyError,
  ValidationError,
  inferWorkspaceFromPath,
  assertNewPagePath,
  normalizeWikiPath,
  workspaceForNewPage,
  type AuthPrincipal,
  type AuthorizationBasis,
  type ChangeOperation,
  type ChangeProposal,
  type ConflictHunk,
  type DevDocsMetadata,
  type PageType,
  type PageVisibility,
  type PropertyValue,
  type ProposalStatus,
  type ProviderMetadata,
  type ReconciliationResult,
  type RoutingSuggestion,
  type TypedRelation,
} from '@distral/shared';
import type { LlmAssistProvider } from './assist-provider.js';
import type { KnowledgeService } from './knowledge-service.js';
import { findClashes, settleClashes } from './clashes.js';
import { computeUnifiedDiff, reconcileMarkdownThreeWay } from './reconciler.js';
import { TopicRouter, type RouteSuggestInput } from './router.js';
import { migrate, type Migration } from './migrations.js';

/** Schema history for proposals. Append only; see migrations.ts. */
export const PROPOSAL_MIGRATIONS: readonly Migration[] = [
  {
    version: 1,
    name: 'baseline (v0.1.0)',
    up: (db) =>
      db.exec(`
      CREATE TABLE IF NOT EXISTS proposals (
        id TEXT PRIMARY KEY,
        workspace TEXT NOT NULL,
        operation TEXT NOT NULL,
        target_path TEXT NOT NULL,
        status TEXT NOT NULL,
        base_revision TEXT,
        base_content_hash TEXT,
        proposal_json TEXT NOT NULL,
        unified_diff TEXT NOT NULL,
        created_at TEXT NOT NULL,
        created_by TEXT NOT NULL,
        resolved_at TEXT,
        resolved_by TEXT,
        resolution_note TEXT,
        committed_revision TEXT
      );

      CREATE INDEX IF NOT EXISTS idx_proposals_status ON proposals(status, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_proposals_workspace ON proposals(workspace, created_at DESC);
      `),
  },
];

type UpdateOperation = Extract<ChangeOperation, { operation: 'update' }>;

export interface ReconcileConflictInput {
  page_path: string;
  base_revision: string;
  incoming_markdown: string;
  use_llm_assist?: boolean;
  include_mermaid_suggestion?: boolean;
}

export interface ProposeChangeInput {
  operation: 'create' | 'update' | 'link' | 'supersede';
  page_path?: string;
  topic_hint?: string;
  title?: string;
  workspace?: string;
  page_type?: PageType;
  tags?: string[];
  content_markdown?: string;
  visibility?: PageVisibility;
  dev_docs?: DevDocsMetadata;
  code_paths?: string[];
  /** Typed properties and relations; on an update they replace the page's own, as in `update_page`. */
  properties?: Record<string, PropertyValue>;
  relations?: TypedRelation[];
  expected_revision?: string;
  expected_content_hash?: string;
  action?: 'link' | 'unlink';
  source_path?: string;
  target_path?: string;
  target_expected_revision?: string;
  decision_summary?: string;
  rationale?: string;
  sources?: Array<{
    type: 'linear_issue' | 'pr' | 'url' | 'raw_capture' | 'commit' | 'other';
    ref: string;
    title?: string;
    url?: string;
  }>;
  related?: string[];
  superseded_decisions?: Array<{
    date: string;
    replaced: string;
    with: string;
    rationale?: string;
    source?: string;
  }>;
  actor: string;
  client: string;
  authorization_basis: AuthorizationBasis;
  change_summary?: string;
  use_llm_assist?: boolean;
  include_mermaid_suggestion?: boolean;
  /**
   * The model that wrote the text before it got here, as `provider/model`, when the client says so
   * (the sync-docs action does). Shown to reviewers; nothing depends on it.
   */
  drafted_with?: string;
  /** @handles to ask for a review. Not stored by the proposal itself; see ProposalEvent. */
  reviewers?: string[];
}

/** What happened to a proposal, sent after it is stored (notifications use it). */
export type ProposalEvent =
  | {
      type: 'created';
      proposal: ChangeProposal;
      principal: AuthPrincipal;
      /** @handles of people or agents asked to review, passed through from the request. */
      reviewers: string[];
    }
  | { type: 'resolved'; proposal: ChangeProposal; principal: AuthPrincipal };

export interface ResolveProposalInput {
  proposal_id: string;
  action: 'approve' | 'reject';
  resolution_note?: string;
  override_markdown?: string;
  /** The text a person chose for each clash, in the order they were listed. */
  clash_texts?: string[];
  /** The page revision those choices were made against. */
  clash_revision?: string;
  actor: string;
  client: string;
}

/** Says that a model outside this server wrote the text. The model's name is the client's word. */
function draftedElsewhere(label: string): ProviderMetadata {
  const slash = label.indexOf('/');
  const provider = LlmAssistProviderNameSchema.safeParse(slash === -1 ? '' : label.slice(0, slash));
  return {
    mode: 'llm_assisted',
    ...(provider.success ? { provider: provider.data } : {}),
    model: slash === -1 ? label : label.slice(slash + 1),
    data_flow_disclosure: `client:drafted_with:${label}`,
  };
}

export class ProposalService {
  private readonly db: DatabaseSync;
  private readonly knowledge: KnowledgeService;
  private readonly router: TopicRouter;
  private readonly assist?: LlmAssistProvider;
  private readonly listeners: Array<(event: ProposalEvent) => void> = [];

  constructor(deps: {
    db: DatabaseSync;
    knowledge: KnowledgeService;
    assist?: LlmAssistProvider;
  }) {
    this.db = deps.db;
    this.knowledge = deps.knowledge;
    // Proposals waiting for review follow the page they target when it moves.
    this.knowledge.onPageMoved(({ from, to }) => this.followMovedPage(from, to));
    this.assist = deps.assist;
    this.router = new TopicRouter({
      store: deps.knowledge.store,
      index: deps.knowledge.index,
      policy: deps.knowledge.policy,
    });
  }

  init(): void {
    migrate(this.db, 'proposals', PROPOSAL_MIGRATIONS);
  }

  /** Listens for new and resolved proposals. A listener that throws changes nothing. */
  onEvent(listener: (event: ProposalEvent) => void): void {
    this.listeners.push(listener);
  }

  private emit(event: ProposalEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch {
        // Best effort: the proposal is already stored.
      }
    }
  }

  private followMovedPage(from: string, to: string): void {
    const swap = (value: unknown): unknown => {
      if (value === from) return to;
      if (Array.isArray(value)) return value.map(swap);
      if (value && typeof value === 'object') {
        return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, swap(v)]));
      }
      return value;
    };
    const rows = this.db
      .prepare(
        `SELECT id, target_path, proposal_json FROM proposals WHERE status = 'pending_review' AND (target_path = ? OR instr(proposal_json, ?) > 0)`,
      )
      .all(from, JSON.stringify(from)) as Array<{ id: string; target_path: string; proposal_json: string }>;
    const update = this.db.prepare('UPDATE proposals SET target_path = ?, proposal_json = ? WHERE id = ?');
    for (const row of rows) {
      const json = JSON.stringify(swap(JSON.parse(row.proposal_json)));
      update.run(row.target_path === from ? to : row.target_path, json, row.id);
    }
  }

  async suggestRoute(principal: AuthPrincipal, input: RouteSuggestInput): Promise<RoutingSuggestion> {
    return this.router.suggest(principal, input);
  }

  async reconcileConflict(
    principal: AuthPrincipal,
    input: ReconcileConflictInput,
  ): Promise<ReconciliationResult> {
    this.knowledge.policy.assertScope(principal, 'knowledge:read');
    const normalizedPath = normalizeWikiPath(input.page_path);
    const current = await this.knowledge.store.readPageFile(normalizedPath);
    const ws =
      current.frontmatter.workspace || inferWorkspaceFromPath(normalizedPath, 'default');
    this.knowledge.policy.assertPageRead(principal, { path: normalizedPath, workspace: ws, frontmatter: current.frontmatter });

    const baseParsed = await this.knowledge.store.readPageAtRevision(input.base_revision, {
      pagePath: normalizedPath,
      pageId: current.frontmatter.id,
    });
    // The page may have been somewhere else then; its old text is only for people who can read there.
    this.knowledge.policy.assertPageRead(principal, {
      path: baseParsed.pagePath,
      workspace: baseParsed.frontmatter.workspace || inferWorkspaceFromPath(baseParsed.pagePath, 'default'),
      frontmatter: baseParsed.frontmatter,
    });

    const wsPolicy = await this.knowledge.policy.loadWorkspacePolicy();
    const deterministic = reconcileMarkdownThreeWay({
      baseBody: baseParsed.body,
      currentBody: current.body,
      incomingBody: input.incoming_markdown,
      filePath: normalizedPath,
      baseRevision: input.base_revision,
      currentRevision: current.revision,
      enforceHumanLocks: wsPolicy.enforce_human_locks,
    });

    if (input.use_llm_assist) {
      if (!this.assist || !this.assist.isEnabled()) {
        throw new PolicyError(
          'POLICY_VIOLATION',
          'Server-side LLM assistance is not enabled on this deployment.',
        );
      }
      const assisted = await this.assist.suggestReconciliation({
        pagePath: normalizedPath,
        baseMarkdown: baseParsed.body,
        currentMarkdown: current.body,
        incomingMarkdown: input.incoming_markdown,
        includeMermaidSuggestion: input.include_mermaid_suggestion,
      });
      const assistedDiff = computeUnifiedDiff(
        current.body,
        assisted.proposed_markdown,
        normalizedPath,
      );
      return {
        status: deterministic.conflicts.length > 0 ? 'conflicts_detected' : 'clean_merge',
        base_revision: input.base_revision,
        current_revision: current.revision,
        proposed_markdown: assisted.proposed_markdown,
        unified_diff: assistedDiff,
        conflicts: deterministic.conflicts,
        ...(assisted.derived_mermaid_diagram
          ? { derived_mermaid_diagram: assisted.derived_mermaid_diagram }
          : {}),
        provider_metadata: assisted.provider_metadata,
      };
    }

    return deterministic;
  }

  async proposeChange(principal: AuthPrincipal, input: ProposeChangeInput): Promise<ChangeProposal> {
    const proposal = await this.createProposal(principal, input);
    if (proposal.status === 'pending_review') {
      this.emit({ type: 'created', proposal, principal, reviewers: input.reviewers ?? [] });
    }
    return proposal;
  }

  private async createProposal(
    principal: AuthPrincipal,
    input: ProposeChangeInput,
  ): Promise<ChangeProposal> {
    this.knowledge.policy.assertScope(principal, 'knowledge:write');
    const wsPolicy = await this.knowledge.policy.loadWorkspacePolicy();

    let routingSuggestion: RoutingSuggestion | null = null;
    let operation = input.operation;
    let targetPath = input.page_path;

    // Optional topic/page suggestion when assistant omits target_path
    if ((operation === 'create' || operation === 'update') && !targetPath) {
      const topic = input.topic_hint || input.title;
      if (!topic) {
        throw new ValidationError('Either page_path or topic_hint/title is required');
      }
      routingSuggestion = await this.router.suggest(principal, {
        topic,
        summary: input.content_markdown?.slice(0, 500),
        tags: input.tags,
        workspace: input.workspace,
      });
      if (
        routingSuggestion.recommended_action === 'update_existing' &&
        routingSuggestion.candidates[0]
      ) {
        operation = 'update';
        targetPath = routingSuggestion.candidates[0].page_path;
      } else {
        operation = 'create';
        targetPath = routingSuggestion.suggested_new_path;
      }
    }

    if (operation === 'link' || operation === 'supersede') {
      if (!input.source_path || !input.target_path) {
        throw new ValidationError(`${operation} proposal requires source_path and target_path`);
      }
      const sourceNorm = normalizeWikiPath(input.source_path);
      const targetNorm = normalizeWikiPath(input.target_path);
      const sourcePage = await this.knowledge.store.readPageFile(sourceNorm);
      const targetPage = await this.knowledge.store.readPageFile(targetNorm);
      const ws =
        sourcePage.frontmatter.workspace ||
        inferWorkspaceFromPath(sourceNorm, wsPolicy.default_workspace);
      const targetWs =
        targetPage.frontmatter.workspace ||
        inferWorkspaceFromPath(targetNorm, wsPolicy.default_workspace);
      // The proposal shows the target page, and superseding changes it.
      const source = { path: sourceNorm, workspace: ws, frontmatter: sourcePage.frontmatter };
      const target = { path: targetNorm, workspace: targetWs, frontmatter: targetPage.frontmatter };
      this.knowledge.policy.assertPageRead(principal, target);
      for (const page of operation === 'supersede' ? [source, target] : [source]) {
        this.knowledge.policy.assertMutationAuthorization(
          principal,
          wsPolicy,
          operation,
          page.workspace,
          input.authorization_basis,
          { proposal: true, page },
        );
      }

      const expectedRev = input.expected_revision ?? sourcePage.revision;
      const targetRev = input.target_expected_revision ?? targetPage.revision;

      const payload: ChangeOperation =
        operation === 'link'
          ? ChangeOperationSchema.parse({
              operation: 'link',
              action: input.action ?? 'link',
              source_path: sourceNorm,
              target_path: targetNorm,
              expected_revision: expectedRev,
              sources: input.sources ?? [],
              actor: input.actor,
              client: input.client,
              authorization_basis: input.authorization_basis,
            })
          : ChangeOperationSchema.parse({
              operation: 'supersede',
              source_path: sourceNorm,
              target_path: targetNorm,
              expected_revision: expectedRev,
              target_expected_revision: targetRev,
              decision_summary: input.decision_summary,
              rationale: input.rationale,
              sources: input.sources ?? [],
              actor: input.actor,
              client: input.client,
              authorization_basis: input.authorization_basis,
            });

      const summaryMd =
        operation === 'supersede'
          ? `Propose superseding \`${targetNorm}\` with \`${sourceNorm}\`.\n\n- Decision: ${input.decision_summary ?? 'Supersede target page'}\n`
          : `Propose ${input.action ?? 'link'} between \`${sourceNorm}\` and \`${targetNorm}\`.\n`;

      const proposal: ChangeProposal = {
        id: `prop_${randomUUID()}`,
        status: 'pending_review',
        operation,
        workspace: ws,
        target_path: sourceNorm,
        base_revision: expectedRev,
        base_content_hash: sourcePage.contentHash,
        proposed_title: `${operation}: ${sourceNorm} -> ${targetNorm}`,
        proposed_markdown: summaryMd,
        unified_diff: computeUnifiedDiff('', summaryMd, sourceNorm),
        conflicts: [],
        derived_mermaid_diagram: null,
        routing_suggestion: routingSuggestion,
        provider_metadata: {
          mode: 'deterministic',
          provider: 'none',
          data_flow_disclosure: 'local:deterministic_no_llm',
        },
        payload,
        created_at: new Date().toISOString(),
        created_by: input.actor,
        resolved_at: null,
        resolved_by: null,
        resolution_note: null,
        committed_revision: null,
      };
      this.saveProposal(proposal);
      return proposal;
    }

    // create or update
    const normalizedPath = normalizeWikiPath(targetPath!);
    const incomingMarkdown = input.content_markdown;
    if (!incomingMarkdown) {
      throw new ValidationError('content_markdown is required for create/update proposals');
    }

    const exists = await this.knowledge.store.pageExists(normalizedPath);
    if (operation === 'create' && exists) {
      // Automatically switch to update proposal when routed to existing page, otherwise surface conflict
      if (!routingSuggestion) {
        const cur = await this.knowledge.store.readPageFile(normalizedPath);
        throw new ConflictError(
          `Page "${normalizedPath}" already exists; propose an update instead.`,
          {
            page_path: cur.pagePath,
            page_id: cur.frontmatter.id,
            current_revision: cur.revision,
            current_content_hash: cur.contentHash,
            current_updated_at: cur.frontmatter.updated_at,
            current_last_modified_by: cur.frontmatter.last_modified_by,
          },
        );
      }
      operation = 'update';
    }

    let workspace = workspaceForNewPage(normalizedPath, input.workspace, wsPolicy.default_workspace);
    let baseRevision: string | null = null;
    let baseHash: string | null = null;
    let proposedMarkdown = incomingMarkdown;
    let unifiedDiff = '';
    let conflicts: ConflictHunk[] = [];
    let derivedMermaid: string | null = null;
    let providerMeta: ProviderMetadata = input.drafted_with
      ? draftedElsewhere(input.drafted_with)
      : {
          mode: 'deterministic',
          provider: 'none',
          data_flow_disclosure: 'local:deterministic_no_llm',
        };
    let proposedTitle = input.title || normalizedPath;

    if (operation === 'create') {
      // Reject nameless files up front, not only when the proposal is approved.
      assertNewPagePath(normalizedPath);
      this.knowledge.policy.assertMutationAuthorization(
        principal,
        wsPolicy,
        'create',
        workspace,
        input.authorization_basis,
        {
          proposal: true,
          page: { path: normalizedPath, workspace, frontmatter: { status: 'active', tags: input.tags ?? [], properties: {} } },
        },
      );
      unifiedDiff = computeUnifiedDiff('', proposedMarkdown, normalizedPath);
    } else {
      const current = await this.knowledge.store.readPageFile(normalizedPath);
      workspace =
        current.frontmatter.workspace ||
        inferWorkspaceFromPath(normalizedPath, wsPolicy.default_workspace);
      this.knowledge.policy.assertMutationAuthorization(
        principal,
        wsPolicy,
        'update',
        workspace,
        input.authorization_basis,
        { proposal: true, page: { path: normalizedPath, workspace, frontmatter: current.frontmatter } },
      );

      proposedTitle = input.title ?? current.frontmatter.title;
      baseRevision = input.expected_revision ?? current.revision;
      baseHash = input.expected_content_hash ?? current.contentHash;

      if (baseRevision !== current.revision) {
        const reconciled = await this.reconcileConflict(principal, {
          page_path: normalizedPath,
          base_revision: baseRevision,
          incoming_markdown: incomingMarkdown,
          use_llm_assist: input.use_llm_assist,
          include_mermaid_suggestion: input.include_mermaid_suggestion,
        });
        proposedMarkdown = reconciled.proposed_markdown;
        unifiedDiff = reconciled.unified_diff;
        conflicts = reconciled.conflicts;
        derivedMermaid = reconciled.derived_mermaid_diagram ?? null;
        // Merging the draft into a newer page doesn't change who wrote it.
        if (!input.drafted_with || input.use_llm_assist) providerMeta = reconciled.provider_metadata;
        baseRevision = current.revision;
        baseHash = current.contentHash;
      } else {
        if (input.use_llm_assist) {
          if (!this.assist || !this.assist.isEnabled()) {
            throw new PolicyError(
              'POLICY_VIOLATION',
              'Server-side LLM assistance is not enabled on this deployment.',
            );
          }
          const assisted = await this.assist.suggestReconciliation({
            pagePath: normalizedPath,
            currentMarkdown: current.body,
            incomingMarkdown,
            includeMermaidSuggestion: input.include_mermaid_suggestion,
          });
          proposedMarkdown = assisted.proposed_markdown;
          derivedMermaid = assisted.derived_mermaid_diagram ?? null;
          providerMeta = assisted.provider_metadata;
        }
        unifiedDiff = computeUnifiedDiff(current.body, proposedMarkdown, normalizedPath);
      }
    }

    const typed = {
      ...(input.code_paths ? { code_paths: input.code_paths } : {}),
      ...(input.properties ? { properties: input.properties } : {}),
      ...(input.relations ? { relations: input.relations } : {}),
    };
    if (input.properties || input.relations) {
      // Say so now, not when somebody approves it.
      const current = operation === 'update' ? (await this.knowledge.store.readPageFile(normalizedPath)).frontmatter : undefined;
      await this.knowledge.assertFitsOntology(principal, {
        page_path: normalizedPath,
        page_type: input.page_type ?? current?.page_type ?? 'note',
        properties: input.properties ?? current?.properties ?? {},
        relations: input.relations ?? current?.relations ?? [],
        body: proposedMarkdown,
      });
    }

    const payload: ChangeOperation =
      operation === 'create'
        ? ChangeOperationSchema.parse({
            operation: 'create',
            page_path: normalizedPath,
            title: proposedTitle,
            workspace,
            page_type: input.page_type ?? 'note',
            tags: input.tags ?? [],
            content_markdown: proposedMarkdown,
            sources: input.sources ?? [],
            related: input.related ?? [],
            ...(input.visibility !== undefined ? { visibility: input.visibility } : {}),
            ...(input.dev_docs !== undefined ? { dev_docs: input.dev_docs } : {}),
            ...typed,
            actor: input.actor,
            client: input.client,
            authorization_basis: input.authorization_basis,
            change_summary: input.change_summary,
          })
        : ChangeOperationSchema.parse({
            operation: 'update',
            page_path: normalizedPath,
            expected_revision: baseRevision ?? undefined,
            expected_content_hash: baseHash ?? undefined,
            title: input.title,
            page_type: input.page_type,
            tags: input.tags,
            content_markdown: proposedMarkdown,
            sources: input.sources ?? [],
            related: input.related,
            ...(input.visibility !== undefined ? { visibility: input.visibility } : {}),
            ...(input.dev_docs !== undefined ? { dev_docs: input.dev_docs } : {}),
            ...typed,
            superseded_decisions: input.superseded_decisions ?? [],
            actor: input.actor,
            client: input.client,
            authorization_basis: input.authorization_basis,
            change_summary: input.change_summary,
          });

    const proposal: ChangeProposal = {
      id: `prop_${randomUUID()}`,
      status: 'pending_review',
      operation,
      workspace,
      target_path: normalizedPath,
      base_revision: baseRevision,
      base_content_hash: baseHash,
      proposed_title: proposedTitle,
      proposed_markdown: proposedMarkdown,
      unified_diff: unifiedDiff,
      conflicts,
      derived_mermaid_diagram: derivedMermaid,
      routing_suggestion: routingSuggestion,
      provider_metadata: providerMeta,
      payload,
      created_at: new Date().toISOString(),
      created_by: input.actor,
      resolved_at: null,
      resolved_by: null,
      resolution_note: null,
      committed_revision: null,
    };

    this.saveProposal(proposal);
    return proposal;
  }

  listProposals(
    principal: AuthPrincipal,
    filters?: { status?: ProposalStatus; workspace?: string; limit?: number },
  ): ChangeProposal[] {
    this.knowledge.policy.assertScope(principal, 'knowledge:read');
    if (filters?.workspace) {
      this.knowledge.policy.assertWorkspaceAccess(principal, filters.workspace, 'each page');
    }

    const limit = Math.min(Math.max(filters?.limit ?? 30, 1), 100);
    const clauses: string[] = [];
    const params: Array<string | number> = [];

    if (filters?.status) {
      clauses.push('status = ?');
      params.push(filters.status);
    }
    if (filters?.workspace) {
      clauses.push('workspace = ?');
      params.push(filters.workspace);
    }
    if (!principal.workspaces.includes('*')) {
      if (principal.workspaces.length === 0) return [];
      clauses.push(`workspace IN (${principal.workspaces.map(() => '?').join(',')})`);
      params.push(...principal.workspaces);
    }

    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = this.db
      .prepare(`SELECT proposal_json FROM proposals ${where} ORDER BY created_at DESC`)
      .iterate(...params) as unknown as Iterable<{ proposal_json: string }>;

    const mayOpen = this.proposalFilter(principal);
    const found: ChangeProposal[] = [];
    for (const row of rows) {
      const proposal = JSON.parse(row.proposal_json) as ChangeProposal;
      if (mayOpen(proposal)) found.push(proposal);
      if (found.length === limit) break;
    }
    return found;
  }

  /** A proposal quotes every page it is about, so all of them have to be open to whoever reads it. */
  private proposalFilter(principal: AuthPrincipal): (proposal: ChangeProposal) => boolean {
    if (this.knowledge.policy.hidesNothing(principal)) return () => true;
    const readable = this.knowledge.policy.readableBy(principal);
    return (proposal) => {
      const { payload } = proposal;
      const paths =
        payload.operation === 'link' || payload.operation === 'supersede'
          ? [payload.source_path, payload.target_path]
          : [proposal.target_path];
      return paths.every((path) => {
        const found = this.knowledge.index.findPage(path);
        if (found) return readable(found);
        // A page that doesn't exist yet is judged by what the proposal says it will be.
        return readable({
          path,
          workspace: inferWorkspaceFromPath(path, proposal.workspace),
          ...(payload.operation === 'create' ? { frontmatter: { status: 'active', tags: payload.tags, properties: {} } } : {}),
        });
      });
    };
  }

  getPendingProposalCountsByPath(pagePaths: string[]): Map<string, number> {
    const unique = [...new Set(pagePaths.map((p) => p.trim()).filter(Boolean))];
    if (unique.length === 0) return new Map();
    const placeholders = unique.map(() => '?').join(',');
    const rows = this.db
      .prepare(
        `SELECT target_path, COUNT(*) AS n
         FROM proposals
         WHERE status = 'pending_review' AND target_path IN (${placeholders})
         GROUP BY target_path`,
      )
      .all(...unique) as Array<{ target_path: string; n: number }>;
    return new Map(rows.map((r) => [r.target_path, Number(r.n)]));
  }

  getProposal(principal: AuthPrincipal, proposalId: string): ChangeProposal {
    this.knowledge.policy.assertScope(principal, 'knowledge:read');
    const row = this.db
      .prepare('SELECT proposal_json FROM proposals WHERE id = ?')
      .get(proposalId) as { proposal_json: string } | undefined;
    if (!row) {
      throw new NotFoundError(`Proposal not found: ${proposalId}`, { proposal_id: proposalId });
    }
    const proposal = JSON.parse(row.proposal_json) as ChangeProposal;
    this.knowledge.policy.assertWorkspaceAccess(principal, proposal.workspace, 'each page');
    if (!this.proposalFilter(principal)(proposal)) {
      throw new AuthorizationError('WORKSPACE_FORBIDDEN', 'This proposal is about a page you can\'t open.', {
        proposal_id: proposal.id,
      });
    }
    return proposal;
  }

  async resolveProposal(principal: AuthPrincipal, input: ResolveProposalInput): Promise<ChangeProposal> {
    const resolved = await this.resolveProposalInner(principal, input);
    this.emit({ type: 'resolved', proposal: resolved, principal });
    return resolved;
  }

  private async resolveProposalInner(
    principal: AuthPrincipal,
    input: ResolveProposalInput,
  ): Promise<ChangeProposal> {
    this.knowledge.policy.assertScope(principal, 'knowledge:write');
    if (principal.proposeOnly) {
      throw new AuthorizationError('PROPOSALS_ONLY', 'This credential can suggest changes but not approve or reject them.');
    }
    const proposal = this.getProposal(principal, input.proposal_id);
    // Approving goes on to change the page, which checks its rules again.
    this.knowledge.policy.assertWorkspaceWrite(principal, proposal.workspace, {
      page: { path: proposal.target_path, workspace: proposal.workspace },
    });
    if (proposal.status !== 'pending_review') {
      throw new ValidationError(
        `Proposal "${proposal.id}" is already ${proposal.status} and cannot be resolved again.`,
      );
    }

    const resolvedAt = new Date().toISOString();
    if (input.action === 'reject') {
      const updated: ChangeProposal = {
        ...proposal,
        status: 'rejected',
        resolved_at: resolvedAt,
        resolved_by: input.actor,
        resolution_note: input.resolution_note ?? 'Rejected during review',
      };
      this.updateProposalRow(updated);
      this.knowledge.audit.record({
        actor: input.actor,
        client: input.client,
        subject: principal.subject,
        operation: `proposal_reject:${proposal.operation}`,
        workspace: proposal.workspace,
        pageIds: [],
        pagePaths: [proposal.target_path],
        sources: [],
        outcome: 'rejected',
        summary: `Rejected proposal ${proposal.id}: ${updated.resolution_note}`,
      });
      return updated;
    }

    // Approve & commit atomically through KnowledgeService (preserving all safety checks)
    let committedRevision: string;
    let committedMarkdown = input.override_markdown ?? proposal.proposed_markdown;
    const payload = proposal.payload;
    if (payload.operation === 'create') {
      const res = await this.knowledge.createPage(principal, {
        ...payload,
        content_markdown: input.override_markdown ?? payload.content_markdown,
        actor: input.actor,
        client: input.client,
      });
      committedRevision = res.revision;
    } else if (payload.operation === 'update') {
      const change = await this.rebaseUpdate(
        { ...payload, content_markdown: input.override_markdown ?? payload.content_markdown },
        {
          // Only a suggestion that arrived with conflicts can hold markers of ours; a page about Git may hold its own.
          hasMarkers: proposal.conflicts.length > 0 && input.override_markdown === undefined,
          texts: input.clash_texts,
          revision: input.clash_revision,
        },
      );
      const res = await this.knowledge.updatePage(principal, {
        ...change,
        actor: input.actor,
        client: input.client,
      });
      committedMarkdown = change.content_markdown;
      committedRevision = res.revision;
    } else if (payload.operation === 'link') {
      const res = await this.knowledge.linkPages(principal, {
        action: payload.action,
        source_path: payload.source_path,
        target_path: payload.target_path,
        // Adding or removing a link doesn't depend on what the page says, so later edits don't matter.
        expected_revision: (await this.knowledge.store.readPageFile(payload.source_path)).revision,
        sources: payload.sources,
        actor: input.actor,
        client: input.client,
        authorization_basis: payload.authorization_basis,
      });
      committedRevision = res.revision;
    } else {
      const [source, target] = await Promise.all([
        this.revisionIfTextUnchanged(payload.source_path, payload.expected_revision),
        this.revisionIfTextUnchanged(payload.target_path, payload.target_expected_revision),
      ]);
      const res = await this.knowledge.linkPages(principal, {
        action: 'supersede',
        source_path: payload.source_path,
        target_path: payload.target_path,
        expected_revision: source ?? payload.expected_revision,
        expected_content_hash: source ? undefined : payload.expected_content_hash,
        target_expected_revision: target ?? payload.target_expected_revision,
        target_expected_content_hash: target ? undefined : payload.target_expected_content_hash,
        decision_summary: payload.decision_summary,
        rationale: payload.rationale,
        sources: payload.sources,
        actor: input.actor,
        client: input.client,
        authorization_basis: payload.authorization_basis,
      });
      committedRevision = res.revision;
    }

    const updated: ChangeProposal = {
      ...proposal,
      status: 'approved',
      proposed_markdown: committedMarkdown,
      resolved_at: resolvedAt,
      resolved_by: input.actor,
      resolution_note: input.resolution_note ?? 'Approved and committed',
      committed_revision: committedRevision,
    };
    this.updateProposalRow(updated);
    return updated;
  }

  /**
   * Carries a suggested update over to the page as it is now. A page can change
   * while a suggestion waits: it moves, another suggestion is approved, someone
   * fixes a typo. When those changes and this one touch different text they are
   * merged; when they overlap, this fails with a conflict that lists each clash,
   * and `chosen` brings back the text a person picked for each.
   */
  private async rebaseUpdate(
    change: UpdateOperation,
    chosen: { hasMarkers: boolean; texts?: string[]; revision?: string },
  ): Promise<UpdateOperation> {
    if (!change.expected_revision) return change;
    const current = await this.knowledge.store.readPageFile(change.page_path);
    const settle = (markdown: string, lockedSections: string[]): string => {
      const clashes = findClashes(markdown);
      if (clashes.length === 0 && lockedSections.length === 0) return markdown;
      if (chosen.revision === current.revision && chosen.texts?.length === clashes.length) {
        return settleClashes(markdown, (_clash, index) => chosen.texts![index]!);
      }
      throw new ConflictError(
        `"${current.frontmatter.title}" changed after this was suggested, and both changes touch the same text. Choose which text to keep.`,
        {
          page_path: current.pagePath,
          page_id: current.frontmatter.id,
          expected_revision: change.expected_revision,
          current_revision: current.revision,
          current_content_hash: current.contentHash,
          current_updated_at: current.frontmatter.updated_at,
          current_last_modified_by: current.frontmatter.last_modified_by,
          clashes,
          locked_sections: lockedSections,
        },
      );
    };
    if (current.revision === change.expected_revision) {
      return chosen.hasMarkers ? { ...change, content_markdown: settle(change.content_markdown, []) } : change;
    }
    let base;
    try {
      base = await this.knowledge.store.readPageAtRevision(change.expected_revision, {
        pagePath: current.pagePath,
        pageId: current.frontmatter.id,
      });
    } catch (err) {
      if (err instanceof NotFoundError || err instanceof ValidationError) return change;
      throw err;
    }
    const policy = await this.knowledge.policy.loadWorkspacePolicy();
    // Moving a page rewrites the links to it. Doing the same to both older texts keeps that
    // from looking like an edit to the lines the suggestion changed.
    const followMoves = await this.knowledge.linkMovesSince(change.expected_revision, [base.body, change.content_markdown]);
    const merged = reconcileMarkdownThreeWay({
      baseBody: followMoves(base.body),
      currentBody: current.body,
      incomingBody: followMoves(change.content_markdown),
      filePath: current.pagePath,
      baseRevision: change.expected_revision,
      currentRevision: current.revision,
      enforceHumanLocks: policy.enforce_human_locks,
    });
    const mergedMarkdown =
      merged.conflicts.length > 0 || chosen.hasMarkers
        ? settle(merged.proposed_markdown, [
            ...new Set(merged.conflicts.filter((c) => c.reason === 'human_lock_violation').map((c) => c.section_heading)),
          ])
        : merged.proposed_markdown;

    // Only what the suggestion changed counts; the rest keeps its present value.
    const was = base.frontmatter;
    const now = current.frontmatter;
    const list = (suggested: string[] | undefined, before: string[], present: string[]) =>
      suggested && [
        ...present.filter((item) => suggested.includes(item) || !before.includes(item)),
        ...suggested.filter((item) => !before.includes(item) && !present.includes(item)),
      ];
    return {
      ...change,
      expected_revision: current.revision,
      expected_content_hash: undefined,
      content_markdown: mergedMarkdown,
      title: change.title === was.title ? now.title : change.title,
      page_type: change.page_type === was.page_type ? now.page_type : change.page_type,
      tags: list(change.tags, was.tags, now.tags),
      related: list(change.related?.map((p) => normalizeWikiPath(p)), was.related, now.related),
    };
  }

  /** The page's present revision when its text is still what it was at `revision` (it may have moved). */
  private async revisionIfTextUnchanged(pagePath: string, revision?: string): Promise<string | undefined> {
    if (!revision) return undefined;
    const current = await this.knowledge.store.readPageFile(pagePath);
    if (current.revision === revision) return revision;
    try {
      const base = await this.knowledge.store.readPageAtRevision(revision, {
        pagePath: current.pagePath,
        pageId: current.frontmatter.id,
      });
      return base.body === current.body && base.frontmatter.status === current.frontmatter.status
        ? current.revision
        : undefined;
    } catch (err) {
      if (err instanceof NotFoundError || err instanceof ValidationError) return undefined;
      throw err;
    }
  }

  private saveProposal(proposal: ChangeProposal): void {
    this.db
      .prepare(
        `INSERT INTO proposals (id, workspace, operation, target_path, status, base_revision, base_content_hash, proposal_json, unified_diff, created_at, created_by, resolved_at, resolved_by, resolution_note, committed_revision)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        proposal.id,
        proposal.workspace,
        proposal.operation,
        proposal.target_path,
        proposal.status,
        proposal.base_revision,
        proposal.base_content_hash,
        JSON.stringify(proposal),
        proposal.unified_diff,
        proposal.created_at,
        proposal.created_by,
        proposal.resolved_at,
        proposal.resolved_by,
        proposal.resolution_note,
        proposal.committed_revision,
      );
  }

  private updateProposalRow(proposal: ChangeProposal): void {
    this.db
      .prepare(
        `UPDATE proposals SET status = ?, proposal_json = ?, resolved_at = ?, resolved_by = ?, resolution_note = ?, committed_revision = ? WHERE id = ?`,
      )
      .run(
        proposal.status,
        JSON.stringify(proposal),
        proposal.resolved_at,
        proposal.resolved_by,
        proposal.resolution_note,
        proposal.committed_revision,
        proposal.id,
      );
  }
}
