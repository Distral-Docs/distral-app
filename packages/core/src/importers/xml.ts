/**
 * A small reader for the well-formed XML inside Office files (`word/document.xml`
 * and friends). It builds a tree of elements with their attributes and text;
 * no DTDs, no external entities, nothing fetched. One forward pass, so time
 * grows with the size of the file.
 */

export interface XmlElement {
  name: string;
  attrs: Record<string, string>;
  children: XmlNode[];
}
export type XmlNode = XmlElement | string;

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

function decode(text: string): string {
  if (!text.includes('&')) return text;
  return text.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, ref: string) => {
    if (ref[0] === '#') {
      const code = ref[1] === 'x' || ref[1] === 'X' ? Number.parseInt(ref.slice(2), 16) : Number.parseInt(ref.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : m;
    }
    return ENTITIES[ref] ?? m;
  });
}

const MAX_DEPTH = 256;

export function parseXml(xml: string): XmlElement {
  const root: XmlElement = { name: '#root', attrs: {}, children: [] };
  const stack: XmlElement[] = [root];
  let i = 0;
  while (i < xml.length) {
    const lt = xml.indexOf('<', i);
    if (lt === -1) {
      pushText(stack.at(-1)!, xml.slice(i));
      break;
    }
    if (lt > i) pushText(stack.at(-1)!, xml.slice(i, lt));
    if (xml.startsWith('<!--', lt)) {
      const end = xml.indexOf('-->', lt + 4);
      i = end === -1 ? xml.length : end + 3;
      continue;
    }
    if (xml.startsWith('<![CDATA[', lt)) {
      const end = xml.indexOf(']]>', lt + 9);
      stack.at(-1)!.children.push(xml.slice(lt + 9, end === -1 ? xml.length : end));
      i = end === -1 ? xml.length : end + 3;
      continue;
    }
    if (xml[lt + 1] === '?' || xml[lt + 1] === '!') {
      const end = xml.indexOf('>', lt + 2);
      i = end === -1 ? xml.length : end + 1;
      continue;
    }
    const end = findTagEnd(xml, lt + 1);
    if (end === -1) break;
    const inner = xml.slice(lt + 1, end);
    i = end + 1;
    if (inner[0] === '/') {
      const name = inner.slice(1).trim();
      // Close the nearest open element of that name; a stray close tag is ignored.
      for (let s = stack.length - 1; s > 0; s -= 1) {
        if (stack[s]!.name === name) {
          stack.length = s;
          break;
        }
      }
      continue;
    }
    const selfClosing = inner.endsWith('/');
    const body = selfClosing ? inner.slice(0, -1) : inner;
    const nameEnd = body.search(/[\s/]|$/);
    const el: XmlElement = { name: body.slice(0, nameEnd), attrs: parseAttrs(body.slice(nameEnd)), children: [] };
    stack.at(-1)!.children.push(el);
    if (!selfClosing && stack.length < MAX_DEPTH) stack.push(el);
  }
  return root;
}

function findTagEnd(xml: string, from: number): number {
  let quote: string | null = null;
  for (let k = from; k < xml.length; k += 1) {
    const ch = xml[k];
    if (quote) {
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '>') {
      return k;
    }
  }
  return -1;
}

function parseAttrs(text: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const re = /([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) attrs[m[1]!] = decode(m[2] ?? m[3] ?? '');
  return attrs;
}

function pushText(parent: XmlElement, raw: string): void {
  if (raw) parent.children.push(decode(raw));
}

export function childElements(el: XmlElement, name?: string): XmlElement[] {
  return el.children.filter((c): c is XmlElement => typeof c !== 'string' && (!name || c.name === name));
}

export function firstChild(el: XmlElement, name: string): XmlElement | undefined {
  return childElements(el, name)[0];
}

/** The first descendant with this name, depth first. */
export function findXml(el: XmlElement, name: string): XmlElement | undefined {
  const stack: XmlNode[] = [...el.children].reverse();
  while (stack.length) {
    const n = stack.pop()!;
    if (typeof n === 'string') continue;
    if (n.name === name) return n;
    for (let i = n.children.length - 1; i >= 0; i -= 1) stack.push(n.children[i]!);
  }
  return undefined;
}

export function findAllXml(el: XmlElement, name: string): XmlElement[] {
  const out: XmlElement[] = [];
  const stack: XmlNode[] = [...el.children].reverse();
  while (stack.length) {
    const n = stack.pop()!;
    if (typeof n === 'string') continue;
    if (n.name === name) out.push(n);
    for (let i = n.children.length - 1; i >= 0; i -= 1) stack.push(n.children[i]!);
  }
  return out;
}

export function xmlText(el: XmlNode): string {
  if (typeof el === 'string') return el;
  return el.children.map(xmlText).join('');
}
