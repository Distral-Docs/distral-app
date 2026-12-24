import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { serve } from '@hono/node-server';
import { afterEach, describe, expect, it } from 'vitest';
import type { AuthPrincipal } from '@distral/shared';
import { createDistralApp, type DistralAppInstance } from '../src/app.js';
import { createPat } from '../src/auth/tokens.js';
import { loadServerConfig } from '../src/config.js';
import {
  EXTENSION_API_VERSION,
  createExtensionHandler,
  defineExtension,
  toNodeListener,
} from '../../../sdk/extension-sdk/src/index.js';

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()!();
});

const admin: AuthPrincipal = {
  subject: 'admin',
  clientId: 'web',
  scopes: ['knowledge:read', 'knowledge:write', 'admin'],
  workspaces: ['*'],
  authType: 'pat',
};

async function listen(server: http.Server): Promise<number> {
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  cleanups.push(() => new Promise<void>((r) => server.close(() => r())));
  return (server.address() as { port: number }).port;
}

describe('an extension built with the SDK, end to end', () => {
  it('serves a tool that reads Distral back with its granted token', async () => {
    // The extension's service, built with @distral/extension-sdk.
    let secret = '';
    const extServer = http.createServer();
    const extPort = await listen(extServer);
    const manifest = defineExtension({
      api_version: EXTENSION_API_VERSION,
      id: 'acme.page-count',
      name: 'Page count',
      version: '1.0.0',
      description: 'Counts the pages an assistant can see.',
      publisher: { name: 'Acme' },
      engines: { distral: '*' },
      permissions: ['pages:read'],
      runtime: { type: 'http', base_url: `http://127.0.0.1:${extPort}` },
      contributes: {
        mcp_tools: [
          {
            name: 'count_pages',
            title: 'Count pages',
            description: 'Counts pages in Distral.',
            input_schema: { type: 'object' },
            annotations: { read_only: true },
            endpoint: '/tools/count_pages',
          },
        ],
      },
    });
    extServer.on(
      'request',
      toNodeListener(
        createExtensionHandler({
          manifest,
          secret: () => secret,
          tools: {
            count_pages: async (_args, ctx) => {
              const listed = await ctx.distral().callTool<{ pages?: unknown[] }>('list_pages', {});
              return `Distral has ${listed.pages?.length ?? 0} pages (asked by ${ctx.actor.subject}).`;
            },
          },
        }),
      ),
    );

    // Distral itself.
    const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'distral-sdk-e2e-'));
    cleanups.push(() => fs.rm(dataDir, { recursive: true, force: true }));
    let instance: DistralAppInstance | null = null;
    const distral = serve({ fetch: (req) => instance!.app.fetch(req), hostname: '127.0.0.1', port: 0 }) as unknown as http.Server;
    await new Promise<void>((r) => (distral.listening ? r() : distral.once('listening', () => r())));
    const port = (distral.address() as { port: number }).port;
    instance = await createDistralApp(
      loadServerConfig({
        HOST: '127.0.0.1',
        PORT: String(port),
        BASE_URL: `http://127.0.0.1:${port}`,
        DATA_DIR: dataDir,
        LOCAL_ADMIN_USERNAME: 'admin',
        LOCAL_ADMIN_PASSWORD: 'test-password-123',
        JWT_SECRET: 'test-jwt-secret-must-be-at-least-32-chars!',
      }),
    );
    const inst = instance;
    cleanups.push(() => new Promise<void>((r) => distral.close(() => (inst.close(), r()))));

    inst.extensions.install(admin, manifest);
    secret = inst.extensions.enable(admin, 'acme.page-count', { permissions: ['pages:read'], workspaces: ['*'] }).signing_secret!;

    const pat = createPat(inst.authStore, { label: 'agent', subject: 'agent@local', scopes: ['knowledge:read'], workspaces: ['*'] });
    const client = new Client({ name: 'sdk-e2e', version: '0.1.0' });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`), {
        requestInit: { headers: { Authorization: `Bearer ${pat.token}` } },
      }),
    );
    cleanups.push(() => client.close().catch(() => {}));

    const res = await client.callTool({ name: 'acme_page_count__count_pages', arguments: {} });
    expect(res.isError).toBeFalsy();
    expect((res.content as Array<{ text: string }>)[0]!.text).toMatch(/^Distral has \d+ pages \(asked by agent@local\)\.$/);
  });
});
