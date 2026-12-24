import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { serve } from '@hono/node-server';
import { afterEach, describe, expect, it } from 'vitest';
import { EXTENSION_API_VERSION, EXTENSION_HEADERS, type AuthPrincipal } from '@distral/shared';
import { verifyExtensionSignature } from '@distral/core';
import { createDistralApp, type DistralAppInstance } from '../src/app.js';
import { createPat } from '../src/auth/tokens.js';
import { loadServerConfig } from '../src/config.js';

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

interface Received {
  url: string;
  body: any;
  signatureOk: boolean;
}

/** A tiny extension service: echoes tool calls, checking Distral's signature. */
async function startExtension(getSecret: () => string | null) {
  const received: Received[] = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      const secret = getSecret();
      const signatureOk = Boolean(secret) && verifyExtensionSignature(secret!, raw, req.headers[EXTENSION_HEADERS.signature] as string);
      const body = JSON.parse(raw);
      received.push({ url: req.url ?? '', body, signatureOk });
      res.setHeader('content-type', 'application/json');
      if (!signatureOk) {
        res.statusCode = 401;
        return res.end('{}');
      }
      if (req.url === '/tools/broken') return res.end(JSON.stringify({ nope: true }));
      res.end(JSON.stringify({ content: [{ type: 'text', text: `Counted ${String(body.arguments.text).split(/\s+/).length} words` }] }));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  cleanups.push(() => new Promise<void>((r) => server.close(() => r())));
  return { baseUrl: `http://127.0.0.1:${(server.address() as { port: number }).port}`, received };
}

function manifest(baseUrl: string, id = 'acme.words') {
  return {
    api_version: EXTENSION_API_VERSION,
    id,
    name: 'Word tools',
    version: '1.0.0',
    description: 'Counts words.',
    publisher: { name: 'Acme' },
    engines: { distral: '>=0.1.0' },
    runtime: { type: 'http', base_url: baseUrl },
    contributes: {
      mcp_tools: [
        {
          name: 'count_words',
          title: 'Count words',
          description: 'Counts the words in a text.',
          input_schema: { type: 'object', properties: { text: { type: 'string', description: 'The text' } }, required: ['text'] },
          annotations: { read_only: true, open_world: false },
          endpoint: '/tools/count_words',
        },
        {
          name: 'post_note',
          title: 'Post a note',
          description: 'Writes somewhere else.',
          input_schema: { type: 'object', properties: { text: { type: 'string' } } },
          endpoint: '/tools/post_note',
        },
        {
          name: 'broken',
          title: 'Broken',
          description: 'Answers in the wrong shape.',
          input_schema: { type: 'object' },
          annotations: { read_only: true },
          endpoint: '/tools/broken',
        },
      ],
      prompts: [
        {
          name: 'summarize',
          title: 'Summarize a page',
          text: 'Summarize {{page}} in {{style}} style.',
          arguments: [{ name: 'page', required: true }, { name: 'style' }],
        },
      ],
    },
  };
}

async function startDistral(extra: Record<string, string> = {}) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'distral-ext-mcp-'));
  cleanups.push(() => fs.rm(dataDir, { recursive: true, force: true }));
  let instance: DistralAppInstance | null = null;
  const server = serve({ fetch: (req) => instance!.app.fetch(req), hostname: '127.0.0.1', port: 0 }) as unknown as http.Server;
  await new Promise<void>((r) => (server.listening ? r() : server.once('listening', () => r())));
  const port = (server.address() as { port: number }).port;
  instance = await createDistralApp(
    loadServerConfig({
      HOST: '127.0.0.1',
      PORT: String(port),
      BASE_URL: `http://127.0.0.1:${port}`,
      DATA_DIR: dataDir,
      LOCAL_ADMIN_USERNAME: 'admin',
      LOCAL_ADMIN_PASSWORD: 'test-password-123',
      JWT_SECRET: 'test-jwt-secret-must-be-at-least-32-chars!',
      ...extra,
    }),
  );
  const inst = instance;
  cleanups.push(() => new Promise<void>((r) => server.close(() => (inst.close(), r()))));

  const connect = async (scopes: Array<'knowledge:read' | 'knowledge:write'>, workspaces = ['*']) => {
    const pat = createPat(inst.authStore, { label: 'agent', subject: 'agent@local', scopes, workspaces });
    const client = new Client({ name: 'ext-test', version: '0.1.0' });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`), {
        requestInit: { headers: { Authorization: `Bearer ${pat.token}` } },
      }),
    );
    cleanups.push(() => client.close().catch(() => {}));
    return client;
  };
  const connectWithToken = async (token: string) => {
    const client = new Client({ name: 'ext-callback', version: '0.1.0' });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`), {
        requestInit: { headers: { Authorization: `Bearer ${token}` } },
      }),
    );
    cleanups.push(() => client.close().catch(() => {}));
    return client;
  };
  const rawMcp = (token: string) =>
    fetch(`http://127.0.0.1:${port}/mcp`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
  return { instance: inst, connect, connectWithToken, rawMcp };
}

const text = (r: any) => (r.content as Array<{ text: string }>).map((c) => c.text).join('\n');

describe('extension tools and prompts over MCP', () => {
  it('lists nothing until an admin turns the extension on', async () => {
    let secret: string | null = null;
    const ext = await startExtension(() => secret);
    const { instance, connect } = await startDistral();
    instance.extensions.install(admin, manifest(ext.baseUrl));
    const client = await connect(['knowledge:read', 'knowledge:write']);
    const names = (await client.listTools()).tools.map((t) => t.name);
    expect(names.some((n) => n.startsWith('acme_words__'))).toBe(false);
  });

  it('lists enabled tools with their schema and hints, and relays signed calls', async () => {
    let secret: string | null = null;
    const ext = await startExtension(() => secret);
    const { instance, connect } = await startDistral();
    instance.extensions.install(admin, manifest(ext.baseUrl));
    secret = instance.extensions.enable(admin, 'acme.words', { permissions: [], workspaces: ['*'] }).signing_secret;

    const client = await connect(['knowledge:read', 'knowledge:write']);
    const tools = (await client.listTools()).tools;
    const count = tools.find((t) => t.name === 'acme_words__count_words')!;
    expect(count.title).toBe('Count words');
    expect(count.description).toContain('From the "Word tools" extension');
    expect(count.inputSchema).toMatchObject({ type: 'object', properties: { text: { type: 'string' } }, required: ['text'] });
    expect(count.annotations).toMatchObject({ readOnlyHint: true, openWorldHint: false });
    expect(tools.find((t) => t.name === 'acme_words__post_note')!.annotations).toMatchObject({ readOnlyHint: false });

    const res = await client.callTool({ name: 'acme_words__count_words', arguments: { text: 'one two three' } });
    expect(res.isError).toBeFalsy();
    expect(text(res)).toBe('Counted 3 words');

    const call = ext.received.at(-1)!;
    expect(call.signatureOk).toBe(true);
    expect(call.url).toBe('/tools/count_words');
    expect(call.body).toMatchObject({
      api_version: EXTENSION_API_VERSION,
      tool: 'count_words',
      arguments: { text: 'one two three' },
      context: { workspace: '*', actor: { subject: 'agent@local', type: 'agent' } },
    });
    expect(call.body.context.request_id).toMatch(/^req_/);

    const ops = instance.knowledge.audit.query({}).map((r) => r.operation);
    expect(ops).toContain('mcp:acme_words__count_words');
  });

  it('checks arguments before calling, and reports a bad answer as a tool error', async () => {
    let secret: string | null = null;
    const ext = await startExtension(() => secret);
    const { instance, connect } = await startDistral();
    instance.extensions.install(admin, manifest(ext.baseUrl));
    secret = instance.extensions.enable(admin, 'acme.words', { permissions: [], workspaces: ['*'] }).signing_secret;
    const client = await connect(['knowledge:read', 'knowledge:write']);

    const before = ext.received.length;
    const bad = await client.callTool({ name: 'acme_words__count_words', arguments: { text: 42 } });
    expect(bad.isError).toBe(true);
    expect(text(bad)).toMatch(/Invalid arguments for acme_words__count_words/);
    expect(ext.received.length).toBe(before);

    const broken = await client.callTool({ name: 'acme_words__broken', arguments: {} });
    expect(broken.isError).toBe(true);
    expect(text(broken)).toMatch(/shape Distral doesn't understand/);
  });

  it('says so when the service refuses the signature (secret rotated, service not updated)', async () => {
    const ext = await startExtension(() => 'stale-secret');
    const { instance, connect } = await startDistral();
    instance.extensions.install(admin, manifest(ext.baseUrl));
    instance.extensions.enable(admin, 'acme.words', { permissions: [], workspaces: ['*'] });
    const client = await connect(['knowledge:read', 'knowledge:write']);
    const res = await client.callTool({ name: 'acme_words__count_words', arguments: { text: 'hi' } });
    expect(res.isError).toBe(true);
    expect(text(res)).toMatch(/answered 401/);
  });

  it('hides writing tools from read-only tokens, and everything from other workspaces', async () => {
    let secret: string | null = null;
    const ext = await startExtension(() => secret);
    const { instance, connect } = await startDistral();
    instance.extensions.install(admin, manifest(ext.baseUrl));
    secret = instance.extensions.enable(admin, 'acme.words', { permissions: [], workspaces: ['eng'] }).signing_secret;

    const reader = await connect(['knowledge:read'], ['eng']);
    const readerTools = (await reader.listTools()).tools.map((t) => t.name).filter((n) => n.startsWith('acme_words__'));
    expect(readerTools.sort()).toEqual(['acme_words__broken', 'acme_words__count_words']);

    const outsider = await connect(['knowledge:read', 'knowledge:write'], ['handbook']);
    expect((await outsider.listTools()).tools.some((t) => t.name.startsWith('acme_words__'))).toBe(false);
    expect((await outsider.listPrompts()).prompts.some((p) => p.name.startsWith('acme_words__'))).toBe(false);
  });

  it('offers extension prompts with their arguments', async () => {
    const { instance, connect } = await startDistral();
    instance.extensions.install(admin, manifest('https://ext.acme.example'));
    instance.extensions.enable(admin, 'acme.words', { permissions: [], workspaces: ['*'] });
    const client = await connect(['knowledge:read']);
    const prompt = (await client.listPrompts()).prompts.find((p) => p.name === 'acme_words__summarize')!;
    expect(prompt.arguments?.map((a) => [a.name, a.required])).toEqual([
      ['page', true],
      ['style', false],
    ]);
    const got = await client.getPrompt({ name: 'acme_words__summarize', arguments: { page: 'wiki/a.md' } });
    expect((got.messages[0]!.content as { text: string }).text).toBe('Summarize wiki/a.md in  style.');
  });

  it('refuses private addresses when the operator blocks them', async () => {
    let secret: string | null = null;
    const ext = await startExtension(() => secret);
    const { instance, connect } = await startDistral({ EXTENSIONS_BLOCK_PRIVATE_NETWORK: 'true' });
    instance.extensions.install(admin, manifest(ext.baseUrl));
    secret = instance.extensions.enable(admin, 'acme.words', { permissions: [], workspaces: ['*'] }).signing_secret;
    const client = await connect(['knowledge:read']);
    const res = await client.callTool({ name: 'acme_words__count_words', arguments: { text: 'hi' } });
    expect(res.isError).toBe(true);
    expect(text(res)).toMatch(/may not reach/);
    expect(ext.received.length).toBe(0);
  });
});

describe('extension callback tokens', () => {
  const basis = { mode: 'user_directed', user_intent_summary: 'Save what the user asked for' };
  const parse = (r: any) => {
    const t = r.content[0].text as string;
    try {
      return { isError: r.isError === true, data: JSON.parse(t) };
    } catch {
      return { isError: r.isError === true, data: { code: 'RAW', message: t } };
    }
  };

  async function tokenFor(permissions: string[], requested = ['pages:read', 'pages:propose', 'pages:write']) {
    let secret: string | null = null;
    const ext = await startExtension(() => secret);
    const env = await startDistral();
    env.instance.extensions.install(admin, { ...manifest(ext.baseUrl), permissions: requested });
    secret = env.instance.extensions.enable(admin, 'acme.words', { permissions, workspaces: ['*'] }).signing_secret;
    const agent = await env.connect(['knowledge:read', 'knowledge:write']);
    await agent.callTool({ name: 'acme_words__count_words', arguments: { text: 'a b' } });
    const context = ext.received.at(-1)!.body.context;
    return { ...env, context };
  }

  it('sends no token when no page permission was granted', async () => {
    const { context } = await tokenFor([], ['pages:read']);
    expect(context.distral_token).toBeUndefined();
  });

  it('pages:read lets the extension read but not write', async () => {
    const { context, connectWithToken } = await tokenFor(['pages:read']);
    expect(context.distral_token).toBeTruthy();
    expect(Date.parse(context.distral_token_expires_at) - Date.now()).toBeLessThanOrEqual(600_000);
    const ext = await connectWithToken(context.distral_token);
    expect(parse(await ext.callTool({ name: 'list_pages', arguments: {} })).isError).toBe(false);
    const write = parse(
      await ext.callTool({
        name: 'create_page',
        arguments: { page_path: 'wiki/default/x.md', title: 'X', page_type: 'note', content_markdown: 'x', authorization_basis: basis, actor: 'acme-words', client: 'acme-words' },
      }),
    );
    expect(write.isError).toBe(true);
    expect(write.data.code).toBe('INSUFFICIENT_SCOPE');
  });

  it('pages:propose can suggest changes but not write or approve them', async () => {
    const { context, connectWithToken, instance } = await tokenFor(['pages:propose']);
    const ext = await connectWithToken(context.distral_token);
    const direct = parse(
      await ext.callTool({
        name: 'create_page',
        arguments: { page_path: 'wiki/default/x.md', title: 'X', page_type: 'note', content_markdown: 'x', authorization_basis: basis, actor: 'acme-words', client: 'acme-words' },
      }),
    );
    expect(direct.isError).toBe(true);
    expect(direct.data.code).toBe('PROPOSALS_ONLY');

    const proposed = parse(
      await ext.callTool({
        name: 'propose_change',
        arguments: {
          operation: 'create',
          page_path: 'wiki/default/from-extension.md',
          title: 'From an extension',
          page_type: 'note',
          content_markdown: 'Suggested by an extension.',
          authorization_basis: basis,
          actor: 'acme-words',
          client: 'acme-words',
        },
      }),
    );
    expect(proposed.isError).toBe(false);
    const id = proposed.data.proposal?.id ?? proposed.data.id;
    expect(id).toBeTruthy();
    const resolved = parse(
      await ext.callTool({ name: 'resolve_proposal', arguments: { proposal_id: id, action: 'approve', actor: 'acme-words', client: 'acme-words' } }),
    );
    expect(resolved.isError).toBe(true);
    expect(resolved.data.code).toBe('PROPOSALS_ONLY');
    expect(instance.proposals.listProposals(admin, {}).filter((p: any) => p.status === 'pending_review')).toHaveLength(1);
  });

  it('pages:write can write directly, attributed to the extension', async () => {
    const { context, connectWithToken, instance } = await tokenFor(['pages:read', 'pages:write']);
    const ext = await connectWithToken(context.distral_token);
    const res = parse(
      await ext.callTool({
        name: 'create_page',
        arguments: {
          page_path: 'wiki/default/written.md',
          title: 'Written',
          page_type: 'note',
          content_markdown: 'Written by an extension.',
          authorization_basis: basis,
          actor: 'acme-words',
          client: 'acme-words',
        },
      }),
    );
    expect(res.isError).toBe(false);
    const actors = instance.knowledge.audit.query({}).map((r) => r.subject);
    expect(actors).toContain('extension:acme.words');
  });

  it('stops working as soon as the extension is switched off', async () => {
    const { context, rawMcp, instance } = await tokenFor(['pages:read']);
    expect((await rawMcp(context.distral_token)).status).toBe(200);
    instance.extensions.disable(admin, 'acme.words');
    expect((await rawMcp(context.distral_token)).status).toBe(401);
  });
});
