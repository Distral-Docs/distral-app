import { describe, expect, it } from 'vitest';
import {
  chunkMarkdownByHeadings,
  findHumanLockBlocks,
  findWikilinks,
  isPublicRoutableIp,
  matchAtxHeading,
  matchAtxHeadingText,
  matchLeadingH1,
  rewriteWikilinks,
  trimChar,
  trimCharEnd,
} from '@distral/shared';

// The regular expressions these helpers replace. They are kept here only to
// check that the helpers give the same answers; on crafted input they take
// seconds to minutes.
const OLD = {
  heading: /^(#{1,6})\s+(.+?)\s*$/,
  headingText: /^#{1,6}\s+(.+?)\s*#*\s*$/,
  h1Many: /^#\s+(.+?)\r?\n+/,
  h1One: /^#\s+(.+?)\r?\n/,
  wikilink: /\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g,
  humanLock: /<!--\s*human:lock\s*-->([\s\S]*?)<!--\s*\/human:lock\s*-->/g,
};

/** Small deterministic generator, so a failure always reproduces. */
function randomStrings(pieces: string[], maxPieces: number, count: number): string[] {
  let seed = 20261219;
  const next = () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
  };
  const out: string[] = [];
  for (let k = 0; k < count; k += 1) {
    let s = '';
    const n = Math.floor(next() * (maxPieces + 1));
    for (let i = 0; i < n; i += 1) s += pieces[Math.floor(next() * pieces.length)]!;
    out.push(s);
  }
  return out;
}

const HEADING_PIECES = ['#', ' ', '\t', 'a', '\r', '\n', '\u2028', '\u00a0'];

describe('linear-time text helpers', () => {
  it('match ATX headings exactly like the old expression', () => {
    for (const s of randomStrings(HEADING_PIECES, 12, 50_000)) {
      const m = s.match(OLD.heading);
      expect(matchAtxHeading(s), JSON.stringify(s)).toEqual(m ? { level: m[1]!.length, text: m[2] } : null);
      const t = s.match(OLD.headingText);
      expect(matchAtxHeadingText(s), JSON.stringify(s)).toBe(t ? t[1] : null);
    }
    expect(matchAtxHeading('## Hello  ')).toEqual({ level: 2, text: 'Hello' });
    expect(matchAtxHeadingText('### Setup ##')).toBe('Setup');
    expect(matchAtxHeading('####### seven')).toBeNull();
  });

  it('match a leading H1 exactly like the old expressions', () => {
    for (const s of randomStrings(HEADING_PIECES, 12, 50_000)) {
      for (const [re, manyNewlines] of [
        [OLD.h1Many, true],
        [OLD.h1One, false],
      ] as const) {
        const m = s.match(re);
        expect(matchLeadingH1(s, { manyNewlines }), JSON.stringify(s)).toEqual(
          m ? { title: m[1], end: m[0].length } : null,
        );
      }
    }
    const body = '# Title\r\n\n\nBody';
    expect(body.slice(matchLeadingH1(body, { manyNewlines: true })!.end)).toBe('Body');
  });

  it('find wikilinks exactly like the old expression', () => {
    for (const s of randomStrings(['[', ']', '|', 'a', '\n'], 16, 50_000)) {
      const expected = [...s.matchAll(OLD.wikilink)].map((m) => ({
        index: m.index,
        end: m.index! + m[0].length,
        target: m[1],
        ...(m[2] !== undefined ? { label: m[2] } : {}),
      }));
      expect(findWikilinks(s), JSON.stringify(s)).toEqual(expected);
    }
    expect(rewriteWikilinks('See [[eng/a|A]] and [[eng/b]].', 'wiki/eng/a.md', 'wiki/eng/c.md')).toEqual({
      markdown: 'See [[eng/c|A]] and [[eng/b]].',
      count: 1,
    });
  });

  it('find human:lock blocks exactly like the old expression', () => {
    const pieces = ['<!--human:lock-->', '<!-- human:lock -->', '<!-- /human:lock -->', '<!--', '-->', ' ', 'x'];
    for (const s of randomStrings(pieces, 8, 50_000)) {
      const expected = [...s.matchAll(OLD.humanLock)].map((m) => ({
        index: m.index,
        end: m.index! + m[0].length,
        text: m[0],
      }));
      expect(findHumanLockBlocks(s), JSON.stringify(s)).toEqual(expected);
    }
  });

  it('trim a character like /^c+|c+$/g', () => {
    for (const s of randomStrings(['/', 'a', '_'], 10, 20_000)) {
      expect(trimChar(s, '/')).toBe(s.replace(/^\/+|\/+$/g, ''));
    }
  });

  it('trim a trailing character like /c+$/', () => {
    for (const s of randomStrings(['/', 'a', '-'], 10, 20_000)) {
      expect(trimCharEnd(s, '/')).toBe(s.replace(/\/+$/, ''));
      expect(trimChar(s, '-')).toBe(s.replace(/^-+|-+$/g, ''));
    }
  });

  it('stay fast on input built to make the old expressions backtrack', () => {
    const n = 1_000_000;
    const started = performance.now();
    matchAtxHeading(`# a${' '.repeat(n)}x`);
    matchAtxHeadingText(`# a${' '.repeat(n)}x`);
    matchLeadingH1(`# ${' '.repeat(n)}`, { manyNewlines: true });
    findWikilinks('[[\\'.repeat(n / 3));
    findWikilinks('[[a|'.repeat(n / 4));
    findHumanLockBlocks('<!--human:lock-->a'.repeat(n / 18));
    trimChar(`a${'/'.repeat(n)}a`, '/');
    trimChar(`${'-'.repeat(n)}a`, '-');
    trimCharEnd(`${'/'.repeat(n)}a`, '/');
    // Linear scans take tens of milliseconds here; the old expressions took minutes.
    expect(performance.now() - started).toBeLessThan(5000);
  });

  it('ignores lock markers inside inline code spans and fenced code blocks', () => {
    const doc = [
      'Explain `<!-- distral:lock -->` in prose before a real lock.',
      '',
      '```markdown',
      '<!-- distral:lock -->',
      'Example lock in fenced code',
      '<!-- /distral:lock -->',
      '```',
      '',
      '<!-- distral:lock -->',
      'Real locked policy',
      '<!-- /distral:lock -->',
    ].join('\n');
    const locks = findHumanLockBlocks(doc);
    expect(locks).toHaveLength(1);
    expect(locks[0]?.text).toBe('<!-- distral:lock -->\nReal locked policy\n<!-- /distral:lock -->');
  });

  it('ignores headings inside tilde fences and nested 4-backtick fences when chunking', () => {
    const doc = [
      '## Outer Section',
      '~~~markdown',
      '## Heading Inside Tilde Fence',
      '~~~',
      '````markdown',
      '```ts',
      '## Heading Inside Nested Fence',
      '```',
      '````',
      '## Second Section',
      'Body',
    ].join('\n');
    expect(chunkMarkdownByHeadings(doc).map((c) => c.headingPath)).toEqual(['Outer Section', 'Second Section']);
  });

  it('classifies non-compressed IPv6-embedded private IPv4 and NAT64 addresses as non-public', () => {
    expect(isPublicRoutableIp('93.184.216.34')).toBe(true);
    expect(isPublicRoutableIp('2606:2800:220:1:248:1893:25c8:1946')).toBe(true);
    expect(isPublicRoutableIp('0:0:0:0:0:ffff:127.0.0.1')).toBe(false);
    expect(isPublicRoutableIp('::ffff:0:7f00:1')).toBe(false);
    expect(isPublicRoutableIp('0064:ff9b::7f00:1')).toBe(false);
    expect(isPublicRoutableIp('64:ff9b:1::10.0.0.1')).toBe(false);
    expect(isPublicRoutableIp('::7f00:1')).toBe(false);
  });
});
