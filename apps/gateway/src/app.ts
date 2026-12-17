import { Hono } from 'hono';
import { BackendClient } from './backend.js';
import type { GatewayConfig } from './config.js';
import { LocalKeyWrapper, SecretBox, type KeyWrapper } from './crypto.js';
import { createGuardedFetch, type FetchLike } from './egress.js';
import { createOAuthRoutes, GatewayTokens, isCloudBase } from './oauth.js';
import { Relay } from './relay.js';
import { PostgresGatewayStore } from './store-postgres.js';
import { SqliteGatewayStore, type GatewayStore } from './store.js';
import { StaticTenantResolver, type TenantResolver } from './tenants.js';
import { addIconRoutes } from './icons.js';

export interface GatewayInstance {
  app: Hono;
  store: GatewayStore;
  relay: Relay;
  close(): Promise<void>;
}

/** Postgres when GATEWAY_DATABASE_URL is set (hosted, many instances), otherwise SQLite (one instance). */
export async function openGatewayStore(config: GatewayConfig): Promise<GatewayStore> {
  return config.databaseUrl ? PostgresGatewayStore.connect(config.databaseUrl) : new SqliteGatewayStore(config.databasePath);
}

export async function createGatewayApp(
  config: GatewayConfig,
  opts: { tenants?: TenantResolver; keyWrapper?: KeyWrapper; store?: GatewayStore } = {},
): Promise<GatewayInstance> {
  const store = opts.store ?? (await openGatewayStore(config));
  const box = new SecretBox(opts.keyWrapper ?? new LocalKeyWrapper(config.encryptionKey));
  // Cloud tenants are Distral's own servers; every other (self-hosted) server is reached through the fenced fetch.
  const plainFetch: FetchLike = (url, init) => fetch(url, init);
  const guardedFetch = createGuardedFetch({ allowInsecure: config.selfHosted.allowInsecureTargets });
  const backend = new BackendClient(config, store, box, (base) => (isCloudBase(base, config) ? plainFetch : guardedFetch));
  const tokens = new GatewayTokens(config);
  const relay = new Relay(config, store, box, backend, tokens);
  const tenants = opts.tenants ?? new StaticTenantResolver(config.cloudTenants);

  const app = new Hono();
  app.use('*', async (c, next) => {
    await next();
    c.header('x-content-type-options', 'nosniff');
    c.header('referrer-policy', 'no-referrer');
    // Sign-in and error pages only; none of them belongs in search results.
    c.header('x-robots-tag', 'noindex, nofollow');
    if (config.baseUrl.startsWith('https://')) c.header('strict-transport-security', 'max-age=31536000');
  });

  addIconRoutes(app);
  app.get('/health', (c) => c.json({ status: 'ok', service: 'distral-gateway' }));
  // ChatGPT app submission checks that we control this host.
  app.get('/.well-known/openai-apps-challenge', (c) => {
    if (!config.openaiAppsChallenge) return c.text('Not Found', 404);
    c.header('cache-control', 'no-store');
    return c.text(config.openaiAppsChallenge);
  });
  app.route(
    '/',
    createOAuthRoutes({
      config,
      store,
      box,
      backend,
      tenants,
      tokens,
      primeAccessToken: (linkId, token, expiresIn) => relay.primeAccessToken(linkId, token, expiresIn),
    }),
  );
  app.on(['GET', 'POST', 'DELETE'], '/mcp', (c) => relay.handle(c));

  return { app, store, relay, close: () => store.close() };
}
