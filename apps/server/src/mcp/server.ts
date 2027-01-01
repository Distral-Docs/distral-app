import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { internalError } from '../internal-error.js';
import { DISTRAL_VERSION } from '../version.js';
import { logger } from '../observability/logger.js';
import { withSpan } from '../observability/tracing.js';
import { FULL_TOOLSET_FILTER, type ParsedToolsetFilter } from './toolsets.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import {
  AuthorizationBasisSchema,
  ClaimScopeSchema,
  ClaimStateSchema,
  CodePathPatternSchema,
  ConflictKindSchema,
  ConflictStateSchema,
  DevDocsMetadataSchema,
  DistralError,
  EntityTypeSchema,
  NotFoundError,
  ObservationClaimInputSchema,
  ObservationEntityRefInputSchema,
  ObservationEvidenceInputSchema,
  ObservationSourceKindSchema,
  PageStatusSchema,
  PageTypeSchema,
  PageVisibilitySchema,
  PageZoneSchema,
  ProposalStatusSchema,
  PropertyValueSchema,
  RelationshipObjectKindSchema,
  SourceRefSchema,
  SupersededDecisionSchema,
  TypedRelationSchema,
  ValidationError,
  assertValidConflictTransition,
  canonicalizeJson,
  canonicalizeScopeKey,
  deriveVerificationStatus,
  sha256,
  type AuthPrincipal,
} from '@distral/shared';
import type {
  ExtensionCaller,
  ExtensionRegistry,
  ExtensionTokenIssuer,
  CommentService,
  NotificationStore,
  IngestionService,
  KnowledgeExplainer,
  KnowledgeService,
  ProposalService,
  ReconciliationPipeline,
  ReconciliationStore,
} from '@distral/core';
import {
  importers,
  runDocHygieneSweep,
  BrainstormDecisionSchema,
  BrainstormRejectedAlternativeSchema,
  BrainstormSourceClientSchema,
  FollowUpTicketDraftSchema,
  callExtensionTool,
  captureBrainstorm,
  clientRecipient,
  extractPageActions,
  listExtensionPrompts,
  listExtensionTools,
  renderExtensionPrompt,
  toolListingSchema,
} from '@distral/core';

const SERVER_INSTRUCTIONS_BASE = [
  'Distral Docs is the persistent, model-agnostic canonical knowledge base.',
  'The assistant thinks; the user directs persistence; Distral remembers.',
  'Rules for assistants and coding agents:',
  '1. Search and read relevant canonical pages BEFORE writing so you know the current truth and current revision.',
  '2. Write concise, structured Markdown documentation (decisions, rationale, architecture, implementation notes, tests/evidence, limitations, follow-ups) — never dump full chat transcripts.',
  '3. Every mutation (create_page, update_page, link_pages, move_page, delete_page, restore_page) requires an explicit authorization_basis (user_directed with user_intent_summary, or scoped_task_policy with policy_id and task_ref).',
  '4. Always pass expected_revision (or expected_content_hash) on update_page, link_pages, move_page and delete_page. If you receive REVISION_CONFLICT, re-read the page, reconcile your changes in context, and retry without overwriting another agent.',
  '5. Preserve <!-- distral:lock --> ... <!-- /distral:lock --> (and legacy <!-- human:lock --> ... <!-- /human:lock -->) blocks verbatim.',
  '6. Raw source capture (capture_raw_source) is opt-in and disabled by default; do not use it as the normal save path.',
  '7. Call get_schema once before writing typed data. Record facts other agents will query (status, owner, dates) as properties, and connections between pages as typed relations (depends_on, implements, decided_in ...). If a write returns ONTOLOGY_VIOLATION, fix the listed fields using the allowed values and retry.',
  '8. Inspect verification_status, status, and superseded_by on search_knowledge and read_page results. If a page is superseded, prefer and read the target of superseded_by. Explicitly tell the user when relying on unverified, expired, or pending_proposal pages, and cite the canonical page_path and Git revision SHA. In voice or mobile sessions, pass compact: true on search_knowledge and read_page to keep payloads concise.',
  '9. For structured cross-agent reconciliation, query reconciled facts with query_knowledge and provenance with explain_claim; submit structured, hybrid, or raw observations via ingest_observation (pass idempotency_key to safely retry); and use reconcile_claims to list conflicts, reconcile normalized observations, or propose resolutions for human review (human governance remains on authenticated REST/Web UI endpoints).',
  '10. Keep Distral Docs in sync when finishing changes: after updating repository docs (docs/, README.md, runbooks) or changing architecture, APIs, infrastructure, or operational behavior, call find_affected_pages (passing the repo and changed files) or search_knowledge + read_page for matching canonical pages. Update matching pages directly with update_page using user_directed (when asked) or scoped_task_policy (policy_id: "coding-agent-docs", task_ref: PR/issue/branch) with expected_revision and structured sources when docs are in scope; otherwise stage a reviewable propose_change (and always use propose_change for /docs/specs/, PROPOSALS_ONLY credentials, or uncertain routing).',
].join('\n');

const SERVER_INSTRUCTIONS_COLLAB_RULE =
  '11. People can @mention you in page comments. Call list_notifications at the start of a session, answer in the thread with add_comment (reply_to), and mark_notifications_read when done.';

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

/** Client labels that say "a person in the web app". */
const RESERVED_CLIENTS = new Set(['distral-web-ui', 'web']);

const READ_ONLY_DEMO_TOOLS = new Set([
  'search_knowledge',
  'read_page',
  'list_pages',
  'get_revision',
  'get_schema',
  'list_freshness',
  'list_proposals',
  'list_comments',
  'list_trash',
  'suggest_route',
  'find_affected_pages',
  'query_knowledge',
  'explain_claim',
  'extract_actions',
  'list_import_sources',
]);

export function createDistralMcpServer(deps: {
  /** Public origin of this server; its icons are served from there. */
  baseUrl?: string;
  knowledge: KnowledgeService;
  proposals: ProposalService;
  /** Page comment threads. When absent the comment tools are not registered. */
  comments?: CommentService;
  /** In-app notifications. When absent the notification tools are not registered. */
  notifications?: NotificationStore;
  reconciliation: ReconciliationStore;
  ingestion: IngestionService;
  reconciliationPipeline: ReconciliationPipeline;
  knowledgeExplainer: KnowledgeExplainer;
  /** Export imports in progress; without it, get_import_status is not offered. */
  imports?: importers.ImportSessionService;
  principal: AuthPrincipal;
  /** True on public read-only previews: registers only read-only tools. */
  readOnlyDemo?: boolean;
  /** Optional toolset filter (`?tools=...` or `X-Distral-Tools`). Defaults to full surface. */
  toolsets?: ParsedToolsetFilter;
  /** Called after every tool call with its outcome and duration. */
  onToolCall?: (tool: string, outcome: 'ok' | 'error', seconds: number) => void;
  /** Enabled extensions add their tools and prompts. Left out on read-only demos. */
  extensions?: { registry: ExtensionRegistry; caller: ExtensionCaller; distralUrl: string; issueToken?: ExtensionTokenIssuer };
}): McpServer {
  const {
    knowledge,
    proposals,
    comments,
    notifications,
    reconciliation,
    ingestion,
    reconciliationPipeline,
    knowledgeExplainer,
    principal,
    readOnlyDemo = false,
    toolsets = FULL_TOOLSET_FILTER,
    onToolCall,
  } = deps;

  const instructionLines: string[] = [SERVER_INSTRUCTIONS_BASE];
  if (toolsets.isFull || toolsets.allowedBuiltins.has('list_notifications')) {
    instructionLines.push(SERVER_INSTRUCTIONS_COLLAB_RULE);
  }
  if (readOnlyDemo) {
    instructionLines.push(
      'NOTE: This is a read-only live preview instance. Only read-only tools are available; mutations and authentication are disabled.',
    );
  }
  if (!toolsets.isFull) {
    instructionLines.push(
      `NOTE: This connection is scoped to toolset(s): ${toolsets.raw}. Only the tools in this profile are available.`,
    );
  }
  const instructions = instructionLines.join('\n');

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
    if (!toolsets.isFull && !name.includes('__') && !toolsets.allowedBuiltins.has(name)) {
      return undefined;
    }
    return registerTool(name, config, async (...args: unknown[]) => {
      // `distral-web-ui` marks a person's edit in the web app; a connected client can't claim it.
      const input = args[0] as { client?: unknown } | undefined;
      if (typeof input?.client === 'string' && RESERVED_CLIENTS.has(input.client.trim().toLowerCase())) {
        input.client = principal.clientId;
      }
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

  const recordReadReceipt = async (params: {
    tool: string;
    args: unknown;
    workspace: string;
    returnedPages?: Array<{ page_id: string; page_path: string; content_hash: string }>;
    summary: string;
  }) => {
    const snapshotSha = await knowledge.store.getHeadSha().catch(() => undefined);
    const queryHash = sha256(canonicalizeJson(params.args ?? {}));
    const returnedPages = params.returnedPages ?? [];
    const rec = knowledge.audit.record({
      actor: principal.subject,
      client: principal.clientId,
      subject: principal.subject,
      operation: `mcp:${params.tool}`,
      workspace: params.workspace,
      pageIds: returnedPages.map((p) => p.page_id),
      pagePaths: returnedPages.map((p) => p.page_path),
      sources: [],
      outcome: 'read',
      summary: params.summary,
      queryHash,
      snapshotSha,
      returnedPages,
    });
    return {
      receipt_id: rec.id,
      seq: rec.seq ?? null,
      receipt_hash: rec.receiptHash ?? null,
      snapshot_sha: snapshotSha ?? null,
    };
  };

  // 1. search_knowledge
  server.registerTool(
    'search_knowledge',
    {
      title: 'Search Canonical Knowledge',
      description:
        'Search canonical Distral knowledge pages by keyword/hybrid index with workspace, tag, and page_type filters. Returns verification_status, verified_at, verified_by, and superseded_by on every hit. When a misspelled word was put right, corrected_query holds the words the hits are for. Pass compact: true for voice/mobile sessions.',
      inputSchema: {
        query: z.string().min(1).describe('Search query keywords or natural-language phrase'),
        limit: z.number().int().min(1).max(25).optional().describe('Max results (default 8, max 25)'),
        workspace: z.string().min(1).optional().describe('Optional workspace slug filter'),
        tags: z.array(z.string().min(1)).optional().describe('Optional required tags'),
        page_type: PageTypeSchema.optional().describe('Optional page type filter'),
        zone: PageZoneSchema.optional().describe('Optional zone filter: wiki or docs'),
        visibility: PageVisibilitySchema.optional().describe('Optional visibility filter: private or public'),
        api_version: z.string().min(1).optional().describe('Optional developer docs API version filter'),
        snapshot_id: z.string().min(1).optional().describe('Optional pinned snapshot id to search against'),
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
        const audit_receipt = await recordReadReceipt({
          tool: 'search_knowledge',
          args,
          workspace: searchArgs.workspace ?? (principal.workspaces.includes('*') ? 'all' : (principal.workspaces[0] ?? 'default')),
          returnedPages: res.hits.map((h) => ({
            page_id: h.page_id,
            page_path: h.page_path,
            content_hash: h.revision,
          })),
          summary: `MCP search_knowledge returned ${hits.length} hit(s)`,
        });
        return {
          hits,
          total: res.total,
          ...(res.corrected_query ? { corrected_query: res.corrected_query } : {}),
          audit_receipt,
        };
      }),
  );

  // 2. read_page
  type LoadedPage = Awaited<ReturnType<KnowledgeService['readPage']>>;
  const formatReadPage = (page: LoadedPage, pendingCount: number, compact: boolean) => {
    const verification_status = deriveVerificationStatus(page.freshness, pendingCount > 0);
    if (compact) {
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
  };

  server.registerTool(
    'read_page',
    {
      title: 'Read Canonical Page',
      description:
        'Read one canonical Markdown page (page_path or page_id) or batch-read up to 10 pages (page_paths / page_ids) with typed frontmatter, current revision SHA, content_hash, backlinks, optional recent commits, verification_status, verified_at, verified_by, and superseded_by. Pass compact: true for voice/mobile sessions or smaller batch payloads.',
      inputSchema: {
        page_path: z
          .string()
          .min(1)
          .optional()
          .describe('Canonical path under wiki/, e.g. wiki/heimdall/architecture.md'),
        page_id: z.string().min(1).optional().describe('Stable page ID, e.g. dst_heimdall_arch'),
        page_paths: z
          .array(z.string().min(1))
          .min(1)
          .max(10)
          .optional()
          .describe('Batch mode: up to 10 canonical wiki/ paths to read in one call (mutually exclusive with page_path/page_id)'),
        page_ids: z
          .array(z.string().min(1))
          .min(1)
          .max(10)
          .optional()
          .describe('Batch mode: up to 10 stable page IDs to read in one call (mutually exclusive with page_path/page_id)'),
        include_backlinks: z.boolean().optional().describe('Include backlinks (default true)'),
        include_recent_revisions: z
          .boolean()
          .optional()
          .describe('Include recent Git revisions for this page (default false)'),
        snapshot_id: z.string().min(1).optional().describe('Optional pinned snapshot id to read from'),
        compact: z
          .boolean()
          .optional()
          .describe('Return concise voice/mobile-friendly payload omitting backlinks/full frontmatter while preserving verification_status, superseded_by, revision, and content_markdown (default false)'),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    },
    async (args) =>
      runTool(async () => {
        const { compact, page_paths, page_ids, ...readArgs } = args;
        const isBatch = (page_paths && page_paths.length > 0) || (page_ids && page_ids.length > 0);
        if (isBatch) {
          if (readArgs.page_path || readArgs.page_id) {
            throw new ValidationError(
              'Use either page_path/page_id for a single page or page_paths/page_ids for a batch read, not both.',
            );
          }
          knowledge.policy.assertScope(principal, 'knowledge:read');

          const targets: Array<{ kind: 'path' | 'id'; ref: string }> = [];
          const seenTargets = new Set<string>();
          for (const ref of page_paths ?? []) {
            const key = `path:${ref}`;
            if (!seenTargets.has(key)) {
              seenTargets.add(key);
              targets.push({ kind: 'path', ref });
            }
          }
          for (const ref of page_ids ?? []) {
            const key = `id:${ref}`;
            if (!seenTargets.has(key)) {
              seenTargets.add(key);
              targets.push({ kind: 'id', ref });
            }
          }
          if (targets.length > 10) {
            throw new ValidationError('Batch read_page supports at most 10 pages per call.');
          }

          const loaded: LoadedPage[] = [];
          const seenPagePaths = new Set<string>();
          const errors: Array<{ ref: string; error: string; message: string }> = [];
          for (const target of targets) {
            try {
              const page = await knowledge.readPage(principal, {
                ...(target.kind === 'path' ? { page_path: target.ref } : { page_id: target.ref }),
                include_backlinks: compact === true ? false : readArgs.include_backlinks,
                include_recent_revisions: compact === true ? false : readArgs.include_recent_revisions,
              });
              if (!seenPagePaths.has(page.page_path)) {
                seenPagePaths.add(page.page_path);
                loaded.push(page);
              }
            } catch (err) {
              if (err instanceof DistralError) {
                errors.push({ ref: target.ref, error: err.code, message: err.message });
              } else {
                throw err;
              }
            }
          }

          const pendingCounts = proposals.getPendingProposalCountsByPath(loaded.map((p) => p.page_path));
          const pages = loaded.map((p) =>
            formatReadPage(p, pendingCounts.get(p.page_path) ?? 0, compact === true),
          );
          const workspaces = new Set(loaded.map((p) => p.frontmatter.workspace));
          const workspace =
            workspaces.size === 1
              ? loaded[0]!.frontmatter.workspace
              : workspaces.size > 1
                ? 'multi'
                : principal.workspaces.includes('*')
                  ? 'all'
                  : (principal.workspaces[0] ?? 'default');
          const audit_receipt = await recordReadReceipt({
            tool: 'read_page',
            args,
            workspace,
            returnedPages: loaded.map((p) => ({
              page_id: p.frontmatter.id,
              page_path: p.page_path,
              content_hash: p.content_hash,
            })),
            summary: `MCP read_page batch (${loaded.length}/${targets.length} pages)`,
          });
          return {
            pages,
            errors,
            requested: targets.length,
            returned: pages.length,
            audit_receipt,
          };
        }

        const page = await knowledge.readPage(principal, {
          ...readArgs,
          ...(compact === true ? { include_backlinks: false, include_recent_revisions: false } : {}),
        });
        const pendingCount = proposals.getPendingProposalCountsByPath([page.page_path]).get(page.page_path) ?? 0;
        const audit_receipt = await recordReadReceipt({
          tool: 'read_page',
          args,
          workspace: page.frontmatter.workspace,
          returnedPages: [
            {
              page_id: page.frontmatter.id,
              page_path: page.page_path,
              content_hash: page.content_hash,
            },
          ],
          summary: `MCP read_page ${page.page_path}`,
        });
        return {
          ...formatReadPage(page, pendingCount, compact === true),
          audit_receipt,
        };
      }),
  );

  // 3. list_pages
  server.registerTool(
    'list_pages',
    {
      title: 'List Pages Tree',
      description:
        'List the hierarchical page tree under wiki/ or docs/ filtered to workspaces authorized for the caller.',
      inputSchema: {
        root_path: z.string().optional().describe('Subtree root under wiki/ or docs/ (default wiki)'),
        workspace: z.string().optional().describe('Optional workspace slug filter'),
        zone: PageZoneSchema.optional().describe('Optional zone filter: wiki or docs'),
        visibility: PageVisibilitySchema.optional().describe('Optional visibility filter: private or public'),
        api_version: z.string().min(1).optional().describe('Optional developer docs API version filter'),
        snapshot_id: z.string().min(1).optional().describe('Optional pinned snapshot id to list from'),
        max_depth: z.number().int().min(1).max(10).optional().describe('Tree depth (default 5)'),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    },
    async (args) =>
      runTool(async () => {
        const res = await knowledge.listPages(principal, args);
        const audit_receipt = await recordReadReceipt({
          tool: 'list_pages',
          args,
          workspace: args.workspace ?? (principal.workspaces.includes('*') ? 'all' : (principal.workspaces[0] ?? 'default')),
          summary: `MCP list_pages (${args.root_path ?? 'wiki'})`,
        });
        return { ...res, audit_receipt };
      }),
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

  // 4b. find_affected_pages
  server.registerTool(
    'find_affected_pages',
    {
      title: 'Find Affected Documentation Pages',
      description:
        'Find canonical Distral Docs pages affected by a list of changed code or repository files. Deterministically matches page code_paths globs first, optionally falls back to hybrid search, and returns the workspace auto_sync_mode.',
      inputSchema: {
        files: z.array(z.string().min(1).max(500)).min(1).max(200).describe('Changed file paths relative to repo root'),
        repo: z.string().min(1).max(200).optional().describe('Optional repository name, e.g. org/repo or repo'),
        workspace: z.string().min(1).max(64).optional().describe('Optional workspace slug filter'),
        limit: z.number().int().min(1).max(25).optional().describe('Max affected pages to return (default 8)'),
        include_search_fallback: z
          .boolean()
          .optional()
          .describe('Fall back to hybrid search when fewer than limit pages match code_paths (default true)'),
        include_ontology_relations: z
          .boolean()
          .optional()
          .describe('Follow 1-hop typed ontology relation backlinks from matched pages (default true)'),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    },
    async (args) =>
      runTool(async () => {
        const result = await knowledge.findAffectedPages(principal, args);
        const workspace =
          args.workspace ??
          (principal.workspaces.includes('*') ? 'all' : (principal.workspaces[0] ?? 'default'));
        const audit_receipt = await recordReadReceipt({
          tool: 'find_affected_pages',
          args,
          workspace,
          returnedPages: result.affected.map((p) => ({
            page_id: p.page_id,
            page_path: p.page_path,
            content_hash: '',
          })),
          summary: `MCP find_affected_pages (${result.affected.length} match(es) for ${args.files.length} file(s))`,
        });
        return { ...result, audit_receipt };
      }),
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
        workspace: z.string().min(1).optional().describe('Workspace slug. Only for a page directly under wiki/; otherwise the folder in page_path decides'),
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
        code_paths: z
          .array(z.string().min(1).max(260))
          .max(100)
          .optional()
          .describe('Optional file globs (e.g. my-repo:src/auth/**) linking code changes to this page'),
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
        zone: PageZoneSchema.optional().describe('Content zone: wiki (internal) or docs (developer/API docs)'),
        visibility: PageVisibilitySchema.optional().describe('Visibility: private (default) or public (served at /public and /llms.txt when active)'),
        dev_docs: DevDocsMetadataSchema.optional().describe('Optional developer/API docs metadata (spec_source, operation_id, method, path, version, llms_include)'),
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
        code_paths: z
          .array(z.string().min(1).max(260))
          .max(100)
          .optional()
          .describe('Replaces tracked file globs linking code changes to this page (e.g. my-repo:src/auth/**)'),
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
        zone: PageZoneSchema.optional(),
        visibility: PageVisibilitySchema.optional(),
        dev_docs: DevDocsMetadataSchema.nullable().optional(),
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
        code_paths: z.array(CodePathPatternSchema).optional(),
        properties: z.record(z.string(), PropertyValueSchema).optional(),
        relations: z.array(TypedRelationSchema).optional(),
        zone: PageZoneSchema.optional(),
        visibility: PageVisibilitySchema.optional(),
        dev_docs: DevDocsMetadataSchema.optional(),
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
        reviewers: z
          .array(z.string().min(1).max(200))
          .max(20)
          .optional()
          .describe(
            'People or agents to ask for a review, by @handle (usually the part of their email before the @). They are notified. Without reviewers, the page\'s watchers are told.',
          ),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    async (args) => runTool(() => proposals.proposeChange(principal, args)),
  );

  // Page comment threads: agents read the discussion on a page, join it, and close threads
  // they have dealt with. Merging a comment into the page stays a human action in the web app.
  if (comments) {
    server.registerTool(
      'list_comments',
      {
        title: 'List Page Comments',
        description:
          'List the comment threads on a page, newest first, each with its replies oldest first. Read them before editing a page that people are discussing, and answer open questions with add_comment.',
        inputSchema: {
          page_path: z.string().min(1).describe('Canonical page path, e.g. wiki/team/auth-spec.md'),
          status: z.enum(['open', 'resolved', 'merged']).optional().describe('Only threads with this status'),
          proposal_id: z
            .string()
            .min(1)
            .optional()
            .describe('Only the discussion on this proposed change (page_path is its target page).'),
        },
        annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
      },
      async (args) => runTool(async () => ({ threads: comments.listComments(principal, args) })),
    );

    server.registerTool(
      'add_comment',
      {
        title: 'Comment on a Page',
        description:
          'Start a comment thread on a page, or reply to one with reply_to. Use it to ask people a question, explain a change you made, or flag something for review instead of editing the page directly. Mention someone with @ and their handle (usually the part of their email before the @) to notify them. A reply to a resolved thread opens it again.',
        inputSchema: {
          page_path: z.string().min(1).optional().describe('Page to comment on. Required when starting a thread.'),
          reply_to: z.string().min(1).optional().describe('Comment id of the thread to reply to.'),
          proposal_id: z
            .string()
            .min(1)
            .optional()
            .describe('Start the thread on this proposed change instead of the page, e.g. to answer review feedback.'),
          body: z.string().min(1).max(5000),
          section_heading: z.string().optional().describe('Heading of the section the thread is about (new threads only).'),
          quote_text: z.string().max(2000).optional().describe('Exact text the thread is about (new threads only).'),
          suggested_markdown: z
            .string()
            .max(15000)
            .optional()
            .describe('Markdown a person can merge into the section with one click (new threads only).'),
        },
        annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
      },
      async (args) =>
        runTool(async () => {
          if (!args.page_path && !args.reply_to && !args.proposal_id) {
            throw new ValidationError('Send page_path to start a thread, or reply_to to answer one.');
          }
          const onProposal =
            args.proposal_id && !args.reply_to ? proposals.getProposal(principal, args.proposal_id) : null;
          const comment = await comments.createComment(principal, {
            ...(onProposal
              ? { proposal_id: onProposal.id, workspace: onProposal.workspace, page_path: onProposal.target_path }
              : {}),
            page_path: onProposal ? onProposal.target_path : args.page_path,
            parent_id: args.reply_to,
            body: args.body,
            section_heading: args.section_heading,
            quote_text: args.quote_text,
            suggested_markdown: args.suggested_markdown,
          });
          return { comment };
        }),
    );

    server.registerTool(
      'resolve_comment',
      {
        title: 'Resolve or Reopen a Comment Thread',
        description:
          'Mark a comment thread resolved once its question is answered or its change is made, or reopen it. Pass the id of the comment that starts the thread.',
        inputSchema: {
          comment_id: z.string().min(1),
          action: z.enum(['resolve', 'reopen']),
        },
        annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
      },
      async (args) =>
        runTool(() =>
          comments.resolveComment(principal, {
            comment_id: args.comment_id,
            action: args.action,
            actor: principal.subject,
            client: principal.clientId,
          }),
        ),
    );
  }

  // Notifications addressed to this agent: @mentions and replies in threads it wrote in.
  if (notifications) {
    const recipients = [clientRecipient(principal.clientId)];
    const canRead = (ws: string) => principal.workspaces.includes('*') || principal.workspaces.includes(ws);
    server.registerTool(
      'list_notifications',
      {
        title: 'List Notifications',
        description:
          'List notifications for this agent, newest first: comments that @mention it, and replies in comment threads it wrote in. Check them at the start of a session and answer with add_comment, then mark them read.',
        inputSchema: {
          unread_only: z.boolean().optional().describe('Only notifications not marked read yet (default true).'),
          limit: z.number().int().min(1).max(100).optional(),
        },
        annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
      },
      async (args) =>
        runTool(async () => ({
          notifications: notifications.list(recipients, {
            unreadOnly: args.unread_only ?? true,
            limit: args.limit,
            canRead,
          }),
          unread_count: notifications.unreadCount(recipients, canRead),
        })),
    );

    server.registerTool(
      'mark_notifications_read',
      {
        title: 'Mark Notifications Read',
        description: 'Mark notifications read once you have dealt with them: pass their ids, or all: true.',
        inputSchema: {
          ids: z.array(z.string().min(1)).max(500).optional(),
          all: z.boolean().optional(),
        },
        annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
      },
      async (args) =>
        runTool(async () => {
          if (!args.all && !(args.ids && args.ids.length > 0)) {
            throw new ValidationError('Send ids, or all: true.');
          }
          return {
            marked: notifications.markRead(recipients, args.all ? 'all' : args.ids!),
            unread_count: notifications.unreadCount(recipients, canRead),
          };
        }),
    );
  }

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
        'Return the page types, typed properties, relation types, workspaces, tags, and active extension templates this wiki accepts. Read it before writing typed data.',
      inputSchema: {},
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    },
    async () => runTool(() => knowledge.getSchema(principal)),
  );

  // query_ontology
  server.registerTool(
    'query_ontology',
    {
      title: 'Query Typed Ontology & Traverse Relations',
      description:
        'Filter pages by typed ontology properties, group counts, or zone/visibility/freshness, or walk typed relations across multiple hops (mode: "traverse") within your readable workspaces.',
      inputSchema: {
        mode: z.enum(['filter', 'traverse']).optional(),
        workspace: z.string().min(1).optional(),
        zone: PageZoneSchema.optional(),
        page_type: z.union([PageTypeSchema, z.array(PageTypeSchema)]).optional(),
        status: z.union([PageStatusSchema, z.array(PageStatusSchema)]).optional(),
        tags: z.array(z.string().min(1)).optional(),
        verification_status: z
          .union([
            z.enum(['verified', 'expired', 'unverified', 'pending_proposal']),
            z.array(z.enum(['verified', 'expired', 'unverified', 'pending_proposal'])),
          ])
          .optional(),
        where: z
          .array(
            z.object({
              property: z.string().min(1),
              op: z.enum(['eq', 'neq', 'in', 'contains', 'gt', 'gte', 'lt', 'lte', 'exists']),
              value: PropertyValueSchema.optional(),
            }),
          )
          .max(25)
          .optional(),
        group_by: z.string().min(1).optional(),
        sort_by: z.string().min(1).optional(),
        sort_dir: z.enum(['asc', 'desc']).optional(),
        limit: z.number().int().min(1).max(200).optional(),
        offset: z.number().int().min(0).optional(),
        from_page: z.string().min(1).optional().describe('Starting page path or id for mode: "traverse"'),
        rel: z.union([z.string().min(1), z.array(z.string().min(1))]).optional(),
        direction: z.enum(['outgoing', 'incoming', 'both']).optional(),
        max_hops: z.number().int().min(1).max(5).optional(),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    },
    async (args) =>
      runTool(async () => {
        const result = await knowledge.queryOntology(principal, {
          ...args,
          sort_by: args.sort_by as
            | 'title'
            | 'updated_at'
            | 'page_type'
            | 'status'
            | `property:${string}`
            | undefined,
        });
        const audit_receipt = await recordReadReceipt({
          tool: 'query_ontology',
          args,
          workspace: args.workspace ?? '*',
          returnedPages: result.items.slice(0, 50).map((i) => ({
            page_id: i.page_id,
            page_path: i.page_path,
            content_hash: sha256(i.revision),
          })),
          summary: `MCP query_ontology (${result.mode}) returned ${result.items.length}/${result.total}`,
        });
        return { ...result, audit_receipt };
      }),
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
        include_hygiene: z
          .boolean()
          .optional()
          .describe('Include workspace hygiene findings (near-duplicates, scalar contradictions, broken links, missing specs).'),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    },
    async (args) =>
      runTool(async () => {
        const freshness = await knowledge.listFreshness(principal, { workspace: args.workspace });
        if (!args.include_hygiene) return freshness;
        const hygiene = await runDocHygieneSweep({
          knowledge,
          reconciliation,
          principal,
          workspace: args.workspace,
        });
        return { ...freshness, hygiene };
      }),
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

  // ingest_observation
  server.registerTool(
    'ingest_observation',
    {
      title: 'Ingest Observation',
      description:
        'Ingest a structured, hybrid, or unstructured raw observation into the reconciliation engine (and run reconciliation by default), or inspect ingestion status with mode: "status". Always pass idempotency_key when retrying.',
      inputSchema: {
        mode: z
          .enum(['ingest', 'status'])
          .optional()
          .describe('Operation mode: "ingest" (default) or "status" to inspect an existing observation'),
        observation_id: z
          .string()
          .min(1)
          .optional()
          .describe('Observation ID (required when mode is "status")'),
        reconcile: z
          .boolean()
          .optional()
          .describe('Run Stages 3, 4, and 6 immediately after ingestion (default true; false runs Stages 1-2 only)'),
        workspace: z.string().trim().min(1).max(64).optional().describe('Target workspace slug'),
        idempotency_key: z
          .string()
          .trim()
          .min(1)
          .max(200)
          .optional()
          .describe('Client-scoped idempotency key for safe retries'),
        source_kind: ObservationSourceKindSchema.optional().describe(
          'Source kind (required when mode is "ingest")',
        ),
        actor: z
          .string()
          .trim()
          .min(1)
          .max(160)
          .optional()
          .describe('Originating actor label (defaults to authenticated subject)'),
        client: z
          .string()
          .trim()
          .min(1)
          .max(160)
          .optional()
          .describe('Originating client identifier (defaults to authenticated client)'),
        observed_at: z.string().datetime().optional().describe('ISO-8601 observation timestamp'),
        raw_text: z
          .string()
          .max(500_000)
          .optional()
          .describe('Unstructured raw observation text (stored immutably; triggers extraction_required when claims are omitted)'),
        raw_metadata: z.record(z.string(), z.unknown()).optional(),
        entities: z.array(ObservationEntityRefInputSchema).max(100).optional(),
        claims: z.array(ObservationClaimInputSchema).max(200).optional(),
        evidence: z.array(ObservationEvidenceInputSchema).max(100).optional(),
        authorization_basis: AuthorizationBasisSchema.optional().describe(
          'Explicit authorization basis (required when mode is "ingest")',
        ),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) =>
      runTool(async () => {
        if (args.mode === 'status') {
          if (!args.observation_id) {
            throw new ValidationError('observation_id is required when mode is "status".');
          }
          const wsPolicy = await knowledge.policy.loadWorkspacePolicy();
          const workspace = args.workspace ?? wsPolicy.default_workspace;
          return ingestion.getObservationStatus(principal, {
            workspace,
            observationId: args.observation_id,
          });
        }
        if (!args.source_kind) {
          throw new ValidationError('source_kind is required when mode is "ingest".');
        }
        if (!args.authorization_basis) {
          throw new ValidationError('authorization_basis is required when mode is "ingest".');
        }
        const payload = {
          ...(args.workspace ? { workspace: args.workspace } : {}),
          ...(args.idempotency_key ? { idempotency_key: args.idempotency_key } : {}),
          source_kind: args.source_kind,
          actor: args.actor ?? principal.subject,
          client: args.client ?? principal.clientId,
          ...(args.observed_at ? { observed_at: args.observed_at } : {}),
          ...(args.raw_text !== undefined ? { raw_text: args.raw_text } : {}),
          ...(args.raw_metadata ? { raw_metadata: args.raw_metadata } : {}),
          ...(args.entities ? { entities: args.entities } : {}),
          ...(args.claims ? { claims: args.claims } : {}),
          ...(args.evidence ? { evidence: args.evidence } : {}),
          authorization_basis: args.authorization_basis,
        };
        return args.reconcile === false
          ? ingestion.ingestObservation(principal, payload)
          : reconciliationPipeline.ingestAndReconcile(principal, payload);
      }),
  );

  // query_knowledge
  server.registerTool(
    'query_knowledge',
    {
      title: 'Query Reconciled Knowledge',
      description:
        'Query canonical reconciled entities, active claims, historical belief states (recorded time), real-world validity intervals (valid time), belief diffs, or typed relationships.',
      inputSchema: {
        mode: z
          .enum([
            'entities',
            'current_claims',
            'historical_belief',
            'valid_at',
            'diff_beliefs',
            'related',
          ])
          .optional()
          .describe('Query mode (default "current_claims")'),
        workspace: z.string().trim().min(1).max(64).optional(),
        query: z.string().trim().min(1).max(200).optional(),
        entity_id: z.string().min(1).optional(),
        entity_type: EntityTypeSchema.optional(),
        predicate: z.string().min(1).optional(),
        scope: ClaimScopeSchema.optional(),
        state: ClaimStateSchema.optional(),
        include_superseded: z.boolean().optional(),
        as_of_recorded: z.string().datetime().optional(),
        as_of_valid: z.string().datetime().optional(),
        from_recorded_at: z.string().datetime().optional(),
        to_recorded_at: z.string().datetime().optional(),
        object_kind: RelationshipObjectKindSchema.optional(),
        object_id: z.string().min(1).optional(),
        limit: z.number().int().min(1).max(200).optional(),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    },
    async (args) =>
      runTool(async () => {
        knowledge.policy.assertScope(principal, 'knowledge:read');
        const mode = args.mode ?? 'current_claims';
        const limit = args.limit ?? 50;
        const scopeKey = args.scope ? canonicalizeScopeKey(args.scope) : undefined;
        const needle = args.query?.toLowerCase();

        if (mode === 'entities') {
          if (args.workspace) knowledge.policy.assertWorkspaceAccess(principal, args.workspace);
          const fetchLimit = needle ? Math.min(Math.max(limit * 4, 200), 500) : limit;
          const allEntities = reconciliation.listEntities({
            allowedWorkspaces: principal.workspaces,
            workspace: args.workspace,
            entityType: args.entity_type,
            limit: fetchLimit,
          });
          const aliasesByEntityId: Record<string, string[]> = {};
          const filtered = allEntities.filter((entity) => {
            const aliases = reconciliation
              .listEntityAliases(entity.workspace, entity.id)
              .map((a) => a.alias);
            aliasesByEntityId[entity.id] = aliases;
            if (!needle) return true;
            return (
              entity.canonical_name.toLowerCase().includes(needle) ||
              (entity.external_key?.toLowerCase().includes(needle) ?? false) ||
              entity.description.toLowerCase().includes(needle) ||
              aliases.some((alias) => alias.toLowerCase().includes(needle))
            );
          });
          const entities = filtered.slice(0, limit);
          const trimmedAliases: Record<string, string[]> = {};
          for (const ent of entities) {
            trimmedAliases[ent.id] = aliasesByEntityId[ent.id] ?? [];
          }
          const audit_receipt = await recordReadReceipt({
            tool: 'query_knowledge',
            args,
            workspace: args.workspace ?? (principal.workspaces.includes('*') ? 'all' : (principal.workspaces[0] ?? 'default')),
            summary: `MCP query_knowledge (entities) returned ${entities.length}`,
          });
          return { mode, entities, aliases_by_entity_id: trimmedAliases, total: entities.length, audit_receipt };
        }

        if (mode === 'current_claims') {
          if (args.workspace) knowledge.policy.assertWorkspaceAccess(principal, args.workspace);
          const fetchLimit = needle ? Math.min(Math.max(limit * 4, 200), 500) : limit;
          const rawClaims = reconciliation.listClaims({
            allowedWorkspaces: principal.workspaces,
            workspace: args.workspace,
            entityId: args.entity_id,
            predicate: args.predicate,
            scopeKey,
            state: args.state,
            includeSuperseded: args.include_superseded,
            limit: fetchLimit,
          });
          const claims = (
            needle
              ? rawClaims.filter((claim) => {
                  const valText =
                    typeof claim.value === 'string' ? claim.value : JSON.stringify(claim.value);
                  return (
                    claim.predicate.toLowerCase().includes(needle) ||
                    claim.scope_key.toLowerCase().includes(needle) ||
                    valText.toLowerCase().includes(needle)
                  );
                })
              : rawClaims
          ).slice(0, limit);
          const audit_receipt = await recordReadReceipt({
            tool: 'query_knowledge',
            args,
            workspace: args.workspace ?? (principal.workspaces.includes('*') ? 'all' : (principal.workspaces[0] ?? 'default')),
            summary: `MCP query_knowledge (current_claims) returned ${claims.length}`,
          });
          return { mode, claims, total: claims.length, audit_receipt };
        }

        const wsPolicy = await knowledge.policy.loadWorkspacePolicy();
        const workspace = args.workspace ?? wsPolicy.default_workspace;

        if (mode === 'historical_belief') {
          if (!args.as_of_recorded) {
            throw new ValidationError('as_of_recorded is required for mode "historical_belief".');
          }
          const report = knowledgeExplainer.reconstructBelief(principal, {
            workspace,
            asOfRecorded: args.as_of_recorded,
            entityId: args.entity_id,
            predicate: args.predicate,
            scopeKey,
            includeSuperseded: args.include_superseded,
          });
          const audit_receipt = await recordReadReceipt({
            tool: 'query_knowledge',
            args,
            workspace,
            summary: `MCP query_knowledge (historical_belief)`,
          });
          return { ...report, audit_receipt };
        }

        if (mode === 'valid_at') {
          if (!args.as_of_valid) {
            throw new ValidationError('as_of_valid is required for mode "valid_at".');
          }
          knowledge.policy.assertWorkspaceAccess(principal, workspace);
          const claims = reconciliation.queryClaimsValidAt(workspace, args.as_of_valid, {
            entityId: args.entity_id,
            predicate: args.predicate,
            scopeKey,
            includeSuperseded: args.include_superseded,
          });
          const audit_receipt = await recordReadReceipt({
            tool: 'query_knowledge',
            args,
            workspace,
            summary: `MCP query_knowledge (valid_at) returned ${claims.length}`,
          });
          return { mode, workspace, as_of_valid: args.as_of_valid, claims, total: claims.length, audit_receipt };
        }

        if (mode === 'diff_beliefs') {
          if (!args.from_recorded_at || !args.to_recorded_at) {
            throw new ValidationError(
              'from_recorded_at and to_recorded_at are required for mode "diff_beliefs".',
            );
          }
          const report = knowledgeExplainer.diffBeliefs(principal, {
            workspace,
            fromRecordedAt: args.from_recorded_at,
            toRecordedAt: args.to_recorded_at,
            entityId: args.entity_id,
            predicate: args.predicate,
            scopeKey,
          });
          const audit_receipt = await recordReadReceipt({
            tool: 'query_knowledge',
            args,
            workspace,
            summary: `MCP query_knowledge (diff_beliefs)`,
          });
          return { ...report, audit_receipt };
        }

        // mode === 'related'
        if (!args.object_id) {
          throw new ValidationError('object_id is required for mode "related".');
        }
        knowledge.policy.assertWorkspaceAccess(principal, workspace);
        const relationships = reconciliation.listRelationshipsForObject(
          workspace,
          args.object_kind ?? 'entity',
          args.object_id,
        );
        const audit_receipt = await recordReadReceipt({
          tool: 'query_knowledge',
          args,
          workspace,
          summary: `MCP query_knowledge (related) returned ${relationships.length}`,
        });
        return { mode, workspace, relationships, total: relationships.length, audit_receipt };
      }),
  );

  // explain_claim
  server.registerTool(
    'explain_claim',
    {
      title: 'Explain Claim or Entity Provenance',
      description:
        'Return the auditable explanation for why Distral believes a claim (or all claims for an entity): 5D evidence profile, lineage/echo-chamber warnings, original observations, supersession chain, applied policies, human governance state, and open conflicts.',
      inputSchema: {
        workspace: z.string().trim().min(1).max(64).optional(),
        claim_id: z.string().min(1).optional(),
        entity_id: z.string().min(1).optional(),
        include_superseded: z.boolean().optional(),
        as_of: z.string().datetime().optional(),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    },
    async (args) =>
      runTool(async () => {
        if (!args.claim_id && !args.entity_id) {
          throw new ValidationError('Either claim_id or entity_id is required.');
        }
        const wsPolicy = await knowledge.policy.loadWorkspacePolicy();
        const workspace = args.workspace ?? wsPolicy.default_workspace;
        if (args.claim_id) {
          const explanation = knowledgeExplainer.explainClaim(principal, {
            workspace,
            claimId: args.claim_id,
            asOf: args.as_of,
          });
          const audit_receipt = await recordReadReceipt({
            tool: 'explain_claim',
            args,
            workspace,
            summary: `MCP explain_claim ${args.claim_id}`,
          });
          return { ...explanation, audit_receipt };
        }
        const explanation = knowledgeExplainer.explainEntity(principal, {
          workspace,
          entityId: args.entity_id!,
          asOf: args.as_of,
          includeSuperseded: args.include_superseded,
        });
        const audit_receipt = await recordReadReceipt({
          tool: 'explain_claim',
          args,
          workspace,
          summary: `MCP explain_claim entity ${args.entity_id!}`,
        });
        return { ...explanation, audit_receipt };
      }),
  );

  // reconcile_claims
  server.registerTool(
    'reconcile_claims',
    {
      title: 'Inspect Conflicts or Propose Reconciliation',
      description:
        'List unresolved reconciliation conflicts, trigger reconciliation on an already-normalized observation, or submit a conflict-resolution proposal for human review. Never overrides human locks or finalizes conflicts.',
      inputSchema: {
        action: z.enum(['list_conflicts', 'reconcile_observation', 'propose_resolution']),
        workspace: z.string().trim().min(1).max(64).optional(),
        status: ConflictStateSchema.optional(),
        entity_id: z.string().min(1).optional(),
        conflict_kind: ConflictKindSchema.optional(),
        limit: z.number().int().min(1).max(200).optional(),
        observation_id: z.string().min(1).optional(),
        conflict_id: z.string().min(1).optional(),
        recommended_action: z
          .enum([
            'verify_claim',
            'supersede_claim',
            'dismiss_conflict',
            'merge_entities',
            'clarify_entity',
          ])
          .optional(),
        recommended_claim_id: z.string().min(1).optional(),
        recommended_entity_id: z.string().min(1).optional(),
        rationale: z.string().trim().min(3).max(4000).optional(),
        authorization_basis: AuthorizationBasisSchema.optional(),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async (args) =>
      runTool(async () => {
        if (args.action === 'list_conflicts') {
          knowledge.policy.assertScope(principal, 'knowledge:read');
          if (args.workspace) knowledge.policy.assertWorkspaceAccess(principal, args.workspace);
          const conflicts = reconciliation.listConflicts({
            allowedWorkspaces: principal.workspaces,
            workspace: args.workspace,
            status: args.status,
            entityId: args.entity_id,
            conflictKind: args.conflict_kind,
            limit: args.limit ?? 50,
          });
          return { conflicts, total: conflicts.length };
        }

        const wsPolicy = await knowledge.policy.loadWorkspacePolicy();
        const workspace = args.workspace ?? wsPolicy.default_workspace;

        if (args.action === 'reconcile_observation') {
          if (!args.observation_id) {
            throw new ValidationError(
              'observation_id is required when action is "reconcile_observation".',
            );
          }
          return reconciliationPipeline.reconcileNormalizedObservation(principal, {
            workspace,
            observationId: args.observation_id,
          });
        }

        // action === 'propose_resolution'
        knowledge.policy.assertScope(principal, 'knowledge:write');
        knowledge.policy.assertWorkspaceWrite(principal, workspace);
        knowledge.policy.assertMutationAuthorization(
          principal,
          wsPolicy,
          'update',
          workspace,
          args.authorization_basis,
        );
        if (!args.conflict_id) {
          throw new ValidationError('conflict_id is required when action is "propose_resolution".');
        }
        if (!args.recommended_action) {
          throw new ValidationError(
            'recommended_action is required when action is "propose_resolution".',
          );
        }
        if (!args.rationale) {
          throw new ValidationError('rationale is required when action is "propose_resolution".');
        }
        if (
          args.recommended_claim_id &&
          !reconciliation.getClaim(workspace, args.recommended_claim_id)
        ) {
          throw new NotFoundError(
            `Recommended claim not found in workspace "${workspace}": ${args.recommended_claim_id}`,
            { workspace, recommended_claim_id: args.recommended_claim_id },
          );
        }
        if (
          args.recommended_entity_id &&
          !reconciliation.getEntity(workspace, args.recommended_entity_id)
        ) {
          throw new NotFoundError(
            `Recommended entity not found in workspace "${workspace}": ${args.recommended_entity_id}`,
            { workspace, recommended_entity_id: args.recommended_entity_id },
          );
        }

        const now = new Date().toISOString();
        const recommendation = {
          recommended_action: args.recommended_action,
          ...(args.recommended_claim_id
            ? { recommended_claim_id: args.recommended_claim_id }
            : {}),
          ...(args.recommended_entity_id
            ? { recommended_entity_id: args.recommended_entity_id }
            : {}),
          rationale: args.rationale,
          proposed_by: principal.subject,
          proposed_client: principal.clientId,
          proposed_at: now,
        };

        const updatedConflict = reconciliation.inTransaction(() => {
          const conflict = reconciliation.getConflict(workspace, args.conflict_id!);
          if (!conflict) {
            throw new NotFoundError(
              `Conflict not found in workspace "${workspace}": ${args.conflict_id}`,
              { workspace, conflict_id: args.conflict_id },
            );
          }
          if (conflict.status === 'open' || conflict.status === 'reopened') {
            return reconciliation.transitionConflictState({
              workspace,
              conflictId: conflict.id,
              toState: 'under_review',
              policyId: 'pol_agent_resolution_proposal',
              actor: principal.subject,
              subject: principal.subject,
              client: principal.clientId,
              details: { recommendation },
              recordedAt: now,
            });
          }
          if (conflict.status === 'under_review') {
            reconciliation.appendEvent({
              workspace,
              eventType: 'conflict_state_changed',
              entityId: conflict.entity_id,
              claimId: conflict.claim_ids[0] ?? null,
              conflictId: conflict.id,
              policyId: 'pol_agent_resolution_proposal',
              fromState: conflict.status,
              toState: conflict.status,
              actor: principal.subject,
              subject: principal.subject,
              client: principal.clientId,
              details: { recommendation },
              recordedAt: now,
            });
            return conflict;
          }
          // Throws InvalidStateTransitionError for terminal states ('resolved', 'dismissed').
          assertValidConflictTransition(conflict.status, 'under_review');
          return conflict;
        });

        knowledge.audit.record({
          actor: principal.subject,
          client: principal.clientId,
          subject: principal.subject,
          operation: 'reconciliation_propose',
          workspace,
          pageIds: [],
          pagePaths: [],
          sources: [],
          outcome: 'committed',
          summary: `Proposed "${args.recommended_action}" for conflict ${updatedConflict.id}`,
        });

        return {
          conflict: updatedConflict,
          proposal_recorded: true,
          requires_human_review: true,
          recommendation,
        };
      }),
  );

  // Prompt for coding-agent Linear-to-Distral handoff
  if (toolsets.isFull || toolsets.allowedBuiltins.has('update_page')) {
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
  }

  // capture_brainstorm (voice & mobile 1-tap structured capture)
  server.registerTool(
    'capture_brainstorm',
    {
      title: 'Capture Structured Voice or Mobile Brainstorm',
      description:
        'Save a spoken or mobile brainstorming session directly into canonical Markdown documentation plus structured follow-up ticket drafts. Includes a thinness gate so concrete decisions, trade-offs, numbers, and action items are preserved, routes via TopicRouter when page_path is omitted (if it starts a new page near existing ones, similar_pages lists them: tell the user), and never mutates /docs/specs/ directly.',
      inputSchema: {
        topic: z.string().trim().min(2).max(160).describe('Short title or topic of the brainstorm'),
        summary: z.string().trim().min(1).max(8000).describe('Concise narrative context of the session'),
        workspace: z.string().trim().min(1).max(64).optional(),
        page_path: z.string().trim().min(1).max(512).optional(),
        page_type: PageTypeSchema.optional(),
        decisions: z.array(BrainstormDecisionSchema).max(30).optional(),
        rejected_alternatives: z.array(BrainstormRejectedAlternativeSchema).max(20).optional(),
        specifics_and_numbers: z.array(z.string().trim().min(1).max(500)).max(40).optional(),
        open_questions: z.array(z.string().trim().min(1).max(500)).max(30).optional(),
        follow_up_tickets: z.array(FollowUpTicketDraftSchema).max(30).optional(),
        verbatim_excerpts: z.array(z.string().trim().min(1).max(2000)).max(15).optional(),
        tags: z.array(z.string().trim().min(1).max(60)).max(20).optional(),
        source_client: BrainstormSourceClientSchema.optional(),
        mode: z.enum(['auto', 'create', 'propose']).optional(),
        expected_revision: z.string().min(1).max(80).optional(),
        raw_transcript: z.string().max(50000).optional(),
        actor: z.string().trim().min(1).max(120).optional(),
        authorization_basis: AuthorizationBasisSchema,
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async (args) =>
      runTool(() =>
        captureBrainstorm(
          {
            knowledge,
            proposals,
            router: { suggest: (p, i) => proposals.suggestRoute(p, i) },
          },
          principal,
          args,
        ),
      ),
  );

  // extract_actions (voice & mobile handoff to Linear / Jira / GitHub)
  server.registerTool(
    'extract_actions',
    {
      title: 'Extract Follow-up Action Items from Page',
      description:
        'Extract deduplicated follow-up ticket drafts from a canonical wiki page (Follow-up Tickets / Action Items tables, unchecked GFM task checkboxes, and optional Open Questions) ready for handoff to Linear, Jira, or GitHub Issues. Pass compact: true for voice/mobile sessions.',
      inputSchema: {
        page_path: z.string().min(1).optional(),
        page_id: z.string().min(1).optional(),
        include_open_questions: z.boolean().optional(),
        compact: z.boolean().optional(),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    },
    async (args) =>
      runTool(async () => {
        const res = await extractPageActions({ knowledge }, principal, {
          page_path: args.page_path,
          page_id: args.page_id,
          include_open_questions: args.include_open_questions,
        });
        const workspace =
          res.page_path.startsWith('wiki/') && res.page_path.split('/')[1]
            ? res.page_path.split('/')[1]!
            : principal.workspaces.includes('*')
              ? 'all'
              : (principal.workspaces[0] ?? 'default');
        const audit_receipt = await recordReadReceipt({
          tool: 'extract_actions',
          args,
          workspace,
          returnedPages: [
            {
              page_id: res.page_id,
              page_path: res.page_path,
              content_hash: res.revision,
            },
          ],
          summary: `MCP extract_actions ${res.page_path} (${res.total} item(s))`,
        });
        if (args.compact === true) {
          return {
            page_path: res.page_path,
            revision: res.revision,
            total: res.total,
            actions: res.actions.map((a) => ({
              title: a.title,
              priority: a.priority,
              tracker: a.tracker,
              ...(a.owner ? { owner: a.owner } : {}),
            })),
            audit_receipt,
          };
        }
        return { ...res, audit_receipt };
      }),
  );

  // Migration: imports from other tools.
  server.registerTool(
    'list_import_sources',
    {
      title: 'List Import Sources',
      description:
        'List the tools Distral can import from (Notion, Confluence, Google Docs, Word, Obsidian, Markdown folders, Mintlify, GitBook, Docusaurus, MkDocs) and how to start each import. Exports are uploaded in the web app (Import page) or with the command-line importer; import_documents imports Markdown or HTML you already have as text.',
      inputSchema: {},
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    },
    async () =>
      runTool(async () => ({
        sources: importers.IMPORT_SOURCES.map((s) => ({ id: s.id, label: s.label, hint: s.hint })),
        how_to_import: {
          web: `${deps.baseUrl ?? ''}/import — upload the export ZIP, check the dry-run report, then import.`,
          cli: 'npm run import -- <export.zip|folder> --workspace <slug> (dry run); add --server <url> --run with DISTRAL_TOKEN to import.',
          mcp: 'import_documents takes up to 200 Markdown or HTML documents (3 MB) as text, with a dry run by default.',
        },
        preserves: ['page hierarchy', 'links between pages', 'images', 'original authors and dates (as properties)', 'tags'],
      })),
  );

  server.registerTool(
    'import_documents',
    {
      title: 'Import Documents',
      description:
        'Import a set of Markdown or HTML documents as Distral pages in one step: folders in their paths become the page tree, links between them become Distral links, frontmatter tags and dates are kept, and existing pages are never overwritten. dry_run defaults to true and only reports what would be created; show the report to the user and call again with dry_run: false once they agree. For a whole Notion, Confluence or Google Drive export, use the Import page or the command-line importer instead (see list_import_sources).',
      inputSchema: {
        workspace: z.string().trim().min(1).max(64).describe('Workspace slug the pages go into'),
        folder: z.string().trim().min(1).max(200).optional().describe('Folder inside the workspace, e.g. "imported/handbook"'),
        source_label: z.string().trim().min(1).max(120).optional().describe('Where the documents came from, shown in the report, e.g. "Team handbook repo"'),
        documents: z
          .array(
            z.object({
              path: z.string().trim().min(1).max(512).describe('Relative path, e.g. "guides/setup.md"; links between documents use these paths'),
              content: z.string().max(importers.DOCUMENT_IMPORT_LIMITS.maxTotalBytes).describe('Document text'),
              format: z.enum(['markdown', 'html']).optional().describe('Read from the extension when left out'),
            }),
          )
          .min(1)
          .max(importers.DOCUMENT_IMPORT_LIMITS.maxDocuments),
        dry_run: z.boolean().optional().describe('Only report what would be created (default true)'),
        actor: z.string().min(1).optional().describe('Actor identifier (user or agent name)'),
        client: z.string().min(1).optional().describe('Client identifier (e.g. claude-code)'),
        authorization_basis: AuthorizationBasisSchema.describe('Explicit user_directed intent or authorized scoped_task_policy'),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async (args) =>
      runTool(() =>
        importers.importDocuments(knowledge, principal, {
          workspace: args.workspace,
          ...(args.folder ? { folder: args.folder } : {}),
          ...(args.source_label ? { sourceLabel: args.source_label } : {}),
          documents: args.documents,
          dryRun: args.dry_run !== false,
          authorization: args.authorization_basis,
          actor: args.actor ?? principal.subject,
          client: args.client ?? principal.clientId ?? 'mcp',
        }),
      ),
  );

  if (deps.imports) {
    const imports = deps.imports;
    server.registerTool(
      'get_import_status',
      {
        title: 'Get Import Status',
        description:
          'Check an export import started in the web app or with the command-line importer: its state, how many pages it has created, and its report of what was skipped or changed. Pass the import id (imp_…) the user gives you.',
        inputSchema: {
          import_id: z.string().trim().regex(/^imp_[0-9a-f]{24}$/).describe('Import id, e.g. imp_0123456789abcdef01234567'),
        },
        annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
      },
      async (args) => runTool(() => imports.get(principal, args.import_id)),
    );
  }

  // Prompt for voice and mobile brainstorming capture
  if (toolsets.isFull || toolsets.allowedBuiltins.has('capture_brainstorm')) {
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
          '2. Synthesize spoken points into structured decisions, rejected alternatives, specifics/numbers, and open questions. Never dump raw speech transcripts unless explicitly requested.',
          ...(includeTickets
            ? [
                '3. Extract concrete follow-up tickets (title, priority, owner, tracker, acceptance_criteria) for the `## Follow-up Tickets` table, ready for human review and Linear/Jira/GitHub handoff.',
              ]
            : ['3. Omit follow-up tickets unless the user asks for them.']),
          '4. Call `capture_brainstorm` with authorization_basis: { mode: "user_directed", user_intent_summary: "Capture voice brainstorm" } (or `create_page`/`update_page` preserving `<!-- distral:lock -->` and `<!-- human:lock -->` blocks). Call `extract_actions` with `compact: true` if you need to read back tickets for Linear or GitHub.',
          '5. Confirm aloud in 2 concise sentences using the returned `voice_confirmation` (page path and short Git revision SHA or proposal ID).',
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
  }

  // Extension tools and prompts, from extensions an admin turned on. Each tool is served by the
  // extension's own service: Distral checks the arguments, signs the request and passes the answer
  // back. Names are `<extension>__<tool>`, so they can't collide with the tools above.
  if (deps.extensions && !readOnlyDemo && toolsets.includeExtensions) {
    const { registry, caller, distralUrl, issueToken } = deps.extensions;
    for (const entry of listExtensionTools(registry, principal)) {
      const { tool, extension } = entry;
      server.registerTool(
        entry.name,
        {
          title: tool.title,
          description: `${tool.description}\n\n(From the "${extension.manifest.name}" extension, served by ${new URL(extension.manifest.runtime!.base_url).host}.)`,
          inputSchema: toolListingSchema(tool.input_schema),
          annotations: {
            readOnlyHint: tool.annotations.read_only,
            destructiveHint: tool.annotations.destructive,
            idempotentHint: tool.annotations.idempotent,
            openWorldHint: tool.annotations.open_world,
          },
        },
        async (rawArgs: unknown) => {
          const args = rawArgs && typeof rawArgs === 'object' ? (rawArgs as Record<string, unknown>) : {};
          const outcome = await callExtensionTool({ registry, caller, entry, args, principal, distralUrl, ...(issueToken ? { issueToken } : {}) });
          knowledge.audit.record({
            actor: principal.subject,
            client: principal.clientId,
            subject: principal.subject,
            operation: `mcp:${entry.name}`,
            workspace: extension.workspaces.length === 1 ? extension.workspaces[0]! : '*',
            pageIds: [],
            pagePaths: [],
            sources: [{ type: 'other', ref: `extension:${extension.id}` }],
            outcome: outcome.result.is_error ? 'rejected' : tool.annotations.read_only ? 'read' : 'committed',
            summary: `Called ${tool.name} on ${extension.id}${outcome.request_id ? ` (request ${outcome.request_id})` : ''}${outcome.result.is_error ? ': failed' : ''}`,
          });
          return { content: outcome.result.content, ...(outcome.result.is_error ? { isError: true } : {}) };
        },
      );
    }
    for (const entry of listExtensionPrompts(registry, principal)) {
      const { prompt, extension } = entry;
      const argsSchema = Object.fromEntries(
        prompt.arguments.map((a) => {
          const base = z.string().describe(a.description ?? a.name);
          return [a.name, a.required ? base : base.optional()];
        }),
      );
      server.registerPrompt(
        entry.name,
        {
          title: prompt.title,
          description: `${prompt.description ?? prompt.title} (From the "${extension.manifest.name}" extension.)`,
          argsSchema,
        },
        async (args: Record<string, string | undefined>) => ({
          messages: [{ role: 'user', content: { type: 'text', text: renderExtensionPrompt(prompt, args ?? {}) } }],
        }),
      );
    }
  }

  return server;
}
