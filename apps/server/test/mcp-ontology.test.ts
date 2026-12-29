import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { serve } from '@hono/node-server';
import type http from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { createDistralApp } from '../src/app.js';
import { createPat } from '../src/auth/tokens.js';
import { loadServerConfig } from '../src/config.js';

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

function json(result: unknown) {
  const r = result as { content: Array<{ text?: string }>; isError?: boolean };
  return { isError: r.isError === true, data: JSON.parse(r.content[0]?.text ?? '{}') as Record<string, any> };
}

describe('ontology over MCP', () => {
  it('an agent reads the schema, gets a fixable error, then writes typed data', async () => {
    const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'distral-mcp-ont-'));
    cleanups.push(() => fs.rm(dataDir, { recursive: true, force: true }));
    const config = loadServerConfig({
      HOST: '127.0.0.1',
      PORT: '0',
      DATA_DIR: dataDir,
      LOCAL_ADMIN_USERNAME: 'admin',
      LOCAL_ADMIN_PASSWORD: 'test-password-123',
      JWT_SECRET: 'test-jwt-secret-must-be-at-least-32-chars!',
    });
    const instance = await createDistralApp(config);
    const server = serve({ fetch: instance.app.fetch, hostname: '127.0.0.1', port: 0 }) as unknown as http.Server;
    await new Promise<void>((r) => (server.listening ? r() : server.once('listening', () => r())));
    cleanups.push(() => new Promise<void>((r) => server.close(() => (instance.close(), r()))));
    const port = (server.address() as { port: number }).port;

    const pat = createPat(instance.authStore, {
      label: 'agent',
      subject: 'agent@local',
      scopes: ['knowledge:read', 'knowledge:write'],
      workspaces: ['*'],
    });
    const client = new Client({ name: 'ontology-test', version: '0.1.0' });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`), {
        requestInit: { headers: { Authorization: `Bearer ${pat.token}` } },
      }),
    );
    cleanups.push(() => client.close().catch(() => {}));

    const schema = json(await client.callTool({ name: 'get_schema', arguments: {} }));
    expect(schema.isError).toBe(false);
    expect(Object.keys(schema.data.ontology.relations)).toContain('implements');

    const common = {
      actor: 'claude-code',
      client: 'claude-code',
      authorization_basis: { mode: 'user_directed', user_intent_summary: 'Save the decision' },
    };
    const bad = json(
      await client.callTool({
        name: 'create_page',
        arguments: {
          ...common,
          page_path: 'wiki/default/jwt.md',
          title: 'Use JWTs',
          page_type: 'decision',
          content_markdown: 'We use JWTs.',
          properties: { decision_status: 'yes' },
        },
      }),
    );
    expect(bad.isError).toBe(true);
    expect(bad.data.code).toBe('ONTOLOGY_VIOLATION');
    expect(bad.data.details.issues[0].allowed).toContain('accepted');

    await client.callTool({
      name: 'create_page',
      arguments: { ...common, page_path: 'wiki/index.md', title: 'Home', page_type: 'index', content_markdown: 'Start here.' },
    });
    const good = json(
      await client.callTool({
        name: 'create_page',
        arguments: {
          ...common,
          page_path: 'wiki/default/jwt.md',
          title: 'Use JWTs',
          page_type: 'decision',
          content_markdown: 'We use JWTs.',
          properties: { decision_status: 'accepted', decided_on: '2026-12-15' },
          relations: [{ rel: 'part_of', to: 'wiki/index.md' }],
        },
      }),
    );
    expect(good.isError).toBe(false);
    const read = json(await client.callTool({ name: 'read_page', arguments: { page_path: 'wiki/default/jwt.md' } }));
    expect(read.data.frontmatter.relations).toEqual([{ rel: 'part_of', to: 'wiki/index.md' }]);
  });
});
