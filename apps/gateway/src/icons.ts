import { readFileSync } from 'node:fs';
import type { Hono } from 'hono';

/**
 * The Distral mark, served by the gateway itself. Browsers and AI clients (ChatGPT's connector chip,
 * for one) look for an icon on the host they connected to; without one they show a broken image.
 */
const ASSETS = new URL('../assets/', import.meta.url);

const FILES: Record<string, string> = {
  '/favicon.ico': 'favicon.png',
  '/favicon.png': 'favicon.png',
  '/favicon.svg': 'favicon.svg',
  '/apple-touch-icon.png': 'apple-touch-icon.png',
  '/icon-192.png': 'icon-192.png',
  '/icon-512.png': 'icon-512.png',
  '/icon-dark-192.png': 'icon-dark-192.png',
  '/icon-dark-512.png': 'icon-dark-512.png',
  // The sign-in pages' logo and font (see auth-page.ts). Geist is under the SIL Open Font License (fonts/OFL-geist.txt).
  '/brand/mark-light.png': 'brand/mark-light.png',
  '/brand/mark-dark.png': 'brand/mark-dark.png',
  '/fonts/geist.woff2': 'fonts/geist.woff2',
};

export function addIconRoutes(app: Hono): void {
  const cache = new Map<string, Buffer>();
  for (const [route, file] of Object.entries(FILES)) {
    app.get(route, (c) => {
      let body = cache.get(file);
      if (!body) {
        body = readFileSync(new URL(file, ASSETS));
        cache.set(file, body);
      }
      c.header('content-type', file.endsWith('.woff2') ? 'font/woff2' : file.endsWith('.svg') ? 'image/svg+xml' : 'image/png');
      c.header('cache-control', 'public, max-age=86400');
      return c.body(new Uint8Array(body));
    });
  }
}
