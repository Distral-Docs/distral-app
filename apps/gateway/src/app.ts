import { Hono } from 'hono';
import { BackendClient } from './backend.js';
import type { GatewayConfig } from './config.js';
import { LocalKeyWrapper, SecretBox, type KeyWrapper } from './crypto.js';
import { createOAuthRoutes, GatewayTokens } from './oauth.js';
import { Relay } from './relay.js';
import { GatewayStore } from './store.js';
import { StaticTenantResolver, type TenantResolver } from './tenants.js';

export interface GatewayInstance {
  app: Hono;
  store: GatewayStore;
  relay: Relay;
  close(): void;
}

export function createGatewayApp(
  config: GatewayConfig,
  opts: { tenants?: TenantResolver; keyWrapper?: KeyWrapper } = {},
): GatewayInstance {
  const store = new GatewayStore(config.databasePath);
  const box = new SecretBox(opts.keyWrapper ?? new LocalKeyWrapper(config.encryptionKey));
  const backend = new BackendClient(config, store, box);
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

  app.get('/health', (c) => c.json({ status: 'ok', service: 'distral-gateway' }));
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
