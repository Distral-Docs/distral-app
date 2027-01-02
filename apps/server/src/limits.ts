import type { Hono } from 'hono';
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
  for (const [prefix, maxSize] of [
    ['/mcp', BODY_LIMITS.mcp],
    ['/public', BODY_LIMITS.oauth],
    ['/api', BODY_LIMITS.api],
    ['/oauth', BODY_LIMITS.oauth],
    ['/webhooks', BODY_LIMITS.webhooks],
  ] as const) {
    const limit = tooLarge(maxSize);
    app.use(prefix, limit);
    app.use(`${prefix}/*`, limit);
  }
}
