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
  '/apple-touch-icon.png': 'apple-touch-icon.png',
  '/icon-192.png': 'icon-192.png',
  '/icon-512.png': 'icon-512.png',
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
      c.header('content-type', 'image/png');
      c.header('cache-control', 'public, max-age=86400');
      return c.body(new Uint8Array(body));
    });
  }
}
