import { serve } from '@hono/node-server';
import { createGatewayApp } from './app.js';
import { loadGatewayConfig } from './config.js';

export { createGatewayApp, openGatewayStore } from './app.js';
export { loadGatewayConfig } from './config.js';

const isMain = import.meta.url === `file://${process.argv[1]}`;
if (isMain) {
  const config = loadGatewayConfig();
  const gateway = await createGatewayApp(config);
  const server = serve({ fetch: gateway.app.fetch, hostname: config.host, port: config.port });
  console.log(
    JSON.stringify({ level: 'info', msg: 'gateway listening', base_url: config.baseUrl, port: config.port, store: config.databaseUrl ? 'postgres' : 'sqlite' }),
  );
  const stop = () => server.close(() => void gateway.close().finally(() => process.exit(0)));
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}
