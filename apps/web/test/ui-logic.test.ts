import { describe, expect, it } from 'vitest';
import { parseUrl, routeToUrl, type Route } from '../src/ui/routes';
import { DEFAULT_REVIEW_INTERVAL_DAYS, UNVERIFIED_STALE_DAYS, evaluatePageFreshness } from '@distral/shared';
import { describeFreshness } from '../src/ui/freshness';
import { parseMarkdownBlocks, serializeMarkdownBlocks } from '../src/ui/markdown-blocks';
import { buildMatcher, filterHits, highlightParts } from '../src/ui/search-filter';

describe('routes', () => {
  it('gives wiki pages readable addresses and parses them back', () => {
    const route: Route = { kind: 'page', path: 'wiki/engineering/auth-service.md' };
    expect(routeToUrl(route)).toBe('/p/engineering/auth-service');
    expect(parseUrl('/p/engineering/auth-service', '')).toEqual(route);
  });

  it('falls back to ?page= for names the SPA fallback would treat as files', () => {
    const route: Route = { kind: 'page', path: 'wiki/release/v1.2-notes.md' };
    const url = routeToUrl(route);
    expect(url).toBe('/?page=wiki%2Frelease%2Fv1.2-notes.md');
    const u = new URL(url, 'http://x');
    expect(parseUrl(u.pathname, u.search)).toEqual(route);
  });

  it('round-trips the other views', () => {
    const routes: Route[] = [
      { kind: 'home' },
      { kind: 'activity' },
      { kind: 'import' },
      { kind: 'new' },
      { kind: 'new', prefix: 'wiki/product/' },
    ];
    for (const r of routes) {
      const u = new URL(routeToUrl(r), 'http://x');
      expect(parseUrl(u.pathname, u.search)).toEqual(r);
    }
  });

  it('rejects traversal and unknown paths', () => {
    expect(parseUrl('/', '?page=../secrets.md').kind).toBe('home');
    expect(parseUrl('/', '?page=wiki/../x.md').kind).toBe('home');
    expect(parseUrl('/p/..', '').kind).toBe('not_found');
    expect(parseUrl('/settings', '')).toEqual({ kind: 'not_found', url: '/settings' });
    expect(parseUrl('/activity/', '')).toEqual({ kind: 'activity' });
  });
});

describe('freshness stamp', () => {
  const now = new Date('2026-12-15T12:00:00Z');
  const daysAgo = (n: number) => new Date(now.getTime() - n * 86_400_000).toISOString();
  // The server decides the state; the header only words it. Use the same evaluator here.
  const stamp = (
    fm: Parameters<typeof evaluatePageFreshness>[0] & { superseded_by?: string | null },
    policyDefault = DEFAULT_REVIEW_INTERVAL_DAYS,
  ) => describeFreshness(fm, evaluatePageFreshness(fm, policyDefault, now), now);

  it('never claims Verified', () => {
    const f = stamp({ status: 'active', updated_at: daysAgo(1) });
    expect(f.label).toBe('Active');
    expect(f.tone).toBe('green');
    expect(f.detail).toContain('yesterday');
  });

  it('marks old active pages as stale', () => {
    const f = stamp({ status: 'active', updated_at: daysAgo(UNVERIFIED_STALE_DAYS + 5) });
    expect(f.label).toBe('Stale');
    expect(f.tone).toBe('amber');
  });

  it('reports superseded, draft and archived pages', () => {
    expect(stamp({ status: 'superseded', updated_at: daysAgo(1), superseded_by: 'wiki/a.md' }).detail).toContain('wiki/a.md');
    expect(stamp({ status: 'draft', updated_at: daysAgo(1) }).label).toBe('Draft');
    expect(stamp({ status: 'archived', updated_at: daysAgo(1) }).tone).toBe('gray');
  });

  it('tracks Freshness SLAs when verified_at is recorded', () => {
    const base = { status: 'active', updated_at: daysAgo(100), review_interval_days: 60 };
    const valid = stamp({ ...base, verified_at: daysAgo(5), verified_by: 'alice' });
    expect(valid.label).toBe('Verified · valid 55d');
    expect(valid.tone).toBe('green');
    expect(valid.detail).toContain('by alice');

    const dueSoon = stamp({ ...base, verified_at: daysAgo(57) });
    expect(dueSoon.label).toBe('Due soon · 3d');
    expect(dueSoon.tone).toBe('amber');

    const expired = stamp({ ...base, verified_at: daysAgo(70) });
    expect(expired.label).toBe('Stale · 10d overdue');
    expect(expired.tone).toBe('amber');
  });

  it('follows the workspace policy default, not a number of its own', () => {
    // Verified 40 days ago with no per-page interval: valid under a 60-day policy, stale under 30.
    const fm = { status: 'active', updated_at: daysAgo(40), verified_at: daysAgo(40) };
    expect(stamp(fm, 60).label).toBe('Verified · valid 20d');
    expect(stamp(fm, 30).label).toBe('Stale · 10d overdue');
  });

  it('says only what it knows when the server sends no freshness', () => {
    const f = describeFreshness({ status: 'active', updated_at: daysAgo(400) }, undefined, now);
    expect(f.label).toBe('Active');
  });
});

describe('markdown-blocks image handling', () => {
  it('parses and serializes standalone image blocks', () => {
    const md = '## Architecture\n\n![System Diagram](/api/assets/default/diagram-abcd1234.png)\n';
    const blocks = parseMarkdownBlocks(md);
    expect(blocks.some((b) => b.kind === 'image' && b.alt === 'System Diagram')).toBe(true);
    expect(serializeMarkdownBlocks(blocks)).toContain(
      '![System Diagram](/api/assets/default/diagram-abcd1234.png)',
    );
  });
});

describe('search toggles', () => {
  const hits = [
    { title: 'Auth service', heading_path: 'Tokens', snippet: 'Refresh tokens rotate every hour.' },
    { title: 'Authoring guide', heading_path: 'Style', snippet: 'Write in plain words.' },
    { title: 'Runbook', heading_path: 'auth outage', snippet: 'Page the on-call.' },
  ];
  const off = { caseSensitive: false, regex: false, wholeWord: false };

  it('keeps server hits as they are with no toggle on', () => {
    expect(filterHits(hits, buildMatcher('auth', off))).toHaveLength(3);
  });

  it('matches whole words only with W', () => {
    const out = filterHits(hits, buildMatcher('auth', { ...off, wholeWord: true }));
    expect(out.map((h) => h.title)).toEqual(['Auth service', 'Runbook']);
  });

  it('matches case with Aa', () => {
    const out = filterHits(hits, buildMatcher('Auth', { ...off, caseSensitive: true }));
    expect(out.map((h) => h.title)).toEqual(['Auth service', 'Authoring guide']);
  });

  it('supports regular expressions and reports bad ones', () => {
    const out = filterHits(hits, buildMatcher('rotate\\s+every', { ...off, regex: true }));
    expect(out.map((h) => h.title)).toEqual(['Auth service']);
    const bad = buildMatcher('(unclosed', { ...off, regex: true });
    expect(bad.ok).toBe(false);
    expect(filterHits(hits, bad)).toEqual([]);
  });

  it('highlights matches without looping on empty regex matches', () => {
    expect(highlightParts('Refresh tokens rotate', 'tokens', off)).toEqual([
      { text: 'Refresh ', match: false },
      { text: 'tokens', match: true },
      { text: ' rotate', match: false },
    ]);
    expect(highlightParts('abc', 'x*', { ...off, regex: true })).toEqual([{ text: 'abc', match: false }]);
  });
});
