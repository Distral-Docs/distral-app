import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { LivingCanvas } from '../src/components/LivingCanvas';
import {
  parseMarkdownBlocks,
  serializeImageMarkdown,
  serializeMarkdownBlocks,
  type DocBlock,
} from '../src/ui/markdown-blocks';

type ImageBlock = Extract<DocBlock, { kind: 'image' }>;

function onlyImage(markdown: string): ImageBlock {
  const blocks = parseMarkdownBlocks(markdown);
  expect(blocks).toHaveLength(1);
  expect(blocks[0]!.kind).toBe('image');
  return blocks[0] as ImageBlock;
}

/** Marks every block edited, so the serializer rebuilds it instead of reusing the original line. */
function editedRoundTrip(markdown: string): string {
  return serializeMarkdownBlocks(parseMarkdownBlocks(markdown).map((b) => ({ ...b, dirty: true })));
}

describe('image blocks keep everything through an edit', () => {
  it('keeps the title', () => {
    const block = onlyImage('![Lantern map](/api/assets/lantern/map-1a2b3c4d.png "Lantern map, 2026")');
    expect(block.title).toBe('Lantern map, 2026');
    expect(editedRoundTrip('![Lantern map](/api/assets/lantern/map-1a2b3c4d.png "Lantern map, 2026")')).toBe(
      '![Lantern map](/api/assets/lantern/map-1a2b3c4d.png "Lantern map, 2026")\n',
    );
  });

  it('escapes square brackets in alt text instead of dropping them', () => {
    const md = serializeImageMarkdown({ alt: 'Step [2] of [3]', src: '/api/assets/ember/s-00ff00ff.png' });
    expect(md).toBe('![Step \\[2\\] of \\[3\\]](/api/assets/ember/s-00ff00ff.png)');
    expect(onlyImage(md).alt).toBe('Step [2] of [3]');
    expect(editedRoundTrip(md)).toBe(`${md}\n`);
  });

  it('escapes quotes and backslashes in the title', () => {
    const md = serializeImageMarkdown({ alt: 'x', src: 'a.png', title: 'The "ember" \\ path' });
    expect(md).toBe('![x](a.png "The \\"ember\\" \\\\ path")');
    expect(onlyImage(md).title).toBe('The "ember" \\ path');
  });

  it('keeps alt text typed before an image was chosen', () => {
    const block: ImageBlock = { id: 'b1', kind: 'image', alt: 'Ember dashboard', src: '', dirty: true };
    const md = serializeMarkdownBlocks([block]);
    expect(md).toBe('![Ember dashboard]()\n');
    const back = onlyImage(md);
    expect(back.alt).toBe('Ember dashboard');
    expect(back.src).toBe('');
  });

  it('drops an image block only when nothing was filled in', () => {
    const empty: ImageBlock = { id: 'b2', kind: 'image', alt: '', src: '', dirty: true };
    const para: DocBlock = { id: 'p', kind: 'paragraph', text: 'Hello', dirty: true };
    expect(serializeMarkdownBlocks([para, empty])).toBe('Hello\n');
  });

  it('wraps a source with spaces so it still parses', () => {
    const md = serializeImageMarkdown({ alt: 'a', src: 'my image.png' });
    expect(md).toBe('![a](<my image.png>)');
    expect(onlyImage(md).src).toBe('my image.png');
  });

  it('shows the title field and the title on the image in the editor', () => {
    const html = renderToStaticMarkup(
      createElement(LivingCanvas, {
        markdown: '![Lantern map](/api/assets/lantern/map-1a2b3c4d.png "Lantern map, 2026")\n',
        theme: 'light',
        onChange: () => {},
        onUploadImage: async () => null,
      }),
    );
    expect(html).toContain('aria-label="Image title"');
    expect(html).toContain('title="Lantern map, 2026"');
    expect(html).toContain('value="Lantern map, 2026"');
  });
});
