import { PageFrontmatterSchema } from '@distral/shared';
import { beforeAll, describe, expect, it } from 'vitest';
import { closestWord, editDistance, SqliteSearchIndex } from '../src/index.js';

describe('search puts misspelled words right', () => {
  const index = new SqliteSearchIndex(':memory:');
  const add = (workspace: string, slug: string, title: string, body: string) =>
    index.indexWikiPage({
      pagePath: `wiki/${workspace}/${slug}.md`,
      frontmatter: PageFrontmatterSchema.parse({
        id: `dst_${workspace}-${slug}`, title, workspace, page_type: 'note', status: 'active',
        created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z',
      }),
      body: `# ${title}\n\n${body}\n`,
      contentHash: slug,
      revision: 'r1',
    });

  beforeAll(async () => {
    index.init();
    await add('support', 'refunds', 'Refund policy', 'Guests get a full refund when a trip is cancelled.');
    await add('support', 'boarding', 'Boarding steps', 'Check the weather forecast before boarding.');
    await add('legal', 'merger', 'Zephyrion merger', 'The Zephyrion deal closes in March.');
  });

  it('finds the page for a word with a letter missing, swapped or wrong', () => {
    const fix = (q: string) => index.correctQuery(q, ['support']);
    expect(fix('refnd polcy')).toBe('refund policy');
    expect(fix('boarding wether')).toBe('boarding weather');
    expect(fix('chek the forecast')).toBe('check the forecast');
    expect(fix('What is the REFUDN rule?')).toBe('What is the refund rule?');
  });

  it('leaves alone words that a page has, half-typed words, ids and short words', () => {
    for (const q of ['refund policy', 'refun', 'refunds', 'e142 v2', 'trp', 'tax', '返金方針', '']) {
      expect(index.correctQuery(q, ['support'])).toBeNull();
    }
  });

  it('never suggests a word from a workspace the reader cannot open', () => {
    expect(index.correctQuery('zephirion', ['support'])).toBeNull();
    expect(index.correctQuery('zephirion', ['support', 'legal'])).toBe('zephyrion');
    expect(index.correctQuery('zephirion', ['*'])).toBe('zephyrion');
    expect(index.correctQuery('zephirion', ['*'], 'support')).toBeNull();
    expect(index.correctQuery('zephirion', [])).toBeNull();
  });

  it('knows a word as soon as its page is saved, and forgets it with the page', async () => {
    expect(index.correctQuery('lifejakcet', ['support'])).toBeNull();
    await add('support', 'safety', 'Safety', 'Every guest wears a lifejacket.');
    expect(index.correctQuery('lifejakcet', ['support'])).toBe('lifejacket');
    index.removePage('wiki/support/safety.md');
    expect(index.correctQuery('lifejakcet', ['support'])).toBeNull();
  });

  it('prefers the closest word, then the one on more pages', () => {
    expect(editDistance('form', 'from', 2)).toBe(1);
    expect(editDistance('harbour', 'harbor', 2)).toBe(1);
    expect(editDistance('boat', 'weather', 2)).toBe(3);
    expect(closestWord('planner', new Map([['plannel', 1], ['planned', 5]]))).toBe('planned');
    expect(closestWord('cost', new Map([['post', 9]]))).toBeNull();
  });
});
