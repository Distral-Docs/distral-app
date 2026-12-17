import { describe, expect, it } from 'vitest';
import { readBasePath, storageKey, stripBase, withBase } from '../src/ui/base-path';
import { parseLocation, routeHref } from '../src/ui/routes';

const meta = (content: string | null) => ({
  querySelector: () => (content === null ? null : ({ getAttribute: () => content } as unknown as Element)),
});

describe('base path (Distral Cloud workspaces under /w/<name>)', () => {
  it('reads the prefix the server wrote into index.html', () => {
    expect(readBasePath(undefined)).toBe('');
    expect(readBasePath(meta(null))).toBe('');
    expect(readBasePath(meta(''))).toBe('');
    expect(readBasePath(meta('/w/acme'))).toBe('/w/acme');
    expect(readBasePath(meta('/w/acme/'))).toBe('/w/acme');
    // Anything odd is ignored rather than trusted.
    expect(readBasePath(meta('https://evil.example'))).toBe('');
    expect(readBasePath(meta('/w/../x'))).toBe('');
    expect(readBasePath(meta('w/acme'))).toBe('');
  });

  it('adds and removes the prefix', () => {
    expect(withBase('/api/tree', '/w/acme')).toBe('/w/acme/api/tree');
    expect(withBase('/api/tree', '')).toBe('/api/tree');
    expect(withBase('https://example.com/x', '/w/acme')).toBe('https://example.com/x');
    expect(withBase('//example.com/x', '/w/acme')).toBe('//example.com/x');
    expect(withBase('#top', '/w/acme')).toBe('#top');
    expect(stripBase('/w/acme/p/eng', '/w/acme')).toBe('/p/eng');
    expect(stripBase('/w/acme', '/w/acme')).toBe('/');
    expect(stripBase('/w/acmeother/p', '/w/acme')).toBe('/w/acmeother/p');
    expect(stripBase('/p/eng', '')).toBe('/p/eng');
  });

  it('keeps browser storage apart per workspace', () => {
    expect(storageKey('distral:draft:', '/w/acme')).toBe('/w/acme:distral:draft:');
    expect(storageKey('distral:draft:', '')).toBe('distral:draft:');
  });

  it('routes with the prefix in the address bar', () => {
    expect(routeHref({ kind: 'page', path: 'wiki/eng/auth.md' }, '/w/acme')).toBe('/w/acme/p/eng/auth');
    expect(routeHref({ kind: 'home' }, '/w/acme')).toBe('/w/acme/');
    expect(parseLocation('/w/acme/p/eng/auth', '', '/w/acme')).toEqual({ kind: 'page', path: 'wiki/eng/auth.md' });
    expect(parseLocation('/w/acme', '', '/w/acme')).toEqual({ kind: 'home' });
    expect(parseLocation('/w/acme/activity', '', '/w/acme')).toEqual({ kind: 'activity' });
    expect(parseLocation('/p/eng/auth', '', '')).toEqual({ kind: 'page', path: 'wiki/eng/auth.md' });
  });
});
