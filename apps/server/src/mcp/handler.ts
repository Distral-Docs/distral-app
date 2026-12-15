import { Hono } from 'hono';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import type { KnowledgeService, ProposalService } from '@distral/core';
import type { AuthVariables } from '../auth/middleware.js';
import { createDistralMcpServer } from './server.js';

export function createMcpHandler(deps: {
  knowledge: KnowledgeService;
  proposals: ProposalService;
}): Hono<{ Variables: AuthVariables }> {
  const { knowledge, proposals } = deps;
  const app = new Hono<{ Variables: AuthVariables }>();

  app.all('/', async (c) => {
    const principal = c.get('principal');
    const server = createDistralMcpServer({ knowledge, proposals, principal });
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
