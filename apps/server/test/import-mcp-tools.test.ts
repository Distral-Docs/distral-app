import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { serve } from '@hono/node-server';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { afterEach, describe, expect, it } from 'vitest';
import { createDistralApp, type DistralAppInstance } from '../src/app.js';
import { createPat } from '../src/auth/tokens.js';
import { loadServerConfig } from '../src/config.js';

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()!();
});

async function startServer(extraEnv: Record<string, string> = {}) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'distral-import-mcp-'));
  cleanups.push(() => fs.rm(dataDir, { recursive: true, force: true }));

  let inst: DistralAppInstance | null = null;
  const server = serve({
    fetch: (req) => inst!.app.fetch(req),
    hostname: '127.0.0.1',
    port: 0,
  }) as unknown as http.Server;

  await new Promise<void>((resolve) => {
    if (server.listening) resolve();
    else server.once('listening', () => resolve());
  });

  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 3333;
  const baseUrl = `http://127.0.0.1:${port}`;
  const config = loadServerConfig({
    PORT: String(port),
    HOST: '127.0.0.1',
    BASE_URL: baseUrl,
    DATA_DIR: dataDir,
    LOCAL_ADMIN_USERNAME: 'admin',
    LOCAL_ADMIN_PASSWORD: 'test-password-123',
    JWT_SECRET: 'test-jwt-secret-must-be-at-least-32-chars!',
    ...extraEnv,
  });

  inst = await createDistralApp(config);
  const current = inst;
  cleanups.push(
    () =>
      new Promise<void>((resolve) => {
        server.close(() => {
          current.close();
          resolve();
        });
      }),
  );
  return { baseUrl, instance: current };
}

function parseToolJson(result: { content?: Array<{ type: string; text?: string }>; isError?: boolean }) {
  const text = result.content?.find((c) => c.type === 'text')?.text ?? '{}';
  return { isError: Boolean(result.isError), data: JSON.parse(text) as Record<string, any> };
}

async function connect(baseUrl: string, instance: DistralAppInstance, subject = 'claude-code@local') {
  const { token } = createPat(instance.authStore, {
    label: subject,
    subject,
    scopes: ['knowledge:read', 'knowledge:write'],
    workspaces: ['*'],
    actorType: 'agent',
  });
  const client = new Client({ name: 'import-test', version: '0.1.0' });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
    }),
  );
  cleanups.push(() => client.close().catch(() => {}));
  return client;
}

const basis = { mode: 'user_directed', user_intent_summary: 'Import the team handbook into Distral' };

const documents = [
  {
    path: 'handbook/index.md',
    content: '---\ntitle: Handbook\ntags: [team]\ncreated: 2023-02-01\nauthor: Ada\n---\nStart with [onboarding](onboarding.md).',
  },
  { path: 'handbook/onboarding.md', content: '# Onboarding\n\nBack to the [handbook](index.md). Ask in [chat](https://chat.example.com).' },
  { path: 'handbook/policies/leave', format: 'html', content: '<h1>Leave policy</h1><p>See <a href="../onboarding.md">onboarding</a>.</p>' },
];

describe('import tools for AI assistants', () => {
  it('lists sources, imports documents with a dry run first, keeps links, and never overwrites', async () => {
    const { baseUrl, instance } = await startServer();
    const client = await connect(baseUrl, instance);

    const sources = parseToolJson(await client.callTool({ name: 'list_import_sources', arguments: {} }));
    expect(sources.isError).toBe(false);
    expect(sources.data.sources.map((s: { id: string }) => s.id)).toEqual(
      expect.arrayContaining(['notion', 'confluence', 'google-docs-word', 'markdown', 'mintlify']),
    );

    const dry = parseToolJson(
      await client.callTool({ name: 'import_documents', arguments: { workspace: 'default', documents, authorization_basis: basis } }),
    );
    expect(dry.isError).toBe(false);
    expect(dry.data.dry_run).toBe(true);
    expect(dry.data.pages.map((p: { path: string }) => p.path).sort()).toEqual([
      'wiki/default/handbook.md',
      'wiki/default/handbook/onboarding.md',
      'wiki/default/handbook/policies/leave-policy.md',
    ]);
    // A dry run creates nothing.
    const before = await client.callTool({ name: 'read_page', arguments: { page_path: 'wiki/default/handbook.md' } });
    expect(before.isError).toBe(true);

    const run = parseToolJson(
      await client.callTool({
        name: 'import_documents',
        arguments: { workspace: 'default', documents, dry_run: false, authorization_basis: basis, client: 'claude-code' },
      }),
    );
    expect(run.isError).toBe(false);
    expect(run.data.pages.every((p: { created: boolean }) => p.created)).toBe(true);

    const hub = parseToolJson(await client.callTool({ name: 'read_page', arguments: { page_path: 'wiki/default/handbook.md' } }));
    expect(hub.data.content_markdown ?? hub.data.content).toContain('[[wiki/default/handbook/onboarding.md|');
    const leave = parseToolJson(
      await client.callTool({ name: 'read_page', arguments: { page_path: 'wiki/default/handbook/policies/leave-policy.md' } }),
    );
    expect(JSON.stringify(leave.data)).toContain('[[wiki/default/handbook/onboarding.md|');

    // Again: the existing pages stay; the new copies get other paths.
    const again = parseToolJson(
      await client.callTool({ name: 'import_documents', arguments: { workspace: 'default', documents, authorization_basis: basis } }),
    );
    expect(again.data.pages.map((p: { path: string }) => p.path)).not.toContain('wiki/default/handbook.md');
  });

  it('refuses unsafe paths, missing intent and imports it cannot follow', async () => {
    const { baseUrl, instance } = await startServer();
    const client = await connect(baseUrl, instance);

    const traversal = parseToolJson(
      await client.callTool({
        name: 'import_documents',
        arguments: { workspace: 'default', documents: [{ path: '../etc/passwd.md', content: 'x' }], authorization_basis: basis },
      }),
    );
    expect(traversal.isError).toBe(true);
    expect(JSON.stringify(traversal.data)).toContain('not a usable relative path');

    const noBasis = await client.callTool({ name: 'import_documents', arguments: { workspace: 'default', documents } });
    expect(noBasis.isError).toBe(true);

    const status = parseToolJson(
      await client.callTool({ name: 'get_import_status', arguments: { import_id: 'imp_0123456789abcdef01234567' } }),
    );
    expect(status.isError).toBe(true);
  });
});
