import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { VitePWA } from 'vite-plugin-pwa';

/** Files bigger than this are not precached at install. */
export const PRECACHE_MAX_BYTES = 1024 * 1024;

/**
 * Heavy on-demand chunks (Mermaid grammars/renderers, Cytoscape graph engine, KaTeX, and secondary
 * lazy views) are cached on first actual use by `distral-lazy-chunks` rather than eagerly
 * downloading ~5 MB during background Service Worker installation.
 */
const DEFERRED_LAZY_CHUNK_RE =
  /^assets\/(?:elk|mermaid|cytoscape|katex|cose-bilkent|dagre|graphlib|d3-scale|swimlanes|grid-|render-|chunk-|diagram-|[a-zA-Z0-9]+Diagram-|[a-zA-Z0-9-]+-definition-|GraphView-|ReconciliationView-|PageEditor-|RichTextField-|ActivityInbox-|ImportTriage-|TokensModal-|UsersModal-|ExtensionsModal-|TrashModal-|VoiceCaptureModal-)/;

export default defineConfig({
  // Relative URLs, so one build serves a server at the root of its host and a Distral Cloud
  // workspace under /w/<name>. The server adds <base href> to index.html (apps/server/src/app.ts).
  base: './',
  plugins: [
    react(),
    tailwindcss(),
    VitePWA({
      registerType: 'autoUpdate',
      manifestFilename: 'manifest.webmanifest',
      includeAssets: ['favicon.svg', 'favicon.png', 'apple-touch-icon.png', 'brand/*.png'],
      manifest: {
        name: 'Distral Docs',
        short_name: 'Distral',
        description: 'Persistent, model-agnostic canonical project wiki.',
        theme_color: '#FFFFFF',
        background_color: '#FFFFFF',
        display: 'standalone',
        // Relative to the manifest, which sits at the app's base path.
        start_url: './',
        scope: './',
        icons: [
          { src: 'icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
          { src: 'icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
          { src: 'icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        skipWaiting: true,
        clientsClaim: true,
        cleanupOutdatedCaches: true,
        // vite-plugin-pwa otherwise adds a catch-all NavigationRoute that serves index.html for every
        // navigation, ahead of the route below, so /oauth/web/start ("Continue with ...") and other
        // server pages only reloaded the app once the worker was installed. Offline navigation is
        // handled by the NetworkFirst route's precacheFallback instead.
        navigateFallback: null,
        // Workbox otherwise also answers the app's own address (/w/acme/) from the precached index.html
        // without asking the server, so nobody there could be sent to sign in, or told that their account
        // can't open this workspace.
        directoryIndex: null,
        // index.html is precached so the installed app opens offline, on any page.
        globPatterns: ['**/*.{html,js,css,svg,png,woff2,webmanifest}'],
        // Large chunks that only some diagrams load (e.g. the 1.5 MB ELK layout engine) are not
        // downloaded at install; they are cached the first time a page needs them (see below).
        // Filtered here rather than with maximumFileSizeToCacheInBytes, which fails CI builds
        // with a warning for every file it skips.
        maximumFileSizeToCacheInBytes: 8 * 1024 * 1024,
        manifestTransforms: [
          (entries) => ({
            manifest: entries.filter(
              (entry) => entry.size <= PRECACHE_MAX_BYTES && !DEFERRED_LAZY_CHUNK_RE.test(entry.url),
            ),
            warnings: [],
          }),
        ],
        runtimeCaching: [
          {
            // Network-first for app navigations so deploys take effect immediately. Offline, any
            // page falls back to the precached app shell. Server pages (sign-in, OAuth consent,
            // API) are never handled or cached by the service worker. This function is copied into
            // sw.js as text, so the list has to stay inline.
            // Paths are compared below the worker's scope, which is the app's base path
            // (e.g. /w/acme/ on Distral Cloud), so the same rule works with or without a prefix.
            urlPattern: ({ request, url }) =>
              request.mode === 'navigate' &&
              !['api/', 'mcp', 'oauth/', '.well-known/', 'health'].some((p) =>
                url.pathname.startsWith(new URL((self as unknown as { registration: { scope: string } }).registration.scope).pathname + p),
              ),
            handler: 'NetworkFirst',
            options: {
              cacheName: 'distral-html',
              // Keep above the Cloud router's 5s wake wait so online navigations receive its waking
              // page instead of prematurely falling back to the cached app shell.
              networkTimeoutSeconds: 10,
              precacheFallback: { fallbackURL: 'index.html' },
            },
          },
          {
            // Hashed build chunks left out of the precache: cache on first use.
            urlPattern: ({ request, url }) =>
              request.destination === 'script' &&
              url.pathname.startsWith(new URL((self as unknown as { registration: { scope: string } }).registration.scope).pathname + 'assets/'),
            handler: 'CacheFirst',
            options: {
              cacheName: 'distral-lazy-chunks',
              expiration: { maxEntries: 60, maxAgeSeconds: 60 * 60 * 24 * 30 },
            },
          },
          {
            urlPattern: ({ request }) => request.destination === 'font',
            handler: 'CacheFirst',
            options: {
              cacheName: 'distral-fonts',
              expiration: { maxEntries: 40, maxAgeSeconds: 60 * 60 * 24 * 365 },
            },
          },
        ],
      },
    }),
  ],
  server: {
    port: 5173,
    proxy: {
      '/api': 'http://127.0.0.1:3333',
      '/mcp': 'http://127.0.0.1:3333',
      '/oauth': 'http://127.0.0.1:3333',
      '/.well-known': 'http://127.0.0.1:3333',
    },
  },
});
