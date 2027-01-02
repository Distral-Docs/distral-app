import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { serve } from '@hono/node-server';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { Hono } from 'hono';
import { SignJWT, exportJWK, generateKeyPair } from 'jose';
import { afterEach, describe, expect, it } from 'vitest';
import { createDistralApp, type DistralAppInstance } from '../src/app.js';
import { createPat, computePkceS256 } from '../src/auth/tokens.js';
import { loadServerConfig } from '../src/config.js';

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop()!;
    await fn();
  }
});

async function startTestServer(extraEnv: Record<string, string> = {}): Promise<{
  baseUrl: string;
  instance: DistralAppInstance;
  dataDir: string;
}> {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'distral-srv-test-'));
  cleanups.push(async () => {
    await fs.rm(dataDir, { recursive: true, force: true });
  });

  // Start on ephemeral port 0 first to get assigned port, then recreate config with exact baseUrl
  const dummyConfig = loadServerConfig({
    PORT: '0',
    HOST: '127.0.0.1',
    DATA_DIR: dataDir,
    LOCAL_ADMIN_USERNAME: 'admin',
    LOCAL_ADMIN_PASSWORD: 'test-password-123',
    JWT_SECRET: 'test-jwt-secret-must-be-at-least-32-chars!',
    ...extraEnv,
  });

  let currentInstance: DistralAppInstance | null = null;
  const server = serve({
    fetch: (req) => currentInstance!.app.fetch(req),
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

  currentInstance = await createDistralApp(config);
  const inst = currentInstance;

  cleanups.push(
    () =>
      new Promise<void>((resolve) => {
        server.close(() => {
          inst.close();
          resolve();
        });
      }),
  );

  return { baseUrl, instance: inst, dataDir };
}

function parseToolJson(result: { content: Array<{ type: string; text?: string }>; isError?: boolean }) {
  const text = result.content.find((c) => c.type === 'text')?.text ?? '{}';
  return {
    isError: result.isError === true,
    data: JSON.parse(text) as Record<string, unknown>,
  };
}

async function connectMcpClient(baseUrl: string, token: string): Promise<Client> {
  const client = new Client({ name: 'distral-e2e-test', version: '0.1.0' });
  const transport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
    requestInit: {
      headers: {
        Authorization: `Bearer ${token}`,
      },
    },
  });
  await client.connect(transport);
  cleanups.push(() => client.close().catch(() => {}));
  return client;
}

describe('OAuth 2.1, OIDC Bridge, PATs & Streamable HTTP MCP Server (ATR-56)', () => {
  it('returns 401 with WWW-Authenticate resource_metadata on unauthenticated /mcp and serves RFC discovery metadata', async () => {
    const { baseUrl } = await startTestServer();

    const unauth = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize' }),
    });
    expect(unauth.status).toBe(401);
    const wwwAuth = unauth.headers.get('www-authenticate') ?? '';
    expect(wwwAuth).toContain(`resource_metadata="${baseUrl}/.well-known/oauth-protected-resource"`);

    const prm = await fetch(`${baseUrl}/.well-known/oauth-protected-resource`).then((r) => r.json());
    expect(prm).toMatchObject({
      resource: `${baseUrl}/mcp`,
      authorization_servers: [baseUrl],
      scopes_supported: ['knowledge:read', 'knowledge:write', 'raw:write'],
    });

    const asMeta = await fetch(`${baseUrl}/.well-known/oauth-authorization-server`).then((r) => r.json());
    expect(asMeta).toMatchObject({
      issuer: baseUrl,
      authorization_endpoint: `${baseUrl}/oauth/authorize`,
      token_endpoint: `${baseUrl}/oauth/token`,
      registration_endpoint: `${baseUrl}/oauth/register`,
      code_challenge_methods_supported: ['S256'],
    });
  });

  it('completes DCR + OAuth 2.1 PKCE S256 + refresh rotation + reuse detection and authenticates /mcp', async () => {
    const { baseUrl } = await startTestServer();

    // Reject disallowed redirect URI in DCR
    const badDcr = await fetch(`${baseUrl}/oauth/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        client_name: 'Evil Client',
        redirect_uris: ['http://evil.example.com/callback'],
      }),
    });
    expect(badDcr.status).toBe(400);

    // Register valid localhost client
    const redirectUri = 'http://127.0.0.1:49999/callback';
    const dcrRes = await fetch(`${baseUrl}/oauth/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        client_name: 'Claude Code Test',
        redirect_uris: [redirectUri],
        token_endpoint_auth_method: 'none',
      }),
    });
    expect(dcrRes.status).toBe(201);
    const clientMeta = (await dcrRes.json()) as { client_id: string };
    expect(clientMeta.client_id).toMatch(/^dst_cli_/);

    const verifier = randomBytes(32).toString('base64url');
    const challenge = computePkceS256(verifier);

    // Reject plain PKCE
    const badAuth = await fetch(
      `${baseUrl}/oauth/authorize?client_id=${clientMeta.client_id}&redirect_uri=${encodeURIComponent(redirectUri)}&response_type=code&code_challenge=${challenge}&code_challenge_method=plain`,
    );
    expect(badAuth.status).toBe(400);

    // GET authorize HTML form
    const formRes = await fetch(
      `${baseUrl}/oauth/authorize?client_id=${clientMeta.client_id}&redirect_uri=${encodeURIComponent(redirectUri)}&response_type=code&code_challenge=${challenge}&code_challenge_method=S256&scope=knowledge:read+knowledge:write&state=xyz123&resource=${encodeURIComponent(`${baseUrl}/mcp`)}`,
    );
    expect(formRes.status).toBe(200);
    expect(await formRes.text()).toContain('Authorize Claude Code Test');

    // POST authorize approval
    const postRes = await fetch(`${baseUrl}/oauth/authorize`, {
      method: 'POST',
      redirect: 'manual',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: clientMeta.client_id,
        redirect_uri: redirectUri,
        state: 'xyz123',
        code_challenge: challenge,
        code_challenge_method: 'S256',
        scope: 'knowledge:read knowledge:write',
        resource: `${baseUrl}/mcp`,
        username: 'admin',
        password: 'test-password-123',
      }).toString(),
    });
    expect(postRes.status).toBe(302);
    const location = new URL(postRes.headers.get('location')!);
    expect(location.searchParams.get('state')).toBe('xyz123');
    const code = location.searchParams.get('code')!;
    expect(code).toBeTruthy();

    // Reject bad PKCE verifier
    const badTokenRes = await fetch(`${baseUrl}/oauth/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        redirect_uri: redirectUri,
        client_id: clientMeta.client_id,
        code_verifier: 'wrong-verifier-that-is-over-43-characters-long-123456',
      }).toString(),
    });
    expect(badTokenRes.status).toBe(400);

    // Note: consumed auth code cannot be reused after an attempt — get a fresh code to test valid exchange
    const postRes2 = await fetch(`${baseUrl}/oauth/authorize`, {
      method: 'POST',
      redirect: 'manual',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: clientMeta.client_id,
        redirect_uri: redirectUri,
        state: 'xyz123',
        code_challenge: challenge,
        code_challenge_method: 'S256',
        scope: 'knowledge:read knowledge:write',
        resource: `${baseUrl}/mcp`,
        username: 'admin',
        password: 'test-password-123',
      }).toString(),
    });
    const code2 = new URL(postRes2.headers.get('location')!).searchParams.get('code')!;

    const tokenRes = await fetch(`${baseUrl}/oauth/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code: code2,
        redirect_uri: redirectUri,
        client_id: clientMeta.client_id,
        code_verifier: verifier,
        resource: `${baseUrl}/mcp`,
      }).toString(),
    });
    expect(tokenRes.status).toBe(200);
    const tokens = (await tokenRes.json()) as {
      access_token: string;
      refresh_token: string;
      token_type: string;
    };
    expect(tokens.token_type).toBe('Bearer');

    // Connect real MCP client with OAuth access token
    const client = await connectMcpClient(baseUrl, tokens.access_token);
    // serverInfo names Distral and points at icons on this server, for clients that show one.
    expect(client.getServerVersion()).toMatchObject({
      name: 'distral-docs',
      title: 'Distral Docs',
      websiteUrl: 'https://distral.app',
      icons: [
        { src: `${baseUrl}/icon-192.png`, mimeType: 'image/png', sizes: ['192x192'], theme: 'light' },
        { src: `${baseUrl}/icon-512.png`, mimeType: 'image/png', sizes: ['512x512'], theme: 'light' },
        { src: `${baseUrl}/icon-dark-192.png`, mimeType: 'image/png', sizes: ['192x192'], theme: 'dark' },
        { src: `${baseUrl}/icon-dark-512.png`, mimeType: 'image/png', sizes: ['512x512'], theme: 'dark' },
      ],
    });
    const tools = await client.listTools();
    expect(tools.tools.map((t) => t.name).sort()).toEqual([
      'add_comment',
      'capture_brainstorm',
      'capture_raw_source',
      'create_page',
      'delete_page',
      'explain_claim',
      'extract_actions',
      'find_affected_pages',
      'get_import_status',
      'get_revision',
      'get_schema',
      'import_documents',
      'ingest_observation',
      'link_pages',
      'list_comments',
      'list_freshness',
      'list_import_sources',
      'list_notifications',
      'list_pages',
      'list_proposals',
      'list_trash',
      'mark_notifications_read',
      'move_page',
      'propose_change',
      'query_knowledge',
      'query_ontology',
      'read_page',
      'reconcile_claims',
      'reconcile_conflict',
      'resolve_comment',
      'resolve_proposal',
      'restore_page',
      'search_knowledge',
      'suggest_route',
      'update_page',
    ]);
    // Directory review (Claude and ChatGPT) needs a title and all three hints set explicitly on every tool.
    for (const tool of tools.tools) {
      expect(tool.title ?? tool.annotations?.title, tool.name).toBeTruthy();
      for (const hint of ['readOnlyHint', 'destructiveHint', 'openWorldHint'] as const) {
        expect(typeof tool.annotations?.[hint], `${tool.name}.${hint}`).toBe('boolean');
      }
      if (tool.annotations?.readOnlyHint) expect(tool.annotations.destructiveHint, tool.name).toBe(false);
    }
    const destructive = tools.tools.filter((t) => t.annotations?.destructiveHint).map((t) => t.name).sort();
    expect(destructive).toEqual(['delete_page', 'resolve_proposal', 'update_page']);

    // Verify unambiguous supersession direction and structured sources instructions in MCP schemas
    const toolByName = new Map(tools.tools.map((t) => [t.name, t]));
    const propDesc = (toolName: string, propName: string): string => {
      const schema = toolByName.get(toolName)?.inputSchema as {
        properties?: Record<string, { description?: string }>;
      };
      return schema.properties?.[propName]?.description ?? '';
    };
    expect(propDesc('link_pages', 'source_path')).toContain('NEWER');
    expect(propDesc('link_pages', 'target_path')).toContain('OLDER');
    expect(propDesc('link_pages', 'expected_revision')).toContain('NEWER');
    expect(propDesc('link_pages', 'target_expected_revision')).toContain('OLDER');
    expect(propDesc('create_page', 'sources')).toMatch(/MUST also be passed here/i);
    expect(propDesc('update_page', 'sources')).toMatch(/MUST also be passed here/i);

    // Rotate refresh token
    const rotRes = await fetch(`${baseUrl}/oauth/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: tokens.refresh_token,
        client_id: clientMeta.client_id,
      }).toString(),
    });
    expect(rotRes.status).toBe(200);
    const rotated = (await rotRes.json()) as { access_token: string; refresh_token: string };
    expect(rotated.refresh_token).not.toBe(tokens.refresh_token);

    // Reusing old refresh token triggers family revocation
    const replayRes = await fetch(`${baseUrl}/oauth/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: tokens.refresh_token,
        client_id: clientMeta.client_id,
      }).toString(),
    });
    expect(replayRes.status).toBe(400);

    // New refresh token in the revoked family is now invalid too
    const afterRevokeRes = await fetch(`${baseUrl}/oauth/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: rotated.refresh_token,
        client_id: clientMeta.client_id,
      }).toString(),
    });
    expect(afterRevokeRes.status).toBe(400);
  });

  it('bridges upstream OIDC provider identity into Distral OAuth 2.1 tokens', async () => {
    // Spin up a mock upstream OIDC IdP
    const { publicKey, privateKey } = await generateKeyPair('RS256');
    const jwk = await exportJWK(publicKey);
    jwk.kid = 'mock-key-1';
    jwk.alg = 'RS256';
    jwk.use = 'sig';

    const oidcApp = new Hono();
    let oidcBaseUrl = '';
    const oidcCodes = new Map<string, { nonce: string; clientId: string }>();

    oidcApp.get('/.well-known/openid-configuration', (c) =>
      c.json({
        issuer: oidcBaseUrl,
        authorization_endpoint: `${oidcBaseUrl}/authorize`,
        token_endpoint: `${oidcBaseUrl}/token`,
        jwks_uri: `${oidcBaseUrl}/jwks`,
      }),
    );
    oidcApp.get('/jwks', (c) => c.json({ keys: [jwk] }));
    oidcApp.get('/authorize', (c) => {
      const state = c.req.query('state')!;
      const nonce = c.req.query('nonce')!;
      const redirectUri = c.req.query('redirect_uri')!;
      const clientId = c.req.query('client_id')!;
      const upstreamCode = `up_${randomBytes(12).toString('hex')}`;
      oidcCodes.set(upstreamCode, { nonce, clientId });
      const target = new URL(redirectUri);
      target.searchParams.set('code', upstreamCode);
      target.searchParams.set('state', state);
      return c.redirect(target.toString(), 302);
    });
    oidcApp.post('/token', async (c) => {
      const form = await c.req.parseBody();
      const code = String(form.code);
      const entry = oidcCodes.get(code);
      if (!entry) return c.json({ error: 'invalid_grant' }, 400);
      oidcCodes.delete(code);

      const idToken = await new SignJWT({
        email: 'alice@example.com',
        nonce: entry.nonce,
      })
        .setProtectedHeader({ alg: 'RS256', kid: 'mock-key-1' })
        .setIssuer(oidcBaseUrl)
        .setSubject('oidc-user-123')
        .setAudience(entry.clientId)
        .setIssuedAt()
        .setExpirationTime('5m')
        .sign(privateKey);

      return c.json({
        access_token: 'mock-upstream-access',
        id_token: idToken,
        token_type: 'Bearer',
      });
    });

    const oidcHttpServer = serve({
      fetch: oidcApp.fetch,
      hostname: '127.0.0.1',
      port: 0,
    }) as unknown as http.Server;
    await new Promise<void>((resolve) => {
      if (oidcHttpServer.listening) resolve();
      else oidcHttpServer.once('listening', () => resolve());
    });
    cleanups.push(
      () =>
        new Promise<void>((resolve) => {
          oidcHttpServer.close(() => resolve());
        }),
    );
    const oidcPort = (oidcHttpServer.address() as { port: number }).port;
    oidcBaseUrl = `http://127.0.0.1:${oidcPort}`;

    const { baseUrl } = await startTestServer({
      AUTH_MODE: 'oidc',
      OIDC_ISSUER_URL: oidcBaseUrl,
      OIDC_CLIENT_ID: 'distral-oidc-client',
      OIDC_CLIENT_SECRET: 'distral-oidc-secret',
      OIDC_ALLOWED_EMAILS: 'alice@example.com',
    });

    const redirectUri = 'http://127.0.0.1:48888/cb';
    const dcr = (await fetch(`${baseUrl}/oauth/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ client_name: 'Gemini App', redirect_uris: [redirectUri] }),
    }).then((r) => r.json())) as { client_id: string };

    const verifier = randomBytes(32).toString('base64url');
    const challenge = computePkceS256(verifier);

    // 1. Call Distral /oauth/authorize -> redirects to mock OIDC /authorize
    const authRes = await fetch(
      `${baseUrl}/oauth/authorize?client_id=${dcr.client_id}&redirect_uri=${encodeURIComponent(redirectUri)}&response_type=code&code_challenge=${challenge}&code_challenge_method=S256&state=s1`,
      { redirect: 'manual' },
    );
    expect(authRes.status).toBe(302);
    const upstreamUrl = authRes.headers.get('location')!;
    expect(upstreamUrl.startsWith(`${oidcBaseUrl}/authorize`)).toBe(true);

    // 2. Follow redirect to mock OIDC /authorize -> redirects back to Distral /oauth/callback
    const idpRes = await fetch(upstreamUrl, { redirect: 'manual' });
    expect(idpRes.status).toBe(302);
    const callbackUrl = idpRes.headers.get('location')!;
    expect(callbackUrl.startsWith(`${baseUrl}/oauth/callback`)).toBe(true);

    // 3. Distral /oauth/callback shows a consent page naming the client and where the code goes
    const cbRes = await fetch(callbackUrl, { redirect: 'manual' });
    expect(cbRes.status).toBe(200);
    const consentHtml = await cbRes.text();
    expect(consentHtml).toContain('Gemini App');
    expect(consentHtml).toContain('127.0.0.1:48888');
    const consentId = consentHtml.match(/name="consent_id" value="([^"]+)"/)![1]!;

    // 4. Approving it redirects to the client's redirect_uri with a Distral code
    const approveRes = await fetch(`${baseUrl}/oauth/consent`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ consent_id: consentId, decision: 'approve' }).toString(),
      redirect: 'manual',
    });
    expect(approveRes.status).toBe(302);
    const clientRedirect = new URL(approveRes.headers.get('location')!);
    expect(clientRedirect.searchParams.get('state')).toBe('s1');
    const distralCode = clientRedirect.searchParams.get('code')!;

    // 5. Exchange Distral code for JWT access token and call MCP
    const tokJson = (await fetch(`${baseUrl}/oauth/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code: distralCode,
        redirect_uri: redirectUri,
        client_id: dcr.client_id,
        code_verifier: verifier,
      }).toString(),
    }).then((r) => r.json())) as { access_token: string };

    const client = await connectMcpClient(baseUrl, tokJson.access_token);
    const listed = parseToolJson((await client.callTool({ name: 'list_pages', arguments: {} })) as never);
    expect(listed.isError).toBe(false);
    expect(listed.data.total_pages).toBe(0); // a new wiki starts empty
  });

  it('runs end-to-end multi-agent MCP knowledge handoff with scoped PATs, optimistic concurrency, and conflict reconciliation', async () => {
    const { baseUrl, instance } = await startTestServer();

    const patAgentA = createPat(instance.authStore, {
      label: 'claude-code',
      subject: 'claude-code@local',
      scopes: ['knowledge:read', 'knowledge:write'],
      workspaces: ['heimdall'],
      taskPolicyId: 'coding-agent-docs',
    });
    const patAgentB = createPat(instance.authStore, {
      label: 'antigravity',
      subject: 'antigravity@local',
      scopes: ['knowledge:read', 'knowledge:write'],
      workspaces: ['heimdall'],
      taskPolicyId: 'coding-agent-docs',
    });
    const patReadOnly = createPat(instance.authStore, {
      label: 'read-only-assistant',
      subject: 'reader@local',
      scopes: ['knowledge:read'],
      workspaces: ['heimdall'],
    });

    const clientA = await connectMcpClient(baseUrl, patAgentA.token);
    const clientB = await connectMcpClient(baseUrl, patAgentB.token);
    const clientReadOnly = await connectMcpClient(baseUrl, patReadOnly.token);

    // Prompt works
    const promptRes = await clientA.getPrompt({
      name: 'document-implementation',
      arguments: { issue_ref: 'ATR-56', target_page: 'wiki/heimdall/mcp.md' },
    });
    expect(promptRes.messages.length).toBe(1);

    // Read-only PAT cannot write
    const deniedWrite = parseToolJson(
      (await clientReadOnly.callTool({
        name: 'create_page',
        arguments: {
          page_path: 'wiki/heimdall/denied.md',
          title: 'Denied',
          content_markdown: '# Denied\n',
          actor: 'reader',
          client: 'cli',
          authorization_basis: { mode: 'user_directed', user_intent_summary: 'Attempt write' },
        },
      })) as never,
    );
    expect(deniedWrite.isError).toBe(true);
    expect(deniedWrite.data.code).toBe('INSUFFICIENT_SCOPE');

    // Workspace boundary enforced on create_page
    const wrongWs = parseToolJson(
      (await clientA.callTool({
        name: 'create_page',
        arguments: {
          page_path: 'wiki/other-project/spec.md',
          title: 'Wrong Workspace',
          content_markdown: '# Spec\n',
          actor: 'claude-code',
          client: 'claude-code',
          authorization_basis: { mode: 'user_directed', user_intent_summary: 'Create page' },
        },
      })) as never,
    );
    expect(wrongWs.isError).toBe(true);
    expect(wrongWs.data.code).toBe('WORKSPACE_FORBIDDEN');

    // Agent A creates canonical page
    const created = parseToolJson(
      (await clientA.callTool({
        name: 'create_page',
        arguments: {
          page_path: 'wiki/heimdall/mcp.md',
          title: 'MCP Server Architecture',
          page_type: 'architecture',
          tags: ['mcp', 'oauth'],
          content_markdown: '# MCP Server\n\nServes Streamable HTTP at `/mcp`.\n',
          sources: [{ type: 'linear_issue', ref: 'ATR-56' }],
          actor: 'claude-code',
          client: 'claude-code',
          authorization_basis: {
            mode: 'scoped_task_policy',
            policy_id: 'coding-agent-docs',
            task_ref: 'ATR-56',
          },
        },
      })) as never,
    );
    expect(created.isError).toBe(false);
    expect(created.data.page_id).toBe('dst_heimdall_mcp');

    // Non-blocking warning when inline citations appear without structured sources
    const inlineWarn = parseToolJson(
      (await clientA.callTool({
        name: 'create_page',
        arguments: {
          page_path: 'wiki/heimdall/inline-citations.md',
          title: 'Inline Citation Warning Check',
          content_markdown: '# Notes\n\nSee [DST-99](linear://DST-99) for rationale.\n',
          actor: 'claude-code',
          client: 'claude-code',
          authorization_basis: {
            mode: 'scoped_task_policy',
            policy_id: 'coding-agent-docs',
            task_ref: 'ATR-56',
          },
        },
      })) as never,
    );
    expect(inlineWarn.isError).toBe(false);
    expect(Array.isArray(inlineWarn.data.warnings)).toBe(true);
    expect((inlineWarn.data.warnings as string[])[0]).toContain('DST-99');

    // Immediate read-after-commit search by Agent B
    const searched = parseToolJson(
      (await clientB.callTool({
        name: 'search_knowledge',
        arguments: { query: 'Streamable HTTP' },
      })) as never,
    );
    expect(searched.isError).toBe(false);
    expect((searched.data.hits as Array<{ page_path: string }>)[0]?.page_path).toBe('wiki/heimdall/mcp.md');

    // Both Agent A and Agent B read the same revision
    const readByA = parseToolJson(
      (await clientA.callTool({
        name: 'read_page',
        arguments: { page_path: 'wiki/heimdall/mcp.md' },
      })) as never,
    );
    const readByB = parseToolJson(
      (await clientB.callTool({
        name: 'read_page',
        arguments: { page_path: 'wiki/heimdall/mcp.md' },
      })) as never,
    );
    const baseRev = String(readByA.data.revision);
    expect(readByB.data.revision).toBe(baseRev);

    // Agent A updates first
    const updateA = parseToolJson(
      (await clientA.callTool({
        name: 'update_page',
        arguments: {
          page_path: 'wiki/heimdall/mcp.md',
          expected_revision: baseRev,
          content_markdown: '# MCP Server\n\nServes Streamable HTTP at `/mcp`.\n\n## OAuth\nPKCE S256 enabled.\n',
          actor: 'claude-code',
          client: 'claude-code',
          authorization_basis: {
            mode: 'scoped_task_policy',
            policy_id: 'coding-agent-docs',
            task_ref: 'ATR-56',
          },
        },
      })) as never,
    );
    expect(updateA.isError).toBe(false);

    // Agent B attempts stale write -> receives structured REVISION_CONFLICT
    const conflictRes = parseToolJson(
      (await clientB.callTool({
        name: 'update_page',
        arguments: {
          page_path: 'wiki/heimdall/mcp.md',
          expected_revision: baseRev,
          content_markdown: '# MCP Server\n\n## Storage\nGit + SQLite FTS5.\n',
          actor: 'antigravity',
          client: 'antigravity',
          authorization_basis: {
            mode: 'scoped_task_policy',
            policy_id: 'coding-agent-docs',
            task_ref: 'ATR-57',
          },
        },
      })) as never,
    );
    expect(conflictRes.isError).toBe(true);
    expect(conflictRes.data.code).toBe('REVISION_CONFLICT');
    expect((conflictRes.data.details as { current_revision: string }).current_revision).toBe(
      updateA.data.revision,
    );

    // Agent B re-reads, reconciles, and commits cleanly
    const reread = parseToolJson(
      (await clientB.callTool({
        name: 'read_page',
        arguments: { page_path: 'wiki/heimdall/mcp.md' },
      })) as never,
    );
    const updateB = parseToolJson(
      (await clientB.callTool({
        name: 'update_page',
        arguments: {
          page_path: 'wiki/heimdall/mcp.md',
          expected_revision: String(reread.data.revision),
          content_markdown: `${String(reread.data.content_markdown).trimEnd()}\n\n## Storage\nGit + SQLite FTS5.\n`,
          sources: [{ type: 'linear_issue', ref: 'ATR-57' }],
          actor: 'antigravity',
          client: 'antigravity',
          authorization_basis: {
            mode: 'scoped_task_policy',
            policy_id: 'coding-agent-docs',
            task_ref: 'ATR-57',
          },
        },
      })) as never,
    );
    expect(updateB.isError).toBe(false);

    // Inspect revision detail via get_revision
    const revInfo = parseToolJson(
      (await clientReadOnly.callTool({
        name: 'get_revision',
        arguments: { commit_sha: String(updateB.data.revision) },
      })) as never,
    );
    expect(revInfo.isError).toBe(false);
    expect((revInfo.data.revision as { diff: string }).diff).toContain('Git + SQLite FTS5');

    // capture_raw_source is blocked by insufficient scope & policy by default
    const rawBlocked = parseToolJson(
      (await clientA.callTool({
        name: 'capture_raw_source',
        arguments: {
          topic: 'Raw chat',
          raw_content: 'Full transcript',
          source_client: 'claude-code',
          actor: 'claude-code',
          authorization_basis: { mode: 'user_directed', user_intent_summary: 'Save raw' },
        },
      })) as never,
    );
    expect(rawBlocked.isError).toBe(true);
    expect(rawBlocked.data.code).toBe('INSUFFICIENT_SCOPE');
  });
});
