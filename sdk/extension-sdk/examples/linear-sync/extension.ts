/**
 * Linear: turns a page's unchecked tasks into issues, and shows a page on the issues it names.
 */
import { createExtensionHandler, defineExtension, type ExtensionHandlerOptions } from '@distral/extension-sdk';
import { createFromTasks, issueCard, linkIssues, NoSuchIssue } from '../shared-issues.js';

export const manifest = defineExtension({
  $schema: 'https://raw.githubusercontent.com/Distral-Docs/distral-app/main/docs/extensions/distral-extension.schema.json',
  api_version: 'distral.extension/v1',
  id: 'example.linear',
  name: 'Linear (example)',
  version: '0.1.0',
  description: 'Creates Linear issues from a page’s tasks and attaches pages to the issues they name.',
  publisher: { name: 'Distral examples' },
  engines: { distral: '>=0.31.0' },
  permissions: ['pages:read', 'events:metadata', 'events:content'],
  runtime: { type: 'http', base_url: process.env.PUBLIC_URL ?? 'http://localhost:4010' },
  contributes: {
    blocks: [
      {
        name: 'issue',
        title: 'Linear issue',
        description: 'A card for one issue, from what is typed in the block.',
        render_path: '/blocks/issue',
        default_height: 70,
        initial_source: '{\n  "key": "ENG-101",\n  "summary": "Review the runbook",\n  "status": "Todo"\n}',
        editable: false,
      },
    ],
    mcp_tools: [
      {
        name: 'create_issues',
        title: 'Create Linear issues from a page',
        description: 'Creates one Linear issue for each unchecked task on a Distral page. Ask the person first: running it twice creates the issues twice.',
        input_schema: {
          type: 'object',
          properties: {
            page_path: { type: 'string', description: 'Path of the page.' },
            team_id: { type: 'string', description: 'Id of the Linear team.' },
          },
          required: ['page_path', 'team_id'],
          additionalProperties: false,
        },
        annotations: { read_only: false, open_world: true },
        endpoint: '/tools/create_issues',
      },
    ],
    event_handlers: [
      { name: 'attach_pages', title: 'Attach pages to issues', purpose: 'notify', events: ['page.created', 'page.updated'], endpoint: '/events' },
    ],
  },
});

export interface LinearOptions {
  secret: ExtensionHandlerOptions['secret'];
  /** A Linear personal API key. */
  apiKey: string;
  /** Teams whose issues pages are attached to, such as ENG. */
  teamKeys: readonly string[];
  fetch?: typeof fetch;
}

export function createHandler(options: LinearOptions) {
  const fetchImpl = options.fetch ?? fetch;

  async function linear<T>(query: string, input: Record<string, unknown>): Promise<T> {
    const res = await fetchImpl('https://api.linear.app/graphql', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: options.apiKey },
      body: JSON.stringify({ query, variables: { input } }),
    });
    // Linear reports most failures inside a normal answer, so the status alone says little.
    const body = (await res.json().catch(() => ({}))) as { data?: T; errors?: Array<{ message?: string }> };
    const message = body.errors?.map((e) => e.message ?? 'unknown error').join('; ');
    if (message && /not found/i.test(message)) throw new NoSuchIssue(message);
    if (!res.ok || message || !body.data) throw new Error(`Linear answered ${res.status}${message ? `: ${message}` : ''}`);
    return body.data;
  }

  return createExtensionHandler({
    manifest,
    secret: options.secret,
    fetch: fetchImpl,
    blocks: { issue: issueCard('Linear issue') },
    tools: {
      create_issues: async ({ page_path, team_id }, ctx) => {
        const page = (await ctx.distral().readPage(String(page_path))) as { content_markdown?: string };
        return createFromTasks(String(page.content_markdown ?? ''), async (title) => {
          const { issueCreate } = await linear<{ issueCreate: { issue: { identifier: string } } }>(
            'mutation($input: IssueCreateInput!) { issueCreate(input: $input) { issue { identifier } } }',
            { teamId: String(team_id), title, description: `From the Distral page ${String(page_path)}` },
          );
          return issueCreate.issue.identifier;
        });
      },
    },
    events: {
      attach_pages: (event) =>
        linkIssues(event, options.teamKeys, async (issueId, page) => {
          // An attachment with the same address replaces the last one, so saving a page again adds nothing.
          await linear('mutation($input: AttachmentCreateInput!) { attachmentCreate(input: $input) { success } }', {
            issueId,
            title: page.title,
            url: page.url,
          });
        }),
    },
  });
}
