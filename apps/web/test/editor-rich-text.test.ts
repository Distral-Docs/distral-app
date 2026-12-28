import { describe, expect, it } from 'vitest';
import { inlineSchema as S, isRichCompatible, parseInline, serializeInline, codeSpan } from '../src/ui/inline-markdown';
import { splitItemTexts, splitParagraphTexts } from '../src/ui/block-ops';
import { serializeMarkdownBlocks, type DocBlock } from '../src/ui/markdown-blocks';

const roundTrip = (md: string) => serializeInline(parseInline(md));

describe('formatted fields keep Markdown byte for byte', () => {
  it.each([
    'plain text',
    'Welcome to **Distral** and *the docs*.',
    'Both styles: __strong__ and _em_, **bold *mixed* bold**, ***both***',
    'Code `npm ci`, ``a `tick` b``, and `` `edge` ``',
    'Strike ~~old~~ and ~single~',
    'Links [docs](https://a.b "Title"), <https://c.d>, https://e.f/g?h=1, [[eng/auth]], [[eng/auth|Auth]]',
    'Linked bold **[a](u)** and bold link [**a**](u)',
    'Escapes \\* \\_ \\# \\[ kept',
    '2 * 3 = 6 and snake_case_name stay as written',
    'Inline <kbd>Ctrl</kbd> HTML and an image ![alt](pic.png)',
    'see [[eng/auth]] and [[eng/auth|eng/auth]] and *[[a#b]]*',
    'a ==highlight with **bold**== and **==both==** and x==y==z',
    'Hard break  \nand backslash\\\nand soft\nline',
    '&amp; and &lt; entities',
    '',
  ])('%j', (md) => {
    expect(roundTrip(md)).toBe(md);
    expect(isRichCompatible(md)).toBe(true);
  });
});

describe('reading Markdown into formatting', () => {
  it('marks bold, italic, code, strikethrough and links', () => {
    const para = parseInline('a **b** *c* `d` ~~e~~ [f](https://g)').firstChild!;
    const marked = (text: string) => {
      let names: string[] = [];
      para.forEach((n) => {
        if (n.text === text) names = n.marks.map((m) => m.type.name);
      });
      return names;
    };
    expect(marked('b')).toEqual(['strong']);
    expect(marked('c')).toEqual(['em']);
    expect(marked('d')).toEqual(['code']);
    expect(marked('e')).toEqual(['strike']);
    expect(marked('f')).toEqual(['link']);
  });

  it('shows a page link by its label and keeps its target', () => {
    const para = parseInline('see [[eng/auth|Auth flow]]').firstChild!;
    expect(para.textContent).toBe('see Auth flow');
    const link = para.lastChild!.marks[0]!;
    expect(link.attrs).toMatchObject({ href: 'eng/auth', form: 'wiki' });
  });

  it('holds a page link without a label as one piece that knows its target', () => {
    const para = parseInline('see **[[eng/auth#rollout]]** now').firstChild!;
    const link = para.child(1);
    expect(link.type.name).toBe('wikilink');
    expect(link.attrs.target).toBe('eng/auth#rollout');
    expect(link.marks.map((m) => m.type.name)).toEqual(['strong']);
  });

  it('reads ==highlights== but not comparisons', () => {
    const para = parseInline('keep ==this **one**== here').firstChild!;
    expect(para.child(1).marks.map((m) => m.type.name)).toEqual(['highlight']);
    expect(parseInline('if a == b and c == d').firstChild!.childCount).toBe(1);
    expect(parseInline('x==y==z').firstChild!.childCount).toBe(1);
  });
});

describe('writing formatting back as Markdown', () => {
  const doc = (...nodes: Parameters<typeof S.nodes.paragraph.create>[2][]) =>
    S.nodes.doc!.create(null, S.nodes.paragraph!.create(null, nodes.flat() as never));

  it('writes new bold, links and code the standard way', () => {
    const d = doc([
      S.text('Use '),
      S.text('this', [S.marks.strong!.create()]),
      S.text(' and '),
      S.text('that', [S.marks.link!.create({ href: 'https://x.y' })]),
      S.text(' or '),
      S.text('a`b', [S.marks.code!.create()]),
    ]);
    expect(serializeInline(d)).toBe('Use **this** and [that](https://x.y) or ``a`b``');
  });

  it('escapes typed characters that would otherwise turn into formatting', () => {
    const d = doc([S.text('*not italic* and [not a link]')]);
    const md = serializeInline(d);
    expect(md).toBe('\\*not italic\\* and \\[not a link\\]');
    expect(parseInline(md).firstChild!.textContent).toBe('*not italic* and [not a link]');
  });

  it('leaves characters alone where they can’t be read as formatting', () => {
    expect(serializeInline(doc([S.text('2 * 3 and a_b')]))).toBe('2 * 3 and a_b');
  });

  it('writes an edited bare address as an ordinary link', () => {
    const link = S.marks.link!.create({ href: 'https://e.f', form: 'bare' });
    expect(serializeInline(doc([S.text('the site', [link])]))).toBe('[the site](https://e.f)');
    expect(serializeInline(doc([S.text('https://e.f', [link])]))).toBe('https://e.f');
  });

  it('writes a page link with a new label as [[path|label]]', () => {
    const link = S.marks.link!.create({ href: 'eng/auth', form: 'wiki' });
    expect(serializeInline(doc([S.text('Auth', [link])]))).toBe('[[eng/auth|Auth]]');
  });

  it('wraps code with enough backticks', () => {
    expect(codeSpan('plain')).toBe('`plain`');
    expect(codeSpan('a`b')).toBe('``a`b``');
    expect(codeSpan('`x`')).toBe('`` `x` ``');
    expect(codeSpan('x', 2)).toBe('``x``');
  });
});

describe('Enter in formatted fields', () => {
  it('splits a paragraph into the Markdown before and after the caret', () => {
    const blocks: DocBlock[] = [{ id: 'p', kind: 'paragraph', text: '**bold** tail' }];
    const r = splitParagraphTexts(blocks, 'p', '**bo**', '**ld** tail')!;
    expect(serializeMarkdownBlocks(r.blocks)).toBe('**bo**\n\n**ld** tail\n');
    expect(r.focus).toEqual({ blockId: r.blocks[1]!.id, offset: 0 });
  });

  it('splits a list item, and steps out of an empty one', () => {
    const blocks: DocBlock[] = [{ id: 'l', kind: 'list', ordered: false, items: [{ text: 'a *b*', indent: 0 }, { text: '', indent: 1 }] }];
    const r = splitItemTexts(blocks, 'l', 0, 'a ', '*b*')!;
    expect(serializeMarkdownBlocks(r.blocks)).toBe('- a \n- *b*\n  - \n');
    const out = splitItemTexts(blocks, 'l', 1, '', '')!;
    expect((out.blocks[0] as Extract<DocBlock, { kind: 'list' }>).items[1]!.indent).toBe(0);
  });
});

describe('link titles with quotes and backslashes', () => {
  it('writes a title back so it reads the same', async () => {
    const { parseInline, serializeInline } = await import('../src/ui/inline-markdown');
    for (const md of ['[a](/x "say \\"hi\\"")', '[a](/x "C:\\\\temp")', '[a](/x "end\\\\")']) {
      const doc = parseInline(md);
      const out = serializeInline(doc);
      expect(parseInline(out).eq(doc)).toBe(true);
    }
  });
});
