/**
 * Jira Cloud: turns a page's unchecked tasks into issues, and links a page from the issues it names.
 */
import { createExtensionHandler, defineExtension, type ExtensionHandlerOptions } from '@distral/extension-sdk';
import { createFromTasks, issueCard, linkIssues, NoSuchIssue } from '../shared-issues.js';

export const manifest = defineExtension({
  $schema: 'https://raw.githubusercontent.com/Distral-Docs/distral-app/main/docs/extensions/distral-extension.schema.json',
  api_version: 'distral.extension/v1',
  id: 'example.jira',
  name: 'Jira (example)',
  version: '0.1.0',
  description: 'Creates Jira issues from a page’s tasks and links pages from the issues they name.',
  publisher: { name: 'Distral examples' },
  engines: { distral: '>=0.31.0' },
  permissions: ['pages:read', 'events:metadata', 'events:content'],
  runtime: { type: 'http', base_url: process.env.PUBLIC_URL ?? 'http://localhost:4011' },
  contributes: {
    blocks: [
      {
        name: 'issue',
        title: 'Jira issue',
        description: 'A card for one issue, from what is typed in the block.',
        render_path: '/blocks/issue',
        default_height: 70,
        initial_source: '{\n  "key": "OPS-101",\n  "summary": "Review the runbook",\n  "status": "To do"\n}',
        editable: false,
      },
    ],
    mcp_tools: [
      {
        name: 'create_issues',
        title: 'Create Jira issues from a page',
        description: 'Creates one Jira task for each unchecked task on a Distral page. Ask the person first: running it twice creates the issues twice.',
        input_schema: {
          type: 'object',
          properties: {
            page_path: { type: 'string', description: 'Path of the page.' },
            project_key: { type: 'string', description: 'Key of the Jira project, such as OPS.' },
          },
          required: ['page_path', 'project_key'],
          additionalProperties: false,
        },
        annotations: { read_only: false, open_world: true },
        endpoint: '/tools/create_issues',
      },
    ],
    event_handlers: [
      { name: 'link_pages', title: 'Link pages from issues', purpose: 'notify', events: ['page.created', 'page.updated'], endpoint: '/events' },
    ],
  },
});

export interface JiraOptions {
  secret: ExtensionHandlerOptions['secret'];
  /** The Jira site, such as https://team.atlassian.net. */
  baseUrl: string;
  email: string;
  apiToken: string;
  /** Projects whose issues pages are linked from, such as OPS. */
  projectKeys: readonly string[];
  fetch?: typeof fetch;
}

export function createHandler(options: JiraOptions) {
  const fetchImpl = options.fetch ?? fetch;

  async function jira<T>(path: string, body: Record<string, unknown>): Promise<T> {
    const res = await fetchImpl(new URL(path, options.baseUrl), {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json',
        authorization: `Basic ${Buffer.from(`${options.email}:${options.apiToken}`).toString('base64')}`,
      },
      body: JSON.stringify(body),
    });
    if (res.status === 404) throw new NoSuchIssue('Jira has no such issue, or this account may not see it');
    if (!res.ok) throw new Error(`Jira answered ${res.status}`);
    return (await res.json()) as T;
  }

  return createExtensionHandler({
    manifest,
    secret: options.secret,
    fetch: fetchImpl,
    blocks: { issue: issueCard('Jira issue') },
    tools: {
      create_issues: async ({ page_path, project_key }, ctx) => {
        const page = (await ctx.distral().readPage(String(page_path))) as { content_markdown?: string };
        return createFromTasks(String(page.content_markdown ?? ''), async (summary) => {
          const issue = await jira<{ key: string }>('/rest/api/3/issue', {
            fields: { project: { key: String(project_key) }, summary: summary.slice(0, 255), issuetype: { name: 'Task' } },
          });
          return issue.key;
        });
      },
    },
    events: {
      link_pages: (event) =>
        linkIssues(event, options.projectKeys, async (key, page) => {
          // The same globalId updates the link that is there, so saving a page again adds nothing.
          await jira(`/rest/api/3/issue/${encodeURIComponent(key)}/remotelink`, {
            globalId: `distral:${page.id}`,
            object: { url: page.url, title: page.title },
          });
        }),
    },
  });
}
