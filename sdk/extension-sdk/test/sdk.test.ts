import { describe, expect, it } from 'vitest';
import { signExtensionPayload, verifyExtensionSignature } from '@distral/core';
import {
  BLOCK_CSP,
  DistralClient,
  EXTENSION_API_VERSION,
  blockPage,
  createExtensionHandler,
  defineExtension,
  signPayload,
  verifySignature,
} from '../src/index.js';

const SECRET = 'dst_ext_test_secret';

const manifest = defineExtension({
  api_version: EXTENSION_API_VERSION,
  id: 'acme.sdk-test',
  name: 'SDK test',
  version: '1.0.0',
  description: 'Exercises the SDK.',
  publisher: { name: 'Acme' },
  engines: { distral: '*' },
  permissions: ['events:metadata', 'import:files', 'pages:read'],
  runtime: { type: 'http', base_url: 'https://ext.acme.example/distral' },
  contributes: {
    mcp_tools: [
      { name: 'shout', title: 'Shout', description: 'Upper-cases text.', input_schema: { type: 'object' }, endpoint: '/tools/shout' },
      { name: 'fail', title: 'Fail', description: 'Throws.', input_schema: { type: 'object' }, endpoint: '/tools/fail' },
    ],
    event_handlers: [{ name: 'log', title: 'Log', purpose: 'notify', events: ['page.created'], endpoint: '/events' }],
    importers: [{ name: 'txt', title: 'Text', file_extensions: ['.txt'], endpoint: '/import' }],
    blocks: [{ name: 'hello', title: 'Hello', render_path: '/blocks/hello' }],
  },
});

const context = {
  request_id: 'req_1',
  workspace: '*',
  actor: { subject: 'agent', client: 'claude', type: 'agent' as const },
  distral_url: 'https://docs.example.com',
};

async function signed(path: string, body: unknown, secret = SECRET): Promise<Request> {
  const raw = JSON.stringify(body);
  return new Request(`https://ext.acme.example/distral${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'distral-signature': await signPayload(secret, raw) },
    body: raw,
  });
}

function handler(events: unknown[] = []) {
  return createExtensionHandler({
    manifest,
    secret: SECRET,
    tools: {
      shout: (args) => String(args.text).toUpperCase(),
      fail: () => {
        throw new Error('Jira is down');
      },
    },
    events: { log: (event) => void events.push(event) },
    importers: {
      txt: (file) => [{ filename: file.filename, title: 'Imported', markdown: new TextDecoder().decode(file.bytes) }],
    },
    blocks: { hello: blockPage({ title: 'Hello', body: '<p>Hi</p>' }) },
  });
}

describe('signatures', () => {
  it('match what the Distral server makes and checks', async () => {
    const body = '{"x":1}';
    expect(await verifySignature(SECRET, body, signExtensionPayload(SECRET, body))).toBe(true);
    expect(verifyExtensionSignature(SECRET, body, await signPayload(SECRET, body))).toBe(true);
    expect(await verifySignature(SECRET, body, signExtensionPayload('other', body))).toBe(false);
    expect(await verifySignature(SECRET, body, await signPayload(SECRET, body, 1_000), 2_000)).toBe(false);
  });
});

describe('createExtensionHandler', () => {
  it('answers tool calls, turning a thrown error into a tool error', async () => {
    const h = handler();
    const ok = await h(await signed('/tools/shout', { api_version: EXTENSION_API_VERSION, tool: 'shout', arguments: { text: 'hi' }, context }));
    expect(await ok.json()).toEqual({ content: [{ type: 'text', text: 'HI' }], is_error: false });
    const bad = await h(await signed('/tools/fail', { api_version: EXTENSION_API_VERSION, tool: 'fail', arguments: {}, context }));
    expect(await bad.json()).toEqual({ content: [{ type: 'text', text: 'Jira is down' }], is_error: true });
  });

  it('refuses unsigned or wrongly signed requests before reading them', async () => {
    const h = handler();
    const body = { api_version: EXTENSION_API_VERSION, tool: 'shout', arguments: { text: 'hi' }, context };
    expect((await h(await signed('/tools/shout', body, 'wrong'))).status).toBe(401);
    expect((await h(new Request('https://ext.acme.example/distral/tools/shout', { method: 'POST', body: '{}' }))).status).toBe(401);
  });

  it('delivers events and imports', async () => {
    const events: unknown[] = [];
    const h = handler(events);
    const event = {
      api_version: EXTENSION_API_VERSION,
      id: 'evt_1',
      type: 'page.created',
      occurred_at: '2026-12-23T00:00:00Z',
      workspace: 'default',
      actor: { subject: 'a', client: 'web', type: 'human' },
      data: { page_path: 'wiki/a.md' },
    };
    expect((await h(await signed('/events', event))).status).toBe(200);
    expect(events).toHaveLength(1);

    const imported = await h(
      await signed('/import', {
        api_version: EXTENSION_API_VERSION,
        importer: 'txt',
        file: { filename: 'a.txt', content_base64: btoa('hello world'), size: 11 },
        context,
      }),
    );
    expect(await imported.json()).toEqual({
      documents: [{ filename: 'a.txt', title: 'Imported', markdown: 'hello world', tags: [], warnings: [] }],
    });
  });

  it('serves block pages with a strict CSP, and the manifest itself', async () => {
    const h = handler();
    const block = await h(new Request('https://ext.acme.example/distral/blocks/hello'));
    expect(block.headers.get('content-security-policy')).toBe(BLOCK_CSP);
    const html = await block.text();
    expect(html).toContain('<p>Hi</p>');
    expect(html).toContain('distral:block:ready');
    const man = await h(new Request('https://ext.acme.example/distral/distral-extension.json'));
    expect((await man.json()).id).toBe('acme.sdk-test');
    expect((await h(new Request('https://ext.acme.example/distral/nope'))).status).toBe(404);

    const escaped = blockPage({
      title: 'Chart',
      body: '<div>ok</div>',
      style: 'body::after { content: "</style><script>alert(1)</script>"; }',
      script: 'const tag = "</script><img onerror=alert(1)>";',
    });
    expect(escaped).not.toContain('</style><script>');
    expect(escaped).not.toContain('</script><img');
    expect(escaped).toContain('targetOrigin = e.origin');
  });

  it('fails at startup on a bad manifest or a missing handler', () => {
    expect(() => createExtensionHandler({ manifest: { ...manifest, id: 'bad' }, secret: SECRET })).toThrow(/Invalid manifest/);
    expect(() => createExtensionHandler({ manifest, secret: SECRET, tools: {} })).toThrow(/No handler for tool "shout"/);
  });
});

describe('DistralClient', () => {
  it('calls Distral MCP tools with the token and reads JSON or event-stream answers', async () => {
    const seen: Array<{ url: string; auth: string | null; body: any }> = [];
    const fakeFetch = (async (url: string, init: RequestInit) => {
      seen.push({ url, auth: new Headers(init.headers).get('authorization'), body: JSON.parse(String(init.body)) });
      const payload = { jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: '{"results":[]}' }] } };
      return seen.length === 1
        ? new Response(JSON.stringify(payload))
        : new Response(`event: message\ndata: ${JSON.stringify({ ...payload, result: { isError: true, content: [{ type: 'text', text: '{"code":"PROPOSALS_ONLY","message":"no"}' }] } })}\n\n`);
    }) as unknown as typeof fetch;
    const client = new DistralClient({ ...context, distral_token: 'tok' }, { fetch: fakeFetch });
    expect(await client.search('jwt')).toEqual({ results: [] });
    expect(seen[0]).toMatchObject({ url: 'https://docs.example.com/mcp', auth: 'Bearer tok', body: { method: 'tools/call', params: { name: 'search_knowledge', arguments: { query: 'jwt' } } } });
    await expect(client.callTool('create_page', {})).rejects.toMatchObject({ code: 'PROPOSALS_ONLY' });
    expect(() => new DistralClient(context)).toThrow(/no Distral token/);
  });
});
