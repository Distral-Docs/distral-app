/**
 * Official Distral Jira extension (`distral.jira`).
 * - Sandboxed block: `ext:distral.jira/issue`
 * - MCP tools: `create_issues_from_page`, `link_page_to_issue`
 * - Event handler: `sync_jira_remote_links` on page.created, page.updated, page.verified
 */
import { blockPage, createExtensionHandler, defineExtension, type ExtensionHandlerOptions } from '@distral/extension-sdk';

export const manifest = defineExtension({
  $schema: 'https://raw.githubusercontent.com/Distral-Docs/distral-app/main/docs/extensions/distral-extension.schema.json',
  api_version: 'distral.extension/v1',
  id: 'distral.jira',
  name: 'Jira',
  version: '0.1.0',
  description: 'Embed Jira issue cards (including Confluence XML imported Jira macros), create Jira issues from page action items, and sync Remote Issue Links.',
  publisher: { name: 'Distral', url: 'https://distral.app' },
  engines: { distral: '>=0.31.0' },
  permissions: ['pages:read', 'pages:propose', 'events:metadata', 'events:content'],
  runtime: { type: 'http', base_url: process.env.PUBLIC_URL ?? 'http://localhost:4011' },
  contributes: {
    blocks: [
      {
        name: 'issue',
        title: 'Jira Issue',
        description: 'Renders a Jira issue or JQL reference card from JSON or key: value lines.',
        render_path: '/blocks/issue',
        default_height: 110,
        initial_source: '{\n  "key": "PROJ-101",\n  "summary": "Review runbook updates",\n  "status": "Open"\n}',
        editable: false,
      },
    ],
    mcp_tools: [
      {
        name: 'create_issues_from_page',
        title: 'Create Jira Issues from Page',
        description: 'Reads a canonical Distral page, extracts unchecked Markdown action items, and creates Jira issues via REST v3.',
        input_schema: {
          type: 'object',
          properties: {
            page_path: { type: 'string' },
            project_key: { type: 'string' },
          },
          required: ['page_path', 'project_key'],
          additionalProperties: false,
        },
        annotations: { read_only: false, open_world: true },
        endpoint: '/tools/create_issues_from_page',
      },
      {
        name: 'link_page_to_issue',
        title: 'Link Page to Jira Issue',
        description: 'Creates an idempotent Jira Remote Issue Link (globalId: distral:<page_id>) and stages a proposal updating sources.',
        input_schema: {
          type: 'object',
          properties: {
            page_path: { type: 'string' },
            issue_key: { type: 'string' },
            issue_url: { type: 'string' },
          },
          required: ['page_path', 'issue_key'],
          additionalProperties: false,
        },
        annotations: { read_only: false, open_world: true },
        endpoint: '/tools/link_page_to_issue',
      },
    ],
    event_handlers: [
      {
        name: 'sync_jira_remote_links',
        title: 'Sync Jira Remote Issue Links',
        purpose: 'notify',
        events: ['page.created', 'page.updated', 'page.verified'],
        endpoint: '/events/jira',
      },
    ],
  },
});

export interface JiraExtensionOptions {
  secret: ExtensionHandlerOptions['secret'];
  baseUrl?: string;
  authHeader?: string;
  fetch?: typeof fetch;
}

const JIRA_KEY_RE = /\b[A-Z][A-Z0-9]{1,9}-\d+\b/g;

function extractActionItems(markdown: string): string[] {
  const out: string[] = [];
  for (const line of markdown.split(/\r?\n/)) {
    const m = line.match(/^\s*[-*]\s+\[\s\]\s+(.+?)\s*$/);
    if (m && m[1]) out.push(m[1]);
  }
  return out;
}

async function jiraFetch(
  baseUrl: string,
  authHeader: string,
  fetchImpl: typeof fetch,
  route: string,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const res = await fetchImpl(`${baseUrl.replace(/\/$/, '')}${route}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json',
      ...(authHeader ? { authorization: authHeader } : {}),
    },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`Jira API error (${res.status}) at ${route}`);
  return (await res.json().catch(() => ({}))) as Record<string, unknown>;
}

const issueBlockHtml = blockPage({
  title: 'Jira Issue',
  style: `
    body { margin: 0; padding: 12px 14px; font: 13px system-ui, sans-serif; color: #172b4d; background: #fff; }
    body.dark { color: #f4f4f5; background: #18181b; }
    .card { border: 1px solid #d4d4d8; border-radius: 8px; padding: 10px 12px; }
    body.dark .card { border-color: #3f3f46; }
    .row { display: flex; justify-content: space-between; align-items: center; gap: 8px; }
    .key { font: 600 12px ui-monospace, monospace; color: #0052cc; }
    body.dark .key { color: #60a5fa; }
    .status { font-size: 11px; padding: 2px 6px; border-radius: 999px; background: #deebff; color: #0747a6; }
    body.dark .status { background: #1e3a8a; color: #dbeafe; }
    .summary { margin-top: 6px; font-weight: 500; }
  `,
  body: '<div class="card"><div class="row"><span class="key" id="k"></span><span class="status" id="s"></span></div><div class="summary" id="t"></div></div>',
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
      document.getElementById('k').textContent = d.key || (d.jql ? 'JQL' : 'JIRA');
      document.getElementById('s').textContent = d.status || (d.server ? d.server : 'Linked');
      document.getElementById('t').textContent = d.summary || d.title || d.jql || 'Jira issue';
      distral.resize(document.body.scrollHeight);
    }
    distral.onInit((m) => { document.body.className = m.theme; render(m.source); });
    distral.onTheme((t) => { document.body.className = t; });
  `,
});

export function createHandler(options: JiraExtensionOptions) {
  const fetchImpl = options.fetch ?? fetch;
  const baseUrl = options.baseUrl ?? process.env.JIRA_BASE_URL ?? 'https://example.atlassian.net';
  const authHeader = options.authHeader ?? process.env.JIRA_AUTH_HEADER ?? '';

  return createExtensionHandler({
    manifest,
    secret: options.secret,
    fetch: fetchImpl,
    blocks: {
      issue: issueBlockHtml,
    },
    tools: {
      create_issues_from_page: async ({ page_path, project_key }, ctx) => {
        const page = (await ctx.distral().readPage(String(page_path))) as {
          content_markdown?: string;
        };
        const items = extractActionItems(String(page.content_markdown ?? ''));
        if (items.length === 0) return 'No unchecked action items found on this page.';
        const created: string[] = [];
        for (const summary of items.slice(0, 10)) {
          const res = await jiraFetch(baseUrl, authHeader, fetchImpl, '/rest/api/3/issue', {
            fields: {
              project: { key: String(project_key) },
              summary,
              issuetype: { name: 'Task' },
            },
          });
          created.push(String(res.key ?? summary));
        }
        return JSON.stringify({ created_count: created.length, issues: created });
      },
      link_page_to_issue: async ({ page_path, issue_key, issue_url }, ctx) => {
        const page = (await ctx.distral().readPage(String(page_path))) as {
          page_id?: string;
          title?: string;
          revision?: string;
          content_markdown?: string;
        };
        const pageUrl = `${ctx.distral_url.replace(/\/$/, '')}/?page=${encodeURIComponent(String(page_path))}`;
        const globalId = `distral:${page.page_id ?? String(page_path)}`;
        await jiraFetch(
          baseUrl,
          authHeader,
          fetchImpl,
          `/rest/api/3/issue/${encodeURIComponent(String(issue_key))}/remotelink`,
          {
            globalId,
            object: {
              url: pageUrl,
              title: page.title ?? String(page_path),
            },
          },
        );
        await ctx.distral().proposeChange({
          operation: 'update',
          page_path: String(page_path),
          expected_revision: page.revision,
          content_markdown: page.content_markdown,
          change_summary: `Link Jira issue ${issue_key}`,
          sources: [
            {
              type: 'url',
              ref: String(issue_key),
              url: issue_url ? String(issue_url) : `${baseUrl.replace(/\/$/, '')}/browse/${issue_key}`,
            },
          ],
          actor: 'extension:distral.jira',
          client: 'distral.jira',
          authorization_basis: { mode: 'user_directed', user_intent_summary: `Link page to ${issue_key}` },
        });
        return JSON.stringify({ linked: true, globalId, issue_key, page_path });
      },
    },
    events: {
      sync_jira_remote_links: async (event) => {
        const md = String(event.data.markdown ?? '');
        const keys = [...new Set(md.match(JIRA_KEY_RE) ?? [])];
        if (keys.length === 0 || !authHeader) return;
        const pagePath = String(event.data.page_path ?? '');
        const pageId = String(event.data.page_id ?? pagePath);
        const globalId = `distral:${pageId}`;
        for (const key of keys.slice(0, 10)) {
          await jiraFetch(
            baseUrl,
            authHeader,
            fetchImpl,
            `/rest/api/3/issue/${encodeURIComponent(key)}/remotelink`,
            {
              globalId,
              object: {
                url: `distral://${pagePath}`,
                title: String(event.data.title ?? pagePath),
              },
            },
          );
        }
      },
    },
  });
}
