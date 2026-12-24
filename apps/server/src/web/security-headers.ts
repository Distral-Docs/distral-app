import { createHash } from 'node:crypto';

/**
 * Security headers for the web app's static responses (ATR-69).
 *
 * The CSP allows only same-origin scripts, plus the inline scripts that the
 * built index.html really contains, pinned by their SHA-256 hashes. Styles
 * allow 'unsafe-inline' because React style props and Mermaid's generated SVG
 * both use inline styles. Markdown pages may embed images from other sites,
 * so img-src allows https:.
 */

const INLINE_SCRIPT = /<script\b(?![^>]*\bsrc\s*=)[^>]*>([\s\S]*?)<\/script>/gi;

export function inlineScriptHashes(html: string): string[] {
  const hashes = new Set<string>();
  for (const match of html.matchAll(INLINE_SCRIPT)) {
    const body = match[1] ?? '';
    if (body.trim() === '') continue;
    hashes.add(`'sha256-${createHash('sha256').update(body, 'utf8').digest('base64')}'`);
  }
  return [...hashes];
}

/**
 * `frameOrigins` are the origins of enabled extensions with editor blocks, which the app shows in
 * sandboxed iframes. Everything else stays unframeable.
 */
export function buildWebCsp(scriptHashes: string[], frameOrigins: string[] = []): string {
  return [
    "default-src 'self'",
    ['frame-src', "'self'", ...frameOrigins].join(' '),
    ['script-src', "'self'", ...scriptHashes].join(' '),
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https:",
    "font-src 'self' data:",
    "connect-src 'self'",
    "worker-src 'self'",
    "manifest-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ');
}

/** Headers for every web app file and the SPA fallback. */
export function webStaticSecurityHeaders(csp: string): Record<string, string> {
  return {
    'content-security-policy': csp,
    'x-frame-options': 'DENY',
  };
}

/**
 * Every response asks search engines not to index or follow it. A Distral
 * server is a private, signed-in workspace: the only pages a crawler could
 * reach are the sign-in and consent screens, and those should never show up
 * in search results. The product's public site is distral.app.
 */
export const SEARCH_ENGINE_HEADERS: Record<string, string> = {
  'x-robots-tag': 'noindex, nofollow',
};

/**
 * robots.txt for a Distral server. Crawling the app shell stays allowed so
 * crawlers can read the noindex header; the API, MCP and OAuth endpoints have
 * nothing for them.
 */
export const ROBOTS_TXT = [
  '# Distral Docs is a private, signed-in workspace. Every page is sent with',
  '# X-Robots-Tag: noindex, nofollow.',
  'User-agent: *',
  'Disallow: /api/',
  'Disallow: /mcp',
  'Disallow: /oauth/',
  '',
].join('\n');

/** Headers for every response, set only where a route hasn't set its own. */
export const BASELINE_SECURITY_HEADERS: Record<string, string> = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'same-origin',
};
