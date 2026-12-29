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

async function startServer() {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'distral-audit-api-'));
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

describe('MCP hash-chained audit receipts and GET /api/audit/verify', () => {
  it('emits chained audit_receipt metadata on MCP reads and exposes verification to admins/humans only', async () => {
    const { baseUrl, instance } = await startServer();
    const { token: agentToken } = createPat(instance.authStore, {
      label: 'reader-agent',
      subject: 'claude@local',
      scopes: ['knowledge:read', 'knowledge:write'],
      workspaces: ['*'],
      actorType: 'agent',
    });

    const client = new Client({ name: 'audit-test', version: '0.1.0' });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
        requestInit: { headers: { Authorization: `Bearer ${agentToken}` } },
      }),
    );
    cleanups.push(() => client.close().catch(() => {}));

    const listRes = parseToolJson((await client.callTool({ name: 'list_pages', arguments: {} })) as any);
    expect(listRes.isError).toBe(false);
    expect(listRes.data.audit_receipt.receipt_id).toMatch(/^aud_/);
    expect(listRes.data.audit_receipt.receipt_hash).toMatch(/^[a-f0-9]{64}$/);
    expect(listRes.data.audit_receipt.snapshot_sha).toBeTruthy();

    const searchRes = parseToolJson(
      (await client.callTool({
        name: 'search_knowledge',
        arguments: { query: 'getting started', compact: true },
      })) as any,
    );
    expect(searchRes.isError).toBe(false);
    expect(searchRes.data.audit_receipt.seq).toBeGreaterThan(listRes.data.audit_receipt.seq);

    const createRes = parseToolJson(
      (await client.callTool({
        name: 'create_page',
        arguments: {
          page_path: 'wiki/index.md',
          title: 'Home',
          page_type: 'index',
          content_markdown: 'Start here.',
          actor: 'reader-agent',
          client: 'audit-test',
          authorization_basis: { mode: 'user_directed', user_intent_summary: 'Make a home page' },
        },
      })) as any,
    );
    expect(createRes.isError).toBe(false);

    const readRes = parseToolJson(
      (await client.callTool({
        name: 'read_page',
        arguments: { page_path: 'wiki/index.md', compact: true },
      })) as any,
    );
    expect(readRes.isError).toBe(false);
    expect(readRes.data.audit_receipt.seq).toBeGreaterThan(searchRes.data.audit_receipt.seq);

    // Non-admin agent cannot call /api/audit/verify
    const agentVerify = await fetch(`${baseUrl}/api/audit/verify`, {
      headers: { Authorization: `Bearer ${agentToken}` },
    });
    expect(agentVerify.status).toBe(403);

    // Signed-in human admin gets full verified chain report
    const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'test-password-123' }),
    });
    const cookie = (loginRes.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    const humanVerify = await fetch(`${baseUrl}/api/audit/verify`, {
      headers: { Cookie: cookie },
    });
    expect(humanVerify.status).toBe(200);
    const verifyBody = (await humanVerify.json()) as Record<string, unknown>;
    expect(verifyBody.valid).toBe(true);
    expect(Number(verifyBody.total_records)).toBeGreaterThanOrEqual(3);
  });
});
