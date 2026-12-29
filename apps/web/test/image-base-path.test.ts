import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { LivingCanvas } from '../src/components/LivingCanvas';
import { inlineSchema } from '../src/ui/inline-markdown';

// A workspace on Distral Cloud lives under /w/<name>, and pages store picture links without it.
vi.mock('../src/ui/base-path', async (original) => {
  const real = await original<typeof import('../src/ui/base-path')>();
  return { ...real, withBase: (path: string) => real.withBase(path, '/w/acme') };
});

const src = '/api/assets/default/map-1a2b3c4d.png';

describe('pictures in the editor of a workspace under a path', () => {
  it('load from the workspace, and the page keeps its own link', () => {
    const onChange = vi.fn();
    const html = renderToStaticMarkup(createElement(LivingCanvas, {
        markdown: `![Map](${src})\n`,
        theme: 'light',
        onChange,
        onUploadImage: async () => null,
      }));
    expect(html).toContain(`src="/w/acme${src}"`);
    expect(onChange).not.toHaveBeenCalled();
  });

  it('load inside a line of text too', () => {
    const spec = inlineSchema.nodes.image!.spec.toDOM!(inlineSchema.nodes.image!.create({ src, alt: 'Map' })) as unknown as [string, { src: string }];
    expect(spec[1].src).toBe(`/w/acme${src}`);
  });
});
