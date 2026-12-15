import path from 'node:path';
import { Hono } from 'hono';
import { AuditStore, GitKnowledgeStore, KnowledgeService, SqliteSearchIndex } from '@distral/core';
import type { ServerConfig } from './config.js';
import { AuthStore } from './auth/store.js';
import { OidcBridge } from './auth/oidc.js';
import { createOAuthRoutes } from './auth/routes.js';
import { createBearerAuthMiddleware } from './auth/middleware.js';
import { createPat } from './auth/tokens.js';
import { createMcpHandler } from './mcp/handler.js';

export interface DistralAppInstance {
  app: Hono;
  config: ServerConfig;
  knowledge: KnowledgeService;
  authStore: AuthStore;
  searchIndex: SqliteSearchIndex;
  close(): void;
}

export async function createDistralApp(config: ServerConfig): Promise<DistralAppInstance> {
  const gitStore = new GitKnowledgeStore(config.repoDir);
  const searchIndex = new SqliteSearchIndex(config.indexDbPath);
  const auditStore = new AuditStore(searchIndex.db);
  const knowledge = new KnowledgeService({
    store: gitStore,
    index: searchIndex,
    audit: auditStore,
  });
  await knowledge.init();

  const authStore = new AuthStore(config.authDbPath);
  authStore.init();

  if (config.bootstrapPat) {
    createPat(authStore, {
      label: 'bootstrap-env',
      subject: config.localAdminUsername,
      scopes: ['knowledge:read', 'knowledge:write'],
      workspaces: ['*'],
      actorType: 'agent',
      rawTokenOverride: config.bootstrapPat,
    });
  }

  const oidcBridge = config.oidc
    ? new OidcBridge({
        issuerUrl: config.oidc.issuerUrl,
        clientId: config.oidc.clientId,
        clientSecret: config.oidc.clientSecret,
        scopes: config.oidc.scopes,
        callbackUrl: `${config.baseUrl}/oauth/callback`,
      })
    : undefined;

  const app = new Hono();

  app.get('/health', (c) =>
    c.json({
      status: 'ok',
      service: 'distral-docs',
      version: '0.1.0',
      auth_mode: config.authMode,
      mcp_endpoint: `${config.baseUrl}/mcp`,
      data_dir: path.basename(config.dataDir),
    }),
  );

  app.route('/', createOAuthRoutes({ config, store: authStore, oidcBridge }));

  const bearerAuth = createBearerAuthMiddleware({ config, store: authStore });
  app.use('/mcp', bearerAuth);
  app.use('/mcp/*', bearerAuth);
  app.route('/mcp', createMcpHandler(knowledge));

  return {
    app,
    config,
    knowledge,
    authStore,
    searchIndex,
    close() {
      searchIndex.close();
      authStore.close();
    },
  };
}
