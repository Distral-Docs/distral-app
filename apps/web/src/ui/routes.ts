import { BASE_PATH, stripBase, withBase } from './base-path';
/**
 * URL routing for the reader.
 *
 * Pages under wiki/ get readable addresses: wiki/engineering/auth-service.md
 * is /p/engineering/auth-service. The server serves index.html for any path
 * without a file extension, so a page whose name holds a dot (or any other
 * character outside [A-Za-z0-9_-]) uses /?page=<full path> instead.
 */

export type Route =
  | { kind: 'home' }
  | { kind: 'page'; path: string }
  | { kind: 'activity' }
  | { kind: 'reconciliation'; claimId?: string; entityId?: string }
  | { kind: 'graph'; focus?: string }
  | { kind: 'import' }
  | { kind: 'new'; prefix?: string }
  | { kind: 'not_found'; url: string };

const SAFE_SEGMENT = /^[A-Za-z0-9_-]+$/;

function isSafePagePath(path: string): boolean {
  return (
    path.endsWith('.md') &&
    !path.startsWith('/') &&
    !path.split('/').some((seg) => seg === '' || seg === '.' || seg === '..')
  );
}

export function routeToUrl(route: Route): string {
  switch (route.kind) {
    case 'home':
      return '/';
    case 'activity':
      return '/activity';
    case 'reconciliation': {
      const qs = new URLSearchParams();
      if (route.claimId) qs.set('claim', route.claimId);
      if (route.entityId) qs.set('entity', route.entityId);
      const q = qs.toString();
      return q ? `/reconciliation?${q}` : '/reconciliation';
    }
    case 'import':
      return '/import';
    case 'graph':
      return route.focus ? `/graph?focus=${encodeURIComponent(route.focus)}` : '/graph';
    case 'new':
      return route.prefix ? `/new?in=${encodeURIComponent(route.prefix)}` : '/new';
    case 'not_found':
      return route.url;
    case 'page': {
      const { path } = route;
      if (path.startsWith('wiki/') && path.endsWith('.md')) {
        const slug = path.slice('wiki/'.length, -'.md'.length);
        const segments = slug.split('/');
        if (segments.length > 0 && segments.every((s) => SAFE_SEGMENT.test(s))) {
          return `/p/${slug}`;
        }
      }
      return `/?page=${encodeURIComponent(path)}`;
    }
  }
}

export function parseUrl(pathname: string, search: string): Route {
  const params = new URLSearchParams(search);
  const clean = pathname.replace(/\/+$/, '') || '/';

  if (clean === '/') {
    const page = params.get('page');
    if (page && isSafePagePath(page)) return { kind: 'page', path: page };
    return { kind: 'home' };
  }
  if (clean === '/activity') return { kind: 'activity' };
  if (clean === '/reconciliation') {
    const claimId = params.get('claim')?.trim() || undefined;
    const entityId = params.get('entity')?.trim() || undefined;
    return { kind: 'reconciliation', ...(claimId ? { claimId } : {}), ...(entityId ? { entityId } : {}) };
  }
  if (clean === '/import') return { kind: 'import' };
  if (clean === '/graph') {
    const focus = params.get('focus');
    return focus && isSafePagePath(focus) ? { kind: 'graph', focus } : { kind: 'graph' };
  }
  if (clean === '/new') {
    const prefix = params.get('in');
    return prefix && !prefix.split('/').includes('..') ? { kind: 'new', prefix } : { kind: 'new' };
  }
  if (clean.startsWith('/p/')) {
    const slug = clean.slice('/p/'.length);
    const segments = slug.split('/');
    if (segments.length > 0 && segments.every((s) => SAFE_SEGMENT.test(s))) {
      return { kind: 'page', path: `wiki/${slug}.md` };
    }
  }
  return { kind: 'not_found', url: `${pathname}${search}` };
}

export function sameRoute(a: Route, b: Route): boolean {
  return routeToUrl(a) === routeToUrl(b);
}

/** The browser address for a route, with this server's base path (e.g. /w/acme/p/eng). */
export function routeHref(route: Route, basePath: string = BASE_PATH): string {
  return withBase(routeToUrl(route), basePath);
}

/** Reads a route from the address bar, which carries this server's base path. */
export function parseLocation(pathname: string, search: string, basePath: string = BASE_PATH): Route {
  return parseUrl(stripBase(pathname, basePath), search);
}
