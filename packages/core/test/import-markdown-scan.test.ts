import { describe, expect, it } from 'vitest';
import { importers } from '@distral/core';

const { slugifySegment, resolveRelative, SourceTree } = importers;
// The scanner is internal; reach it through the module path the importers use.
import { findMarkdownLinks, transformProse } from '../src/importers/markdown-scan.js';

describe('import Markdown scanning', () => {
  it('finds links with titles, angle brackets, parentheses and images inside links', () => {
    const text =
      'A [doc](a/b.md "Title") and ![img](<my pic.png>) and [wiki](https://en.wikipedia.org/wiki/Foo_(bar)) ' +
      'and [![badge](b.png)](c.md) and \\[not](x.md) and [[wiki|link]].';
    const links = findMarkdownLinks(text).map((l) => `${l.image ? '!' : ''}${l.label} -> ${l.target}`);
    expect(links).toEqual([
      'doc -> a/b.md',
      '!img -> my pic.png',
      'wiki -> https://en.wikipedia.org/wiki/Foo_(bar)',
      '![badge](b.png) -> c.md',
    ]);
  });

  it('leaves fenced and inline code alone', () => {
    const md = 'a [x](1)\n\n~~~\n[y](2)\n~~~\n\n```js\n[z](3)\n```\nb `[w](4)` ``[v](`5`)`` [u](6)\n```\nunclosed [t](7)\n';
    const seen: string[] = [];
    transformProse(md, (prose) => {
      seen.push(...findMarkdownLinks(prose).map((l) => l.target));
      return prose;
    });
    expect(seen).toEqual(['1', '6']);
  });

  it('stays fast on unclosed brackets', () => {
    const md = '['.repeat(50_000) + '](x)';
    const start = Date.now();
    findMarkdownLinks(md);
    expect(Date.now() - start).toBeLessThan(2000);
  });

  it('makes path segments and resolves relative links inside the export only', () => {
    expect(slugifySegment('  Q3 Roadmap: Café & Plans!  ')).toBe('q3-roadmap-cafe-plans');
    expect(slugifySegment('???')).toBe('untitled');
    expect(resolveRelative('a/b', '../c/./d.md')).toBe('a/c/d.md');
    expect(resolveRelative('a', '../../etc/passwd')).toBeNull();
  });

  it('removes one folder that wraps the whole export', () => {
    const wrapped = new SourceTree([
      { path: 'Vault/a.md', data: new Uint8Array() },
      { path: 'Vault/b/c.md', data: new Uint8Array() },
    ]).unwrapped();
    expect(wrapped.wrapper).toBe('Vault');
    expect(wrapped.tree.files().map((f) => f.path)).toEqual(['a.md', 'b/c.md']);
  });
});
