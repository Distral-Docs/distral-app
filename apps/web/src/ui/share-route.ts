import { stripBase } from './base-path';

/**
 * A share link's address is `/s/<token>` (under the base path on Distral Cloud). The web app
 * opens it as a single read-only page, without signing in and without the rest of the wiki.
 */
export function shareTokenFromPath(pathname: string, basePath?: string): string | null {
  const m = /^\/s\/([A-Za-z0-9_-]{1,128})\/?$/.exec(stripBase(pathname, basePath));
  return m ? m[1]! : null;
}

/**
 * Share links show one page, so links to other pages become their plain labels. A scan rather
 * than a regex, so a page full of unmatched `[[` can't make it slow.
 */
export function unlinkWikilinks(markdown: string): string {
  let out = '';
  let i = 0;
  while (i < markdown.length) {
    const open = markdown.indexOf('[[', i);
    if (open === -1) break;
    const close = markdown.indexOf(']]', open + 2);
    if (close === -1) break;
    // The link is the innermost [[ ... ]] ending here.
    const start = markdown.lastIndexOf('[[', close - 1);
    const inner = markdown.slice(start + 2, close);
    if (inner && !inner.includes('\n') && !inner.includes(']')) {
      const bar = inner.indexOf('|');
      const target = bar === -1 ? inner : inner.slice(0, bar);
      const label = bar === -1 ? '' : inner.slice(bar + 1);
      out += markdown.slice(i, start) + (label.trim() || target.trim());
    } else {
      out += markdown.slice(i, close + 2);
    }
    i = close + 2;
  }
  return out + markdown.slice(i);
}
