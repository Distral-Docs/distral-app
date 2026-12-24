import type { ElementNode, HtmlNode } from '../html-to-markdown.js';

/** Small lookups on the tree `parseHtml` builds, for importers that read exported HTML. */

export function hasClass(el: ElementNode, cls: string): boolean {
  return (el.attrs.get('class') ?? '').split(/\s+/).includes(cls);
}

/** The first element under `root`, in document order, that passes `test`. */
export function findElement(root: ElementNode, test: (el: ElementNode) => boolean): ElementNode | undefined {
  const stack: HtmlNode[] = [...root.children].reverse();
  while (stack.length) {
    const n = stack.pop()!;
    if (n.type !== 'element') continue;
    if (test(n)) return n;
    for (let i = n.children.length - 1; i >= 0; i -= 1) stack.push(n.children[i]!);
  }
  return undefined;
}

/** Every element under `root`, in document order, that passes `test`. */
export function findAll(root: ElementNode, test: (el: ElementNode) => boolean): ElementNode[] {
  const out: ElementNode[] = [];
  const stack: HtmlNode[] = [...root.children].reverse();
  while (stack.length) {
    const n = stack.pop()!;
    if (n.type !== 'element') continue;
    if (test(n)) out.push(n);
    for (let i = n.children.length - 1; i >= 0; i -= 1) stack.push(n.children[i]!);
  }
  return out;
}
