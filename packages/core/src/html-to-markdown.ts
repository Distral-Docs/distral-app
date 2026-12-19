/**
 * HTML (Confluence / Notion exports) to GFM Markdown, for import.
 *
 * The input is read once by a small tokenizer into an element tree, and the
 * tree is written out as Markdown. Nothing here backtracks, so a crafted
 * upload (thousands of unclosed tags, a never-ending comment) takes time in
 * proportion to its size. Entities are decoded exactly once, while reading;
 * text that would read as HTML in Markdown (`<`, `>`, `&lt;`) is escaped
 * again on the way out, and code keeps its characters as they are.
 */

interface ElementNode {
  type: 'element';
  name: string;
  attrs: Map<string, string>;
  children: HtmlNode[];
}

interface TextNode {
  type: 'text';
  text: string;
}

type HtmlNode = ElementNode | TextNode;

const VOID_ELEMENTS = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr',
]);

/** Elements whose content is raw text up to the matching end tag. */
const RAW_TEXT_ELEMENTS = new Set(['script', 'style', 'textarea', 'title', 'xmp', 'noscript']);

/** Elements left out of the Markdown together with everything inside them. */
const DROPPED_ELEMENTS = new Set([
  'script', 'style', 'head', 'title', 'noscript', 'template', 'nav', 'header', 'footer', 'aside', 'iframe', 'object', 'svg',
]);

/** Deeper nesting is flattened into the element at this depth. */
const MAX_DEPTH = 200;

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
  ndash: '–', mdash: '—', hellip: '…', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”',
  laquo: '«', raquo: '»', bull: '•', middot: '·', copy: '©', reg: '®', trade: '™',
  times: '×', divide: '÷', deg: '°', euro: '€', pound: '£', yen: '¥', cent: '¢', sect: '§', para: '¶',
  rarr: '→', larr: '←', uarr: '↑', darr: '↓', harr: '↔', check: '✓', zwj: '\u200d', zwnj: '\u200c', shy: '',
};

function isAsciiLetter(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

function isHtmlSpace(ch: string | undefined): boolean {
  return ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\f';
}

/** Decodes character references in one pass. Unknown names are left as written. */
export function decodeHtmlEntities(input: string): string {
  if (!input.includes('&')) return input;
  let out = '';
  let i = 0;
  while (i < input.length) {
    const amp = input.indexOf('&', i);
    if (amp === -1) break;
    out += input.slice(i, amp);
    // Character references are short: look at most 32 characters ahead, so this stays linear.
    let semi = -1;
    for (let k = amp + 1; k < input.length && k <= amp + 32; k += 1) {
      const ch = input[k];
      if (ch === ';') {
        semi = k;
        break;
      }
      if (ch === '&' || ch === '<') break;
    }
    const name = semi !== -1 ? input.slice(amp + 1, semi) : null;
    let decoded: string | null = null;
    if (name) {
      if (/^#[0-9]{1,7}$/.test(name)) decoded = codePoint(Number.parseInt(name.slice(1), 10));
      else if (/^#[xX][0-9a-fA-F]{1,6}$/.test(name)) decoded = codePoint(Number.parseInt(name.slice(2), 16));
      else decoded = Object.hasOwn(NAMED_ENTITIES, name) ? NAMED_ENTITIES[name]! : null;
    }
    if (decoded === null) {
      out += '&';
      i = amp + 1;
    } else {
      out += decoded;
      i = semi + 1;
    }
  }
  return out + input.slice(i);
}

function codePoint(n: number): string {
  if (!Number.isFinite(n) || n <= 0 || n > 0x10ffff || (n >= 0xd800 && n <= 0xdfff)) return '\ufffd';
  return String.fromCodePoint(n);
}

/** True when `html` at `at` starts `</name` followed by a delimiter, ignoring case. */
function startsEndTag(html: string, at: number, name: string): boolean {
  if (html[at] !== '<' || html[at + 1] !== '/') return false;
  for (let k = 0; k < name.length; k += 1) {
    if (html[at + 2 + k]?.toLowerCase() !== name[k]) return false;
  }
  const after = html[at + 2 + name.length];
  return after === undefined || after === '>' || after === '/' || isHtmlSpace(after);
}

interface ParsedTag {
  name: string;
  attrs: Map<string, string>;
  selfClosing: boolean;
  end: number;
}

/** Reads a start tag at `at` (`<` followed by a letter). */
function readStartTag(html: string, at: number): ParsedTag {
  let i = at + 1;
  const nameStart = i;
  while (i < html.length && !isHtmlSpace(html[i]) && html[i] !== '>' && html[i] !== '/') i += 1;
  const name = html.slice(nameStart, i).toLowerCase();
  const attrs = new Map<string, string>();
  let selfClosing = false;
  while (i < html.length) {
    while (isHtmlSpace(html[i])) i += 1;
    if (i >= html.length) break;
    if (html[i] === '>') {
      i += 1;
      return { name, attrs, selfClosing, end: i };
    }
    if (html[i] === '/') {
      selfClosing = html[i + 1] === '>';
      i += 1;
      continue;
    }
    const attrStart = i;
    while (i < html.length && !isHtmlSpace(html[i]) && html[i] !== '>' && html[i] !== '/' && html[i] !== '=') i += 1;
    if (i === attrStart) i += 1; // a stray `=`: skip it
    const attrName = html.slice(attrStart, i).toLowerCase();
    while (isHtmlSpace(html[i])) i += 1;
    let value = '';
    if (html[i] === '=') {
      i += 1;
      while (isHtmlSpace(html[i])) i += 1;
      const quote = html[i];
      if (quote === '"' || quote === "'") {
        const close = html.indexOf(quote, i + 1);
        const valueEnd = close === -1 ? html.length : close;
        value = html.slice(i + 1, valueEnd);
        i = valueEnd + 1;
      } else {
        const valueStart = i;
        while (i < html.length && !isHtmlSpace(html[i]) && html[i] !== '>') i += 1;
        value = html.slice(valueStart, i);
      }
    }
    if (attrName && !attrs.has(attrName)) attrs.set(attrName, decodeHtmlEntities(value));
  }
  return { name, attrs, selfClosing, end: html.length };
}

/** An open `<p>` closes when one of these starts. */
const CLOSES_P = new Set([
  'address', 'article', 'aside', 'blockquote', 'div', 'dl', 'fieldset', 'figure', 'footer', 'form', 'h1', 'h2', 'h3',
  'h4', 'h5', 'h6', 'header', 'hr', 'main', 'nav', 'ol', 'p', 'pre', 'section', 'table', 'ul',
]);

/** Builds the element tree. Every character is looked at a bounded number of times. */
export function parseHtml(html: string): ElementNode {
  const root: ElementNode = { type: 'element', name: '#root', attrs: new Map(), children: [] };
  const stack: ElementNode[] = [root];
  const openCount = new Map<string, number>();
  const current = () => stack[stack.length - 1]!;

  const pushText = (text: string) => {
    if (!text) return;
    const parent = current();
    const last = parent.children[parent.children.length - 1];
    if (last?.type === 'text') last.text += text;
    else parent.children.push({ type: 'text', text });
  };
  const pop = () => {
    const node = stack.pop()!;
    openCount.set(node.name, (openCount.get(node.name) ?? 1) - 1);
  };
  const closeElement = (name: string) => {
    if (!openCount.get(name)) return;
    // Each element is pushed once and popped once, so this loop is linear overall.
    while (stack.length > 1) {
      const top = current().name;
      pop();
      if (top === name) return;
    }
  };
  /** Closes `name` if it is open above the nearest of `scope` (e.g. a `<li>` inside its own list). */
  const closeInScope = (name: string, scope: string[]) => {
    if (!openCount.get(name)) return;
    for (let k = stack.length - 1; k > 0; k -= 1) {
      const n = stack[k]!.name;
      if (n === name) {
        closeElement(name);
        return;
      }
      if (scope.includes(n)) return;
    }
  };

  let i = 0;
  while (i < html.length) {
    const lt = html.indexOf('<', i);
    if (lt === -1) {
      pushText(decodeHtmlEntities(html.slice(i)));
      break;
    }
    if (lt > i) pushText(decodeHtmlEntities(html.slice(i, lt)));
    i = lt;
    const next = html.charCodeAt(i + 1);

    if (html.startsWith('<!--', i)) {
      const close = html.indexOf('-->', i + 4);
      i = close === -1 ? html.length : close + 3;
      continue;
    }
    if (html[i + 1] === '!' || html[i + 1] === '?') {
      // Doctype, CDATA or processing instruction: skipped.
      const close = html.indexOf('>', i + 2);
      i = close === -1 ? html.length : close + 1;
      continue;
    }
    if (html[i + 1] === '/' && isAsciiLetter(html.charCodeAt(i + 2))) {
      const close = html.indexOf('>', i + 2);
      let nameEnd = i + 2;
      while (nameEnd < html.length && !isHtmlSpace(html[nameEnd]) && html[nameEnd] !== '>' && html[nameEnd] !== '/') {
        nameEnd += 1;
      }
      closeElement(html.slice(i + 2, nameEnd).toLowerCase());
      i = close === -1 ? html.length : close + 1;
      continue;
    }
    if (!isAsciiLetter(next)) {
      pushText('<');
      i += 1;
      continue;
    }

    const tag = readStartTag(html, i);
    i = tag.end;
    const { name } = tag;

    if (RAW_TEXT_ELEMENTS.has(name)) {
      // Content runs to the matching end tag (or the end of the input) and is never parsed as tags.
      let close = i;
      for (;;) {
        close = html.indexOf('</', close);
        if (close === -1 || startsEndTag(html, close, name)) break;
        close += 2;
      }
      const contentEnd = close === -1 ? html.length : close;
      if (!DROPPED_ELEMENTS.has(name)) {
        current().children.push({
          type: 'element',
          name,
          attrs: tag.attrs,
          children: [{ type: 'text', text: decodeHtmlEntities(html.slice(i, contentEnd)) }],
        });
      }
      const gt = close === -1 ? -1 : html.indexOf('>', close);
      i = gt === -1 ? html.length : gt + 1;
      continue;
    }

    if (CLOSES_P.has(name)) closeInScope('p', ['table', 'td', 'th', 'li', 'blockquote', 'button']);
    if (name === 'li') closeInScope('li', ['ul', 'ol']);
    if (name === 'td' || name === 'th') {
      closeInScope('td', ['tr', 'table']);
      closeInScope('th', ['tr', 'table']);
    }
    if (name === 'tr') closeInScope('tr', ['table']);

    const node: ElementNode = { type: 'element', name, attrs: tag.attrs, children: [] };
    current().children.push(node);
    if (!VOID_ELEMENTS.has(name) && !tag.selfClosing && stack.length < MAX_DEPTH) {
      stack.push(node);
      openCount.set(name, (openCount.get(name) ?? 0) + 1);
    }
  }
  return root;
}

// ---------------------------------------------------------------------------
// Markdown output

/** Text of a subtree, whitespace kept, for code. Iterative, so deep trees are fine. */
function rawText(node: HtmlNode): string {
  if (node.type === 'text') return node.text;
  let out = '';
  const todo: HtmlNode[] = [...node.children].reverse();
  while (todo.length > 0) {
    const n = todo.pop()!;
    if (n.type === 'text') out += n.text;
    else if (n.name === 'br') out += '\n';
    else if (!DROPPED_ELEMENTS.has(n.name)) for (let k = n.children.length - 1; k >= 0; k -= 1) todo.push(n.children[k]!);
  }
  return out;
}

function collapseSpace(text: string): string {
  return text.replace(/[ \t\n\r\f]+/g, ' ');
}

/** Prose text: characters Markdown would read as HTML or as an entity are escaped. */
function escapeProse(text: string): string {
  return text
    .replace(/&(?=#?[0-9A-Za-z]+;)/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function hasAttrValue(node: ElementNode, pattern: RegExp): boolean {
  for (const [k, v] of node.attrs) if (pattern.test(k) || pattern.test(v)) return true;
  return false;
}

function someDescendant(node: ElementNode, test: (n: ElementNode) => boolean): boolean {
  const todo: HtmlNode[] = [...node.children];
  while (todo.length > 0) {
    const n = todo.pop()!;
    if (n.type !== 'element') continue;
    if (test(n)) return true;
    todo.push(...n.children);
  }
  return false;
}

const HEADINGS: Record<string, number> = { h1: 1, h2: 2, h3: 3, h4: 4, h5: 5, h6: 6 };

/** Inline Markdown for a run of nodes (paragraph, heading, list item or table cell content). */
function renderInline(nodes: HtmlNode[], indent: string): string {
  let out = '';
  for (const n of nodes) {
    if (n.type === 'text') {
      out += escapeProse(collapseSpace(n.text));
      continue;
    }
    if (DROPPED_ELEMENTS.has(n.name)) continue;
    switch (n.name) {
      case 'br':
        out += '\n';
        break;
      case 'strong':
      case 'b': {
        const t = escapeProse(collapseSpace(rawText(n)).trim());
        if (t) out += `**${t}**`;
        break;
      }
      case 'em':
      case 'i': {
        const t = escapeProse(collapseSpace(rawText(n)).trim());
        if (t) out += `*${t}*`;
        break;
      }
      case 'code': {
        const t = rawText(n)
          .split('\n')
          .map((l) => l.trim())
          .join(' ')
          .trim();
        if (t) out += t.includes('`') ? `\`\` ${t} \`\`` : `\`${t}\``;
        break;
      }
      case 'a': {
        const href = n.attrs.get('href');
        const label = escapeProse(collapseSpace(rawText(n)).trim());
        if (href) out += `[${label || href}](${href})`;
        else out += label;
        break;
      }
      case 'ul':
      case 'ol':
        out += `\n${renderList(n, `${indent}  `)}`;
        break;
      case 'img':
        break;
      default:
        out += renderInline(n.children, indent);
    }
  }
  return out;
}

/** Trims each line; a nested list's indentation is kept. */
function tidyInline(text: string): string {
  return text
    .split('\n')
    .map((line) => {
      const trimmed = line.trim();
      return /^[-0-9]/.test(trimmed) && line.startsWith('  ') ? line.trimEnd() : trimmed;
    })
    .join('\n')
    .trim();
}

function renderList(list: ElementNode, indent: string): string {
  const ordered = list.name === 'ol';
  const taskList = hasAttrValue(list, /task-list/i) || someDescendant(list, (n) => hasAttrValue(n, /task-list/i));
  const lines: string[] = [];
  let idx = 1;
  for (const li of list.children) {
    if (li.type !== 'element' || li.name !== 'li') continue;
    const text = tidyInline(renderInline(li.children, indent));
    if (ordered) {
      lines.push(`${indent}${idx}. ${text}`);
      idx += 1;
    } else {
      const checked =
        li.attrs.get('data-task-state') === 'complete' ||
        li.attrs.has('checked') ||
        someDescendant(li, (n) => n.name === 'input' && n.attrs.has('checked'));
      const box = checked ? '[x] ' : taskList ? '[ ] ' : '';
      lines.push(`${indent}- ${box}${text}`);
    }
  }
  return lines.join('\n');
}

function renderTable(table: ElementNode): string {
  const rows: string[][] = [];
  // Rows of this table only, not of tables nested in its cells.
  const todo: HtmlNode[] = [...table.children].reverse();
  while (todo.length > 0) {
    const n = todo.pop()!;
    if (n.type !== 'element' || n.name === 'table') continue;
    if (n.name === 'tr') {
      const cells: string[] = [];
      for (const c of n.children) {
        if (c.type !== 'element' || (c.name !== 'td' && c.name !== 'th')) continue;
        const text = collapseSpace(renderInline(c.children, '')).trim();
        cells.push(text.replace(/[\\|]/g, '\\$&'));
      }
      if (cells.length > 0) rows.push(cells);
      continue;
    }
    for (let k = n.children.length - 1; k >= 0; k -= 1) todo.push(n.children[k]!);
  }
  if (rows.length === 0) return '';
  const colCount = Math.max(...rows.map((r) => r.length));
  const row = (r: string[]) => `| ${Array.from({ length: colCount }, (_, k) => r[k] ?? '').join(' | ')} |`;
  return [row(rows[0]!), `| ${Array.from({ length: colCount }, () => '---').join(' | ')} |`, ...rows.slice(1).map(row)].join(
    '\n',
  );
}

const INLINE_ELEMENTS = new Set([
  'a', 'abbr', 'b', 'bdi', 'bdo', 'br', 'cite', 'code', 'data', 'dfn', 'em', 'i', 'img', 'kbd', 'label', 'mark', 'q',
  's', 'samp', 'small', 'span', 'strike', 'strong', 'sub', 'sup', 'time', 'u', 'var', 'del', 'ins', 'font',
]);

/** Block-level Markdown for an element's children. */
function renderBlocks(nodes: HtmlNode[]): string[] {
  const blocks: string[] = [];
  let inline: HtmlNode[] = [];
  const flush = () => {
    const text = tidyInline(renderInline(inline, ''));
    if (text) blocks.push(text);
    inline = [];
  };
  for (const n of nodes) {
    if (n.type === 'text' || INLINE_ELEMENTS.has(n.name)) {
      inline.push(n);
      continue;
    }
    if (DROPPED_ELEMENTS.has(n.name)) continue;
    flush();
    const level = HEADINGS[n.name];
    if (level) {
      const text = tidyInline(renderInline(n.children, '')).replace(/\n+/g, ' ');
      if (text) blocks.push(`${'#'.repeat(level)} ${text}`);
    } else if (n.name === 'pre') {
      const code = rawText(n).replace(/^\n/, '').trimEnd();
      const fence = code.includes('```') ? '~~~' : '```';
      blocks.push(`${fence}\n${code}\n${fence}`);
    } else if (n.name === 'table') {
      const table = renderTable(n);
      if (table) blocks.push(table);
    } else if (n.name === 'ul' || n.name === 'ol') {
      const list = renderList(n, '');
      if (list) blocks.push(list);
    } else if (n.name === 'blockquote') {
      const inner = renderBlocks(n.children).join('\n\n');
      if (inner) blocks.push(inner.split('\n').map((l) => (l ? `> ${l}` : '>')).join('\n'));
    } else if (n.name === 'hr') {
      blocks.push('---');
    } else if (n.name === 'p') {
      const text = tidyInline(renderInline(n.children, ''));
      if (text) blocks.push(text);
    } else {
      // div, section, article, body, li outside a list and the like: their children are blocks too.
      blocks.push(...renderBlocks(n.children));
    }
  }
  flush();
  return blocks;
}

/**
 * Deterministic Confluence / Notion HTML export to clean GFM Markdown converter.
 */
export function htmlToCanonicalMarkdown(html: string): string {
  return renderBlocks(parseHtml(html).children).join('\n\n').trim();
}
