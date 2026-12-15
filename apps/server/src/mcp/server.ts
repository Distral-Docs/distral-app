import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import {
  AuthorizationBasisSchema,
  DistralError,
  PageStatusSchema,
  PageTypeSchema,
  SourceRefSchema,
  SupersededDecisionSchema,
  type AuthPrincipal,
} from '@distral/shared';
import type { KnowledgeService } from '@distral/core';

const SERVER_INSTRUCTIONS = [
  'Distral Docs is the persistent, model-agnostic canonical knowledge base.',
  'The assistant thinks; the user directs persistence; Distral remembers.',
  'Rules for assistants and coding agents:',
  '1. Search and read relevant canonical pages BEFORE writing so you know the current truth and current revision.',
  '2. Write concise, structured Markdown documentation (decisions, rationale, architecture, implementation notes, tests/evidence, limitations, follow-ups) — never dump full chat transcripts.',
  '3. Every mutation (create_page, update_page, link_pages) requires an explicit authorization_basis (user_directed with user_intent_summary, or scoped_task_policy with policy_id and task_ref).',
  '4. Always pass expected_revision (or expected_content_hash) on update_page and link_pages. If you receive REVISION_CONFLICT, re-read the page, reconcile your changes in context, and retry without overwriting another agent.',
  '5. Preserve <!-- human:lock --> ... <!-- /human:lock --> blocks verbatim.',
  '6. Raw source capture (capture_raw_source) is opt-in and disabled by default; do not use it as the normal save path.',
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
  const message = err instanceof Error ? err.message : String(err);
  return {
    isError: true,
    content: [
      {
        type: 'text',
        text: JSON.stringify({ code: 'INTERNAL_ERROR', message }, null, 2),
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

export function createDistralMcpServer(deps: {
  knowledge: KnowledgeService;
  principal: AuthPrincipal;
}): McpServer {
  const { knowledge, principal } = deps;

  const server = new McpServer(
    {
      name: 'distral-docs',
      version: '0.1.0',
    },
    {
      instructions: SERVER_INSTRUCTIONS,
      capabilities: {
        tools: {},
        prompts: {},
      },
    },
  );

  // 1. search_knowledge
  server.registerTool(
    'search_knowledge',
    {
      title: 'Search Canonical Knowledge',
      description:
        'Search canonical Distral knowledge pages by keyword/hybrid index with workspace, tag, and page_type filters.',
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
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (args) => runTool(() => knowledge.searchKnowledge(principal, args)),
  );

  // 2. read_page
  server.registerTool(
    'read_page',
    {
      title: 'Read Canonical Page',
      description:
        'Read a canonical Markdown page with typed frontmatter, current revision SHA, content_hash, backlinks, and optional recent commits.',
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
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (args) => runTool(() => knowledge.readPage(principal, args)),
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
      annotations: { readOnlyHint: true, openWorldHint: false },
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
      annotations: { readOnlyHint: true, openWorldHint: false },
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
        sources: z.array(SourceRefSchema).optional().describe('Source references (Linear issue, PR, URL, etc.)'),
        related: z.array(z.string().min(1)).optional().describe('Related wiki page paths'),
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
        'Update an existing canonical Markdown page with optimistic concurrency (expected_revision or expected_content_hash) and atomic Git commit. Returns REVISION_CONFLICT on stale writes.',
      inputSchema: {
        page_path: z.string().min(1).describe('Canonical page path under wiki/'),
        expected_revision: z.string().min(7).optional().describe('Expected current Git commit SHA'),
        expected_content_hash: z.string().min(16).optional().describe('Expected current SHA-256 content hash'),
        title: z.string().min(1).max(200).optional(),
        page_type: PageTypeSchema.optional(),
        status: PageStatusSchema.optional(),
        tags: z.array(z.string().min(1)).optional(),
        content_markdown: z.string().min(1).describe('Updated Markdown body preserving any <!-- human:lock --> blocks'),
        sources: z.array(SourceRefSchema).optional().describe('Source references to attach'),
        append_sources: z.boolean().optional().describe('Append to existing sources (default true)'),
        related: z.array(z.string().min(1)).optional(),
        superseded_decisions: z
          .array(SupersededDecisionSchema)
          .optional()
          .describe('Decisions replaced by this update'),
        actor: z.string().min(1),
        client: z.string().min(1),
        authorization_basis: AuthorizationBasisSchema,
        change_summary: z.string().min(1).optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async (args) => runTool(() => knowledge.updatePage(principal, args)),
  );

  // 7. link_pages
  server.registerTool(
    'link_pages',
    {
      title: 'Link or Supersede Pages',
      description:
        'Atomically link, unlink, or record supersession between canonical pages with optimistic concurrency.',
      inputSchema: {
        action: z.enum(['link', 'unlink', 'supersede']),
        source_path: z.string().min(1).describe('Source or superseding page path'),
        target_path: z.string().min(1).describe('Target or superseded page path'),
        expected_revision: z.string().min(7).optional().describe('Expected revision of source_path'),
        expected_content_hash: z.string().min(16).optional().describe('Expected content hash of source_path'),
        target_expected_revision: z
          .string()
          .min(7)
          .optional()
          .describe('Required for supersede: expected revision of target_path'),
        target_expected_content_hash: z
          .string()
          .min(16)
          .optional()
          .describe('Required for supersede: expected content hash of target_path'),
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

  return server;
}
