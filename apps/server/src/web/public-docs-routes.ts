import { Hono, type Context } from 'hono';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { z } from 'zod';
import { DistralError, NotFoundError, ValidationError } from '@distral/shared';
import type { KnowledgeService, PublicDocsService } from '@distral/core';
import { internalError } from '../internal-error.js';

const PUBLIC_ROBOTS_HEADER = 'index, follow';

function withPublicHeaders(res: Response, cacheControl = 'public, max-age=60'): Response {
  res.headers.set('x-robots-tag', PUBLIC_ROBOTS_HEADER);
  res.headers.set('cache-control', cacheControl);
  return res;
}

function fail(c: Context, err: unknown): Response {
  if (err instanceof NotFoundError) {
    return c.json({ code: err.code, message: err.message }, 404);
  }
  if (err instanceof ValidationError) {
    return c.json({ code: err.code, message: err.message }, 400);
  }
  if (err instanceof DistralError) {
    return c.json({ code: err.code, message: err.message }, err.httpStatus as 400 | 401 | 403 | 404 | 409 | 422);
  }
  const body = internalError(err, `${c.req.method} ${c.req.path}`);
  c.header('X-Request-Id', body.request_id);
  return c.json(body, 500);
}

function asToolText(payload: unknown) {
  return { content: [{ type: 'text' as const, text: JSON.stringify(payload, null, 2) }] };
}

function asToolError(err: unknown) {
  const message = err instanceof Error ? err.message : 'Request failed';
  return { isError: true, content: [{ type: 'text' as const, text: JSON.stringify({ error: message }) }] };
}

function createPublicReaderMcpServer(deps: {
  publicDocs: PublicDocsService;
  knowledge: KnowledgeService;
  workspace?: string;
}): McpServer {
  const { publicDocs, knowledge, workspace } = deps;
  const server = new McpServer({
    name: workspace ? `distral-public-docs-${workspace}` : 'distral-public-docs',
    version: '1.0.0',
  });

  server.registerTool(
    'search_knowledge',
    {
      title: 'Search Public Documentation',
      description: 'Search active public documentation pages.',
      inputSchema: {
        query: z.string().min(1),
        limit: z.number().int().min(1).max(25).optional(),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    },
    async (args) => {
      try {
        const results = await publicDocs.searchPublic(args.query, workspace, args.limit ?? 15);
        return asToolText({ results });
      } catch (err) {
        return asToolError(err);
      }
    },
  );

  server.registerTool(
    'read_page',
    {
      title: 'Read Public Page',
      description: 'Read an active public documentation page by canonical path (e.g. docs/api/auth.md).',
      inputSchema: {
        page_path: z.string().min(1),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    },
    async (args) => {
      try {
        const page = await publicDocs.readPublicPage(args.page_path, workspace);
        return asToolText(page);
      } catch (err) {
        return asToolError(err);
      }
    },
  );

  server.registerTool(
    'list_pages',
    {
      title: 'List Public Pages',
      description: 'List active public documentation pages and navigation metadata.',
      inputSchema: {},
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    },
    async () => {
      try {
        const pages = await publicDocs.listPublicPages(workspace);
        return asToolText({
          pages: pages.map(({ frontmatter: _fm, ...rest }) => rest),
        });
      } catch (err) {
        return asToolError(err);
      }
    },
  );

  server.registerTool(
    'get_schema',
    {
      title: 'Get Public Documentation Schema',
      description: 'Return public navigation and ontology types for published documentation.',
      inputSchema: {},
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    },
    async () => {
      try {
        const [navigation, ontology] = await Promise.all([
          publicDocs.getNavigation(workspace),
          knowledge.policy.loadOntology().catch(() => null),
        ]);
        return asToolText({
          navigation,
          page_types: ontology ? Object.keys(ontology.types) : [],
          relations: ontology ? Object.keys(ontology.relations) : [],
        });
      } catch (err) {
        return asToolError(err);
      }
    },
  );

  return server;
}

async function handlePublicMcp(
  c: Context,
  publicDocs: PublicDocsService,
  knowledge: KnowledgeService,
  workspace?: string,
): Promise<Response> {
  const server = createPublicReaderMcpServer({ publicDocs, knowledge, workspace });
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  await server.connect(transport);
  try {
    const res = await transport.handleRequest(c.req.raw);
    return withPublicHeaders(res, 'no-store');
  } finally {
    await transport.close().catch(() => {});
    await server.close().catch(() => {});
  }
}

async function sendRawMarkdown(
  c: Context,
  publicDocs: PublicDocsService,
  rawPath: string,
  workspace?: string,
): Promise<Response> {
  try {
    const page = await publicDocs.readPublicPage(rawPath, workspace);
    const body = page.content_markdown;
    const etag = `"${page.revision}"`;
    if (c.req.header('if-none-match') === etag) {
      return withPublicHeaders(new Response(null, { status: 304, headers: { etag } }));
    }
    return withPublicHeaders(
      new Response(body, {
        status: 200,
        headers: {
          'content-type': 'text/markdown; charset=utf-8',
          etag,
          'x-distral-revision': page.revision,
          'x-distral-verification-status': page.verification_status,
        },
      }),
    );
  } catch (err) {
    return fail(c, err);
  }
}

/**
 * Unauthenticated public documentation routes mounted before auth middleware.
 * Hard security boundary: backed strictly by `PublicDocsService`, which exposes
 * only pages with `visibility: 'public'` and `status: 'active'`.
 */
export function createPublicDocsRoutes(deps: {
  publicDocs: PublicDocsService;
  knowledge: KnowledgeService;
  appHtml?: (status: 200 | 404) => Response;
}): Hono {
  const { publicDocs, knowledge } = deps;
  const app = new Hono();

  app.get('/llms.txt', async (c) => {
    try {
      const txt = await publicDocs.buildLlmsTxt();
      return withPublicHeaders(
        new Response(txt, {
          status: 200,
          headers: { 'content-type': 'text/plain; charset=utf-8' },
        }),
      );
    } catch (err) {
      return fail(c, err);
    }
  });

  app.get('/llms-full.txt', async (c) => {
    try {
      const txt = await publicDocs.buildLlmsFullTxt();
      return withPublicHeaders(
        new Response(txt, {
          status: 200,
          headers: { 'content-type': 'text/plain; charset=utf-8' },
        }),
      );
    } catch (err) {
      return fail(c, err);
    }
  });

  app.get('/public/:workspace/llms.txt', async (c) => {
    try {
      const ws = decodeURIComponent(c.req.param('workspace'));
      const txt = await publicDocs.buildLlmsTxt(ws);
      return withPublicHeaders(
        new Response(txt, {
          status: 200,
          headers: { 'content-type': 'text/plain; charset=utf-8' },
        }),
      );
    } catch (err) {
      return fail(c, err);
    }
  });

  app.get('/public/:workspace/llms-full.txt', async (c) => {
    try {
      const ws = decodeURIComponent(c.req.param('workspace'));
      const txt = await publicDocs.buildLlmsFullTxt(ws);
      return withPublicHeaders(
        new Response(txt, {
          status: 200,
          headers: { 'content-type': 'text/plain; charset=utf-8' },
        }),
      );
    } catch (err) {
      return fail(c, err);
    }
  });

  app.get('/public/raw/*', async (c) => {
    const marker = '/public/raw/';
    const at = c.req.path.indexOf(marker);
    const rawPath = at === -1 ? '' : decodeURIComponent(c.req.path.slice(at + marker.length));
    return sendRawMarkdown(c, publicDocs, rawPath);
  });

  app.get('/public/api/navigation', async (c) => {
    try {
      const ws = c.req.query('workspace') || undefined;
      return withPublicHeaders(c.json(await publicDocs.getNavigation(ws)));
    } catch (err) {
      return fail(c, err);
    }
  });

  app.get('/public/api/page', async (c) => {
    try {
      const pagePath = c.req.query('path') || '';
      const ws = c.req.query('workspace') || undefined;
      if (!pagePath) throw new ValidationError('Missing path query parameter');
      return withPublicHeaders(c.json(await publicDocs.readPublicPage(pagePath, ws)));
    } catch (err) {
      return fail(c, err);
    }
  });

  app.get('/public/api/search', async (c) => {
    try {
      const q = (c.req.query('q') ?? '').trim();
      const ws = c.req.query('workspace') || undefined;
      const limit = Math.min(25, Math.max(1, Number.parseInt(c.req.query('limit') ?? '15', 10) || 15));
      if (!q) return withPublicHeaders(c.json({ results: [] }));
      const results = await publicDocs.searchPublic(q, ws, limit);
      return withPublicHeaders(c.json({ results }));
    } catch (err) {
      return fail(c, err);
    }
  });

  app.get('/public/api/openapi/operation', async (c) => {
    try {
      const spec_source = c.req.query('spec_source') ?? '';
      if (!spec_source) throw new ValidationError('Missing spec_source query parameter');
      const op = await publicDocs.readPublicOpenApiOperation({
        spec_source,
        operation_id: c.req.query('operation_id') || undefined,
        method: c.req.query('method') || undefined,
        path: c.req.query('path') || undefined,
      });
      return withPublicHeaders(c.json(op));
    } catch (err) {
      return fail(c, err);
    }
  });

  app.get('/public/api/assets/*', async (c) => {
    try {
      const marker = '/public/api/assets/';
      const at = c.req.path.indexOf(marker);
      const assetPath = at === -1 ? '' : decodeURIComponent(c.req.path.slice(at + marker.length));
      const asset = await publicDocs.readPublicAsset(assetPath);
      const isRaster = /^image\/(png|jpeg|webp|gif|avif)$/i.test(asset.mime_type);
      const headers: Record<string, string> = {
        'content-type': asset.mime_type,
        'content-length': String(asset.size_bytes),
        'x-content-type-options': 'nosniff',
        'content-security-policy': "default-src 'none'; sandbox",
        ...(isRaster ? {} : { 'content-disposition': 'attachment' }),
      };
      return withPublicHeaders(new Response(new Uint8Array(asset.buffer), { status: 200, headers }), 'public, max-age=300');
    } catch (err) {
      return fail(c, err);
    }
  });

  app.all('/public/mcp', (c) => handlePublicMcp(c, publicDocs, knowledge));
  app.all('/public/:workspace/mcp', (c) => {
    const ws = decodeURIComponent(c.req.param('workspace'));
    return handlePublicMcp(c, publicDocs, knowledge, ws);
  });

  const servePublicShell = (c: Context) => {
    if (deps.appHtml) return withPublicHeaders(deps.appHtml(200));
    return withPublicHeaders(
      c.text('This page needs the Distral web app, which is not built on this server.'),
    );
  };

  app.get('/public', servePublicShell);
  app.get('/public/*', async (c) => {
    const marker = '/public/';
    const at = c.req.path.indexOf(marker);
    const rest = at === -1 ? '' : decodeURIComponent(c.req.path.slice(at + marker.length));
    const wantsMarkdown =
      (c.req.header('accept') ?? '').toLowerCase().includes('text/markdown') || rest.endsWith('.md');
    if (wantsMarkdown && (rest.startsWith('docs/') || rest.startsWith('wiki/'))) {
      return sendRawMarkdown(c, publicDocs, rest);
    }
    return servePublicShell(c);
  });

  return app;
}
