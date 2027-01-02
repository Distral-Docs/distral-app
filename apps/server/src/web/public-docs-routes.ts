import { Hono, type Context } from 'hono';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { z } from 'zod';
import { DistralError, NotFoundError, ValidationError } from '@distral/shared';
import type { PublicDocsService } from '@distral/core';
import { internalError } from '../internal-error.js';

/** Public pages are the one part of a server that search engines may list. */
function publicly(res: Response, cacheControl = 'public, max-age=60'): Response {
  res.headers.set('x-robots-tag', 'all');
  res.headers.set('cache-control', cacheControl);
  return res;
}

function failure(c: Context, err: unknown): Response {
  c.header('cache-control', 'no-store');
  if (err instanceof DistralError) return c.json({ code: err.code, message: err.message }, err.httpStatus as 400 | 404);
  const body = internalError(err, `${c.req.method} ${c.req.path}`);
  c.header('X-Request-Id', body.request_id);
  return c.json(body, 500);
}

/** The rest of the address after `marker`, decoded. */
function pathAfter(c: Context, marker: string): string {
  try {
    return decodeURIComponent(c.req.path.slice(c.req.path.indexOf(marker) + marker.length));
  } catch {
    throw new NotFoundError('Not found.');
  }
}

/** The public pages over MCP: search, read and list, with no way to write. */
function createPublicMcpServer(publicDocs: PublicDocsService, workspace?: string): McpServer {
  const server = new McpServer({ name: 'distral-public-docs', version: '1.0.0' });
  const annotations = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };
  const answer = async (run: () => unknown) => {
    try {
      return { content: [{ type: 'text' as const, text: JSON.stringify(await run(), null, 2) }] };
    } catch (err) {
      const body =
        err instanceof DistralError ? { code: err.code, message: err.message } : internalError(err, 'public MCP');
      return { isError: true, content: [{ type: 'text' as const, text: JSON.stringify(body) }] };
    }
  };
  server.registerTool(
    'search_docs',
    {
      title: 'Search the Documentation',
      description: 'Search the published documentation.',
      inputSchema: { query: z.string().min(1).max(500), limit: z.number().int().min(1).max(25).optional() },
      annotations,
    },
    (args) => answer(async () => ({ results: await publicDocs.searchPublic(args.query, workspace, args.limit) })),
  );
  server.registerTool(
    'read_page',
    {
      title: 'Read a Documentation Page',
      description: 'Read a published page by the page_path that search_docs or list_pages gives.',
      inputSchema: { page_path: z.string().min(1).max(500) },
      annotations,
    },
    (args) => answer(() => publicDocs.readPublicPage(args.page_path, workspace, true)),
  );
  server.registerTool(
    'list_pages',
    { title: 'List Documentation Pages', description: 'List the published pages.', inputSchema: {}, annotations },
    () => answer(() => ({ pages: publicDocs.listPublicPages(workspace) })),
  );
  return server;
}

/**
 * The public docs, served without sign-in and only when DISTRAL_PUBLIC_DOCS is on. Every answer
 * comes from `PublicDocsService`, which knows only the active pages an admin made public.
 */
export function createPublicDocsRoutes(deps: {
  publicDocs: PublicDocsService;
  /** The web app's index.html, with the given status. Absent when the web build isn't there. */
  appHtml?: (status: 200 | 404) => Response;
}): Hono {
  const { publicDocs } = deps;
  const app = new Hono();

  const text = (build: (workspace?: string) => Promise<string>) => async (c: Context) => {
    try {
      const body = await build(c.req.param('workspace'));
      return publicly(new Response(body, { headers: { 'content-type': 'text/plain; charset=utf-8' } }));
    } catch (err) {
      return failure(c, err);
    }
  };
  for (const prefix of ['', '/public/:workspace']) {
    app.get(`${prefix}/llms.txt`, text((ws) => publicDocs.buildLlmsTxt(ws)));
    app.get(`${prefix}/llms-full.txt`, text((ws) => publicDocs.buildLlmsFullTxt(ws)));
  }

  const json = (run: (c: Context) => unknown) => async (c: Context) => {
    try {
      return publicly(c.json((await run(c)) as object));
    } catch (err) {
      return failure(c, err);
    }
  };
  const query = (c: Context, name: string) => c.req.query(name) || undefined;
  app.get('/public/api/navigation', json((c) => publicDocs.getNavigation(query(c, 'workspace'))));
  app.get(
    '/public/api/page',
    json((c) => {
      const pagePath = query(c, 'path');
      if (!pagePath) throw new ValidationError('The path query parameter is missing.');
      return publicDocs.readPublicPage(pagePath, query(c, 'workspace'));
    }),
  );
  app.get(
    '/public/api/search',
    json(async (c) => {
      const q = (query(c, 'q') ?? '').trim().slice(0, 500);
      const limit = Math.min(25, Math.max(1, Number.parseInt(query(c, 'limit') ?? '', 10) || 15));
      return { results: q ? await publicDocs.searchPublic(q, query(c, 'workspace'), limit) : [] };
    }),
  );
  app.get(
    '/public/api/openapi/operation',
    json((c) =>
      publicDocs.readPublicOperation({
        spec_source: query(c, 'spec_source') ?? '',
        operation_id: query(c, 'operation_id'),
        method: query(c, 'method'),
        path: query(c, 'path'),
      }),
    ),
  );
  app.get('/public/api/assets/*', async (c) => {
    try {
      const asset = await publicDocs.readPublicAsset(pathAfter(c, '/public/api/'));
      return publicly(
        new Response(new Uint8Array(asset.buffer), {
          headers: {
            'content-type': asset.mime_type,
            'content-length': String(asset.size_bytes),
            'x-content-type-options': 'nosniff',
            'content-security-policy': "default-src 'none'; sandbox",
          },
        }),
      );
    } catch (err) {
      return failure(c, err);
    }
  });

  const markdown = async (c: Context, pagePath: string): Promise<Response> => {
    const page = await publicDocs.readPublicPage(pagePath, undefined, true);
    const etag = `"${page.revision}"`;
    if (c.req.header('if-none-match') === etag) return publicly(new Response(null, { status: 304, headers: { etag } }));
    return publicly(
      new Response(page.content_markdown, { headers: { 'content-type': 'text/markdown; charset=utf-8', etag } }),
    );
  };
  app.get('/public/raw/*', async (c) => {
    try {
      return await markdown(c, pathAfter(c, '/public/raw/'));
    } catch (err) {
      return failure(c, err);
    }
  });

  const mcp = async (c: Context): Promise<Response> => {
    const server = createPublicMcpServer(publicDocs, c.req.param('workspace'));
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    await server.connect(transport);
    try {
      const res = await transport.handleRequest(c.req.raw);
      res.headers.set('cache-control', 'no-store');
      return res;
    } finally {
      await transport.close().catch(() => undefined);
      await server.close().catch(() => undefined);
    }
  };
  // One answer per request: there is no session to stream for or to end.
  app.post('/public/mcp', mcp);
  app.post('/public/:workspace/mcp', mcp);

  const shell = (c: Context, status: 200 | 404 = 200): Response => {
    const res = deps.appHtml
      ? deps.appHtml(status)
      : c.text('This page needs the Distral web app, which is not built on this server.', status);
    return status === 200 ? publicly(res, 'no-cache') : res;
  };
  app.get('/public', (c) => shell(c));
  app.get('/public/*', async (c) => {
    let found: string | null = null;
    try {
      const rest = pathAfter(c, '/public/');
      if (/^(wiki|docs)\//.test(rest)) {
        found = rest;
        if (rest.endsWith('.md') && (c.req.header('accept') ?? '').includes('text/markdown')) return await markdown(c, rest);
        await publicDocs.readPublicPage(rest);
      }
      return shell(c);
    } catch (err) {
      if (!(err instanceof NotFoundError)) return failure(c, err);
      return found ? shell(c, 404) : failure(c, err);
    }
  });

  return app;
}
