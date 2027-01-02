import { describe, expect, it } from 'vitest';
import { EXTENSION_API_VERSION, ImportResponseSchema, parseExtensionManifest, signPayload } from '../src/index.js';
import * as starter from '../examples/starter/extension.js';
import * as opml from '../examples/opml-import/extension.js';
import * as barChart from '../examples/bar-chart/extension.js';
import * as jira from '../examples/jira-sync/extension.js';
import * as linear from '../examples/linear-sync/extension.js';
import { issueKeys } from '../examples/shared-issues.js';
import { parseOpml } from '../examples/opml-import/opml.js';

const SECRET = 'dst_ext_examples_secret';

const context = {
  request_id: 'req_1',
  workspace: 'eng',
  actor: { subject: 'ada', client: 'distral-web-ui', type: 'human' as const },
  distral_url: 'https://docs.example.com',
  distral_token: 'tok_example',
};

async function post(base: string, path: string, body: unknown): Promise<Request> {
  const raw = JSON.stringify(body);
  return new Request(`${base}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'distral-signature': await signPayload(SECRET, raw) },
    body: raw,
  });
}

describe('example extensions', () => {
  it('have valid manifests that Distral accepts', () => {
    for (const m of [starter.manifest, opml.manifest, barChart.manifest, linear.manifest, jira.manifest]) {
      const parsed = parseExtensionManifest(m);
      expect(parsed.ok, m.id).toBe(true);
    }
  });

  it('starter: counts words through the callback client, and logs new pages', async () => {
    const calls: Array<{ url: string; auth: string | null; body: any }> = [];
    const fakeFetch = (async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), auth: new Headers(init?.headers).get('authorization'), body: JSON.parse(String(init?.body)) });
      const result = { content: [{ type: 'text', text: JSON.stringify({ content_markdown: 'one two three four' }) }] };
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result }), { headers: { 'content-type': 'application/json' } });
    }) as typeof fetch;
    const lines: string[] = [];
    const handler = starter.createHandler({ secret: SECRET, fetch: fakeFetch, log: (l) => lines.push(l) });
    const base = starter.manifest.runtime.base_url;

    const res = await handler(
      await post(base, '/tools/count_words', {
        api_version: EXTENSION_API_VERSION,
        tool: 'count_words',
        arguments: { page_path: 'wiki/eng/a.md' },
        context,
      }),
    );
    expect(await res.json()).toEqual({ content: [{ type: 'text', text: 'wiki/eng/a.md has 4 words.' }], is_error: false });
    expect(calls[0]).toMatchObject({ auth: 'Bearer tok_example', body: { method: 'tools/call', params: { name: 'read_page' } } });

    const event = await handler(
      await post(base, '/events', {
        api_version: EXTENSION_API_VERSION,
        id: 'evt_1',
        type: 'page.created',
        occurred_at: '2026-12-24T00:00:00Z',
        workspace: 'eng',
        actor: { subject: 'ada', client: 'web', type: 'human' },
        data: { page_id: 'pg_1', page_path: 'wiki/eng/a.md' },
      }),
    );
    expect(event.status).toBeLessThan(300);
    expect(lines).toEqual(['ada created wiki/eng/a.md in eng']);
  });

  it('opml-import: reads nested outlines into a page tree', async () => {
    const xml = `<?xml version="1.0"?><opml version="2.0"><head><title>Plans &amp; ideas</title></head><body>
      <outline text="Roadmap" _note="For 2027"><outline text="Q1"><outline text="Ship import"/></outline><outline text="Q2"/></outline>
      <outline text="Reading list"/></body></opml>`;
    expect(parseOpml(xml).outlines.map((o) => o.text)).toEqual(['Roadmap', 'Reading list']);

    const handler = opml.createHandler({ secret: SECRET });
    const res = await handler(
      await post(opml.manifest.runtime.base_url, '/import/opml', {
        api_version: EXTENSION_API_VERSION,
        importer: 'opml',
        file: { filename: 'plans.opml', path: 'plans.opml', content_base64: Buffer.from(xml).toString('base64'), size: xml.length },
        context,
      }),
    );
    const parsed = ImportResponseSchema.parse(await res.json());
    expect(parsed.documents.map((d) => [d.title, d.key, d.parent_key ?? null])).toEqual([
      ['Plans & ideas', 'plans:root', null],
      ['Roadmap', 'plans:1', 'plans:root'],
      ['Reading list', 'plans:2', 'plans:root'],
    ]);
    expect(parsed.documents[1]!.markdown).toBe('For 2027\n\n- Q1\n  - Ship import\n- Q2');
  });

  it('bar-chart: serves its block page with the bridge and a strict policy', async () => {
    expect(barChart.parseBars('Q1: 120\nnot a bar\nQ2 : 7.5')).toEqual([
      { label: 'Q1', value: 120 },
      { label: 'Q2', value: 7.5 },
    ]);
    const handler = barChart.createHandler({ secret: SECRET });
    const res = await handler(new Request(`${barChart.manifest.runtime.base_url}/blocks/bar`));
    expect(res.status).toBe(200);
    expect(res.headers.get('content-security-policy')).toContain("default-src 'none'");
    const html = await res.text();
    expect(html).toContain('distral:block:ready');
    expect(html).toContain('Sort largest first');
  });
});

describe('issue tracker examples', () => {
  const event = (markdown: string) => ({
    api_version: EXTENSION_API_VERSION,
    id: 'evt_1',
    type: 'page.updated',
    occurred_at: '2027-01-01T00:00:00.000Z',
    workspace: 'eng',
    actor: { subject: 'ada', client: 'web', type: 'human' },
    data: { page_id: 'dst_plan', page_path: 'wiki/eng/plan.md', title: 'Plan', markdown },
    distral_url: 'https://docs.example.com',
  });
  /** Answers with what `reply` gives, and keeps every request. */
  const service = (reply: (url: string, body: any) => { status?: number; body: unknown }) => {
    const sent: Array<{ url: string; body: any }> = [];
    const fake = (async (url: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      sent.push({ url: String(url), body });
      const res = reply(String(url), body);
      return new Response(JSON.stringify(res.body), { status: res.status ?? 200 });
    }) as typeof fetch;
    return { sent, fake };
  };
  const PAGE = 'Uses UTF-8, SHA-256 and GPT-5. See ENG-42, ENG-404 and OPS-7, and ENG-42 again.';

  it('find keys of the teams they are told about, and nothing else', () => {
    expect(issueKeys(PAGE, ['eng', ' OPS '])).toEqual(['ENG-42', 'ENG-404', 'OPS-7']);
    expect(issueKeys(PAGE, [''])).toEqual([]);
  });

  it('Linear: attaches the page to each issue, skips one that is gone, and fails on any other error', async () => {
    let broken = false;
    const { sent, fake } = service((_url, { variables }) => {
      if (broken) return { body: { errors: [{ message: 'Authentication required' }] } };
      if (variables.input.issueId === 'ENG-404') return { body: { errors: [{ message: 'Entity not found: Issue' }] } };
      return { body: { data: { attachmentCreate: { success: true } } } };
    });
    const handler = linear.createHandler({ secret: SECRET, apiKey: 'key', teamKeys: ['ENG'], fetch: fake });
    const base = linear.manifest.runtime!.base_url;
    expect((await handler(await post(base, '/events', event(PAGE)))).status).toBe(200);
    expect(sent.map((s) => s.body.variables.input.issueId)).toEqual(['ENG-42', 'ENG-404']);
    expect(sent[0]!.body.query).toContain('attachmentCreate');
    expect(sent[0]!.body.variables.input.url).toBe('https://docs.example.com/?page=wiki%2Feng%2Fplan.md');
    broken = true;
    // An error the handler throws is a 500 to Distral, which sends the event again.
    await expect(post(base, '/events', event(PAGE)).then(handler)).rejects.toThrow(/Authentication required/);
  });

  it('Jira: links the page from each issue under one id, and skips one that is gone', async () => {
    const { sent, fake } = service((url) => (url.includes('ENG-404') ? { status: 404, body: {} } : { status: 201, body: { id: 1 } }));
    const handler = jira.createHandler({ secret: SECRET, baseUrl: 'https://team.example', email: 'a@b.c', apiToken: 't', projectKeys: ['ENG', 'OPS'], fetch: fake });
    expect((await handler(await post(jira.manifest.runtime!.base_url, '/events', event(PAGE)))).status).toBe(200);
    expect(sent.map((s) => s.url)).toEqual(['ENG-42', 'ENG-404', 'OPS-7'].map((k) => `https://team.example/rest/api/3/issue/${k}/remotelink`));
    expect(sent[0]!.body).toEqual({ globalId: 'distral:dst_plan', object: { url: 'https://docs.example.com/?page=wiki%2Feng%2Fplan.md', title: 'Plan' } });
  });

  it('says which issues were created when one fails', async () => {
    const page = { content_markdown: '- [ ] One\n- [x] Done\n- [ ] Two' };
    const { fake } = service((url, body) => {
      if (url.endsWith('/mcp')) return { body: { jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: JSON.stringify(page) }] } } };
      return body.fields.summary === 'One' ? { status: 201, body: { key: 'OPS-1' } } : { status: 400, body: {} };
    });
    const handler = jira.createHandler({ secret: SECRET, baseUrl: 'https://team.example', email: 'a@b.c', apiToken: 't', projectKeys: [], fetch: fake });
    const res = await handler(
      await post(jira.manifest.runtime!.base_url, '/tools/create_issues', {
        api_version: EXTENSION_API_VERSION,
        tool: 'create_issues',
        arguments: { page_path: 'wiki/eng/plan.md', project_key: 'OPS' },
        context,
      }),
    );
    const text = JSON.stringify(await res.json());
    expect(text).toContain('OPS-1: One');
    expect(text).toContain('Stopped at');
  });
});
