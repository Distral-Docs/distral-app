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
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'distral-voice-mcp-'));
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

describe('ATR-124 voice brainstorm MCP tools & REST endpoints', () => {
  it('captures a structured voice brainstorm via MCP and extracts compact actions via MCP and REST', async () => {
    const { baseUrl, instance } = await startServer();
    const { token } = createPat(instance.authStore, {
      label: 'voice-agent',
      subject: 'claude-ios@local',
      scopes: ['knowledge:read', 'knowledge:write'],
      workspaces: ['*'],
      actorType: 'agent',
    });

    const client = new Client({ name: 'voice-test', version: '0.1.0' });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
        requestInit: { headers: { Authorization: `Bearer ${token}` } },
      }),
    );
    cleanups.push(() => client.close().catch(() => {}));

    const prompt = await client.getPrompt({
      name: 'capture-voice-brainstorm',
      arguments: { topic: 'Edge caching strategy' },
    });
    const promptText = prompt.messages[0]?.content;
    expect(promptText && promptText.type === 'text' ? promptText.text : '').toContain('capture_brainstorm');

    const captured = parseToolJson(
      (await client.callTool({
        name: 'capture_brainstorm',
        arguments: {
          topic: 'Edge caching strategy',
          summary: 'Agreed to cache public docs at the CDN edge for 60 seconds with stale-while-revalidate.',
          source_client: 'claude_mobile',
          decisions: [{ decision: '60s edge TTL', rationale: 'Fast global reads without stale risk' }],
          follow_up_tickets: [
            { title: 'Configure Cache-Control header', priority: 'high', tracker: 'linear', owner: 'atreya' },
          ],
          authorization_basis: { mode: 'user_directed', user_intent_summary: 'Save voice brainstorm' },
        },
      })) as any,
    );
    expect(captured.isError).toBe(false);
    expect(captured.data.action_taken).toBe('created');
    expect(captured.data.decision_count).toBe(1);
    expect(captured.data.ticket_count).toBe(1);

    const actions = parseToolJson(
      (await client.callTool({
        name: 'extract_actions',
        arguments: { page_path: captured.data.page_path, compact: true },
      })) as any,
    );
    expect(actions.isError).toBe(false);
    expect(actions.data.total).toBe(1);
    expect(actions.data.actions[0]).toEqual({
      title: 'Configure Cache-Control header',
      priority: 'high',
      tracker: 'linear',
      owner: 'atreya',
    });
    expect(actions.data.audit_receipt?.receipt_hash).toMatch(/^[a-f0-9]{64}$/);

    // REST web endpoint round-trip
    const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'test-password-123' }),
    });
    const cookie = (loginRes.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    const webCap = await fetch(`${baseUrl}/api/brainstorm/capture`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        topic: 'Mobile PWA dictation UX',
        summary: 'Add a 1-tap microphone launcher in the mobile header and show extracted tickets in the drawer.',
        follow_up_tickets: [{ title: 'Ship Voice Capture modal', priority: 'medium' }],
      }),
    });
    expect(webCap.status).toBe(201);
    const webBody = (await webCap.json()) as Record<string, any>;

    const restActions = await fetch(
      `${baseUrl}/api/page/actions?path=${encodeURIComponent(webBody.page_path)}`,
      { headers: { Cookie: cookie } },
    );
    expect(restActions.status).toBe(200);
    const restActionsBody = (await restActions.json()) as Record<string, any>;
    expect(restActionsBody.total).toBe(1);
    expect(restActionsBody.actions[0].title).toBe('Ship Voice Capture modal');
  });

  it('exposes extract_actions in READ_ONLY_DEMO mode and hides capture_brainstorm', async () => {
    const { baseUrl } = await startServer({ READ_ONLY_DEMO: 'true' });
    const client = new Client({ name: 'demo-voice-test', version: '0.1.0' });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`)));
    cleanups.push(() => client.close().catch(() => {}));

    const toolList = await client.listTools();
    const names = toolList.tools.map((t) => t.name);
    expect(names).toContain('extract_actions');
    expect(names).not.toContain('capture_brainstorm');
  });
});
