import { MAX_ATTACHMENT_BYTES } from '@distral/core';
import type { Hono, MiddlewareHandler } from 'hono';
import { bodyLimit } from 'hono/body-limit';

/**
 * Largest request body accepted on each route group.
 *
 * MCP and web API calls carry whole Markdown pages, so they get room for a
 * large page plus JSON overhead. OAuth requests are small form posts.
 * Everything is checked before any JSON or form parsing runs, so an oversized
 * body never reaches schema validation.
 */
export const BODY_LIMITS = {
  mcp: 4 * 1024 * 1024,
  api: 4 * 1024 * 1024,
  /** Uploads to `/api/assets`: the largest file a page can carry, plus the form around it. */
  assets: MAX_ATTACHMENT_BYTES + 64 * 1024,
  oauth: 64 * 1024,
  webhooks: 2 * 1024 * 1024,
} as const;

function tooLarge(maxSize: number) {
  return bodyLimit({
    maxSize,
    onError: (c) =>
      c.json(
        {
          error: 'payload_too_large',
          error_description: `Request body is larger than ${maxSize} bytes.`,
        },
        413,
      ),
  });
}

export function applyBodyLimits(app: Hono<any>): void {
  const api = tooLarge(BODY_LIMITS.api);
  const assets = tooLarge(BODY_LIMITS.assets);
  const limits: Record<string, MiddlewareHandler> = {
    '/mcp': tooLarge(BODY_LIMITS.mcp),
    '/public': tooLarge(BODY_LIMITS.oauth),
    '/api': (c, next) => (c.req.method === 'POST' && c.req.path.endsWith('/api/assets') ? assets : api)(c, next),
    '/oauth': tooLarge(BODY_LIMITS.oauth),
    '/webhooks': tooLarge(BODY_LIMITS.webhooks),
  };
  for (const [prefix, limit] of Object.entries(limits)) {
    app.use(prefix, limit);
    app.use(`${prefix}/*`, limit);
  }
}
