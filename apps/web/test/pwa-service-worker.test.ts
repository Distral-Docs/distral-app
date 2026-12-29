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
    expect(sw).toContain('["api/","mcp","oauth/",".well-known/","health"]');
    // Compared below the worker's scope, so a workspace under /w/<name> is covered too.
    expect(sw).toContain('registration.scope).pathname+');
    // No catch-all route that would answer server pages with the app shell before that rule runs.
    expect(sw).not.toContain('NavigationRoute');
  });

  it('asks the server for the app’s own address too, not only for pages below it', () => {
    // Otherwise /w/<name>/ always opens the precached app, and the Cloud router can't send people to
    // sign in or tell them that their account can't open this workspace.
    expect(sw).toContain('directoryIndex:null');
  });

  it('registers the worker relative to the base path, never at the host root', () => {
    const register = fs.readFileSync(path.join(dist, 'registerSW.js'), 'utf8');
    expect(register).toContain("register('./sw.js', { scope: './' })");
    const manifest = JSON.parse(fs.readFileSync(path.join(dist, 'manifest.webmanifest'), 'utf8'));
    expect(manifest.start_url).toBe('./');
    expect(manifest.scope).toBe('./');
    for (const icon of manifest.icons) expect(icon.src.startsWith('/')).toBe(false);
    const html = fs.readFileSync(path.join(dist, 'index.html'), 'utf8');
    expect(html).not.toMatch(/(src|href)="\/(?!\/)/);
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

  it('waits longer than the Cloud router wake window before falling back to cached HTML', () => {
    expect(sw).toContain('networkTimeoutSeconds:10');
  });
});
