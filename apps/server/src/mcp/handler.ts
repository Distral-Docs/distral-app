import { Hono } from 'hono';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import type {
  ExtensionCaller,
  ExtensionRegistry,
  ExtensionTokenIssuer,
  IngestionService,
  importers,
  KnowledgeExplainer,
  KnowledgeService,
  CommentService,
  NotificationStore,
  ProposalService,
  ReconciliationPipeline,
  ReconciliationStore,
} from '@distral/core';
import type { AuthVariables } from '../auth/middleware.js';
import { createDistralMcpServer } from './server.js';
import type { DistralMetrics } from '../observability/metrics.js';
import { SSE_KEEPALIVE_INTERVAL_MS, withSseKeepalive } from './sse-keepalive.js';
import { VALID_TOOLSET_NAMES, parseToolsetSpec } from './toolsets.js';

export function createMcpHandler(deps: {
  baseUrl?: string;
  knowledge: KnowledgeService;
  proposals: ProposalService;
  comments?: CommentService;
  notifications?: NotificationStore;
  reconciliation: ReconciliationStore;
  ingestion: IngestionService;
  reconciliationPipeline: ReconciliationPipeline;
  knowledgeExplainer: KnowledgeExplainer;
  /** Export imports in progress, so an assistant can follow one. */
  imports?: importers.ImportSessionService;
  readOnlyDemo?: boolean;
  metrics?: DistralMetrics;
  /** How often a listening GET /mcp stream gets an SSE comment (tests shorten it). */
  sseKeepaliveMs?: number;
  /** Enabled extensions add their MCP tools and prompts. */
  extensions?: { registry: ExtensionRegistry; caller: ExtensionCaller; issueToken?: ExtensionTokenIssuer };
}): Hono<{ Variables: AuthVariables }> {
  const {
    baseUrl,
    knowledge,
    proposals,
    comments,
    notifications,
    reconciliation,
    ingestion,
    reconciliationPipeline,
    knowledgeExplainer,
    imports,
    readOnlyDemo = false,
    metrics,
  } = deps;
  const keepaliveMs = deps.sseKeepaliveMs ?? SSE_KEEPALIVE_INTERVAL_MS;
  const app = new Hono<{ Variables: AuthVariables }>();

  app.all('/', async (c) => {
    const rawToolsets = c.req.query('tools') ?? c.req.header('x-distral-tools');
    const parsedToolsets = parseToolsetSpec(rawToolsets);
    if (!parsedToolsets.ok) {
      return c.json(
        {
          error: 'invalid_toolset',
          error_description: `Unknown toolset(s): ${parsedToolsets.unknown.join(', ')}. Valid toolsets: ${VALID_TOOLSET_NAMES.join(', ')}`,
        },
        400,
      );
    }

    const principal = c.get('principal');
    const server = createDistralMcpServer({
      baseUrl,
      knowledge,
      proposals,
    comments,
    notifications,
      reconciliation,
      ingestion,
      reconciliationPipeline,
      knowledgeExplainer,
      ...(imports ? { imports } : {}),
      principal,
      readOnlyDemo,
      toolsets: parsedToolsets.filter,
      ...(deps.extensions && baseUrl ? { extensions: { ...deps.extensions, distralUrl: baseUrl } } : {}),
      onToolCall: metrics
        ? (tool, outcome, seconds) => {
            metrics.mcpToolCalls.inc({ tool, outcome });
            metrics.mcpToolDuration.observe({ tool }, seconds);
          }
        : undefined,
    });
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });

    await server.connect(transport);
    const closeAll = async () => {
      await transport.close().catch(() => {});
      await server.close().catch(() => {});
    };
    // A GET opens a stream the client keeps listening on. It stays open, with a comment every 35
    // seconds so proxies don't drop it, and the server closes when the client goes away.
    const listening = c.req.method === 'GET';
    try {
      const res = await transport.handleRequest(c.req.raw, {
        authInfo: {
          token: principal.authType,
          clientId: principal.clientId,
          scopes: principal.scopes,
          extra: {
            subject: principal.subject,
            workspaces: principal.workspaces,
          },
        },
      });
      if (listening) {
        return withSseKeepalive(res, { signal: c.req.raw.signal, intervalMs: keepaliveMs, onClose: () => void closeAll() });
      }
      await closeAll();
      return res;
    } catch (err) {
      await closeAll();
      throw err;
    }
  });

  return app;
}
