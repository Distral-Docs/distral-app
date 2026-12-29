import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { RevisionSummary } from '../src/api';
import { snippetBody } from '../src/components/SearchModal';
import { EmptyWikiPanel } from '../src/components/StatePanels';
import { TimeScrubBar } from '../src/components/TimeScrubBar';
import { PageEditor } from '../src/components/PageEditor';
import { shortcutLabel, titleFromPath } from '../src/ui/platform';

const revisions = (count: number): RevisionSummary[] =>
  Array.from({ length: count }, (_, i) => ({
    commitSha: `sha${count - i}`,
    authorName: 'Maya',
    authorEmail: 'maya@example.com',
    committedAt: new Date(Date.UTC(2026, 11, count - i, 12)).toISOString(),
    subject: `Edit ${count - i}`,
    body: '',
    trailers: {},
    changedFiles: [],
  }));

describe('page history', () => {
  const render = (props: { count: number; truncated?: boolean }) =>
    renderToStaticMarkup(
      createElement(TimeScrubBar, {
        revisions: revisions(props.count),
        truncated: props.truncated,
        currentRevision: `sha${props.count}`,
        onClose: () => {},
      }),
    );

  // The year shows once it isn't this one, so the test reads the same next year.
  const day = (n: number) => new RegExp(`>Dec ${n}(, 2026)?<`);

  it('dates every version, so none needs a number', () => {
    const html = render({ count: 12 });
    expect(html).toContain('12 versions');
    for (const n of [1, 11]) expect(html).toMatch(day(n));
    expect(html).toContain('Current');
    expect(html).not.toContain('Version 1');
  });

  it('says when there are older ones than these', () => {
    const html = render({ count: 5, truncated: true });
    expect(html).toContain('latest 5 versions');
    expect(html).toMatch(day(1));
  });
});

describe('search results', () => {
  it('leave out a title and heading the result already shows', () => {
    expect(snippetBody({ title: 'Refunds', heading_path: 'Refunds', snippet: '# Refunds\n\nWithin 24 hours.' })).toBe('Within 24 hours.');
    expect(snippetBody({ title: 'Refunds', heading_path: 'Refunds > Weather', snippet: '## Weather\nFull refund.' })).toBe('Full refund.');
  });
  it('keep text that only starts with the same letters, or is all there is', () => {
    expect(snippetBody({ title: 'Refund', heading_path: 'Refund', snippet: 'Refunds take a day.' })).toBe('Refunds take a day.');
    expect(snippetBody({ title: 'Refunds', heading_path: 'Refunds', snippet: 'Refunds' })).toBe('Refunds');
  });
  it('show the words of a page, not its Markdown', () => {
    const body = (snippet: string) => snippetBody({ title: 'T', heading_path: 'T', snippet }).replace(/\s+/g, ' ');
    expect(body('**Budget:** see [the sheet](https://example.com/a) and `npm test`')).toBe('Budget: see the sheet and npm test');
    expect(body('- [ ] Send the invoice\n- [x] Pick photos')).toBe('Send the invoice · Pick photos');
    expect(body('> [!TIP]\n> Ask *early*')).toBe('Ask early');
    expect(body('| Item | Cost |\n| --- | ---: |\n| Film | 40 |')).toBe('Item · Cost Film · 40');
    expect(body('![A cat](assets/default/cat.png) See [[default/cats|Cats]]')).toBe('A cat See Cats');
    expect(body('Before <!-- a note\nover two lines --> after')).toBe('Before after');
    // Not Markdown, so it stays.
    expect(body('2 * 3 * 4 and snake_case_name and a - b')).toBe('2 * 3 * 4 and snake_case_name and a - b');
  });
  it('leave out code fences', () => {
    expect(snippetBody({ title: 'Map', heading_path: 'Map', snippet: '```mermaid\nflowchart LR' })).toBe('flowchart LR');
  });
});

describe('a page that does not exist yet', () => {
  it('gets a title from its address', () => {
    expect(titleFromPath('wiki/support/refund-policy.md')).toBe('Refund policy');
  });
  it('opens in the editor with that title and address', () => {
    const html = renderToStaticMarkup(
      createElement(PageEditor, {
        mode: 'create',
        initialPathPrefix: 'wiki/support/refund-policy.md',
        onSaved: () => {},
        onCancel: () => {},
      }),
    );
    expect(html).toContain('>Refund policy</textarea>');
    expect(html).toContain('value="wiki/support/refund-policy.md"');
  });
});

describe('shortcuts and read-only people', () => {
  it('writes shortcuts the way the device does', () => {
    expect(shortcutLabel('K', true)).toBe('⌘K');
    expect(shortcutLabel('K', false)).toBe('Ctrl+K');
  });
  it('does not offer writing in an empty wiki to someone who can only read', () => {
    const html = renderToStaticMarkup(createElement(EmptyWikiPanel, { readOnly: true, onImport: () => {}, onConnect: () => {} }));
    expect(html).not.toContain('<button');
    expect(html).toContain('read-only');
  });
});
