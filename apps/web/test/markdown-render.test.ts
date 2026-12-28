import { describe, expect, it } from 'vitest';
import {
  linkifyWikilinks,
  parseCalloutMarker,
  renderMarkdownHtml,
  wikiTargetToPath,
} from '../src/ui/markdown-render';
import { splitTitleHeading, withTitleHeading } from '../src/ui/editor-logic';

describe('callouts', () => {
  it('renders each GitHub alert kind as a styled callout', () => {
    for (const kind of ['NOTE', 'TIP', 'IMPORTANT', 'WARNING', 'CAUTION']) {
      const html = renderMarkdownHtml(`> [!${kind}]\n> Body **text**.`);
      expect(html).toContain(`class="doc-callout doc-callout-${kind.toLowerCase()}"`);
      expect(html).toContain('<strong>text</strong>');
      expect(html).not.toContain('<blockquote>');
      expect(html).not.toContain(`[!${kind}]`);
    }
  });

  it('uses the label by default and text after the marker as a title', () => {
    expect(renderMarkdownHtml('> [!tip]\n> x')).toContain('<p class="doc-callout-title">Tip</p>');
    expect(renderMarkdownHtml('> [!WARNING] Before <you> rotate\n> x')).toContain(
      '<p class="doc-callout-title">Before &lt;you&gt; rotate</p>',
    );
  });

  it('leaves plain quotes and unknown markers as quotes', () => {
    expect(renderMarkdownHtml('> just a quote')).toContain('<blockquote>');
    expect(renderMarkdownHtml('> [!DANGER]\n> x')).toContain('<blockquote>');
    expect(parseCalloutMarker('text [!NOTE]')).toBeNull();
  });

  it('keeps nested content inside the callout', () => {
    const html = renderMarkdownHtml('> [!NOTE]\n> - one\n> - two\n>\n> > nested');
    expect(html).toMatch(/doc-callout-note[\s\S]*<li>one<\/li>[\s\S]*<blockquote>/);
  });
});

describe('highlights', () => {
  it('renders ==highlight== and leaves comparisons alone', () => {
    expect(renderMarkdownHtml('Keep ==this **one**== here')).toBe('<p>Keep <mark>this <strong>one</strong></mark> here</p>\n');
    expect(renderMarkdownHtml('a == b, x==y==z and `==code==`')).toBe('<p>a == b, x==y==z and <code>==code==</code></p>\n');
  });
});

describe('wikilinks', () => {
  const titles = new Map([['wiki/eng/auth.md', 'Auth tokens']]);

  it('normalizes targets to page paths', () => {
    expect(wikiTargetToPath('eng/auth')).toBe('wiki/eng/auth.md');
    expect(wikiTargetToPath('wiki/eng/auth.md')).toBe('wiki/eng/auth.md');
    expect(wikiTargetToPath(' eng/auth.md ')).toBe('wiki/eng/auth.md');
  });

  it('shows the page title when there is no label, and the label when there is', () => {
    expect(linkifyWikilinks('See [[eng/auth]].', titles)).toBe('See [Auth tokens](</p/eng/auth>).');
    expect(linkifyWikilinks('See [[wiki/eng/auth.md|the guide]].', titles)).toBe(
      'See [the guide](</p/eng/auth>).',
    );
    expect(linkifyWikilinks('See [[eng/missing]].', titles)).toBe('See [eng/missing](</p/eng/missing>).');
  });

  it('opens a link to a heading at that heading of the page', () => {
    expect(wikiTargetToPath('eng/auth#rollout')).toBe('wiki/eng/auth.md');
    expect(linkifyWikilinks('[[eng/auth#Roll out plan]]', titles)).toBe('[Auth tokens: Roll out plan](</p/eng/auth#roll-out-plan>)');
    expect(linkifyWikilinks('[[eng/auth.md#rollout|the plan]]', titles)).toBe('[the plan](</p/eng/auth#rollout>)');
    expect(linkifyWikilinks('[[eng/v1.2 notes#Fees]]')).toBe('[eng/v1.2 notes#Fees](</?page=wiki%2Feng%2Fv1.2%20notes.md#fees>)');
    expect(linkifyWikilinks('[[#Fees]]')).toBe('[Fees](<#fees>)');
    // A page whose own name holds a "#".
    const sharp = new Map([['wiki/eng/c#-notes.md', 'C# notes']]);
    expect(linkifyWikilinks('[[eng/c#-notes]]', sharp)).toBe('[C# notes](</?page=wiki%2Feng%2Fc%23-notes.md>)');
  });

  it('leaves code spans alone, and a stray backtick does not hide later links', () => {
    expect(linkifyWikilinks('Use `[[ -f x ]]` or ``a ` [[b]]`` then [[eng/auth]].', titles)).toBe(
      'Use `[[ -f x ]]` or ``a ` [[b]]`` then [Auth tokens](</p/eng/auth>).',
    );
    expect(linkifyWikilinks('A stray ` here.\n\n[[eng/auth]] and `code`.', titles)).toContain('[Auth tokens]');
  });

  it('links pages whose names need a query-string address', () => {
    expect(linkifyWikilinks('[[eng/v1.2 notes]]')).toBe(
      '[eng/v1.2 notes](</?page=wiki%2Feng%2Fv1.2%20notes.md>)',
    );
  });

  it('renders as a real link that survives sanitizing', () => {
    expect(renderMarkdownHtml(linkifyWikilinks('[[eng/auth]]', titles))).toContain(
      '<a href="/p/eng/auth">Auth tokens</a>',
    );
  });
});

describe('editor title heading', () => {
  it('takes the leading H1 off the body', () => {
    expect(splitTitleHeading('# Auth tokens\n\nBody.\n')).toEqual({
      body: 'Body.\n',
      hasHeading: true,
      heading: 'Auth tokens',
    });
    expect(splitTitleHeading('Body only.')).toEqual({ body: 'Body only.', hasHeading: false, heading: null });
    expect(splitTitleHeading('## Section\n\nx').hasHeading).toBe(false);
  });

  it('writes the H1 back from the title', () => {
    expect(withTitleHeading(' New title ', 'Body.\n')).toBe('# New title\n\nBody.\n');
    expect(withTitleHeading('Empty', '  \n')).toBe('# Empty\n');
  });

  it('round-trips a page body', () => {
    const md = '# Title\n\nPara.\n\n## Section\n\nMore.\n';
    const { body } = splitTitleHeading(md);
    expect(withTitleHeading('Title', body)).toBe(md);
  });
});
