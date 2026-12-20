/**
 * Sign-in conformance for the chat apps and coding agents Distral is meant to work with.
 *
 * Each test walks the same steps the real client takes, in the order it takes them,
 * using the redirect URIs, client registration style and token request format that
 * client documents. The flows run against a real HTTP server on a random local port.
 *
 * Sources for the client behaviour (checked 2026-12-15):
 * - MCP authorization spec 2025-11-25 (modelcontextprotocol.io)
 * - Claude connector docs: claude.com/docs/connectors/building/authentication
 * - ChatGPT Apps SDK auth docs: developers.openai.com/apps-sdk/build/auth
 */
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { serve } from '@hono/node-server';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { afterEach, describe, expect, it } from 'vitest';
import { createDistralApp, type DistralAppOptions } from '../src/app.js';
import { fetchClientMetadataDocument, isNonPublicAddress } from '../src/auth/client-metadata.js';
import { canonicalResource, redirectUriMatches } from '../src/auth/routes.js';
import { computePkceS256 } from '../src/auth/tokens.js';
import { loadServerConfig } from '../src/config.js';

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()!();
});

const CLAUDE_CALLBACK = 'https://claude.ai/api/mcp/auth_callback';
const CHATGPT_CALLBACK = 'https://chatgpt.com/connector_platform_oauth_redirect';
const CLAUDE_CODE_CIMD = 'https://claude.ai/oauth/claude-code-client-metadata';
const CHATGPT_CIMD = 'https://chatgpt.com/oauth/client.json';

async function startServer(env: Record<string, string> = {}, options: DistralAppOptions = {}) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'distral-signin-'));
  cleanups.push(() => fs.rm(dataDir, { recursive: true, force: true }));

  let instance: Awaited<ReturnType<typeof createDistralApp>> | null = null;
  const server = serve({ fetch: (req) => instance!.app.fetch(req), hostname: '127.0.0.1', port: 0 }) as unknown as http.Server;
  await new Promise<void>((resolve) => (server.listening ? resolve() : server.once('listening', () => resolve())));
  const port = (server.address() as { port: number }).port;
  const baseUrl = `http://127.0.0.1:${port}`;

  const config = loadServerConfig({
    PORT: String(port),
    HOST: '127.0.0.1',
    BASE_URL: baseUrl,
    DATA_DIR: dataDir,
    LOCAL_ADMIN_USERNAME: 'admin',
    LOCAL_ADMIN_PASSWORD: 'test-password-123',
    JWT_SECRET: 'test-jwt-secret-must-be-at-least-32-chars!',
    ...env,
  });
  instance = await createDistralApp(config, options);
  const inst = instance;
  cleanups.push(() => new Promise<void>((resolve) => server.close(() => (inst.close(), resolve()))));
  return { baseUrl };
}

function form(body: Record<string, string>) {
  return {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(body).toString(),
    redirect: 'manual' as const,
  };
}

/** Steps 1-3 every client takes: unauthenticated call, resource metadata, server metadata. */
async function discover(baseUrl: string) {
  const unauth = await fetch(`${baseUrl}/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
  });
  expect(unauth.status).toBe(401);
  const challenge = unauth.headers.get('www-authenticate') ?? '';
  const prmUrl = challenge.match(/resource_metadata="([^"]+)"/)?.[1];
  expect(prmUrl).toBeTruthy();
  expect(challenge).toMatch(/scope="[^"]*knowledge:read/);

  const prm = (await fetch(prmUrl!).then((r) => r.json())) as { resource: string; authorization_servers: string[] };
  expect(prm.resource).toBe(`${baseUrl}/mcp`);
  const as = (await fetch(`${prm.authorization_servers[0]}/.well-known/oauth-authorization-server`).then((r) =>
    r.json(),
  )) as Record<string, unknown>;
  expect(as.issuer).toBe(prm.authorization_servers[0]);
  expect(as.code_challenge_methods_supported).toContain('S256');
  expect(as.token_endpoint_auth_methods_supported).toContain('none');
  expect(as.client_id_metadata_document_supported).toBe(true);
  expect(as.authorization_response_iss_parameter_supported).toBe(true);
  return { resource: prm.resource, as };
}

async function registerPublicClient(baseUrl: string, clientName: string, redirectUri: string) {
  const res = await fetch(`${baseUrl}/oauth/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ client_name: clientName, redirect_uris: [redirectUri], token_endpoint_auth_method: 'none' }),
  });
  expect(res.status).toBe(201);
  return ((await res.json()) as { client_id: string }).client_id;
}

/** Local mode: the consent page with the password form, then the code on the redirect. */
async function authorizeLocal(baseUrl: string, p: { clientId: string; redirectUri: string; resource: string; scope?: string }) {
  const verifier = randomBytes(32).toString('base64url');
  const params = {
    client_id: p.clientId,
    redirect_uri: p.redirectUri,
    response_type: 'code',
    code_challenge: computePkceS256(verifier),
    code_challenge_method: 'S256',
    state: 'st-123',
    resource: p.resource,
    ...(p.scope ? { scope: p.scope } : {}),
  };
  const page = await fetch(`${baseUrl}/oauth/authorize?${new URLSearchParams(params)}`);
  expect(page.status).toBe(200);
  expect(page.headers.get('x-frame-options')).toBe('DENY');
  const html = await page.text();

  const approve = await fetch(`${baseUrl}/oauth/authorize`, form({ ...params, username: 'admin', password: 'test-password-123' }));
  expect(approve.status).toBe(302);
  const back = new URL(approve.headers.get('location')!);
  expect(back.searchParams.get('state')).toBe('st-123');
  expect(back.searchParams.get('iss')).toBe(baseUrl);
  return { html, code: back.searchParams.get('code')!, verifier, redirectedTo: back };
}

async function exchange(baseUrl: string, body: Record<string, string>) {
  const res = await fetch(`${baseUrl}/oauth/token`, form(body));
  return { status: res.status, json: (await res.json()) as Record<string, string> };
}

async function callMcp(baseUrl: string, token: string) {
  const client = new Client({ name: 'signin-test', version: '0.1.0' });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }),
  );
  cleanups.push(() => client.close().catch(() => {}));
  const tools = await client.listTools();
  return tools.tools.map((t) => t.name);
}

describe('chatbot sign-in conformance', () => {
  it('Claude.ai / Claude Desktop: 401 discovery, DCR, consent, form token exchange, MCP call, refresh rotation', async () => {
    const { baseUrl } = await startServer();
    const { resource } = await discover(baseUrl);
    const clientId = await registerPublicClient(baseUrl, 'Claude', CLAUDE_CALLBACK);

    const { html, code, verifier, redirectedTo } = await authorizeLocal(baseUrl, { clientId, redirectUri: CLAUDE_CALLBACK, resource });
    expect(redirectedTo.origin + redirectedTo.pathname).toBe(CLAUDE_CALLBACK);
    // The consent page names the client and the host the code is sent to.
    expect(html).toContain('Claude');
    expect(html).toContain('claude.ai');

    const tok = await exchange(baseUrl, {
      grant_type: 'authorization_code',
      code,
      redirect_uri: CLAUDE_CALLBACK,
      client_id: clientId,
      code_verifier: verifier,
      resource,
    });
    expect(tok.status).toBe(200);
    expect(tok.json.token_type).toBe('Bearer');
    expect(await callMcp(baseUrl, tok.json.access_token!)).toContain('list_pages');

    // The code works once.
    const replay = await exchange(baseUrl, {
      grant_type: 'authorization_code',
      code,
      redirect_uri: CLAUDE_CALLBACK,
      client_id: clientId,
      code_verifier: verifier,
    });
    expect(replay.json.error).toBe('invalid_grant');

    // Refresh rotates; reusing the old refresh token is invalid_grant and kills the family.
    const r1 = await exchange(baseUrl, { grant_type: 'refresh_token', refresh_token: tok.json.refresh_token!, client_id: clientId });
    expect(r1.status).toBe(200);
    expect(r1.json.refresh_token).not.toBe(tok.json.refresh_token);
    const reuse = await exchange(baseUrl, { grant_type: 'refresh_token', refresh_token: tok.json.refresh_token!, client_id: clientId });
    expect(reuse.status).toBe(400);
    expect(reuse.json.error).toBe('invalid_grant');
    const afterReuse = await exchange(baseUrl, { grant_type: 'refresh_token', refresh_token: r1.json.refresh_token!, client_id: clientId });
    expect(afterReuse.json.error).toBe('invalid_grant');
  });

  it('ChatGPT with DCR: stable redirect, resource sent on both requests, habit scopes tolerated', async () => {
    const { baseUrl } = await startServer();
    const { resource, as } = await discover(baseUrl);
    const clientId = await registerPublicClient(baseUrl, 'ChatGPT', CHATGPT_CALLBACK);

    // ChatGPT requests what scopes_supported lists; extra OIDC scopes are dropped, not fatal.
    const scope = [...(as.scopes_supported as string[]), 'openid', 'email'].join(' ');
    const { code, verifier } = await authorizeLocal(baseUrl, { clientId, redirectUri: CHATGPT_CALLBACK, resource, scope });
    const tok = await exchange(baseUrl, {
      grant_type: 'authorization_code',
      code,
      redirect_uri: CHATGPT_CALLBACK,
      client_id: clientId,
      code_verifier: verifier,
      resource,
    });
    expect(tok.status).toBe(200);
    expect(tok.json.scope?.split(' ')).not.toContain('openid');
    expect(await callMcp(baseUrl, tok.json.access_token!)).toContain('search_knowledge');
  });

  it('ChatGPT with a client metadata document that prefers private_key_jwt but lists none', async () => {
    const fetched: string[] = [];
    const { baseUrl } = await startServer(
      {},
      {
        clientMetadataFetcher: async (url) => {
          fetched.push(url);
          return JSON.stringify({
            client_id: CHATGPT_CIMD,
            client_name: 'ChatGPT',
            redirect_uris: [CHATGPT_CALLBACK],
            token_endpoint_auth_method: 'private_key_jwt',
            token_endpoint_auth_methods_supported: ['private_key_jwt', 'none'],
          });
        },
      },
    );
    const { resource } = await discover(baseUrl);
    const { code, verifier } = await authorizeLocal(baseUrl, { clientId: CHATGPT_CIMD, redirectUri: CHATGPT_CALLBACK, resource });
    expect(fetched).toEqual([CHATGPT_CIMD]);
    const tok = await exchange(baseUrl, {
      grant_type: 'authorization_code',
      code,
      redirect_uri: CHATGPT_CALLBACK,
      client_id: CHATGPT_CIMD,
      code_verifier: verifier,
      resource,
    });
    expect(tok.status).toBe(200);
  });

  it('Claude Code with a client metadata document and a loopback redirect on a random port', async () => {
    const { baseUrl } = await startServer(
      {},
      {
        clientMetadataFetcher: async () =>
          JSON.stringify({
            client_id: CLAUDE_CODE_CIMD,
            client_name: 'Claude Code',
            redirect_uris: ['http://localhost/callback', 'http://127.0.0.1/callback'],
            token_endpoint_auth_method: 'none',
          }),
      },
    );
    const { resource } = await discover(baseUrl);
    const redirectUri = 'http://localhost:53682/callback';
    const { html, code, verifier } = await authorizeLocal(baseUrl, { clientId: CLAUDE_CODE_CIMD, redirectUri, resource });
    // Loopback redirects get a warning on the consent page.
    expect(html).toContain('This app runs on this computer');

    const tok = await exchange(baseUrl, {
      grant_type: 'authorization_code',
      code,
      redirect_uri: redirectUri,
      client_id: CLAUDE_CODE_CIMD,
      code_verifier: verifier,
    });
    expect(tok.status).toBe(200);
    expect(await callMcp(baseUrl, tok.json.access_token!)).toContain('list_pages');
  });

  it('refuses metadata documents that do not match their URL or that point redirects elsewhere', async () => {
    const docs: Record<string, unknown> = {
      'https://evil.example/a.json': { client_id: 'https://claude.ai/oauth/claude-code-client-metadata', client_name: 'X', redirect_uris: ['https://evil.example/cb'] },
      'https://evil.example/b.json': { client_id: 'https://evil.example/b.json', client_name: 'X', redirect_uris: ['javascript:alert(1)'] },
      'https://evil.example/c.json': { client_id: 'https://evil.example/c.json', client_name: 'X', redirect_uris: ['https://evil.example/cb'], token_endpoint_auth_method: 'client_secret_basic' },
    };
    const { baseUrl } = await startServer({}, { clientMetadataFetcher: async (url) => JSON.stringify(docs[url]) });
    for (const clientId of Object.keys(docs)) {
      const res = await fetch(
        `${baseUrl}/oauth/authorize?${new URLSearchParams({
          client_id: clientId,
          redirect_uri: 'https://evil.example/cb',
          response_type: 'code',
          code_challenge: computePkceS256('x'.repeat(43)),
          code_challenge_method: 'S256',
        })}`,
      );
      expect(res.status, clientId).toBe(400);
    }
  });

  it('rejects a redirect the client did not register, and a code for another resource', async () => {
    const { baseUrl } = await startServer();
    const { resource } = await discover(baseUrl);
    const clientId = await registerPublicClient(baseUrl, 'Claude', CLAUDE_CALLBACK);
    const base = {
      client_id: clientId,
      response_type: 'code',
      code_challenge: computePkceS256('y'.repeat(43)),
      code_challenge_method: 'S256',
    };
    const wrongRedirect = await fetch(`${baseUrl}/oauth/authorize?${new URLSearchParams({ ...base, redirect_uri: 'https://attacker.example/cb' })}`);
    expect(wrongRedirect.status).toBe(400);
    const wrongResource = await fetch(
      `${baseUrl}/oauth/authorize?${new URLSearchParams({ ...base, redirect_uri: CLAUDE_CALLBACK, resource: 'https://other.example/mcp' })}`,
    );
    expect(wrongResource.status).toBe(400);
    // Same resource written with an upper-case host and a trailing slash is accepted.
    const sameResource = resource.toUpperCase().replace('/MCP', '/mcp/');
    const ok = await fetch(`${baseUrl}/oauth/authorize?${new URLSearchParams({ ...base, redirect_uri: CLAUDE_CALLBACK, resource: sameResource })}`);
    expect(ok.status).toBe(200);
  });

  it('slows down password guessing', async () => {
    const { baseUrl } = await startServer();
    const clientId = await registerPublicClient(baseUrl, 'Claude', CLAUDE_CALLBACK);
    const params = {
      client_id: clientId,
      redirect_uri: CLAUDE_CALLBACK,
      response_type: 'code',
      code_challenge: computePkceS256('z'.repeat(43)),
      code_challenge_method: 'S256',
    };
    const statuses: number[] = [];
    for (let i = 0; i < 12; i++) {
      const res = await fetch(`${baseUrl}/oauth/authorize`, form({ ...params, username: 'admin', password: `wrong-${i}` }));
      statuses.push(res.status);
    }
    expect(statuses.slice(0, 10).every((s) => s === 401)).toBe(true);
    expect(statuses.slice(10)).toEqual([429, 429]);
    // Even the right password waits until the window passes.
    const right = await fetch(`${baseUrl}/oauth/authorize`, form({ ...params, username: 'admin', password: 'test-password-123' }));
    expect(right.status).toBe(429);
  });
});

describe('OIDC mode: who may sign in, and consent', () => {
  function fakeIdp(identity: { subject: string; email?: string; emailVerified?: boolean }) {
    return {
      buildAuthorizationUrl: async ({ state }: { state: string }) => `https://idp.example/authorize?state=${state}`,
      exchangeCode: async () => identity,
    };
  }

  async function signInThroughIdp(baseUrl: string, clientId: string, redirectUri: string) {
    const verifier = randomBytes(32).toString('base64url');
    const start = await fetch(
      `${baseUrl}/oauth/authorize?${new URLSearchParams({
        client_id: clientId,
        redirect_uri: redirectUri,
        response_type: 'code',
        code_challenge: computePkceS256(verifier),
        code_challenge_method: 'S256',
        state: 'abc',
      })}`,
      { redirect: 'manual' },
    );
    expect(start.status).toBe(302);
    const upstreamState = new URL(start.headers.get('location')!).searchParams.get('state')!;
    const callback = await fetch(`${baseUrl}/oauth/callback?state=${upstreamState}&code=upstream-code`, { redirect: 'manual' });
    return { callback, verifier };
  }

  const oidcEnv = {
    AUTH_MODE: 'oidc',
    OIDC_ISSUER_URL: 'https://idp.example',
    OIDC_CLIENT_ID: 'distral',
    OIDC_CLIENT_SECRET: 'secret',
    OIDC_ALLOWED_DOMAINS: 'example.org',
  };

  it('refuses to start in OIDC mode with no allowlist', () => {
    expect(() =>
      loadServerConfig({ AUTH_MODE: 'oidc', OIDC_ISSUER_URL: 'https://idp.example', OIDC_CLIENT_ID: 'd', JWT_SECRET: 'x'.repeat(40) }),
    ).toThrow(/OIDC_ALLOWED_EMAILS/);
  });

  it('an allowed user sees a consent page and gets a code only after pressing Allow', async () => {
    const { baseUrl } = await startServer(oidcEnv, { oidcBridge: fakeIdp({ subject: 'ana@example.org', email: 'ana@example.org', emailVerified: true }) });
    const clientId = await registerPublicClient(baseUrl, 'Claude', CLAUDE_CALLBACK);
    const { callback, verifier } = await signInThroughIdp(baseUrl, clientId, CLAUDE_CALLBACK);
    expect(callback.status).toBe(200);
    const html = await callback.text();
    expect(html).toContain('claude.ai');
    expect(html).toContain('ana@example.org');
    const consentId = html.match(/name="consent_id" value="([^"]+)"/)![1]!;

    const allow = await fetch(`${baseUrl}/oauth/consent`, form({ consent_id: consentId, decision: 'approve' }));
    expect(allow.status).toBe(302);
    const back = new URL(allow.headers.get('location')!);
    expect(back.searchParams.get('state')).toBe('abc');
    const tok = await exchange(baseUrl, {
      grant_type: 'authorization_code',
      code: back.searchParams.get('code')!,
      redirect_uri: CLAUDE_CALLBACK,
      client_id: clientId,
      code_verifier: verifier,
    });
    expect(tok.status).toBe(200);

    // The consent id works once.
    const again = await fetch(`${baseUrl}/oauth/consent`, form({ consent_id: consentId, decision: 'approve' }));
    expect(again.status).toBe(400);
  });

  it('Deny sends access_denied back to the client', async () => {
    const { baseUrl } = await startServer(oidcEnv, { oidcBridge: fakeIdp({ subject: 'ana@example.org', email: 'ana@example.org', emailVerified: true }) });
    const clientId = await registerPublicClient(baseUrl, 'Claude', CLAUDE_CALLBACK);
    const { callback } = await signInThroughIdp(baseUrl, clientId, CLAUDE_CALLBACK);
    const consentId = (await callback.text()).match(/name="consent_id" value="([^"]+)"/)![1]!;
    const deny = await fetch(`${baseUrl}/oauth/consent`, form({ consent_id: consentId, decision: 'deny' }));
    const back = new URL(deny.headers.get('location')!);
    expect(back.searchParams.get('error')).toBe('access_denied');
    expect(back.searchParams.get('code')).toBeNull();
  });

  it('turns away accounts outside the allowlist and unverified emails', async () => {
    for (const identity of [
      { subject: 'mallory@gmail.com', email: 'mallory@gmail.com', emailVerified: true },
      { subject: 'ana@example.org', email: 'ana@example.org', emailVerified: false },
      { subject: 'opaque-subject-id' },
    ]) {
      const { baseUrl } = await startServer(oidcEnv, { oidcBridge: fakeIdp(identity) });
      const clientId = await registerPublicClient(baseUrl, 'Claude', CLAUDE_CALLBACK);
      const { callback } = await signInThroughIdp(baseUrl, clientId, CLAUDE_CALLBACK);
      expect(callback.status, identity.subject).toBe(403);
    }
  });
});

describe('sign-in helpers', () => {
  it('matches loopback redirects on any port but nothing else loosely', () => {
    const reg = ['http://localhost/callback', 'http://127.0.0.1/callback', 'https://claude.ai/api/mcp/auth_callback'];
    expect(redirectUriMatches(reg, 'http://localhost:61234/callback')).toBe(true);
    expect(redirectUriMatches(reg, 'http://127.0.0.1:9/callback')).toBe(true);
    expect(redirectUriMatches(reg, 'http://localhost:61234/other')).toBe(false);
    expect(redirectUriMatches(reg, 'http://[::1]:61234/callback')).toBe(false);
    expect(redirectUriMatches(reg, 'https://claude.ai:8443/api/mcp/auth_callback')).toBe(false);
    expect(redirectUriMatches(reg, 'http://localhost.evil.example:80/callback')).toBe(false);
  });

  it('canonicalises resource URIs', () => {
    expect(canonicalResource('HTTPS://Wiki.Example.COM/mcp/')).toBe('https://wiki.example.com/mcp');
    // Long runs of slashes used to make the trailing-slash pattern take quadratic time.
    const started = performance.now();
    expect(canonicalResource(`https://wiki.example.com/${'/'.repeat(200_000)}mcp///`)).toBe(`https://wiki.example.com/${'/'.repeat(200_000)}mcp`);
    expect(canonicalResource(`not a url${'/'.repeat(200_000)}x`)).toBe(`not a url${'/'.repeat(200_000)}x`);
    expect(performance.now() - started).toBeLessThan(2000);
    expect(canonicalResource('https://wiki.example.com/mcp')).toBe('https://wiki.example.com/mcp');
  });

  it('will not fetch a metadata document from this machine or the private network', async () => {
    await expect(fetchClientMetadataDocument('https://localhost/client.json')).rejects.toThrow(/non-public/);
    await expect(fetchClientMetadataDocument('https://127.0.0.1/client.json')).rejects.toThrow(/non-public/);
    await expect(fetchClientMetadataDocument('https://169.254.169.254/latest/meta-data')).rejects.toThrow(/non-public/);
  });

  it('treats private, loopback and link-local addresses as non-public', () => {
    for (const a of ['10.1.2.3', '127.0.0.1', '169.254.169.254', '172.20.0.1', '192.168.1.1', '100.64.0.1', '::1', 'fd00::1', 'fe80::1', '::ffff:10.0.0.1']) {
      expect(isNonPublicAddress(a), a).toBe(true);
    }
    for (const a of ['160.79.104.10', '8.8.8.8', '2606:4700::1111']) {
      expect(isNonPublicAddress(a), a).toBe(false);
    }
  });
});
