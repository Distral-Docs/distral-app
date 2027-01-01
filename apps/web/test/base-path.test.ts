import { describe, expect, it } from 'vitest';
import { readBasePath, readPublicUrl, storageKey, stripBase, withBase } from '../src/ui/base-path';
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

  it('gives people the server’s public address, whichever one the owner has open', () => {
    const page = (publicUrl: string | null, basePath = '') => ({
      querySelector: (q: string) => {
        const content = q.includes('public-url') ? publicUrl : basePath;
        return content === null ? null : ({ getAttribute: () => content } as unknown as Element);
      },
    });
    const here = 'http://localhost:3333';
    expect(readPublicUrl(page('https://docs.example.xyz'), here)).toBe('https://docs.example.xyz');
    expect(readPublicUrl(page('https://docs.example.xyz'), 'http://192.168.1.20:3333')).toBe('https://docs.example.xyz');
    expect(readPublicUrl(page('http://docs.example.xyz:8080'), here)).toBe('http://docs.example.xyz:8080');
    expect(readPublicUrl(page('https://example.xyz/docs', '/docs'), here)).toBe('https://example.xyz/docs');
    // BASE_URL still the local default, or nothing written: the address that is open.
    for (const local of ['http://127.0.0.1:3333', 'http://localhost:3333', 'http://0.0.0.0:3333', null, 'nonsense', 'javascript:alert(1)']) {
      expect(readPublicUrl(page(local, '/docs'), 'http://192.168.1.20:3333')).toBe('http://192.168.1.20:3333/docs');
    }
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
