import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { internalError } from '../internal-error.js';
import { DISTRAL_VERSION } from '../version.js';
import { logger } from '../observability/logger.js';
import { withSpan } from '../observability/tracing.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import {
  AuthorizationBasisSchema,
  DistralError,
  PageStatusSchema,
  PageTypeSchema,
  ProposalStatusSchema,
  SourceRefSchema,
  PropertyValueSchema,
  SupersededDecisionSchema,
  TypedRelationSchema,
  deriveVerificationStatus,
  type AuthPrincipal,
} from '@distral/shared';
import type { KnowledgeService, ProposalService } from '@distral/core';

const SERVER_INSTRUCTIONS = [
  'Distral Docs is the persistent, model-agnostic canonical knowledge base.',
  'The assistant thinks; the user directs persistence; Distral remembers.',
  'Rules for assistants and coding agents:',
  '1. Search and read relevant canonical pages BEFORE writing so you know the current truth and current revision.',
  '2. Write concise, structured Markdown documentation (decisions, rationale, architecture, implementation notes, tests/evidence, limitations, follow-ups) — never dump full chat transcripts.',
  '3. Every mutation (create_page, update_page, link_pages, move_page, delete_page, restore_page) requires an explicit authorization_basis (user_directed with user_intent_summary, or scoped_task_policy with policy_id and task_ref).',
  '4. Always pass expected_revision (or expected_content_hash) on update_page, link_pages, move_page and delete_page. If you receive REVISION_CONFLICT, re-read the page, reconcile your changes in context, and retry without overwriting another agent.',
  '5. Preserve <!-- human:lock --> ... <!-- /human:lock --> blocks verbatim.',
  '6. Raw source capture (capture_raw_source) is opt-in and disabled by default; do not use it as the normal save path.',
  '7. Call get_schema once before writing typed data. Record facts other agents will query (status, owner, dates) as properties, and connections between pages as typed relations (depends_on, implements, decided_in ...). If a write returns ONTOLOGY_VIOLATION, fix the listed fields using the allowed values and retry.',
  '8. Inspect verification_status, status, and superseded_by on search_knowledge and read_page results. If a page is superseded, prefer and read the target of superseded_by. Explicitly tell the user when relying on unverified, expired, or pending_proposal pages, and cite the canonical page_path and Git revision SHA. In voice or mobile sessions, pass compact: true on search_knowledge and read_page to keep payloads concise.',
].join('\n');

function okResult(payload: unknown): CallToolResult {
  return {
    content: [
      {
        type: 'text',
        text: JSON.stringify(payload, null, 2),
      },
    ],
  };
}

function errResult(err: unknown): CallToolResult {
  if (err instanceof DistralError) {
    return {
      isError: true,
      content: [
        {
          type: 'text',
          text: JSON.stringify(err.toJSON(), null, 2),
        },
      ],
    };
  }
  const body = internalError(err, 'MCP tool call');
  return {
    isError: true,
    content: [
      {
        type: 'text',
        text: JSON.stringify(body, null, 2),
      },
    ],
  };
}

async function runTool(fn: () => Promise<unknown>): Promise<CallToolResult> {
  try {
    return okResult(await fn());
  } catch (err) {
    return errResult(err);
  }
}

const READ_ONLY_DEMO_TOOLS = new Set([
  'search_knowledge',
  'read_page',
  'list_pages',
  'get_revision',
  'get_schema',
  'list_freshness',
  'list_proposals',
  'list_trash',
  'suggest_route',
]);

export function createDistralMcpServer(deps: {
  /** Public origin of this server; its icons are served from there. */
  baseUrl?: string;
  knowledge: KnowledgeService;
  proposals: ProposalService;
  principal: AuthPrincipal;
  /** True on public read-only previews: registers only read-only tools. */
  readOnlyDemo?: boolean;
  /** Called after every tool call with its outcome and duration. */
  onToolCall?: (tool: string, outcome: 'ok' | 'error', seconds: number) => void;
}): McpServer {
  const { knowledge, proposals, principal, readOnlyDemo = false, onToolCall } = deps;

  const instructions = readOnlyDemo
    ? `${SERVER_INSTRUCTIONS}\nNOTE: This is a read-only live preview instance. Only read-only tools are available; mutations and authentication are disabled.`
    : SERVER_INSTRUCTIONS;

  const server = new McpServer(
    {
      name: 'distral-docs',
      title: 'Distral Docs',
      version: DISTRAL_VERSION,
      websiteUrl: 'https://distral.app',
      // Clients that show a server icon (connector chips, app lists) fetch these: the ribbon on
      // transparent, plus a lifted version for dark surfaces (theme "dark").
      ...(deps.baseUrl
        ? {
            icons: [
              { src: `${deps.baseUrl}/icon-192.png`, mimeType: 'image/png', sizes: ['192x192'], theme: 'light' },
              { src: `${deps.baseUrl}/icon-512.png`, mimeType: 'image/png', sizes: ['512x512'], theme: 'light' },
              { src: `${deps.baseUrl}/icon-dark-192.png`, mimeType: 'image/png', sizes: ['192x192'], theme: 'dark' },
              { src: `${deps.baseUrl}/icon-dark-512.png`, mimeType: 'image/png', sizes: ['512x512'], theme: 'dark' },
            ],
          }
        : {}),
    },
    {
      instructions,
      capabilities: {
        tools: {},
        prompts: {},
      },
    },
  );

  // Every tool call gets a span, a log line and metrics, whatever the tool.
  // In READ_ONLY_DEMO mode, non-read-only tools are skipped so they are neither listed nor callable.
  type AnyHandler = (...args: unknown[]) => Promise<CallToolResult>;
  type RegisterTool = (name: string, config: unknown, handler: AnyHandler) => unknown;
  const registerTool = server.registerTool.bind(server) as unknown as RegisterTool;
  (server as unknown as { registerTool: RegisterTool }).registerTool = (name, config, handler) => {
    if (readOnlyDemo && !READ_ONLY_DEMO_TOOLS.has(name)) {
      return undefined;
    }
    return registerTool(name, config, async (...args: unknown[]) => {
      const start = process.hrtime.bigint();
      const result = await withSpan('mcp.tool', { 'mcp.tool.name': name }, () => handler(...args));
      const seconds = Number(process.hrtime.bigint() - start) / 1e9;
      const outcome = result.isError ? 'error' : 'ok';
      onToolCall?.(name, outcome, seconds);
      logger.info('mcp tool call', {
        tool: name,
        outcome,
        duration_ms: Math.round(seconds * 10000) / 10,
        subject: principal.subject,
        client_id: principal.clientId,
      });
      return result;
    });
  };

  // 1. search_knowledge
  server.registerTool(
    'search_knowledge',
    {
      title: 'Search Canonical Knowledge',
      description:
        'Search canonical Distral knowledge pages by keyword/hybrid index with workspace, tag, and page_type filters. Returns verification_status, verified_at, verified_by, and superseded_by on every hit; pass compact: true for voice/mobile sessions.',
      inputSchema: {
        query: z.string().min(1).describe('Search query keywords or natural-language phrase'),
        limit: z.number().int().min(1).max(25).optional().describe('Max results (default 8, max 25)'),
        workspace: z.string().min(1).optional().describe('Optional workspace slug filter'),
        tags: z.array(z.string().min(1)).optional().describe('Optional required tags'),
        page_type: PageTypeSchema.optional().describe('Optional page type filter'),
        include_raw: z
          .boolean()
          .optional()
          .describe('Include opt-in /raw/ source captures if any exist (default false)'),
        compact: z
          .boolean()
          .optional()
          .describe('Return concise voice/mobile-friendly hits while preserving verification_status, superseded_by, and revision (default false)'),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    },
    async (args) =>
      runTool(async () => {
        const { compact, ...searchArgs } = args;
        const res = await knowledge.searchKnowledge(principal, searchArgs);
        const pendingCounts = proposals.getPendingProposalCountsByPath(res.hits.map((h) => h.page_path));
        const hits = res.hits.map((hit) => {
          const pendingCount = pendingCounts.get(hit.page_path) ?? 0;
          const verification_status = pendingCount > 0 ? 'pending_proposal' : hit.verification_status;
          if (compact === true) {
            return {
              page_path: hit.page_path,
              title: hit.title,
              workspace: hit.workspace,
              page_type: hit.page_type,
              status: hit.status,
              verification_status,
              verified_at: hit.verified_at,
              verified_by: hit.verified_by,
              superseded_by: hit.superseded_by,
              revision: hit.revision,
              snippet: hit.snippet.length > 140 ? `${hit.snippet.slice(0, 137)}...` : hit.snippet,
              ...(pendingCount > 0 ? { pending_proposal_count: pendingCount } : {}),
            };
          }
          return {
            ...hit,
            verification_status,
            ...(pendingCount > 0 ? { pending_proposal_count: pendingCount } : {}),
          };
        });
        return { hits, total: res.total };
      }),
  );

  // 2. read_page
  server.registerTool(
    'read_page',
    {
      title: 'Read Canonical Page',
      description:
        'Read a canonical Markdown page with typed frontmatter, current revision SHA, content_hash, backlinks, optional recent commits, verification_status, verified_at, verified_by, and superseded_by. Pass compact: true for voice/mobile sessions.',
      inputSchema: {
        page_path: z
          .string()
          .min(1)
          .optional()
          .describe('Canonical path under wiki/, e.g. wiki/heimdall/architecture.md'),
        page_id: z.string().min(1).optional().describe('Stable page ID, e.g. dst_heimdall_arch'),
        include_backlinks: z.boolean().optional().describe('Include backlinks (default true)'),
        include_recent_revisions: z
          .boolean()
          .optional()
          .describe('Include recent Git revisions for this page (default false)'),
        compact: z
          .boolean()
          .optional()
          .describe('Return concise voice/mobile-friendly payload omitting backlinks/full frontmatter while preserving verification_status, superseded_by, revision, and content_markdown (default false)'),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    },
    async (args) =>
      runTool(async () => {
        const { compact, ...readArgs } = args;
        const page = await knowledge.readPage(principal, {
          ...readArgs,
          ...(compact === true ? { include_backlinks: false, include_recent_revisions: false } : {}),
        });
        const pendingCount = proposals.getPendingProposalCountsByPath([page.page_path]).get(page.page_path) ?? 0;
        const verification_status = deriveVerificationStatus(page.freshness, pendingCount > 0);
        if (compact === true) {
          return {
            page_path: page.page_path,
            title: page.frontmatter.title,
            workspace: page.frontmatter.workspace,
            page_type: page.frontmatter.page_type,
            status: page.frontmatter.status,
            verification_status,
            verified_at: page.verified_at,
            verified_by: page.verified_by,
            superseded_by: page.superseded_by,
            revision: page.revision,
            content_hash: page.content_hash,
            content_markdown: page.content_markdown,
            ...(pendingCount > 0 ? { pending_proposal_count: pendingCount } : {}),
          };
        }
        return {
          ...page,
          verification_status,
          ...(pendingCount > 0 ? { pending_proposal_count: pendingCount } : {}),
        };
      }),
  );

  // 3. list_pages
  server.registerTool(
    'list_pages',
    {
      title: 'List Pages Tree',
      description:
        'List the hierarchical page tree under wiki/ filtered to workspaces authorized for the caller.',
      inputSchema: {
        root_path: z.string().optional().describe('Subtree root under wiki/ (default wiki)'),
        workspace: z.string().optional().describe('Optional workspace slug filter'),
        max_depth: z.number().int().min(1).max(10).optional().describe('Tree depth (default 5)'),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    },
    async (args) => runTool(() => knowledge.listPages(principal, args)),
  );

  // 4. get_revision
  server.registerTool(
    'get_revision',
    {
      title: 'Get Revision / Change Details',
      description:
        'Inspect a specific Git commit revision (diff, trailers, audit log) or list recent revisions for a page or repository.',
      inputSchema: {
        commit_sha: z.string().min(7).optional().describe('Git commit SHA to inspect'),
        page_path: z
          .string()
          .min(1)
          .optional()
          .describe('List recent revisions touching this wiki page'),
        limit: z.number().int().min(1).max(50).optional().describe('Max revisions when listing'),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    },
    async (args) => runTool(() => knowledge.getRevision(principal, args)),
  );

  // 5. create_page
  server.registerTool(
    'create_page',
    {
      title: 'Create Canonical Page',
      description:
        'Create a new canonical Markdown page with typed YAML frontmatter and atomic Git commit. Requires user_directed intent or scoped_task_policy.',
      inputSchema: {
        page_path: z.string().min(1).describe('Target path under wiki/, e.g. wiki/default/auth.md'),
        page_id: z.string().min(1).optional().describe('Optional stable page ID matching ^dst_[a-z0-9][a-z0-9_-]{2,80}$'),
        title: z.string().min(1).max(200).describe('Human-readable page title'),
        workspace: z.string().min(1).optional().describe('Workspace slug (inferred from path if omitted)'),
        page_type: PageTypeSchema.optional().describe('Page type (default note)'),
        status: PageStatusSchema.optional().describe('Page status (default active)'),
        tags: z.array(z.string().min(1)).optional().describe('Classification tags'),
        content_markdown: z.string().min(1).describe('Concise, human-readable Markdown body'),
        sources: z
          .array(SourceRefSchema)
          .optional()
          .describe(
            'Structured source references (Linear issues, PRs, commits, URLs). Any issue IDs, PR numbers, commit SHAs, or external URLs cited in content_markdown MUST also be passed here as structured entries, not only written inline in Markdown.',
          ),
        related: z.array(z.string().min(1)).optional().describe('Related wiki page paths'),
        properties: z
          .record(z.string(), PropertyValueSchema)
          .optional()
          .describe('Typed properties declared for this page type in the ontology (see get_schema), e.g. { "decision_status": "accepted" }'),
        relations: z
          .array(TypedRelationSchema)
          .optional()
          .describe('Typed relations to other pages, e.g. [{ "rel": "implements", "to": "wiki/default/auth-decision.md" }]'),
        review_interval_days: z
          .number()
          .int()
          .min(1)
          .max(3650)
          .optional()
          .describe('How many days a verification of this page stays valid (default: workspace policy)'),
        actor: z.string().min(1).describe('Actor identifier (user or agent name)'),
        client: z.string().min(1).describe('Client identifier (e.g. antigravity, claude-code, claude-ios)'),
        authorization_basis: AuthorizationBasisSchema.describe(
          'Explicit user_directed intent or authorized scoped_task_policy',
        ),
        change_summary: z.string().min(1).optional().describe('Concise Git commit summary'),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async (args) => runTool(() => knowledge.createPage(principal, args)),
  );

  // 6. update_page
  server.registerTool(
    'update_page',
    {
      title: 'Update Canonical Page',
      description:
        'Update an existing canonical Markdown page with optimistic concurrency (expected_revision or expected_content_hash) and atomic Git commit. Returns REVISION_CONFLICT on stale writes. Changing the text or title clears any human verification, so the page shows as unverified until someone re-checks it.',
      inputSchema: {
        page_path: z.string().min(1).describe('Canonical page path under wiki/'),
        expected_revision: z.string().min(7).optional().describe('Expected current Git commit SHA'),
        expected_content_hash: z.string().min(16).optional().describe('Expected current SHA-256 content hash'),
        title: z.string().min(1).max(200).optional(),
        page_type: PageTypeSchema.optional(),
        status: PageStatusSchema.optional(),
        tags: z.array(z.string().min(1)).optional(),
        content_markdown: z.string().min(1).describe('Updated Markdown body preserving any <!-- human:lock --> blocks'),
        sources: z
          .array(SourceRefSchema)
          .optional()
          .describe(
            'Structured source references to attach (Linear issues, PRs, commits, URLs). Any new issue IDs, PR numbers, commit SHAs, or external URLs cited in content_markdown MUST also be passed here as structured entries, not only written inline in Markdown.',
          ),
        append_sources: z.boolean().optional().describe('Append to existing sources (default true)'),
        related: z.array(z.string().min(1)).optional(),
        properties: z
          .record(z.string(), PropertyValueSchema)
          .optional()
          .describe('Replaces the page\'s typed properties (see get_schema)'),
        relations: z
          .array(TypedRelationSchema)
          .optional()
          .describe('Replaces the page\'s typed relations (see get_schema)'),
        superseded_decisions: z
          .array(SupersededDecisionSchema)
          .optional()
          .describe('Decisions replaced by this update'),
        review_interval_days: z
          .number()
          .int()
          .min(1)
          .max(3650)
          .nullable()
          .optional()
          .describe('Days a verification stays valid; null returns to the workspace default'),
        actor: z.string().min(1),
        client: z.string().min(1),
        authorization_basis: AuthorizationBasisSchema,
        change_summary: z.string().min(1).optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    },
    async (args) => runTool(() => knowledge.updatePage(principal, args)),
  );

  // 7. link_pages
  server.registerTool(
    'link_pages',
    {
      title: 'Link or Supersede Pages',
      description:
        'Atomically link, unlink, or record supersession between canonical pages with optimistic concurrency. For action="supersede", source_path is the NEWER replacement page and target_path is the OLDER deprecated page being replaced.',
      inputSchema: {
        action: z.enum(['link', 'unlink', 'supersede']),
        source_path: z
          .string()
          .min(1)
          .describe('Source page path. For supersede: the NEWER replacement page path (the winner that replaces target_path).'),
        target_path: z
          .string()
          .min(1)
          .describe('Target page path. For supersede: the OLDER deprecated page path being replaced by source_path.'),
        expected_revision: z
          .string()
          .min(7)
          .optional()
          .describe('Expected current revision SHA of source_path (for supersede: the NEWER replacement page).'),
        expected_content_hash: z
          .string()
          .min(16)
          .optional()
          .describe('Expected current content hash of source_path (for supersede: the NEWER replacement page).'),
        target_expected_revision: z
          .string()
          .min(7)
          .optional()
          .describe('Required for supersede: expected current revision SHA of target_path (the OLDER deprecated page being replaced).'),
        target_expected_content_hash: z
          .string()
          .min(16)
          .optional()
          .describe('Required for supersede: expected current content hash of target_path (the OLDER deprecated page being replaced).'),
        decision_summary: z.string().optional().describe('Summary of what replaced the superseded page'),
        rationale: z.string().optional(),
        sources: z.array(SourceRefSchema).optional(),
        actor: z.string().min(1),
        client: z.string().min(1),
        authorization_basis: AuthorizationBasisSchema,
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async (args) => runTool(() => knowledge.linkPages(principal, args)),
  );

  // 8. capture_raw_source (opt-in only, disabled by default)
  server.registerTool(
    'capture_raw_source',
    {
      title: 'Capture Raw Source (Opt-In)',
      description:
        'Explicit opt-in source capture into /raw/. Disabled by default by workspace policy; requires raw:write scope and allow_raw_capture=true.',
      inputSchema: {
        topic: z.string().min(1).max(160),
        workspace: z.string().min(1).optional(),
        raw_content: z.string().min(1),
        source_client: z.string().min(1),
        actor: z.string().min(1),
        sources: z.array(SourceRefSchema).optional(),
        authorization_basis: AuthorizationBasisSchema,
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    async (args) => runTool(() => knowledge.captureRawSource(principal, args)),
  );

  // 9. suggest_route (Phase 2 deterministic routing)
  server.registerTool(
    'suggest_route',
    {
      title: 'Suggest Topic / Page Route',
      description:
        'Deterministic, zero-LLM topic/page routing suggestion when the assistant has not chosen a target page.',
      inputSchema: {
        topic: z.string().min(1).describe('Short topic or title for the knowledge update'),
        summary: z.string().optional().describe('Optional summary keywords to improve ranking'),
        tags: z.array(z.string().min(1)).optional(),
        workspace: z.string().min(1).optional(),
        limit: z.number().int().min(1).max(10).optional(),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    },
    async (args) => runTool(() => proposals.suggestRoute(principal, args)),
  );

  // 10. reconcile_conflict (Phase 2 3-way merge & optional LLM assist)
  server.registerTool(
    'reconcile_conflict',
    {
      title: 'Reconcile Overlapping Changes',
      description:
        'Perform 3-way Markdown reconciliation between base_revision, current HEAD, and incoming_markdown without modifying Git.',
      inputSchema: {
        page_path: z.string().min(1),
        base_revision: z.string().min(7).describe('Base commit SHA originally read by the client'),
        incoming_markdown: z.string().min(1),
        use_llm_assist: z
          .boolean()
          .optional()
          .describe('Optional opt-in server LLM reconciliation if enabled on server (default false)'),
        include_mermaid_suggestion: z.boolean().optional(),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    },
    async (args) => runTool(() => proposals.reconcileConflict(principal, args)),
  );

  // 11. propose_change (Phase 2 reviewable proposal — never commits silently)
  server.registerTool(
    'propose_change',
    {
      title: 'Propose Change for Review',
      description:
        'Generate a reviewable change proposal (diff, optional routing/conflict hunks, optional Mermaid diagram) without modifying Git until explicitly approved.',
      inputSchema: {
        operation: z.enum(['create', 'update', 'link', 'supersede']),
        page_path: z.string().min(1).optional(),
        topic_hint: z.string().min(1).optional(),
        title: z.string().min(1).max(200).optional(),
        workspace: z.string().min(1).optional(),
        page_type: PageTypeSchema.optional(),
        tags: z.array(z.string().min(1)).optional(),
        content_markdown: z.string().min(1).optional(),
        expected_revision: z
          .string()
          .min(7)
          .optional()
          .describe('Expected current revision SHA of page_path, or of source_path for link/supersede (for supersede: the NEWER replacement page).'),
        expected_content_hash: z.string().min(16).optional(),
        action: z.enum(['link', 'unlink']).optional(),
        source_path: z
          .string()
          .min(1)
          .optional()
          .describe('Source page path. For supersede: the NEWER replacement page path (the winner that replaces target_path).'),
        target_path: z
          .string()
          .min(1)
          .optional()
          .describe('Target page path. For supersede: the OLDER deprecated page path being replaced by source_path.'),
        target_expected_revision: z
          .string()
          .min(7)
          .optional()
          .describe('Required for supersede: expected current revision SHA of target_path (the OLDER deprecated page being replaced).'),
        decision_summary: z.string().optional(),
        rationale: z.string().optional(),
        sources: z
          .array(SourceRefSchema)
          .optional()
          .describe(
            'Structured source references (Linear issues, PRs, commits, URLs). Any issue IDs, PR numbers, commit SHAs, or external URLs cited in content_markdown MUST also be passed here as structured entries, not only written inline in Markdown.',
          ),
        related: z.array(z.string().min(1)).optional(),
        superseded_decisions: z.array(SupersededDecisionSchema).optional(),
        actor: z.string().min(1),
        client: z.string().min(1),
        authorization_basis: AuthorizationBasisSchema,
        change_summary: z.string().optional(),
        use_llm_assist: z.boolean().optional(),
        include_mermaid_suggestion: z.boolean().optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    async (args) => runTool(() => proposals.proposeChange(principal, args)),
  );

  // 12. list_proposals
  server.registerTool(
    'list_proposals',
    {
      title: 'List Change Proposals',
      description: 'List pending or resolved change proposals in authorized workspaces.',
      inputSchema: {
        status: ProposalStatusSchema.optional(),
        workspace: z.string().optional(),
        limit: z.number().int().min(1).max(100).optional(),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    },
    async (args) => runTool(async () => ({ proposals: proposals.listProposals(principal, args) })),
  );

  // 13. resolve_proposal
  server.registerTool(
    'resolve_proposal',
    {
      title: 'Approve or Reject Change Proposal',
      description:
        'Approve (atomically committing via KnowledgeService with optimistic concurrency) or reject a pending change proposal.',
      inputSchema: {
        proposal_id: z.string().min(1),
        action: z.enum(['approve', 'reject']),
        resolution_note: z.string().optional(),
        override_markdown: z.string().optional(),
        actor: z.string().min(1),
        client: z.string().min(1),
      },
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
    },
    async (args) => runTool(() => proposals.resolveProposal(principal, args)),
  );

  // 14. get_schema
  server.registerTool(
    'get_schema',
    {
      title: 'Get Wiki Schema and Ontology',
      description:
        'Return the page types, typed properties, relation types, workspaces and tags this wiki accepts. Read it before writing typed data.',
      inputSchema: {},
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    },
    async () => runTool(() => knowledge.getSchema(principal)),
  );

  // 15. list_freshness
  server.registerTool(
    'list_freshness',
    {
      title: 'List Page Freshness',
      description:
        'List how fresh each page is: verified, due for review soon, stale, active (never verified) or inactive, with the review interval and days remaining. Use it to find pages that need an update.',
      inputSchema: {
        workspace: z.string().min(1).optional().describe('Only this workspace'),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    },
    async (args) => runTool(() => knowledge.listFreshness(principal, { workspace: args.workspace })),
  );

  // move_page
  server.registerTool(
    'move_page',
    {
      title: 'Move or Rename Page',
      description:
        'Move a page to a new path and/or give it a new title. Every wikilink, related link, supersede link and typed relation that pointed at the old path is updated in the same Git commit. The page keeps its id. Returns REVISION_CONFLICT on stale writes.',
      inputSchema: {
        page_path: z.string().min(1).describe('Current page path under wiki/'),
        new_path: z.string().min(1).optional().describe('New page path under wiki/. Leave out to only rename the title.'),
        title: z.string().min(1).max(200).optional().describe('New title'),
        expected_revision: z.string().min(7).optional().describe('Expected current Git commit SHA of the page'),
        expected_content_hash: z.string().min(16).optional().describe('Expected current SHA-256 content hash'),
        actor: z.string().min(1),
        client: z.string().min(1),
        authorization_basis: AuthorizationBasisSchema,
        change_summary: z.string().min(1).optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async (args) => runTool(() => knowledge.movePage(principal, args)),
  );

  // delete_page
  server.registerTool(
    'delete_page',
    {
      title: 'Delete Page (to Trash)',
      description:
        'Move a page to the trash. People can restore it with restore_page; Git keeps its full history. Links to it are left in place and listed in linked_from so you can fix them. Only delete when the user asked for it.',
      inputSchema: {
        page_path: z.string().min(1).describe('Page path under wiki/'),
        expected_revision: z.string().min(7).optional().describe('Expected current Git commit SHA of the page'),
        expected_content_hash: z.string().min(16).optional().describe('Expected current SHA-256 content hash'),
        actor: z.string().min(1),
        client: z.string().min(1),
        authorization_basis: AuthorizationBasisSchema,
        change_summary: z.string().min(1).optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    },
    async (args) => runTool(() => knowledge.deletePage(principal, args)),
  );

  // list_trash
  server.registerTool(
    'list_trash',
    {
      title: 'List Deleted Pages',
      description: 'List pages in the trash that you can read, newest first, with where they came from.',
      inputSchema: {
        workspace: z.string().min(1).optional().describe('Only this workspace'),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    },
    async (args) => runTool(() => knowledge.listTrash(principal, args)),
  );

  // restore_page
  server.registerTool(
    'restore_page',
    {
      title: 'Restore Page from Trash',
      description:
        'Put a deleted page back at its old path, or at restore_to if a new page has taken that path.',
      inputSchema: {
        trash_path: z.string().min(1).describe('trash/<id>/wiki/... path from list_trash'),
        restore_to: z.string().min(1).optional().describe('Restore to this path instead'),
        actor: z.string().min(1),
        client: z.string().min(1),
        authorization_basis: AuthorizationBasisSchema,
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async (args) => runTool(() => knowledge.restorePage(principal, args)),
  );

  // Prompt for coding-agent Linear-to-Distral handoff
  server.registerPrompt(
    'document-implementation',
    {
      title: 'Document Completed Issue in Distral',
      description:
        'Guides a coding agent to distill implemented work, decisions, test evidence, and limitations into canonical Distral pages.',
      argsSchema: {
        issue_ref: z.string().describe('Issue or PR reference, e.g. ATR-56'),
        target_page: z.string().optional().describe('Known target page path under wiki/'),
      },
    },
    async ({ issue_ref, target_page }) => ({
      messages: [
        {
          role: 'user',
          content: {
            type: 'text',
            text: [
              `Prepare a concise, human-readable Distral Docs update for ${issue_ref}.`,
              target_page
                ? `First call read_page on "${target_page}" to get its current content and revision.`
                : `First call search_knowledge / list_pages to locate the relevant canonical page(s) and their current revisions.`,
              'Include: what changed, why, affected components/files, API/schema/architecture implications, key decisions, limitations, test evidence, and open follow-ups.',
              'Do NOT dump raw chat transcripts. Pass expected_revision and sources=[{ type: "linear_issue", ref: "' +
                issue_ref +
                '" }].',
            ].join('\n'),
          },
        },
      ],
    }),
  );

  // Prompt for voice and mobile brainstorming capture
  server.registerPrompt(
    'capture-voice-brainstorm',
    {
      title: 'Capture Voice Brainstorm to Doc & Follow-up Tickets',
      description:
        'Guides a voice or mobile assistant to distill a spoken brainstorming session into a canonical Distral page plus structured follow-up ticket drafts.',
      argsSchema: {
        topic: z.string().describe('Short topic or title of the brainstorm'),
        workspace: z.string().optional().describe('Target workspace slug'),
        target_page: z.string().optional().describe('Existing page path under wiki/ to update'),
        create_follow_up_tickets: z
          .boolean()
          .optional()
          .describe('Include a structured Follow-up Tickets section ready for tracker sync (default true)'),
      },
    },
    async ({ topic, workspace, target_page, create_follow_up_tickets }) => {
      const includeTickets = create_follow_up_tickets !== false;
      const lines = [
        `Distill the spoken brainstorm on "${topic}" into a canonical Distral Docs page.`,
        target_page
          ? `1. Call read_page on "${target_page}" with compact: true to stay within voice context budgets and check existing truth (verification_status, superseded_by, revision).`
          : `1. Call search_knowledge for "${topic}"${workspace ? ` in workspace "${workspace}"` : ''} with compact: true (and read_page with compact: true if a match exists) to stay within voice context budgets and check verification_status and superseded_by.`,
        '2. Synthesize spoken points into clean canonical Markdown sections: `## Summary`, `## Key Decisions`, and `## Open Questions`. Never dump raw speech transcripts.',
        ...(includeTickets
          ? [
              '3. Include a `## Follow-up Tickets` Markdown table with columns `Title | Priority | Owner | Tracker | Acceptance Criteria` so action items are ready for human review and future outbound tracker sync.',
            ]
          : ['3. Omit follow-up ticket drafts unless the user asks for them.']),
        '4. Save via create_page or update_page (or propose_change for a reviewable draft) with authorization_basis: { mode: "user_directed", user_intent_summary: "Capture voice brainstorm" }. Always pass expected_revision on updates and preserve <!-- human:lock --> blocks.',
        '5. Confirm aloud in 2 concise sentences with the saved page_path and short Git revision SHA.',
      ];
      return {
        messages: [
          {
            role: 'user',
            content: {
              type: 'text',
              text: lines.join('\n'),
            },
          },
        ],
      };
    },
  );

  return server;
}
