/**
 * A small OPML reader: enough for the outlines that OmniOutliner, Workflowy, Dynalist and
 * Logseq export. No dependencies, so the example stays easy to read.
 */

export interface OutlineNode {
  text: string;
  note?: string;
  children: OutlineNode[];
}

export interface Opml {
  title?: string;
  outlines: OutlineNode[];
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, name: string) => {
    if (name[0] === '#') {
      const code = name[1]?.toLowerCase() === 'x' ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    return ENTITIES[name.toLowerCase()] ?? whole;
  });
}

function attributes(tag: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of tag.matchAll(/([A-Za-z_:][\w:.-]*)\s*=\s*("([^"]*)"|'([^']*)')/g)) {
    out[m[1]!] = decodeEntities(m[3] ?? m[4] ?? '');
  }
  return out;
}

export function parseOpml(xml: string): Opml {
  const titleMatch = /<title>([\s\S]*?)<\/title>/i.exec(xml);
  const bodyStart = xml.search(/<body\b/i);
  if (bodyStart === -1) throw new Error('This file has no <body>, so it is not an OPML outline.');
  const root: OutlineNode = { text: '', children: [] };
  const stack: OutlineNode[] = [root];
  for (const m of xml.slice(bodyStart).matchAll(/<(\/?)outline\b([^>]*?)(\/?)>/gi)) {
    const [, closing, attrs = '', selfClosing] = m;
    if (closing) {
      if (stack.length > 1) stack.pop();
      continue;
    }
    const a = attributes(attrs);
    const node: OutlineNode = { text: (a.text ?? a.title ?? '').trim(), children: [] };
    if (a._note) node.note = a._note;
    stack[stack.length - 1]!.children.push(node);
    if (!selfClosing) stack.push(node);
  }
  return { ...(titleMatch ? { title: decodeEntities(titleMatch[1]!.trim()) } : {}), outlines: root.children };
}

/** An outline's children as a nested Markdown list, with notes as indented paragraphs. */
export function outlineToMarkdown(nodes: OutlineNode[], depth = 0): string {
  const pad = '  '.repeat(depth);
  return nodes
    .map((n) => {
      const lines = [`${pad}- ${n.text || '(untitled)'}`];
      if (n.note) lines.push(...n.note.split(/\r?\n/).map((l) => `${pad}  ${l}`));
      if (n.children.length) lines.push(outlineToMarkdown(n.children, depth + 1));
      return lines.join('\n');
    })
    .join('\n');
}
