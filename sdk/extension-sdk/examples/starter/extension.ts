/**
 * Starter extension: one MCP tool and one event handler. Copy this folder, change the id,
 * name and base_url, and replace the handlers with your own.
 */
import { createExtensionHandler, defineExtension, type ExtensionHandlerOptions } from '@distral/extension-sdk';

export const manifest = defineExtension({
  $schema: 'https://raw.githubusercontent.com/Distral-Docs/distral-app/main/docs/extensions/distral-extension.schema.json',
  api_version: 'distral.extension/v1',
  // Your publisher name, a dot, and the extension's name, in lower case.
  id: 'example.starter',
  name: 'Starter',
  version: '0.1.0',
  description: 'Counts the words in a page and logs new pages.',
  publisher: { name: 'Example' },
  engines: { distral: '>=0.17.0' },
  // Ask for as little as you can; an admin grants each permission separately.
  permissions: ['pages:read', 'events:metadata'],
  runtime: { type: 'http', base_url: process.env.PUBLIC_URL ?? 'http://localhost:4000' },
  contributes: {
    mcp_tools: [
      {
        name: 'count_words',
        title: 'Count words',
        description: 'Counts the words in a Distral page. Give the page path, such as wiki/eng/onboarding.md.',
        input_schema: {
          type: 'object',
          properties: { page_path: { type: 'string', description: 'Path of the page.' } },
          required: ['page_path'],
          additionalProperties: false,
        },
        annotations: { read_only: true, open_world: false },
        endpoint: '/tools/count_words',
      },
    ],
    event_handlers: [
      { name: 'log_new_pages', title: 'Log new pages', purpose: 'notify', events: ['page.created'], endpoint: '/events' },
    ],
  },
});

export function createHandler(options: { secret: ExtensionHandlerOptions['secret']; fetch?: typeof fetch; log?: (line: string) => void }) {
  const log = options.log ?? ((line: string) => console.log(line));
  return createExtensionHandler({
    manifest,
    secret: options.secret,
    ...(options.fetch ? { fetch: options.fetch } : {}),
    tools: {
      count_words: async ({ page_path }, ctx) => {
        // The callback token in ctx acts as this extension with only the permissions granted.
        const page = (await ctx.distral().readPage(String(page_path))) as { content_markdown?: string };
        const words = String(page.content_markdown ?? '').split(/\s+/).filter(Boolean).length;
        return `${page_path} has ${words} words.`;
      },
    },
    events: {
      log_new_pages: (event) => {
        log(`${event.actor.subject} created ${String(event.data.page_path)} in ${event.workspace}`);
      },
    },
  });
}
