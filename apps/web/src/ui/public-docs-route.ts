import { BASE_PATH, stripBase, withBase } from './base-path';

/** Whether an address is the public docs: /public or anything under it. */
export function isPublicDocsPath(pathname: string, basePath: string = BASE_PATH): boolean {
  const path = stripBase(pathname, basePath);
  return path === '/public' || path.startsWith('/public/');
}

/** `/public/docs/eng/start` is a page, `/public/eng` is one space's public pages. */
export function parsePublicDocsPath(pathname: string, basePath: string = BASE_PATH): { workspace?: string; pagePath?: string } {
  let rest: string;
  try {
    rest = decodeURIComponent(stripBase(pathname, basePath)).replace(/^\/public\/?/, '');
  } catch {
    return {};
  }
  if (/^(wiki|docs)\//.test(rest)) return { pagePath: rest.endsWith('.md') ? rest : `${rest}.md` };
  const workspace = rest.split('/')[0];
  return workspace ? { workspace } : {};
}

/** The browser address of a public page. */
export function publicDocsUrl(pagePath: string, basePath: string = BASE_PATH): string {
  const path = pagePath.replace(/\.md$/, '').split('/').map(encodeURIComponent).join('/');
  return withBase(`/public/${path}`, basePath);
}
