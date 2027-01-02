import { describe, expect, it } from 'vitest';
import { joinPagePath, splitPagePath } from '../src/components/PageActionsDialog';
import { devDocsFields, devDocsToSave, parseOpenApiFence } from '../src/ui/dev-docs';
import { checkPagePath } from '../src/ui/editor-logic';
import { shortPagePath, wikiTargetToPath } from '../src/ui/markdown-render';
import { extractSpaces, replaceSpaceInPath, spaceOfPath } from '../src/ui/page-templates';
import { isPublicDocsPath, parsePublicDocsPath, publicDocsUrl } from '../src/ui/public-docs-route';
import { parseUrl, routeToUrl } from '../src/ui/routes';

describe('public docs addresses', () => {
  it('reads a page, one space or the front page, with or without a base path', () => {
    expect(parsePublicDocsPath('/public', '')).toEqual({});
    expect(parsePublicDocsPath('/public/eng', '')).toEqual({ workspace: 'eng' });
    expect(parsePublicDocsPath('/public/docs/eng/start', '')).toEqual({ pagePath: 'docs/eng/start.md' });
    expect(parsePublicDocsPath('/w/acme/public/docs/eng/a%20b', '/w/acme')).toEqual({ pagePath: 'docs/eng/a b.md' });
    expect(parsePublicDocsPath('/public/%E0%A4%A', '')).toEqual({});
    expect(publicDocsUrl('docs/eng/a b.md', '/w/acme')).toBe('/w/acme/public/docs/eng/a%20b');
  });

  it('leaves every other address to the app', () => {
    expect(isPublicDocsPath('/public', '')).toBe(true);
    expect(isPublicDocsPath('/w/acme/public/docs/eng/start', '/w/acme')).toBe(true);
    expect(isPublicDocsPath('/publications', '')).toBe(false);
    expect(isPublicDocsPath('/p/public/x', '')).toBe(false);
  });
});

describe('pages under docs/', () => {
  it('open, link, move and change space like pages under wiki/', () => {
    const url = routeToUrl({ kind: 'page', path: 'docs/eng/api.md' });
    const [path, search = ''] = url.split('?');
    expect(parseUrl(path!, `?${search}`)).toEqual({ kind: 'page', path: 'docs/eng/api.md' });
    expect(checkPagePath('docs/eng/api')).toEqual({ ok: true, path: 'docs/eng/api.md' });
    expect(wikiTargetToPath('docs/eng/api#errors')).toBe('docs/eng/api.md');
    expect(spaceOfPath('docs/eng/api.md')).toBe('eng');
    expect(replaceSpaceInPath('docs/eng/api.md', 'ops')).toBe('docs/ops/api.md');
    const { folder, name } = splitPagePath('docs/eng/api.md');
    expect(joinPagePath(folder, name)).toBe('docs/eng/api.md');
  });

  it('are not confused with a wiki space called docs', () => {
    expect(shortPagePath('wiki/eng/auth.md')).toBe('eng/auth');
    expect(shortPagePath('docs/eng/api.md')).toBe('docs/eng/api');
    for (const path of ['wiki/docs/old.md', 'wiki/docs/a/old.md']) {
      expect(wikiTargetToPath(shortPagePath(path))).toBe(path);
      const { folder, name } = splitPagePath(path);
      expect(joinPagePath(folder, name)).toBe(path);
    }
  });

  it('do not add a space named after the heading they show under', () => {
    expect(
      extractSpaces([
        { name: 'eng', path: 'wiki/eng', type: 'dir', children: [] },
        { name: 'developer-docs', path: 'docs', type: 'dir', children: [] },
      ]),
    ).toEqual(['eng']);
  });
});

describe('developer docs fields', () => {
  it('keep settings the editor does not show, and clear when emptied', () => {
    const before = { section: 'Auth', version: 'v1', llms_include: false };
    expect(devDocsToSave({ ...devDocsFields(before), version: ' v2 ' }, before)).toEqual({ section: 'Auth', version: 'v2', llms_include: false });
    expect(devDocsToSave(devDocsFields(undefined), { section: 'Auth' })).toBeNull();
  });

  it('read an openapi block', () => {
    expect(parseOpenApiFence('spec_source: docs/specs/a.yaml\noperation_id: "listUsers"\n')).toEqual({ spec_source: 'docs/specs/a.yaml', operation_id: 'listUsers' });
    expect(parseOpenApiFence('{"spec_source":"a.yaml","method":"GET","path":"/users"}')).toEqual({ spec_source: 'a.yaml', method: 'GET', path: '/users' });
    expect(parseOpenApiFence('spec_source: a.yaml')).toBeNull();
    expect(parseOpenApiFence('openapi: 3.0.0\ninfo: {}')).toBeNull();
  });
});
