import { Hono } from 'hono';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import type { KnowledgeService, ProposalService } from '@distral/core';
import type { AuthVariables } from '../auth/middleware.js';
import { createDistralMcpServer } from './server.js';
import type { DistralMetrics } from '../observability/metrics.js';

export function createMcpHandler(deps: {
  baseUrl?: string;
  knowledge: KnowledgeService;
  proposals: ProposalService;
  metrics?: DistralMetrics;
}): Hono<{ Variables: AuthVariables }> {
  const { baseUrl, knowledge, proposals, metrics } = deps;
  const app = new Hono<{ Variables: AuthVariables }>();

  app.all('/', async (c) => {
    const principal = c.get('principal');
    const server = createDistralMcpServer({
      baseUrl,
      knowledge,
      proposals,
      principal,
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
    try {
      return await transport.handleRequest(c.req.raw, {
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
    } finally {
      await transport.close().catch(() => {});
      await server.close().catch(() => {});
    }
  });

  return app;
}
