# @distral/extension-sdk

Build extensions for [Distral Docs](https://distral.app): MCP tools, event
handlers, importers and editor blocks that run in your own service, with only
the permissions a Distral admin grants.

```ts
import http from 'node:http';
import { createExtensionHandler, defineExtension, toNodeListener } from '@distral/extension-sdk';

const manifest = defineExtension({
  api_version: 'distral.extension/v1',
  id: 'acme.word-count',
  name: 'Word count',
  version: '1.0.0',
  description: 'Counts the words in a page.',
  publisher: { name: 'Acme' },
  engines: { distral: '>=0.17.0' },
  permissions: ['pages:read'],
  runtime: { type: 'http', base_url: 'https://word-count.acme.example' },
  contributes: {
    mcp_tools: [
      {
        name: 'count_words',
        title: 'Count words',
        description: 'Counts the words in a Distral page.',
        input_schema: { type: 'object', properties: { page_path: { type: 'string' } }, required: ['page_path'] },
        annotations: { read_only: true, open_world: false },
        endpoint: '/tools/count_words',
      },
    ],
  },
});

const handler = createExtensionHandler({
  manifest,
  secret: () => process.env.DISTRAL_SIGNING_SECRET,
  tools: {
    count_words: async ({ page_path }, ctx) => {
      const page = await ctx.distral().readPage(String(page_path));
      return `${String((page as { content_markdown?: string }).content_markdown ?? '').split(/\s+/).filter(Boolean).length} words`;
    },
  },
});

http.createServer(toNodeListener(handler)).listen(4000);
```

Then, in Distral, an admin opens **Extensions**, pastes the manifest (or fetches
it from `https://<your service>/distral-extension.json`, which the handler
serves), turns it on, grants `pages:read`, and gives you the signing secret.

## Examples

[`examples/`](examples) has a starter to copy, an OPML importer and a bar chart
editor block, each a complete extension.

## What the handler does for you

- Checks Distral's `distral-signature` on every POST, against the raw body,
  in constant time and within five minutes, before parsing anything.
- Routes each request to your handler by the endpoints in your manifest, and
  validates requests and your answers against the extension contract.
- Turns an error thrown by a tool into a tool error the assistant can read.
- Serves block pages with a strict Content-Security-Policy, and the manifest
  itself at `/distral-extension.json`.
- Refuses to start when the manifest is invalid or a declared tool, event
  handler, importer or block has no handler.

It is a web-standard `(Request) => Promise<Response>`, so it also runs on Hono,
Bun, Deno and Cloudflare Workers; `toNodeListener` adapts it for `node:http`.

## Calling Distral back

`ctx.distral()` returns a `DistralClient` that uses the short-lived token sent
with each request. It acts as your extension with exactly what was granted:
`pages:read` reads, `pages:propose` can only suggest changes, `pages:write`
writes. `search`, `readPage` and `proposeChange` are shortcuts for
`callTool(name, args)`, which calls any Distral MCP tool.

## Editor blocks

`blockPage({ title, body, script })` wraps your HTML with a small bridge for
talking to the editor (`distral.onInit`, `distral.resize`, `distral.update`).

The full contract (manifest fields, permissions, events, request and response
shapes) is in [docs/extensions](https://github.com/Distral-Docs/distral-app/blob/main/docs/extensions/README.md).
