import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  applyWikilink,
  checkPagePath,
  clearDraft,
  detailsChanged,
  draftKey,
  findWikilinkQuery,
  loadDraft,
  parseTags,
  rankPages,
  saveDraft,
  slugifyTitle,
  suggestPathFromTitle,
  toggleWrap,
  wordStats,
  type DraftFields,
} from '../src/ui/editor-logic';
import { PageEditor } from '../src/components/PageEditor';

function memoryStore() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
    map,
  };
}

const fields: DraftFields = {
  pagePath: 'wiki/lantern/auth.md',
  title: 'Auth',
  pageType: 'spec',
  status: 'draft',
  tagsText: 'oauth',
  content: '## Overview\n\nHello',
  changeSummary: 'wip',
  properties: { spec_status: 'draft' },
  relations: [{ rel: 'implements', to: 'wiki/lantern/decision.md' }],
};

describe('checkPagePath', () => {
  it('normalizes like the server', () => {
    expect(checkPagePath('lantern/auth')).toEqual({ ok: true, path: 'wiki/lantern/auth.md' });
    expect(checkPagePath('/wiki/lantern/auth.md')).toEqual({ ok: true, path: 'wiki/lantern/auth.md' });
  });
  it('explains what is wrong', () => {
    expect(checkPagePath('wiki/default/')).toMatchObject({ ok: false, error: expect.stringMatching(/file name/) });
    expect(checkPagePath('wiki/../etc')).toMatchObject({ ok: false });
    expect(checkPagePath('wiki/_schema/x')).toMatchObject({ ok: false });
    expect(checkPagePath('topic')).toMatchObject({ ok: false, error: expect.stringMatching(/workspace/) });
    expect(checkPagePath('  ')).toMatchObject({ ok: false });
    expect(checkPagePath('wiki/lantern/.md')).toMatchObject({ ok: false, error: expect.stringMatching(/file name/) });
    expect(checkPagePath('wiki/lantern/..md')).toMatchObject({ ok: false });
    expect(checkPagePath('wiki/.cache/notes')).toMatchObject({ ok: false, error: expect.stringMatching(/start with/) });
  });
});

describe('path suggestions', () => {
  it('slugifies titles', () => {
    expect(slugifyTitle('OAuth 2.1 flow — Café')).toBe('oauth-2-1-flow-cafe');
    expect(slugifyTitle('船の予定（ガイド）')).toBe('船の予定-ガイド');
    expect(slugifyTitle('!?')).toBe('');
  });
  it('keeps the folder already typed', () => {
    expect(suggestPathFromTitle('wiki/lantern/', 'Release plan')).toBe('wiki/lantern/release-plan.md');
    expect(suggestPathFromTitle('wiki/lantern/old.md', 'New name')).toBe('wiki/lantern/new-name.md');
    expect(suggestPathFromTitle('', '')).toBe('wiki/default/');
  });
});

describe('wikilink autocomplete', () => {
  const pages = [
    { path: 'wiki/lantern/auth.md', title: 'Auth design' },
    { path: 'wiki/lantern/release-plan.md', title: 'Release plan' },
    { path: 'wiki/lantern/oauth.md', title: 'Sign-in with OAuth' },
  ];
  it('finds an open [[ before the caret on the same line', () => {
    expect(findWikilinkQuery('see [[rel', 9)).toEqual({ start: 4, query: 'rel' });
    expect(findWikilinkQuery('see [[done]] more', 17)).toBeNull();
    expect(findWikilinkQuery('see [[a\nb', 9)).toBeNull();
    expect(findWikilinkQuery('no link', 7)).toBeNull();
  });
  it('ranks title prefix first, then words, then path', () => {
    expect(rankPages(pages, 'auth').map((p) => p.title)).toEqual(['Auth design', 'Sign-in with OAuth']);
    expect(rankPages(pages, 'oauth')[0]!.title).toBe('Sign-in with OAuth');
    expect(rankPages(pages, 'release-plan')[0]!.path).toBe('wiki/lantern/release-plan.md');
    expect(rankPages(pages, 'zzz')).toEqual([]);
  });
  it('replaces the typed query and any closing brackets', () => {
    const text = 'see [[rel]] now';
    const r = applyWikilink(text, 9, { start: 4, query: 'rel' }, pages[1]!);
    expect(r.text).toBe('see [[wiki/lantern/release-plan.md|Release plan]] now');
    expect(r.text.slice(0, r.caret).endsWith(']]')).toBe(true);
  });
});

describe('formatting helpers', () => {
  it('toggles bold on and off', () => {
    const on = toggleWrap('make this bold', 5, 9, '**', 'x');
    expect(on.text).toBe('make **this** bold');
    const off = toggleWrap(on.text, on.selStart, on.selEnd, '**', 'x');
    expect(off.text).toBe('make this bold');
  });
  it('uses a placeholder with no selection', () => {
    expect(toggleWrap('ab', 1, 1, '*', 'italic').text).toBe('a*italic*b');
  });
  it('counts prose words, not code or link targets', () => {
    const md = '## Title\n\nOne two [[wiki/x/y.md|three]].\n\n```ts\nconst a = 1;\n```\n<!-- note -->';
    expect(wordStats(md).words).toBe(4);
    expect(wordStats('').minutes).toBe(0);
  });
  it('cleans and de-duplicates tags', () => {
    expect(parseTags(' oauth, , OAuth, mobile ')).toEqual(['oauth', 'mobile']);
  });
});

describe('on-device drafts', () => {
  it('round-trips and clears', () => {
    const store = memoryStore();
    const key = draftKey('edit', 'wiki/lantern/auth.md');
    expect(saveDraft(key, { savedAt: '2026-12-15T05:00:00Z', baseRevision: 'abc', fields }, store)).toBe(true);
    expect(loadDraft(key, store)).toMatchObject({ baseRevision: 'abc', fields });
    clearDraft(key, store);
    expect(loadDraft(key, store)).toBeNull();
  });
  it('ignores damaged entries and works without storage', () => {
    const store = memoryStore();
    store.setItem(draftKey('create', ''), '{not json');
    expect(loadDraft(draftKey('create', ''), store)).toBeNull();
    expect(saveDraft('k', { savedAt: 'x', baseRevision: null, fields }, null)).toBe(false);
  });
  it('keeps new-page and per-page drafts apart', () => {
    expect(draftKey('create', 'wiki/a.md')).not.toBe(draftKey('edit', 'wiki/a.md'));
  });
});

describe('what a shared live draft keeps', () => {
  it('covers the text, title, type, status and tags', () => {
    expect(
      detailsChanged(fields, { ...fields, content: 'New', title: 'New', pageType: 'guide', status: 'active', tagsText: 'a, b' }),
    ).toBe(false);
  });
  it('does not cover the details, so leaving has to warn about them', () => {
    expect(detailsChanged(fields, { ...fields, codePathsText: 'src/**' })).toBe(true);
    expect(detailsChanged(fields, { ...fields, properties: { spec_status: 'approved' } })).toBe(true);
    expect(detailsChanged(fields, { ...fields, relations: [] })).toBe(true);
    expect(detailsChanged(fields, { ...fields, reviewIntervalDays: '30' })).toBe(true);
    expect(detailsChanged(fields, { ...fields, changeSummary: 'why' })).toBe(true);
  });
});

describe('PageEditor markup', () => {
  it('labels its controls for assistive tech', () => {
    const html = renderToStaticMarkup(
      createElement(PageEditor, {
        mode: 'create',
        initialPathPrefix: 'wiki/lantern/',
        onSaved: () => {},
        onCancel: () => {},
      }),
    );
    expect(html).toContain('aria-label="Editor layout"');
    expect(html).toContain('aria-pressed="true"');
    expect(html).toContain('Create page');
    expect(html).toContain('Type a title and the path fills in.');
    expect(html).toMatch(/words?/);
  });
});
