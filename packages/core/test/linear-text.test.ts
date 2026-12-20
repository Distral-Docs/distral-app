import { describe, expect, it } from 'vitest';
import { absolutizeAssetUrls, buildMarkdownBundle, type ExportablePageRecord } from '../src/exporter.js';

// Long runs of slashes or dashes made the old `/\/+$/` and `/^-+|-+$/g` take quadratic time
// (about 3 s for 100k slashes). These check the replacements give the same answers and stay fast.
const N = 200_000;

function page(title: string): ExportablePageRecord {
  const now = new Date().toISOString();
  return {
    pagePath: 'wiki/x.md',
    raw: '',
    body: 'Body',
    frontmatter: {
      title,
      status: 'draft',
      workspace: 'eng',
      page_type: 'note',
      updated_at: now,
    } as ExportablePageRecord['frontmatter'],
  };
}

describe('exporter text handling', () => {
  it('strips trailing slashes from the base URL like before', () => {
    const md = '![a](/api/assets/engineering/diagram-00000000.png)';
    expect(absolutizeAssetUrls(md, 'https://wiki.example.com///')).toBe(absolutizeAssetUrls(md, 'https://wiki.example.com'));
    expect(absolutizeAssetUrls(md, 'https://wiki.example.com')).toContain('https://wiki.example.com/api/assets/engineering/diagram-00000000.png');
  });

  it('makes the same table-of-contents anchors as before', () => {
    const bundle = buildMarkdownBundle([page('--Hello, World!--'), page('***')], 'B');
    expect(bundle).toContain('](#hello-world)');
    expect(bundle).toContain('](#page-2)');
  });

  it('stays fast on long runs of slashes and dashes', () => {
    const started = performance.now();
    absolutizeAssetUrls('![a](/api/assets/a.png)', `https://x.example/${'/'.repeat(N)}a`);
    buildMarkdownBundle([page(`${'-'.repeat(N)}a${'-'.repeat(N)}`)], 'B');
    expect(performance.now() - started).toBeLessThan(2000);
  });
});
