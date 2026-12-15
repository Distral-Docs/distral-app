import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { PRECACHE_MAX_BYTES } from '../vite.config';

const dist = path.resolve(__dirname, '../dist');
const swPath = path.join(dist, 'sw.js');
const built = fs.existsSync(swPath);

// Reads the service worker that `npm run build` generated (CI builds before testing).
describe.skipIf(!built)('installed app service worker', () => {
  const sw = built ? fs.readFileSync(swPath, 'utf8') : '';
  const precached = [...sw.matchAll(/\{url:"([^"]+)",revision:/g)].map((m) => m[1]!);

  it('precaches the app shell so the installed app opens offline', () => {
    expect(precached).toContain('index.html');
    expect(sw).toContain('PrecacheFallbackPlugin({fallbackURL:"index.html"})');
  });

  it('leaves server pages (sign-in, OAuth consent, API) to the network', () => {
    expect(sw).toContain('["/api/","/mcp","/oauth/","/.well-known/","/health"]');
  });

  it('does not download large diagram-only chunks at install', () => {
    expect(precached.some((u) => /elk-/.test(u))).toBe(false);
    for (const url of precached) {
      const size = fs.statSync(path.join(dist, url)).size;
      expect(size, url).toBeLessThanOrEqual(PRECACHE_MAX_BYTES);
    }
  });

  it('caches left-out chunks the first time a page loads them', () => {
    expect(sw).toContain('distral-lazy-chunks');
  });
});
