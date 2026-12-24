import {
  EXTENSION_HEADERS,
  EXTENSION_MANIFEST_FILE,
  ExtensionEventSchema,
  ImportRequestSchema,
  ImportResponseSchema,
  ToolCallRequestSchema,
  ToolCallResponseSchema,
  parseExtensionManifest,
  type ExtensionCallContext,
  type ExtensionEvent,
  type ExtensionManifest,
  type ExtensionManifestInput,
  type ImportResponse,
  type ToolCallResponse,
} from './contract.js';
import { DistralClient } from './client.js';
import { verifySignature } from './signature.js';

/** What every handler gets besides its input: who called, and a client for calling Distral back. */
export interface HandlerContext extends ExtensionCallContext {
  /** A client that calls Distral as this extension; throws if no page permission was granted. */
  distral(): DistralClient;
}

export type ToolHandler = (
  args: Record<string, unknown>,
  context: HandlerContext,
) => Promise<string | ToolCallResponse> | string | ToolCallResponse;

export type EventHandler = (event: ExtensionEvent) => Promise<void> | void;

export type ImporterHandler = (
  /** `path` is where the file sat in the uploaded export, such as `notes/plan.opml`. */
  file: { filename: string; path?: string; bytes: Uint8Array; size: number },
  context: HandlerContext,
) => Promise<ImportResponse['documents']> | ImportResponse['documents'];

/** A block's page: HTML, or a function that makes a Response from the request. */
export type BlockHandler = string | ((request: Request) => Response | Promise<Response>);

export interface ExtensionHandlerOptions {
  manifest: ExtensionManifestInput;
  /** The signing secret Distral showed when the extension was turned on. A function lets you rotate it. */
  secret: string | (() => string | undefined);
  /** One handler per tool in contributes.mcp_tools, by name. */
  tools?: Record<string, ToolHandler>;
  /** One handler per entry in contributes.event_handlers, by name. */
  events?: Record<string, EventHandler>;
  /** One handler per entry in contributes.importers, by name. */
  importers?: Record<string, ImporterHandler>;
  /** One page per entry in contributes.blocks, by name. */
  blocks?: Record<string, BlockHandler>;
  /** Replaces fetch for DistralClient (tests). */
  fetch?: typeof fetch;
}

/** The default Content-Security-Policy for block pages: inline script and style only, nothing loaded from elsewhere. */
export const BLOCK_CSP = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'";

type Route =
  | { kind: 'tool'; name: string; handler: ToolHandler }
  | { kind: 'event'; name: string; handler: EventHandler }
  | { kind: 'importer'; name: string; handler: ImporterHandler }
  | { kind: 'block'; name: string; handler: BlockHandler };

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

function toolResult(value: string | ToolCallResponse): ToolCallResponse {
  if (typeof value === 'string') return { content: [{ type: 'text', text: value }], is_error: false };
  return ToolCallResponseSchema.parse(value);
}

/**
 * Builds a web-standard request handler, `(Request) => Promise<Response>`, that
 * serves everything your manifest declares. It checks Distral's signature on
 * every POST before parsing the body, validates requests and your answers
 * against the contract, and serves the manifest itself at
 * `/distral-extension.json`. Mount it with any server that speaks Request and
 * Response (Hono, Bun, Deno, Cloudflare Workers), or with `toNodeListener` for
 * node:http.
 *
 * Throws at startup when the manifest is invalid or a declared contribution has
 * no handler, so a mistake shows up before Distral calls you.
 */
export function createExtensionHandler(options: ExtensionHandlerOptions): (request: Request) => Promise<Response> {
  const parsed = parseExtensionManifest(options.manifest, { allowReservedPublisher: true });
  if (!parsed.ok) {
    throw new Error(`Invalid manifest:\n${parsed.issues.map((i) => `  ${i.path}: ${i.message}`).join('\n')}`);
  }
  const manifest: ExtensionManifest = parsed.manifest;
  const basePath = manifest.runtime ? new URL(manifest.runtime.base_url).pathname.replace(/\/$/, '') : '';
  const routes = new Map<string, Route>();
  const missing: string[] = [];
  const add = <K extends Route['kind']>(
    kind: K,
    path: string,
    name: string,
    handler: Extract<Route, { kind: K }>['handler'] | undefined,
  ) => {
    if (!handler) {
      missing.push(`${kind} "${name}"`);
      return;
    }
    routes.set(`${kind === 'block' ? 'GET' : 'POST'} ${path}`, { kind, name, handler } as Route);
  };
  for (const t of manifest.contributes.mcp_tools) add('tool', t.endpoint, t.name, options.tools?.[t.name]);
  for (const e of manifest.contributes.event_handlers) add('event', e.endpoint, e.name, options.events?.[e.name]);
  for (const i of manifest.contributes.importers) add('importer', i.endpoint, i.name, options.importers?.[i.name]);
  for (const b of manifest.contributes.blocks) add('block', b.render_path, b.name, options.blocks?.[b.name]);
  if (missing.length) throw new Error(`No handler for ${missing.join(', ')}`);

  const secretOf = () => (typeof options.secret === 'function' ? options.secret() : options.secret) ?? '';
  const contextOf = (ctx: ExtensionCallContext): HandlerContext => ({
    ...ctx,
    distral: () => new DistralClient(ctx, options.fetch ? { fetch: options.fetch } : {}),
  });

  return async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    let path = url.pathname;
    if (basePath && path.startsWith(basePath)) path = path.slice(basePath.length) || '/';

    if (request.method === 'GET' && path === `/${EXTENSION_MANIFEST_FILE}`) {
      return json(options.manifest);
    }
    const route = routes.get(`${request.method} ${path}`);
    if (!route) return json({ error: 'not_found' }, 404);

    if (route.kind === 'block') {
      if (typeof route.handler === 'function') return route.handler(request);
      return new Response(route.handler, {
        headers: { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': BLOCK_CSP, 'x-content-type-options': 'nosniff' },
      });
    }

    const raw = await request.text();
    if (!(await verifySignature(secretOf(), raw, request.headers.get(EXTENSION_HEADERS.signature)))) {
      return json({ error: 'bad_signature' }, 401);
    }
    let body: unknown;
    try {
      body = JSON.parse(raw);
    } catch {
      return json({ error: 'bad_json' }, 400);
    }

    if (route.kind === 'tool') {
      const req = ToolCallRequestSchema.safeParse(body);
      if (!req.success) return json({ error: 'bad_request' }, 400);
      try {
        return json(toolResult(await route.handler(req.data.arguments, contextOf(req.data.context))));
      } catch (err) {
        // A thrown error becomes a tool error the assistant can read, not a failed request.
        return json({ content: [{ type: 'text', text: err instanceof Error ? err.message : String(err) }], is_error: true });
      }
    }

    if (route.kind === 'event') {
      const event = ExtensionEventSchema.safeParse(body);
      if (!event.success) return json({ error: 'bad_request' }, 400);
      await route.handler(event.data);
      return json({ ok: true });
    }

    const req = ImportRequestSchema.safeParse(body);
    if (!req.success) return json({ error: 'bad_request' }, 400);
    const bytes = Uint8Array.from(atob(req.data.file.content_base64), (c) => c.charCodeAt(0));
    const documents = await route.handler(
      {
        filename: req.data.file.filename,
        ...(req.data.file.path ? { path: req.data.file.path } : {}),
        bytes,
        size: req.data.file.size,
      },
      contextOf(req.data.context),
    );
    return json(ImportResponseSchema.parse({ documents }));
  };
}
