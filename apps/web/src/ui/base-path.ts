/**
 * Where this Distral lives on its host. A self-hosted server sits at the root ("");
 * a Distral Cloud workspace sits under a prefix such as "/w/acme". The server writes
 * the prefix into index.html (`<meta name="distral-base-path">` and `<base href>`), so
 * one web build works everywhere.
 *
 * Addresses inside the app (routes, API paths, links stored in pages) never carry the
 * prefix; add it with `withBase` when talking to the browser or the server, and take it
 * off with `stripBase` when reading the address bar.
 */

const SEGMENTS = /^(\/[A-Za-z0-9_-][A-Za-z0-9._~-]*)*$/;

export function readBasePath(doc: Pick<Document, 'querySelector'> | undefined): string {
  const raw = doc?.querySelector('meta[name="distral-base-path"]')?.getAttribute('content') ?? '';
  const clean = raw.replace(/\/+$/, '');
  return SEGMENTS.test(clean) ? clean : '';
}

export const BASE_PATH = readBasePath(typeof document === 'undefined' ? undefined : document);

/** "/api/tree" → "/w/acme/api/tree". Leaves full URLs, "//host" and relative paths alone. */
export function withBase(path: string, basePath: string = BASE_PATH): string {
  if (!basePath || !path.startsWith('/') || path.startsWith('//')) return path;
  return `${basePath}${path}`;
}

/** "/w/acme/p/eng" → "/p/eng"; "/w/acme" → "/". A path outside the prefix is returned as it is. */
export function stripBase(pathname: string, basePath: string = BASE_PATH): string {
  if (!basePath) return pathname;
  if (pathname === basePath) return '/';
  if (pathname.startsWith(`${basePath}/`)) return pathname.slice(basePath.length);
  return pathname;
}

/** Browser storage is shared by every workspace on the same host, so keys carry the prefix. */
export function storageKey(key: string, basePath: string = BASE_PATH): string {
  return basePath ? `${basePath}:${key}` : key;
}
