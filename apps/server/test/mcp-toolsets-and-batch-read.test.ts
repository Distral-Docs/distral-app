import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { serve } from '@hono/node-server';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { afterEach, describe, expect, it } from 'vitest';
import { EXTENSION_API_VERSION, EXTENSION_HEADERS, type AuthPrincipal } from '@distral/shared';
import { verifyExtensionSignature } from '@distral/core';
import { createDistralApp, type DistralAppInstance } from '../src/app.js';
import { computePkceS256, createPat } from '../src/auth/tokens.js';
import { loadServerConfig } from '../src/config.js';
import { ALL_BUILTIN_TOOL_NAMES, ATOMIC_TOOLSETS, TOOLSET_PRESETS } from '../src/mcp/toolsets.js';

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()!();
  }
});

const adminPrincipal: AuthPrincipal = {
  subject: 'admin',
  clientId: 'web',
  scopes: ['knowledge:read', 'knowledge:write', 'admin'],
  workspaces: ['*'],
  authType: 'pat',
  actorType: 'human',
};

async function startTestServer(extraEnv: Record<string, string> = {}) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'distral-toolsets-test-'));
  cleanups.push(() => fs.rm(dataDir, { recursive: true, force: true }));

  let instance: DistralAppInstance | null = null;
  const server = serve({
    fetch: (req) => instance!.app.fetch(req),
    hostname: '127.0.0.1',
    port: 0,
  }) as unknown as http.Server;

  await new Promise<void>((resolve) => {
    if (server.listening) resolve();
    else server.once('listening', () => resolve());
  });

  const port = (server.address() as { port: number }).port;
  const baseUrl = `http://127.0.0.1:${port}`;
  instance = await createDistralApp(
    loadServerConfig({
      HOST: '127.0.0.1',
      PORT: String(port),
      BASE_URL: baseUrl,
      DATA_DIR: dataDir,
      LOCAL_ADMIN_USERNAME: 'admin',
      LOCAL_ADMIN_PASSWORD: 'test-password-123',
      JWT_SECRET: 'test-jwt-secret-must-be-at-least-32-chars!',
      ...extraEnv,
    }),
  );
  const inst = instance;
  cleanups.push(
    () =>
      new Promise<void>((resolve) => {
        server.close(() => {
          inst.close();
          resolve();
        });
      }),
  );

  const connect = async (opts: {
    token?: string;
    query?: string;
    headers?: Record<string, string>;
  } = {}) => {
    const client = new Client({ name: 'toolset-test-client', version: '0.1.0' });
    const url = new URL(`${baseUrl}/mcp${opts.query ? `?${opts.query}` : ''}`);
    const headers: Record<string, string> = { ...(opts.headers ?? {}) };
    if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
    await client.connect(
      new StreamableHTTPClientTransport(url, {
        requestInit: { headers },
      }),
    );
    cleanups.push(() => client.close().catch(() => {}));
    return client;
  };

  return { baseUrl, instance: inst, connect };
}

async function startTestExtension(getSecret: () => string | null) {
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      const secret = getSecret();
      const ok = Boolean(secret) && verifyExtensionSignature(secret!, raw, req.headers[EXTENSION_HEADERS.signature] as string);
      res.setHeader('content-type', 'application/json');
      if (!ok) {
        res.statusCode = 401;
        res.end('{}');
        return;
      }
      res.end(JSON.stringify({ content: [{ type: 'text', text: 'ext-ok' }] }));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  cleanups.push(() => new Promise<void>((r) => server.close(() => r())));
  return `http://127.0.0.1:${(server.address() as { port: number }).port}`;
}

function parseToolJson(result: { content: Array<{ type: string; text?: string }>; isError?: boolean }) {
  const text = result.content.find((c) => c.type === 'text')?.text ?? '{}';
  return {
    isError: result.isError === true,
    data: JSON.parse(text) as Record<string, unknown>,
  };
}

describe('MCP Toolset Profiles', () => {
  it('maps every registered built-in tool exhaustively and applies presets and compositions', async () => {
    const { instance, connect } = await startTestServer();
    const { token } = createPat(instance.authStore, {
      label: 'full-agent',
      subject: 'agent@local',
      scopes: ['knowledge:read', 'knowledge:write'],
      workspaces: ['*'],
    });

    const defaultClient = await connect({ token });
    const defaultNames = new Set((await defaultClient.listTools()).tools.map((t) => t.name));
    expect(defaultNames.size).toBe(33);
    expect(defaultNames).toEqual(ALL_BUILTIN_TOOL_NAMES);
    const defaultPrompts = (await defaultClient.listPrompts()).prompts.map((p) => p.name);
    expect(defaultPrompts).toContain('capture-voice-brainstorm');
    expect(defaultPrompts).toContain('document-implementation');
    expect(defaultClient.getInstructions()).toContain('<!-- distral:lock -->');
    expect(defaultClient.getInstructions()).toContain('<!-- human:lock -->');
    expect(defaultClient.getInstructions()).toContain('list_notifications');

    const fullClient = await connect({ token, query: 'tools=full' });
    expect(new Set((await fullClient.listTools()).tools.map((t) => t.name))).toEqual(ALL_BUILTIN_TOOL_NAMES);

    const emptyQueryClient = await connect({ token, query: 'tools=' });
    expect(new Set((await emptyQueryClient.listTools()).tools.map((t) => t.name))).toEqual(ALL_BUILTIN_TOOL_NAMES);

    const readerClient = await connect({ token, query: 'tools=reader' });
    expect(new Set((await readerClient.listTools()).tools.map((t) => t.name))).toEqual(new Set(TOOLSET_PRESETS.reader));
    expect((await readerClient.listTools()).tools.length).toBe(7);
    const readerPrompts = (await readerClient.listPrompts()).prompts.map((p) => p.name);
    expect(readerPrompts).not.toContain('capture-voice-brainstorm');
    expect(readerPrompts).not.toContain('document-implementation');
    expect(readerClient.getInstructions()).toContain('<!-- distral:lock -->');
    expect(readerClient.getInstructions()).toContain('<!-- human:lock -->');
    expect(readerClient.getInstructions()).not.toContain('list_notifications');

    const voiceClient = await connect({ token, query: 'tools=voice' });
    expect(new Set((await voiceClient.listTools()).tools.map((t) => t.name))).toEqual(new Set(TOOLSET_PRESETS.voice));
    expect((await voiceClient.listTools()).tools.length).toBe(8);
    const voicePrompts = (await voiceClient.listPrompts()).prompts.map((p) => p.name);
    expect(voicePrompts).toContain('capture-voice-brainstorm');
    expect(voicePrompts).toContain('document-implementation');

    const codingClient = await connect({ token, query: 'tools=coding' });
    expect(new Set((await codingClient.listTools()).tools.map((t) => t.name))).toEqual(new Set(TOOLSET_PRESETS.coding));
    expect((await codingClient.listTools()).tools.length).toBe(18);
    expect((await codingClient.listPrompts()).prompts.map((p) => p.name)).toContain('document-implementation');
    expect(codingClient.getInstructions()).not.toContain('list_notifications');

    const coreClient = await connect({ token, query: 'tools=core' });
    const corePrompts = (await coreClient.listPrompts()).prompts.map((p) => p.name);
    expect(corePrompts).not.toContain('capture-voice-brainstorm');
    expect(corePrompts).toContain('document-implementation');

    const reconcileClient = await connect({ token, query: 'tools=reconcile' });
    expect((await reconcileClient.listPrompts()).prompts.map((p) => p.name)).not.toContain('document-implementation');

    const collabClient = await connect({ token, query: 'tools=collab' });
    expect(collabClient.getInstructions()).toContain('list_notifications');

    const composedClient = await connect({ token, query: 'tools=core,reconcile' });
    const composedExpected = new Set([...ATOMIC_TOOLSETS.core, ...ATOMIC_TOOLSETS.reconcile]);
    expect(new Set((await composedClient.listTools()).tools.map((t) => t.name))).toEqual(composedExpected);
    expect(composedExpected.size).toBe(14);

    // Calling an excluded tool fails with an MCP error
    const excludedCall = await composedClient.callTool({
      name: 'delete_page',
      arguments: {
        page_path: 'wiki/default/nonexistent.md',
        expected_revision: 'HEAD',
        authorization_basis: { mode: 'user_directed', user_intent_summary: 'test' },
      },
    });
    expect(excludedCall.isError).toBe(true);

    // Header support and query precedence over header
    const headerClient = await connect({ token, headers: { 'X-Distral-Tools': 'reader' } });
    expect(new Set((await headerClient.listTools()).tools.map((t) => t.name))).toEqual(new Set(TOOLSET_PRESETS.reader));

    const overrideClient = await connect({
      token,
      query: 'tools=voice',
      headers: { 'X-Distral-Tools': 'reader' },
    });
    expect(new Set((await overrideClient.listTools()).tools.map((t) => t.name))).toEqual(new Set(TOOLSET_PRESETS.voice));
  });

  it('gates extension tools and prompts behind full or extensions toolset', async () => {
    let secret: string | null = null;
    const extUrl = await startTestExtension(() => secret);
    const { instance, connect } = await startTestServer();
    instance.extensions.install(adminPrincipal, {
      api_version: EXTENSION_API_VERSION,
      id: 'acme.helper',
      name: 'Helper',
      version: '1.0.0',
      description: 'Test extension',
      publisher: { name: 'Acme' },
      engines: { distral: '>=0.1.0' },
      runtime: { type: 'http', base_url: extUrl },
      contributes: {
        mcp_tools: [
          {
            name: 'ping',
            title: 'Ping',
            description: 'Pings extension.',
            input_schema: { type: 'object' },
            annotations: { read_only: true },
            endpoint: '/tools/ping',
          },
        ],
        prompts: [
          {
            name: 'hello',
            title: 'Say hello',
            text: 'Hello {{who}}',
            arguments: [{ name: 'who', required: true }],
          },
        ],
      },
    });
    secret = instance.extensions.enable(adminPrincipal, 'acme.helper', { permissions: [], workspaces: ['*'] }).signing_secret;

    const { token } = createPat(instance.authStore, {
      label: 'ext-agent',
      subject: 'agent@local',
      scopes: ['knowledge:read', 'knowledge:write'],
      workspaces: ['*'],
    });

    const fullClient = await connect({ token });
    expect((await fullClient.listTools()).tools.map((t) => t.name)).toContain('acme_helper__ping');
    expect((await fullClient.listPrompts()).prompts.map((p) => p.name)).toContain('acme_helper__hello');

    const withExtClient = await connect({ token, query: 'tools=core,extensions' });
    const withExtNames = (await withExtClient.listTools()).tools.map((t) => t.name);
    expect(withExtNames).toContain('acme_helper__ping');
    expect(withExtNames).toContain('search_knowledge');
    expect(withExtNames).not.toContain('delete_page');
    expect((await withExtClient.listPrompts()).prompts.map((p) => p.name)).toContain('acme_helper__hello');

    for (const q of ['tools=core', 'tools=voice']) {
      const client = await connect({ token, query: q });
      expect((await client.listTools()).tools.some((t) => t.name.startsWith('acme_helper__'))).toBe(false);
      expect((await client.listPrompts()).prompts.some((p) => p.name.startsWith('acme_helper__'))).toBe(false);
    }
  });

  it('never bypasses read-only demo allowlist when requesting admin or full toolsets', async () => {
    const { connect } = await startTestServer({ READ_ONLY_DEMO: 'true' });

    const adminClient = await connect({ query: 'tools=admin' });
    const adminNames = (await adminClient.listTools()).tools.map((t) => t.name);
    expect(adminNames).toEqual(['list_trash']);

    const fullClient = await connect({ query: 'tools=full' });
    const fullNames = new Set((await fullClient.listTools()).tools.map((t) => t.name));
    expect(fullNames.has('delete_page')).toBe(false);
    expect(fullNames.has('move_page')).toBe(false);
    expect(fullNames.has('restore_page')).toBe(false);
    expect(fullNames.has('capture_raw_source')).toBe(false);
    expect(fullNames.has('list_trash')).toBe(true);
  });

  it('returns 400 invalid_toolset for unknown or empty segments', async () => {
    const { baseUrl, instance } = await startTestServer();
    const { token } = createPat(instance.authStore, {
      label: 'check-errors',
      subject: 'agent@local',
      scopes: ['knowledge:read'],
      workspaces: ['*'],
    });
    const post = (query: string, extraHeaders: Record<string, string> = {}) =>
      fetch(`${baseUrl}/mcp${query}`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          ...extraHeaders,
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      });

    for (const bad of [
      post('?tools=core,bogus'),
      post('?tools=core,,reconcile'),
      post('', { 'X-Distral-Tools': 'nope' }),
    ]) {
      const res = await bad;
      expect(res.status).toBe(400);
      const body = (await res.json()) as { error: string; error_description: string };
      expect(body.error).toBe('invalid_toolset');
    }
  });

  it('accepts /mcp?tools=<profile> as OAuth 2.1 RFC 8707 resource and rejects invalid resources', async () => {
    const { baseUrl, connect } = await startTestServer();
    const redirectUri = 'http://127.0.0.1:49998/callback';
    const dcrRes = await fetch(`${baseUrl}/oauth/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        client_name: 'Voice OAuth Client',
        redirect_uris: [redirectUri],
      }),
    });
    const clientMeta = (await dcrRes.json()) as { client_id: string };
    const verifier = randomBytes(32).toString('base64url');
    const challenge = computePkceS256(verifier);

    // Invalid toolset resource and unknown query param rejected
    for (const badResource of [
      `${baseUrl}/mcp?tools=bogus`,
      `${baseUrl}/mcp?evil=1`,
      `${baseUrl}/mcp?tools=voice&extra=1`,
      `${baseUrl}/mcp?tools=voice#frag`,
    ]) {
      const bad = await fetch(
        `${baseUrl}/oauth/authorize?client_id=${clientMeta.client_id}&redirect_uri=${encodeURIComponent(redirectUri)}&response_type=code&code_challenge=${challenge}&code_challenge_method=S256&scope=knowledge:read+knowledge:write&resource=${encodeURIComponent(badResource)}`,
        { redirect: 'manual' },
      );
      expect(bad.status).toBe(400);
      expect(await bad.text()).toContain('invalid_target');
    }

    // Valid /mcp?tools=voice resource completes full OAuth flow and works against /mcp?tools=voice
    const scopedResource = `${baseUrl}/mcp?tools=voice`;
    const authRes = await fetch(`${baseUrl}/oauth/authorize`, {
      method: 'POST',
      redirect: 'manual',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: clientMeta.client_id,
        redirect_uri: redirectUri,
        state: 'st1',
        code_challenge: challenge,
        code_challenge_method: 'S256',
        scope: 'knowledge:read knowledge:write',
        resource: scopedResource,
        username: 'admin',
        password: 'test-password-123',
      }).toString(),
    });
    expect(authRes.status).toBe(302);
    const code = new URL(authRes.headers.get('location')!).searchParams.get('code')!;

    // Token endpoint rejects invalid resource query
    const badTokenRes = await fetch(`${baseUrl}/oauth/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        redirect_uri: redirectUri,
        client_id: clientMeta.client_id,
        code_verifier: verifier,
        resource: `${baseUrl}/mcp?evil=1`,
      }).toString(),
    });
    expect(badTokenRes.status).toBe(400);
    expect(((await badTokenRes.json()) as { error: string }).error).toBe('invalid_target');

    // Re-issue code for valid token exchange with /mcp?tools=voice
    const authRes2 = await fetch(`${baseUrl}/oauth/authorize`, {
      method: 'POST',
      redirect: 'manual',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: clientMeta.client_id,
        redirect_uri: redirectUri,
        state: 'st2',
        code_challenge: challenge,
        code_challenge_method: 'S256',
        scope: 'knowledge:read knowledge:write',
        resource: scopedResource,
        username: 'admin',
        password: 'test-password-123',
      }).toString(),
    });
    const code2 = new URL(authRes2.headers.get('location')!).searchParams.get('code')!;

    const tokenRes = await fetch(`${baseUrl}/oauth/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code: code2,
        redirect_uri: redirectUri,
        client_id: clientMeta.client_id,
        code_verifier: verifier,
        resource: scopedResource,
      }).toString(),
    });
    expect(tokenRes.status).toBe(200);
    const { access_token } = (await tokenRes.json()) as { access_token: string };

    const client = await connect({ token: access_token, query: 'tools=voice' });
    expect(new Set((await client.listTools()).tools.map((t) => t.name))).toEqual(new Set(TOOLSET_PRESETS.voice));
  });
});

describe('Batch read_page', () => {
  it('reads multiple pages by path and id, deduplicates, supports compact mode, and emits one audit receipt', async () => {
    const { instance, connect } = await startTestServer();
    const alpha = await instance.knowledge.createPage(adminPrincipal, {
      page_path: 'wiki/default/alpha.md',
      title: 'Alpha Page',
      workspace: 'default',
      page_type: 'guide',
      content_markdown: '# Alpha\n\nAlpha body content.',
      actor: 'admin',
      client: 'test',
      authorization_basis: { mode: 'user_directed', user_intent_summary: 'seed alpha' },
    });
    const beta = await instance.knowledge.createPage(adminPrincipal, {
      page_path: 'wiki/default/beta.md',
      title: 'Beta Page',
      workspace: 'default',
      page_type: 'guide',
      content_markdown: '# Beta\n\nBeta body content.',
      actor: 'admin',
      client: 'test',
      authorization_basis: { mode: 'user_directed', user_intent_summary: 'seed beta' },
    });
    await instance.knowledge.createPage(adminPrincipal, {
      page_path: 'wiki/secret/hidden.md',
      title: 'Secret Page',
      workspace: 'secret',
      page_type: 'guide',
      content_markdown: 'TOP_SECRET_VALUE',
      actor: 'admin',
      client: 'test',
      authorization_basis: { mode: 'user_directed', user_intent_summary: 'seed secret' },
    });

    const { token: fullToken } = createPat(instance.authStore, {
      label: 'batch-reader',
      subject: 'reader@local',
      scopes: ['knowledge:read'],
      workspaces: ['default'],
    });
    const client = await connect({ token: fullToken });

    // Single-page shape stays unchanged
    const single = parseToolJson(
      (await client.callTool({
        name: 'read_page',
        arguments: { page_path: alpha.page_path },
      })) as any,
    );
    expect(single.isError).toBe(false);
    expect(single.data.page_path).toBe('wiki/default/alpha.md');
    expect(single.data.pages).toBeUndefined();
    expect(single.data.audit_receipt).toBeTruthy();

    // Batch read with path + id + duplicates (same target via path and id)
    const batch = parseToolJson(
      (await client.callTool({
        name: 'read_page',
        arguments: {
          page_paths: [alpha.page_path, alpha.page_path],
          page_ids: [alpha.page_id, beta.page_id],
        },
      })) as any,
    );
    expect(batch.isError).toBe(false);
    expect(batch.data.requested).toBe(3);
    expect(batch.data.returned).toBe(2);
    expect(batch.data.errors).toEqual([]);
    const pages = batch.data.pages as Array<Record<string, unknown>>;
    expect(pages.map((p) => p.page_path)).toEqual(['wiki/default/alpha.md', 'wiki/default/beta.md']);
    expect(pages[0]!.frontmatter).toBeTruthy();
    const receipt = batch.data.audit_receipt as { receipt_id: string };
    const auditRecord = instance.knowledge.audit.query({ limit: 10 }).find((r) => r.id === receipt.receipt_id);
    expect(auditRecord?.pagePaths).toEqual(['wiki/default/alpha.md', 'wiki/default/beta.md']);
    expect(auditRecord?.returnedPages?.map((p) => p.page_path)).toEqual([
      'wiki/default/alpha.md',
      'wiki/default/beta.md',
    ]);

    // Compact batch mode
    const compactBatch = parseToolJson(
      (await client.callTool({
        name: 'read_page',
        arguments: {
          page_paths: [alpha.page_path, beta.page_path],
          compact: true,
        },
      })) as any,
    );
    expect(compactBatch.isError).toBe(false);
    const compactPages = compactBatch.data.pages as Array<Record<string, unknown>>;
    expect(compactPages).toHaveLength(2);
    expect(compactPages[0]!.frontmatter).toBeUndefined();
    expect(compactPages[0]!.backlinks).toBeUndefined();
    expect(compactPages[0]!.verification_status).toBeDefined();
    expect(compactPages[0]!.revision).toBeTruthy();
    expect(compactPages[0]!.content_markdown).toContain('Alpha body content.');

    // Partial failures: missing path + unauthorized workspace page without leaking content
    const partial = parseToolJson(
      (await client.callTool({
        name: 'read_page',
        arguments: {
          page_paths: [alpha.page_path, 'wiki/default/missing.md', 'wiki/secret/hidden.md'],
        },
      })) as any,
    );
    expect(partial.isError).toBe(false);
    expect(partial.data.requested).toBe(3);
    expect(partial.data.returned).toBe(1);
    const partialErrors = partial.data.errors as Array<{ ref: string; error: string; message: string }>;
    expect(partialErrors.map((e) => e.ref)).toEqual(['wiki/default/missing.md', 'wiki/secret/hidden.md']);
    expect(JSON.stringify(partial.data)).not.toContain('TOP_SECRET_VALUE');

    // Validation: mixing single and batch params fails
    const mixed = parseToolJson(
      (await client.callTool({
        name: 'read_page',
        arguments: {
          page_path: alpha.page_path,
          page_paths: [beta.page_path],
        },
      })) as any,
    );
    expect(mixed.isError).toBe(true);
    expect(mixed.data.code).toBe('VALIDATION_ERROR');

    // Validation: combined unique targets > 10 fails
    const tooMany = parseToolJson(
      (await client.callTool({
        name: 'read_page',
        arguments: {
          page_paths: Array.from({ length: 6 }, (_, i) => `wiki/default/p${i}.md`),
          page_ids: Array.from({ length: 5 }, (_, i) => `dst_id_${i}`),
        },
      })) as any,
    );
    expect(tooMany.isError).toBe(true);
    expect(tooMany.data.code).toBe('VALIDATION_ERROR');

    // Upfront scope check fails whole batch without knowledge:read
    const { token: noReadToken } = createPat(instance.authStore, {
      label: 'write-only',
      subject: 'writer@local',
      scopes: ['knowledge:write'],
      workspaces: ['default'],
    });
    const noReadClient = await connect({ token: noReadToken });
    const denied = parseToolJson(
      (await noReadClient.callTool({
        name: 'read_page',
        arguments: { page_paths: [alpha.page_path] },
      })) as any,
    );
    expect(denied.isError).toBe(true);
    expect(denied.data.code).toBe('INSUFFICIENT_SCOPE');
  });
});
