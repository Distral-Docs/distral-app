import { describe, expect, it } from 'vitest';
import {
  extractSpaces,
  findPageTemplate,
  PAGE_TEMPLATES,
  replaceSpaceInPath,
  SAMPLE_STARTER_PAGES,
  slugifySpace,
  spaceOfPath,
} from '../src/ui/page-templates';

describe('page templates and space helpers', () => {
  it('provides starter templates and linked sample pages', () => {
    expect(PAGE_TEMPLATES.length).toBeGreaterThanOrEqual(4);
    expect(findPageTemplate('decision')?.pageType).toBe('decision');
    expect(findPageTemplate('missing')).toBeUndefined();
    expect(SAMPLE_STARTER_PAGES).toHaveLength(3);
    expect(SAMPLE_STARTER_PAGES[0]?.content_markdown).toContain('[[getting-started/architecture');
  });

  it('slugifies spaces cleanly', () => {
    expect(slugifySpace('Product Team!')).toBe('product-team');
    expect(slugifySpace('   ')).toBe('default');
  });

  it('extracts sorted top-level spaces with default fallback', () => {
    expect(extractSpaces([])).toEqual(['default']);
    expect(
      extractSpaces([
        { type: 'file', name: 'index.md', path: 'wiki/index.md' },
        { type: 'dir', name: 'product', path: 'wiki/product', children: [] },
        { type: 'dir', name: 'engineering', path: 'wiki/engineering', children: [] },
      ]),
    ).toEqual(['engineering', 'product']);
  });

  it('reads and replaces the space segment of wiki paths', () => {
    expect(spaceOfPath('wiki/engineering/auth.md')).toBe('engineering');
    expect(spaceOfPath('wiki/default/')).toBe('default');
    expect(spaceOfPath('wiki/index.md')).toBe('default');
    expect(replaceSpaceInPath('wiki/default/overview.md', 'Product Team')).toBe(
      'wiki/product-team/overview.md',
    );
    expect(replaceSpaceInPath('wiki/default/', 'eng')).toBe('wiki/eng/');
    expect(replaceSpaceInPath('wiki/default/sub/doc.md', 'ops')).toBe('wiki/ops/sub/doc.md');
  });
});
