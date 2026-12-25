import { serve } from '@hono/node-server';
import { createDistralApp } from './app.js';
import { loadServerConfig, publishedSecretsInUse } from './config.js';
import { logger } from './observability/logger.js';
import { startTracing } from './observability/tracing.js';
import { DISTRAL_COMMIT, DISTRAL_VERSION } from './version.js';

async function main(): Promise<void> {
  const config = loadServerConfig(process.env);
  const stopTracing = await startTracing(process.env, DISTRAL_VERSION, logger);
  const instance = await createDistralApp(config);
  for (const name of publishedSecretsInUse(process.env)) {
    logger.warn(`${name} is still the public example value from .env.example, so anyone can sign in with it. Change it now.`, {
      ...(name === 'JWT_SECRET' ? { after_changing: 'people sign in again, and webhook URLs must be entered again' } : {}),
    });
  }
  if (process.env.DISTRAL_LICENSE_KEY) {
    // Community builds don't read license keys; say so rather than ignore it quietly.
    logger.warn('DISTRAL_LICENSE_KEY is set, but this is a Community build; running with Community features', {
      edition: instance.features.edition,
    });
  }

  const server = serve(
    {
      fetch: instance.app.fetch,
      hostname: config.host,
      port: config.port,
    },
    (info) => {
      logger.info('Distral Docs listening', {
        version: DISTRAL_VERSION,
        commit: DISTRAL_COMMIT,
        address: `http://${info.address}:${info.port}`,
        mcp_endpoint: `${config.baseUrl}/mcp`,
        oauth_metadata: `${config.baseUrl}/.well-known/oauth-authorization-server`,
        auth_mode: config.authMode,
        metrics: config.metrics.enabled ? (config.metrics.token ? 'token' : 'open') : 'off',
      });
      if (instance.localCredentials.isSetupRequired()) {
        const setupToken = instance.localCredentials.getSetupToken();
        const setupUrl = setupToken
          ? `${config.baseUrl}/setup?token=${setupToken}`
          : `${config.baseUrl}/setup`;
        logger.info('first-run setup required', { setup_url: setupUrl });
      }
    },
  );

  const shutdown = () => {
    logger.info('shutting down');
    server.close(() => {
      instance.close();
      void stopTracing().finally(() => process.exit(0));
    });
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  logger.error('failed to start Distral Docs server', { err });
  process.exit(1);
});
