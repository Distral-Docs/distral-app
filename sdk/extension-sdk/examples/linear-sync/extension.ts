/**
 * Official Distral Linear extension (`distral.linear`).
 * - Sandboxed block: `ext:distral.linear/issue`
 * - MCP tools: `create_issues_from_page`, `link_page_to_issue`
 * - Event handler: `sync_linear_links` on page.created, page.updated, page.verified
 */
import { blockPage, createExtensionHandler, defineExtension, type ExtensionHandlerOptions } from '@distral/extension-sdk';

export const manifest = defineExtension({
  $schema: 'https://raw.githubusercontent.com/Distral-Docs/distral-app/main/docs/extensions/distral-extension.schema.json',
  api_version: 'distral.extension/v1',
  id: 'distral.linear',
  name: 'Linear',
  version: '0.1.0',
  description: 'Embed Linear issue cards, create issues from page action items, and keep Linear attachments synced with canonical pages.',
  publisher: { name: 'Distral', url: 'https://distral.app' },
  engines: { distral: '>=0.31.0' },
  permissions: ['pages:read', 'pages:propose', 'events:metadata', 'events:content'],
  runtime: { type: 'http', base_url: process.env.PUBLIC_URL ?? 'http://localhost:4010' },
  contributes: {
    blocks: [
      {
        name: 'issue',
        title: 'Linear Issue',
        description: 'Renders a Linear issue reference card from JSON or key: value lines.',
        render_path: '/blocks/issue',
        default_height: 110,
        initial_source: '{\n  "key": "ENG-42",\n  "title": "Sync architecture doc",\n  "status": "In Progress"\n}',
        editable: false,
      },
    ],
    mcp_tools: [
      {
        name: 'create_issues_from_page',
        title: 'Create Linear Issues from Page',
        description: 'Reads a canonical Distral page, extracts unchecked Markdown action items, and creates Linear issues via GraphQL.',
        input_schema: {
          type: 'object',
          properties: {
            page_path: { type: 'string', description: 'Canonical page path (e.g. wiki/eng/runbook.md)' },
            team_id: { type: 'string', description: 'Linear team UUID' },
          },
          required: ['page_path', 'team_id'],
          additionalProperties: false,
        },
        annotations: { read_only: false, open_world: true },
        endpoint: '/tools/create_issues_from_page',
      },
      {
        name: 'link_page_to_issue',
        title: 'Link Page to Linear Issue',
        description: 'Attaches a Distral page URL to a Linear issue and stages a proposal adding the linear_issue source reference.',
        input_schema: {
          type: 'object',
          properties: {
            page_path: { type: 'string' },
            issue_id: { type: 'string' },
            issue_key: { type: 'string' },
            issue_url: { type: 'string' },
          },
          required: ['page_path', 'issue_id', 'issue_key'],
          additionalProperties: false,
        },
        annotations: { read_only: false, open_world: true },
        endpoint: '/tools/link_page_to_issue',
      },
    ],
    event_handlers: [
      {
        name: 'sync_linear_links',
        title: 'Sync Linear Links',
        purpose: 'notify',
        events: ['page.created', 'page.updated', 'page.verified'],
        endpoint: '/events/linear',
      },
    ],
  },
});

export interface LinearExtensionOptions {
  secret: ExtensionHandlerOptions['secret'];
  apiKey?: string;
  apiUrl?: string;
  fetch?: typeof fetch;
}

const ISSUE_KEY_RE = /\b[A-Z][A-Z0-9]{1,9}-\d+\b/g;

export function extractActionItems(markdown: string): string[] {
  const out: string[] = [];
  for (const line of markdown.split(/\r?\n/)) {
    const m = line.match(/^\s*[-*]\s+\[\s\]\s+(.+?)\s*$/);
    if (m && m[1]) out.push(m[1]);
  }
  return out;
}

async function linearGraphql(
  apiUrl: string,
  apiKey: string,
  fetchImpl: typeof fetch,
  query: string,
  variables: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const res = await fetchImpl(apiUrl, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: apiKey,
    },
    body: JSON.stringify({ query, variables }),
  });
  if (!res.ok) throw new Error(`Linear API error (${res.status})`);
  return (await res.json()) as Record<string, unknown>;
}

const issueBlockHtml = blockPage({
  title: 'Linear Issue',
  style: `
    body { margin: 0; padding: 12px 14px; font: 13px system-ui, sans-serif; color: #18181b; background: #fff; }
    body.dark { color: #f4f4f5; background: #18181b; }
    .card { border: 1px solid #d4d4d8; border-radius: 8px; padding: 10px 12px; }
    body.dark .card { border-color: #3f3f46; }
    .row { display: flex; justify-content: space-between; align-items: center; gap: 8px; }
    .key { font: 600 12px ui-monospace, monospace; color: #5e6ad2; }
    .status { font-size: 11px; padding: 2px 6px; border-radius: 999px; background: #eef2ff; color: #4338ca; }
    body.dark .status { background: #312e81; color: #e0e7ff; }
    .title { margin-top: 6px; font-weight: 500; }
  `,
  body: '<div class="card"><div class="row"><span class="key" id="k"></span><span class="status" id="s"></span></div><div class="title" id="t"></div></div>',
  script: `
    function parse(src) {
      try { return JSON.parse(src); } catch {}
      const out = {};
      for (const l of src.split(/\\r?\\n/)) {
        const m = /^\\s*([a-zA-Z_]+)\\s*:\\s*(.+?)\\s*$/.exec(l);
        if (m) out[m[1]] = m[2];
      }
      return out;
    }
    function render(src) {
      const d = parse(src);
      document.getElementById('k').textContent = d.key || d.id || 'LINEAR';
      document.getElementById('s').textContent = d.status || 'Linked';
      document.getElementById('t').textContent = d.title || d.summary || 'Linear issue';
      distral.resize(document.body.scrollHeight);
    }
    distral.onInit((m) => { document.body.className = m.theme; render(m.source); });
    distral.onTheme((t) => { document.body.className = t; });
  `,
});

export function createHandler(options: LinearExtensionOptions) {
  const fetchImpl = options.fetch ?? fetch;
  const apiUrl = options.apiUrl ?? process.env.LINEAR_API_URL ?? 'https://api.linear.app/graphql';
  const apiKey = options.apiKey ?? process.env.LINEAR_API_KEY ?? '';

  return createExtensionHandler({
    manifest,
    secret: options.secret,
    fetch: fetchImpl,
    blocks: {
      issue: issueBlockHtml,
    },
    tools: {
      create_issues_from_page: async ({ page_path, team_id }, ctx) => {
        const page = (await ctx.distral().readPage(String(page_path))) as {
          title?: string;
          content_markdown?: string;
        };
        const items = extractActionItems(String(page.content_markdown ?? ''));
        if (items.length === 0) return 'No unchecked action items found on this page.';
        const created: string[] = [];
        for (const title of items.slice(0, 10)) {
          const res = await linearGraphql(
            apiUrl,
            apiKey,
            fetchImpl,
            'mutation($input: IssueCreateInput!) { issueCreate(input: $input) { success issue { identifier url } } }',
            { input: { teamId: String(team_id), title, description: `From Distral page: ${page_path}` } },
          );
          const issue = ((res.data as { issueCreate?: { issue?: { identifier?: string; url?: string } } })?.issueCreate?.issue);
          created.push(issue?.identifier ? `${issue.identifier}${issue.url ? ` (${issue.url})` : ''}` : title);
        }
        return JSON.stringify({ created_count: created.length, issues: created });
      },
      link_page_to_issue: async ({ page_path, issue_id, issue_key, issue_url }, ctx) => {
        const page = (await ctx.distral().readPage(String(page_path))) as {
          title?: string;
          revision?: string;
          content_markdown?: string;
        };
        const pageUrl = `${ctx.distral_url.replace(/\/$/, '')}/?page=${encodeURIComponent(String(page_path))}`;
        await linearGraphql(
          apiUrl,
          apiKey,
          fetchImpl,
          'mutation($input: AttachmentCreateInput!) { attachmentCreate(input: $input) { success } }',
          {
            input: {
              issueId: String(issue_id),
              title: page.title ?? String(page_path),
              url: pageUrl,
            },
          },
        );
        await ctx.distral().proposeChange({
          operation: 'update',
          page_path: String(page_path),
          expected_revision: page.revision,
          content_markdown: page.content_markdown,
          change_summary: `Link Linear issue ${issue_key}`,
          sources: [
            {
              type: 'linear_issue',
              ref: String(issue_key),
              ...(issue_url ? { url: String(issue_url) } : {}),
            },
          ],
          actor: 'extension:distral.linear',
          client: 'distral.linear',
          authorization_basis: { mode: 'user_directed', user_intent_summary: `Link page to ${issue_key}` },
        });
        return JSON.stringify({ linked: true, issue_key, page_path, page_url: pageUrl });
      },
    },
    events: {
      sync_linear_links: async (event) => {
        const md = String(event.data.markdown ?? '');
        const keys = [...new Set(md.match(ISSUE_KEY_RE) ?? [])];
        if (keys.length === 0 || !apiKey) return;
        const pagePath = String(event.data.page_path ?? '');
        for (const key of keys.slice(0, 10)) {
          await linearGraphql(
            apiUrl,
            apiKey,
            fetchImpl,
            'mutation($input: CommentCreateInput!) { commentCreate(input: $input) { success } }',
            {
              input: {
                issueId: key,
                body: `Distral event \`${event.type}\` on \`${pagePath}\` (${String(event.data.title ?? '')}).`,
              },
            },
          );
        }
      },
    },
  });
}
