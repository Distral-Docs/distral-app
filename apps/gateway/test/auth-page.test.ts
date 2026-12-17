import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { linkStrip, renderAuthPage, renderMessagePage } from '../src/auth-page.js';

describe('shared sign-in page look', () => {
  it('is the same file in the gateway and the server', () => {
    const gateway = readFileSync(new URL('../src/auth-page.ts', import.meta.url), 'utf8');
    const server = readFileSync(new URL('../../server/src/auth/auth-page.ts', import.meta.url), 'utf8');
    expect(server).toBe(gateway);
  });

  it('loads the mark and font from the page’s own host and escapes values', () => {
    const html = renderAuthPage({ title: '<x>', assetBase: '/w/acme', body: linkStrip({ appName: '<i>evil', distralName: 'acme', assetBase: '/w/acme' }) });
    expect(html).toContain('src="/w/acme/brand/mark-light.png"');
    expect(html).toContain('url("/w/acme/fonts/geist.woff2")');
    expect(html).toContain('&lt;x&gt; · Distral');
    expect(html).not.toContain('<i>evil');
    expect(html).not.toMatch(/<script|style="/);
  });

  it('renders message pages without inline style attributes (the Cloud CSP hashes its one style block)', () => {
    const html = renderMessagePage({ title: 'Oops', message: 'Bad', assetBase: '', hint: 'Try again' });
    expect(html).not.toContain('style="');
  });
});
