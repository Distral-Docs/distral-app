import { Hono, type Context } from 'hono';
import { DistralError } from '@distral/shared';
import type { PageShareService } from '@distral/core';
import { internalError } from '../internal-error.js';

/**
 * The public side of read-only share links, at /s/<token>:
 *
 * - `GET /s/<token>` serves the web app, which shows that one page and nothing else: no sidebar,
 *   no search, no other page. An unknown, revoked or expired link answers 404.
 * - `GET /s/<token>/content` gives the page's title and Markdown, with its images pointed at...
 * - `GET /s/<token>/images/<asset path>`, which serves only images the page itself shows.
 *
 * No sign-in is involved: the token is the permission. Every failure looks the same (404), every
 * answer asks search engines to stay away, and none is cached or sends a Referer that would
 * carry the token to another site.
 */

export const SHARE_PAGE_HEADERS: Record<string, string> = {
  'x-robots-tag': 'noindex, nofollow, noarchive',
  'referrer-policy': 'no-referrer',
  'cache-control': 'no-store',
};

const NOT_AVAILABLE = { code: 'NOT_FOUND', message: 'This share link does not exist or is no longer available.' };

function withShareHeaders(res: Response): Response {
  for (const [name, value] of Object.entries(SHARE_PAGE_HEADERS)) res.headers.set(name, value);
  return res;
}

function failure(c: Context, err: unknown): Response {
  if (err instanceof DistralError) return withShareHeaders(c.json(NOT_AVAILABLE, 404));
  const body = internalError(err, `${c.req.method} /s/:token`);
  c.header('X-Request-Id', body.request_id);
  return withShareHeaders(c.json(body, 500));
}

export function createShareRoutes(deps: {
  shares: PageShareService;
  /** The web app's index.html, with the given status. Absent when the web build isn't there. */
  appHtml?: (status: 200 | 404) => Response;
}): Hono {
  const { shares } = deps;
  const app = new Hono();

  app.get('/:token', (c) => {
    const found = shares.resolveToken(c.req.param('token')) !== null;
    if (deps.appHtml) return withShareHeaders(deps.appHtml(found ? 200 : 404));
    return withShareHeaders(found ? c.text('This page needs the Distral web app, which is not built on this server.') : c.text('Not found', 404));
  });

  app.get('/:token/content', async (c) => {
    const token = c.req.param('token');
    try {
      return withShareHeaders(c.json(await shares.readSharedPage(token, `/s/${token}/images`)));
    } catch (err) {
      return failure(c, err);
    }
  });

  app.get('/:token/images/*', async (c) => {
    const token = c.req.param('token');
    try {
      const prefix = `/s/${token}/images/`;
      const at = c.req.path.indexOf(prefix);
      const assetPath = at === -1 ? '' : decodeURIComponent(c.req.path.slice(at + prefix.length));
      const asset = await shares.readSharedAsset(token, assetPath);
      return withShareHeaders(
        new Response(new Uint8Array(asset.buffer), {
          status: 200,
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

  return app;
}
