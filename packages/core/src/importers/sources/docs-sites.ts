import { parse as parseYaml } from 'yaml';
import type { ImportedExport, ImportIssue, ImportSource } from '../model.js';
import { transformOutsideFences } from '../markdown-scan.js';
import { basename, dirname, resolveRelative, SourceTree } from '../source-tree.js';
import { readMarkdownFolder, type MarkdownFolderOptions } from './markdown.js';

/**
 * Docs sites kept as Markdown in a Git repository: Mintlify, GitBook,
 * Docusaurus and MkDocs. Give the import the repository as a ZIP (GitHub's
 * "Download ZIP" works) or a folder.
 *
 * Each reads like a Markdown folder, plus what makes the site its own:
 *
 * - the navigation file (`docs.json` / `mint.json`, `SUMMARY.md`, `mkdocs.yml`,
 *   `sidebar_position`) sets the order of pages, and in GitBook their parents;
 * - components and admonitions (`<Note>`, `<Tabs>`, `<Card>`, `{% hint %}`,
 *   `:::tip`, `!!! warning`) become quotes, headings and links that Distral
 *   shows; anything else keeps its text and is reported once per kind.
 */

// ---- Shared rewriting -----------------------------------------------------------------------

const CALLOUTS: Record<string, string> = {
  note: 'Note', info: 'Info', tip: 'Tip', warning: 'Warning', caution: 'Caution', danger: 'Danger', check: 'Check',
  success: 'Success', important: 'Important', abstract: 'Summary', summary: 'Summary', question: 'Question',
  failure: 'Failure', bug: 'Bug', example: 'Example', quote: 'Quote', error: 'Error', hint: 'Hint',
};


/** Plain text of a component title: tags removed until none are left, stray brackets escaped. */
function stripTags(text: string): string {
  let out = text;
  let previous: string;
  do {
    previous = out;
    out = out.replace(/<\/?[^<>]*>/g, '');
  } while (out !== previous);
  return out.replace(/</g, '&lt;').replace(/>/g, '&gt;').trim();
}

function calloutHeader(kind: string, title?: string): string {
  const label = CALLOUTS[kind.toLowerCase()] ?? kind.charAt(0).toUpperCase() + kind.slice(1);
  return title && title.trim() && title.trim().toLowerCase() !== kind.toLowerCase() ? `**${label}: ${title.trim()}**` : `**${label}**`;
}

function quote(lines: string[]): string[] {
  return lines.map((l) => (l.trim() ? `> ${l}` : '>'));
}

function dedentBy(lines: string[], amount: number): string[] {
  return lines.map((l) => {
    let n = 0;
    while (n < amount && (l[n] === ' ' || l[n] === '\t')) n += 1;
    return l.slice(n);
  });
}

function minIndent(lines: string[]): number {
  let min = Infinity;
  for (const l of lines) if (l.trim()) min = Math.min(min, l.length - l.trimStart().length);
  return min === Infinity ? 0 : min;
}

function attr(tag: string, names: string): string | undefined {
  for (const name of names.split('|')) {
    const value = oneAttr(tag, name);
    if (value !== undefined) return value;
  }
  return undefined;
}

function oneAttr(tag: string, name: string): string | undefined {
  const m = tag.match(new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|\\{\\s*["'\`]([^"'\`]*)["'\`]\\s*\\})`));
  return m ? (m[1] ?? m[2] ?? m[3]) : undefined;
}

/** A link destination that survives spaces in file names. */
function linkDestination(url: string): string {
  return /[\s()]/.test(url) ? `<${url.replace(/[<>]/g, '')}>` : url;
}

/** MDX module lines and comments that only make sense to the site's build. */
function stripMdxSyntax(markdown: string): string {
  return transformOutsideFences(markdown, (text) =>
    text
      .replace(/^import\s[\s\S]*?\sfrom\s+['"][^'"\n]+['"];?[ \t]*$/gm, '')
      .replace(/^import\s+['"][^'"\n]+['"];?[ \t]*$/gm, '')
      .replace(/^export\s+(?:const|let|default|function)\s[^\n]*$/gm, '')
      .replace(/\{\/\*[\s\S]*?\*\/\}/g, '')
      .replace(/<img\s+([^>]*?)\/?>/gi, (_m, attrs: string) => {
        const src = attr(attrs, 'src');
        return src ? `![${attr(attrs, 'alt') ?? ''}](${linkDestination(src)})` : '';
      })
      .replace(/<br\s*\/?>/gi, '  \n'),
  );
}

type ComponentRule =
  | { kind: 'callout'; label: string }
  | { kind: 'titled'; attr: string; heading?: number }
  | { kind: 'card' }
  | { kind: 'unwrap' }
  | { kind: 'drop' };

const MDX_COMPONENTS: Record<string, ComponentRule> = {
  Note: { kind: 'callout', label: 'note' },
  Info: { kind: 'callout', label: 'info' },
  Tip: { kind: 'callout', label: 'tip' },
  Warning: { kind: 'callout', label: 'warning' },
  Check: { kind: 'callout', label: 'check' },
  Danger: { kind: 'callout', label: 'danger' },
  Callout: { kind: 'callout', label: 'note' },
  Admonition: { kind: 'callout', label: 'note' },
  Tab: { kind: 'titled', attr: 'title' },
  TabItem: { kind: 'titled', attr: 'label' },
  Step: { kind: 'titled', attr: 'title', heading: 3 },
  Accordion: { kind: 'titled', attr: 'title' },
  Expandable: { kind: 'titled', attr: 'title' },
  Update: { kind: 'titled', attr: 'label', heading: 2 },
  ParamField: { kind: 'titled', attr: 'body|path|query|header' },
  ResponseField: { kind: 'titled', attr: 'name' },
  Card: { kind: 'card' },
  Tabs: { kind: 'unwrap' },
  Steps: { kind: 'unwrap' },
  CardGroup: { kind: 'unwrap' },
  Columns: { kind: 'unwrap' },
  CodeGroup: { kind: 'unwrap' },
  AccordionGroup: { kind: 'unwrap' },
  Frame: { kind: 'unwrap' },
  RequestExample: { kind: 'unwrap' },
  ResponseExample: { kind: 'unwrap' },
  details: { kind: 'unwrap' },
  summary: { kind: 'titled', attr: '' },
  Snippet: { kind: 'drop' },
  Icon: { kind: 'drop' },
  Tooltip: { kind: 'unwrap' },
  DocCardList: { kind: 'drop' },
};

const OPEN_TAG = /^(\s*)<([A-Za-z][\w.]*)((?:\s+[^>]*?)?)\s*(\/?)>\s*$/;
const CLOSE_TAG = /^(\s*)<\/([A-Za-z][\w.]*)\s*>\s*$/;

/**
 * Rewrites MDX components that stand on lines of their own. Their content keeps
 * its Markdown (code blocks included), dedented so it doesn't turn into code.
 */
export function rewriteMdxComponents(markdown: string, path: string, issues: ImportIssue[]): string {
  const unknown = new Set<string>();
  const lines = stripMdxSyntax(markdown).split('\n');
  const out: string[] = [];
  interface Frame {
    name: string;
    rule: ComponentRule | null;
    content: string[];
    tag: string;
  }
  const stack: Frame[] = [];
  const emit = (text: string[]) => {
    if (stack.length) stack.at(-1)!.content.push(...text);
    else out.push(...text);
  };
  const inline = (line: string): string =>
    // One-line uses: <Note>Short text</Note>, <Card title="X" href="/y" />, <Icon icon="x" />.
    line
      .replace(/<(\w+)((?:\s+[^>]*?)?)\s*>(.*?)<\/\1>/g, (m, name: string, attrs: string, inner: string) => {
        const rule = MDX_COMPONENTS[name];
        if (!rule) return /^[A-Z]/.test(name) ? (unknown.add(name), inner) : m;
        if (rule.kind === 'callout') return `${calloutHeader(rule.label)} ${inner}`;
        if (rule.kind === 'card') return cardLine(attrs, inner);
        if (rule.kind === 'drop') return '';
        return inner;
      })
      .replace(/<(\w+)((?:\s+[^>]*?)?)\s*\/>/g, (m, name: string, attrs: string) => {
        const rule = MDX_COMPONENTS[name];
        if (rule?.kind === 'card') return cardLine(attrs, '');
        if (rule || /^[A-Z]/.test(name)) {
          if (!rule) unknown.add(name);
          return '';
        }
        return m;
      });

  let fence: string | null = null;
  for (const line of lines) {
    const fenceMatch = line.match(/^\s*(`{3,}|~{3,})/);
    if (fence) {
      emit([line]);
      if (fenceMatch && fenceMatch[1]![0] === fence[0] && fenceMatch[1]!.length >= fence.length) fence = null;
      continue;
    }
    if (fenceMatch) {
      fence = fenceMatch[1]!;
      emit([line]);
      continue;
    }
    const open = line.match(OPEN_TAG);
    if (open && (MDX_COMPONENTS[open[2]!] || /^[A-Z]/.test(open[2]!))) {
      const name = open[2]!;
      const rule = MDX_COMPONENTS[name] ?? null;
      if (!rule) unknown.add(name);
      if (open[4] === '/') {
        if (rule?.kind === 'card') emit([cardLine(open[3] ?? '', '')]);
        continue;
      }
      stack.push({ name, rule, content: [], tag: open[3] ?? '' });
      continue;
    }
    const close = line.match(CLOSE_TAG);
    if (close && stack.length && stack.at(-1)!.name === close[2]) {
      const frame = stack.pop()!;
      const body = dedentBy(frame.content, minIndent(frame.content));
      while (body.length && !body[0]!.trim()) body.shift();
      while (body.length && !body.at(-1)!.trim()) body.pop();
      const rule = frame.rule;
      let result: string[];
      if (!rule || rule.kind === 'unwrap') result = ['', ...body, ''];
      else if (rule.kind === 'drop') result = [];
      else if (rule.kind === 'callout') result = ['', ...quote([calloutHeader(attr(frame.tag, 'type') ?? rule.label, attr(frame.tag, 'title')), '', ...body]), ''];
      else if (rule.kind === 'card') result = ['', cardLine(frame.tag, body.join(' ').trim()), ''];
      else {
        const title = rule.attr ? attr(frame.tag, rule.attr) : body.shift();
        const head = title ? (rule.heading ? `${'#'.repeat(rule.heading)} ${title}` : `**${stripTags(title)}**`) : '';
        result = ['', ...(head ? [head, ''] : []), ...body, ''];
      }
      emit(result);
      continue;
    }
    emit([inline(line)]);
  }
  // Unclosed components: keep what they held.
  while (stack.length) {
    const frame = stack.pop()!;
    emit(frame.content);
  }
  if (unknown.size) {
    issues.push({
      kind: 'warning',
      sourcePath: path,
      message: `Site components without a Distral equivalent (${[...unknown].sort().join(', ')}) were removed; their text was kept.`,
    });
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n');
}

function cardLine(attrs: string, inner: string): string {
  const title = attr(attrs, 'title') ?? 'Link';
  const href = attr(attrs, 'href');
  const text = inner.replace(/\s+/g, ' ').trim();
  return `- ${href ? `[${title}](${href})` : `**${title}**`}${text ? `: ${text}` : ''}`;
}

/** Docusaurus admonitions: `:::tip[Title]` or `:::tip Title` up to a line of `:::`. */
export function rewriteColonAdmonitions(markdown: string): string {
  const lines = markdown.split('\n');
  const out: string[] = [];
  const stack: Array<{ colons: number; header: string; body: string[] }> = [];
  let fence: string | null = null;
  const emit = (l: string[]) => (stack.length ? stack.at(-1)!.body.push(...l) : out.push(...l));
  for (const line of lines) {
    const fenceMatch = line.match(/^\s*(`{3,}|~{3,})/);
    if (fence) {
      emit([line]);
      if (fenceMatch && fenceMatch[1]![0] === fence[0] && fenceMatch[1]!.length >= fence.length) fence = null;
      continue;
    }
    if (fenceMatch) {
      fence = fenceMatch[1]!;
      emit([line]);
      continue;
    }
    const open = line.match(/^\s*(:{3,})(\w+)(?:\[([^\]]*)\]|[ \t]+(.+?))?\s*$/);
    if (open) {
      stack.push({ colons: open[1]!.length, header: calloutHeader(open[2]!, open[3] ?? open[4]), body: [] });
      continue;
    }
    const close = line.match(/^\s*(:{3,})\s*$/);
    if (close && stack.length && close[1]!.length >= stack.at(-1)!.colons) {
      const frame = stack.pop()!;
      emit(['', ...quote([frame.header, '', ...frame.body.filter((l, i, a) => l.trim() || (i > 0 && i < a.length - 1))]), '']);
      continue;
    }
    emit([line]);
  }
  while (stack.length) {
    const frame = stack.pop()!;
    emit(frame.body);
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n');
}

/** MkDocs (Material) admonitions and tabs: `!!! note "Title"`, `??? tip`, `=== "Tab"`, each with a 4-space indented body. */
export function rewriteIndentedAdmonitions(markdown: string): string {
  const lines = markdown.split('\n');
  const out: string[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    const adm = line.match(/^(\s*)(!!!|\?\?\?\+?)\s+(\w+)(?:\s+"([^"]*)")?\s*$/);
    const tab = line.match(/^(\s*)===\+?\s+"([^"]*)"\s*$/);
    if (!adm && !tab) {
      out.push(line);
      i += 1;
      continue;
    }
    const indent = (adm ?? tab)![1]!.length;
    const body: string[] = [];
    i += 1;
    while (i < lines.length && (!lines[i]!.trim() || lines[i]!.length - lines[i]!.trimStart().length > indent)) {
      body.push(lines[i]!);
      i += 1;
    }
    while (body.length && !body.at(-1)!.trim()) body.pop();
    const inner = rewriteIndentedAdmonitions(dedentBy(body, indent + 4).join('\n')).split('\n');
    while (inner.length && !inner[0]!.trim()) inner.shift();
    const pad = ' '.repeat(indent);
    if (adm) out.push('', ...quote([calloutHeader(adm[3]!, adm[4]), '', ...inner]).map((l) => pad + l), '');
    else out.push('', `${pad}**${tab![2]}**`, '', ...inner.map((l) => (l ? pad + l : l)), '');
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n');
}

/** GitBook's `{% ... %}` blocks. */
export function rewriteGitbookBlocks(markdown: string, path: string, issues: ImportIssue[]): string {
  const unknown = new Set<string>();
  let text = transformOutsideFences(markdown, (chunk) =>
    chunk
      .replace(/\{%\s*hint\s+style="(\w+)"\s*%\}([\s\S]*?)\{%\s*endhint\s*%\}/g, (_m, style: string, inner: string) =>
        `\n${quote([calloutHeader(style), '', ...inner.trim().split('\n')]).join('\n')}\n`,
      )
      .replace(/\{%\s*tab\s+title="([^"]*)"\s*%\}/g, '\n**$1**\n')
      .replace(/\{%\s*(?:endtab|tabs|endtabs|endcontent-ref|endcode|endswagger|stepper|endstepper|step|endstep|columns|endcolumns|column|endcolumn)\s*%\}/g, '')
      .replace(/\{%\s*content-ref\s+url="[^"]*"\s*%\}/g, '')
      .replace(/\{%\s*code\b[^%]*%\}/g, '')
      .replace(/\{%\s*embed\s+url="([^"]+)"\s*%\}(?:([\s\S]*?)\{%\s*endembed\s*%\})?/g, (_m, url: string, caption?: string) =>
        `[${caption?.trim() || url}](${url})`,
      )
      .replace(/\{%\s*file\s+src="([^"]+)"\s*%\}(?:([\s\S]*?)\{%\s*endfile\s*%\})?/g, (_m, src: string, caption?: string) =>
        `[${caption?.trim() || basename(src)}](${linkDestination(src)})`,
      )
      .replace(/\{%\s*(\w[\w-]*)[^%]*%\}/g, (_m, tag: string) => {
        unknown.add(tag);
        return '';
      })
      .replace(/<figure>\s*<img\s+([^>]*?)\/?>\s*(?:<figcaption>([\s\S]*?)<\/figcaption>)?\s*<\/figure>/g, (_m, attrs: string, caption?: string) => {
        const src = attr(attrs, 'src') ?? '';
        const alt = attr(attrs, 'alt') ?? '';
        const cap = caption?.replace(/<\/?p>/g, '').trim();
        return `![${alt || cap || ''}](${linkDestination(src)})${cap ? `\n\n*${cap}*` : ''}`;
      }),
  );
  text = stripMdxSyntax(text);
  if (unknown.size) {
    issues.push({ kind: 'warning', sourcePath: path, message: `GitBook blocks without a Distral equivalent (${[...unknown].sort().join(', ')}) were removed; their text was kept.` });
  }
  return text.replace(/\n{3,}/g, '\n\n');
}

// ---- Navigation -------------------------------------------------------------------------------

/** Every page path a Mintlify `docs.json` / `mint.json` navigation names, in order. */
export function mintlifyNavPages(config: unknown): string[] {
  const out: string[] = [];
  const walk = (node: unknown) => {
    if (typeof node === 'string') {
      out.push(node);
      return;
    }
    if (Array.isArray(node)) {
      for (const n of node) walk(n);
      return;
    }
    if (node && typeof node === 'object') {
      const obj = node as Record<string, unknown>;
      if (typeof obj.page === 'string') out.push(obj.page);
      for (const key of ['navigation', 'tabs', 'anchors', 'groups', 'pages', 'dropdowns', 'languages', 'versions', 'products', 'menu']) {
        if (key in obj) walk(obj[key]);
      }
    }
  };
  walk((config as Record<string, unknown> | null)?.navigation ?? config);
  return out;
}

/** GitBook `SUMMARY.md`: pages in order, with the page each one sits under. */
export function parseGitbookSummary(summary: string): Array<{ path: string; title: string; parent: string | null }> {
  const out: Array<{ path: string; title: string; parent: string | null }> = [];
  const stack: Array<{ indent: number; path: string }> = [];
  for (const line of summary.split('\n')) {
    const m = line.match(/^(\s*)[*+-]\s+\[([^\]]*)\]\(([^)\s]+)\)/);
    if (!m) continue;
    const indent = m[1]!.replace(/\t/g, '    ').length;
    while (stack.length && stack.at(-1)!.indent >= indent) stack.pop();
    let target = m[3]!.split('#')[0]!;
    try {
      target = decodeURIComponent(target);
    } catch {
      // keep as written
    }
    out.push({ path: target, title: m[2]!.trim(), parent: stack.at(-1)?.path ?? null });
    stack.push({ indent, path: target });
  }
  return out;
}

/** MkDocs `nav`: pages in order, with their nav titles. */
export function mkdocsNavPages(nav: unknown): Array<{ path: string; title?: string }> {
  const out: Array<{ path: string; title?: string }> = [];
  const walk = (node: unknown, title?: string) => {
    if (typeof node === 'string') {
      if (!/^https?:/.test(node)) out.push({ path: node, ...(title ? { title } : {}) });
    } else if (Array.isArray(node)) {
      for (const n of node) walk(n);
    } else if (node && typeof node === 'object') {
      for (const [k, v] of Object.entries(node as Record<string, unknown>)) walk(v, k);
    }
  };
  walk(nav);
  return out;
}

function parseLooseYaml(text: string): unknown {
  // mkdocs.yml may hold Python tags (!!python/name:...) for extensions; they don't matter here.
  return parseYaml(text.replace(/!!python\/[^\s]+/g, '').replace(/!ENV\s*\[?[^\]\n]*\]?/g, '""'), { maxAliasCount: 50, strict: false, uniqueKeys: false });
}

function findFile(tree: SourceTree, names: string[]): string | undefined {
  const hits = tree.files().filter((f) => names.includes(basename(f.path)) && !f.path.split('/').some((s) => s === 'node_modules'));
  return hits.sort((a, b) => a.path.split('/').length - b.path.split('/').length)[0]?.path;
}

function orderFrom(paths: string[], pageRoot: string, tree: SourceTree): Map<string, number> {
  const order = new Map<string, number>();
  paths.forEach((p, i) => {
    const file = findPageFile(tree, resolveRelative(pageRoot, p.replace(/^\/+/, '')) ?? p);
    if (file && !order.has(file)) order.set(file, i);
  });
  return order;
}

function findPageFile(tree: SourceTree, withoutExt: string): string | undefined {
  for (const candidate of [withoutExt, `${withoutExt}.mdx`, `${withoutExt}.md`, `${withoutExt}/index.mdx`, `${withoutExt}/index.md`, `${withoutExt}/README.md`]) {
    const hit = tree.get(candidate);
    if (hit) return hit.path;
  }
  return undefined;
}

// ---- Sources ----------------------------------------------------------------------------------

const REPO_FILES = /^(readme|contributing|changelog|code_of_conduct|license|security)\.mdx?$/i;

export const mintlifySource: ImportSource = {
  id: 'mintlify',
  label: 'Mintlify',
  hint: 'The Git repository of your Mintlify docs, as a ZIP (on GitHub: Code, Download ZIP).',
  detect(input) {
    const { tree } = input.unwrapped();
    const config = findFile(tree, ['docs.json', 'mint.json']);
    if (!config) return 0;
    const text = tree.text(config) ?? '';
    return /mintlify|"navigation"/.test(text) ? 0.96 : 0;
  },
  read(input) {
    const { tree } = input.unwrapped();
    const configPath = findFile(tree, ['docs.json', 'mint.json'])!;
    const pageRoot = dirname(configPath);
    let config: unknown = {};
    try {
      config = JSON.parse(tree.text(configPath) ?? '{}');
    } catch {
      // An unreadable config still leaves the pages.
    }
    const options: MarkdownFolderOptions = {
      source: 'mintlify',
      sourceLabel: 'Mintlify',
      keepWrapper: true,
      pageRoot,
      order: orderFrom(mintlifyNavPages(config), pageRoot, tree),
      transform: rewriteMdxComponents,
    };
    return asSite(readMarkdownFolder(withoutRepoFiles(tree, pageRoot, ['snippets']), options), pageRoot);
  },
};

export const docusaurusSource: ImportSource = {
  id: 'docusaurus',
  label: 'Docusaurus',
  hint: 'The Git repository of your Docusaurus site, as a ZIP. Pages under docs/ are imported.',
  detect(input) {
    const { tree } = input.unwrapped();
    return findFile(tree, ['docusaurus.config.js', 'docusaurus.config.ts', 'docusaurus.config.mjs', 'docusaurus.config.cjs']) ? 0.96 : 0;
  },
  read(input) {
    const { tree } = input.unwrapped();
    const configPath = findFile(tree, ['docusaurus.config.js', 'docusaurus.config.ts', 'docusaurus.config.mjs', 'docusaurus.config.cjs'])!;
    const siteRoot = dirname(configPath);
    const join = (p: string) => (siteRoot ? `${siteRoot}/${p}` : p);
    return asSite(readMarkdownFolder(withoutRepoFiles(tree, join('docs'), []), {
      source: 'docusaurus',
      sourceLabel: 'Docusaurus',
      keepWrapper: true,
      pageRoot: join('docs'),
      assetRoots: [join('static')],
      transform: (md, path, issues) => rewriteMdxComponents(rewriteColonAdmonitions(md), path, issues),
    }), join('docs'));
  },
};

export const mkdocsSource: ImportSource = {
  id: 'mkdocs',
  label: 'MkDocs',
  hint: 'The Git repository with your mkdocs.yml, as a ZIP.',
  detect(input) {
    const { tree } = input.unwrapped();
    return findFile(tree, ['mkdocs.yml', 'mkdocs.yaml']) ? 0.96 : 0;
  },
  read(input) {
    const { tree } = input.unwrapped();
    const configPath = findFile(tree, ['mkdocs.yml', 'mkdocs.yaml'])!;
    let config: Record<string, unknown> = {};
    try {
      config = (parseLooseYaml(tree.text(configPath) ?? '') as Record<string, unknown>) ?? {};
    } catch {
      // Defaults below.
    }
    const docsDir = typeof config.docs_dir === 'string' ? config.docs_dir.replace(/^\.?\/+|\/+$/g, '') : 'docs';
    const pageRoot = resolveRelative(dirname(configPath), docsDir) ?? docsDir;
    const nav = mkdocsNavPages(config.nav);
    const titles = new Map<string, string>();
    for (const n of nav) {
      const file = findPageFile(tree, resolveRelative(pageRoot, n.path) ?? n.path);
      if (file && n.title) titles.set(file, n.title);
    }
    return asSite(readMarkdownFolder(withoutRepoFiles(tree, pageRoot, []), {
      source: 'mkdocs',
      sourceLabel: 'MkDocs',
      keepWrapper: true,
      pageRoot,
      order: orderFrom(nav.map((n) => n.path), pageRoot, tree),
      titles,
      transform: (md) => rewriteIndentedAdmonitions(md),
    }), pageRoot);
  },
};

export const gitbookSource: ImportSource = {
  id: 'gitbook',
  label: 'GitBook',
  hint: 'A GitBook space synced to Git (or exported), as a ZIP: the folder with SUMMARY.md.',
  detect(input) {
    const { tree } = input.unwrapped();
    if (findFile(tree, ['.gitbook.yaml'])) return 0.95;
    return findFile(tree, ['SUMMARY.md']) && tree.files().some((f) => f.path.includes('.gitbook/assets/')) ? 0.95 : 0;
  },
  read(input) {
    const { tree } = input.unwrapped();
    let pageRoot = '';
    let summaryName = 'SUMMARY.md';
    const yamlPath = findFile(tree, ['.gitbook.yaml']);
    if (yamlPath) {
      try {
        const conf = parseLooseYaml(tree.text(yamlPath) ?? '') as { root?: string; structure?: { summary?: string } } | null;
        pageRoot = resolveRelative(dirname(yamlPath), (conf?.root ?? './').replace(/^\.\/?/, '')) ?? dirname(yamlPath);
        if (conf?.structure?.summary) summaryName = conf.structure.summary;
      } catch {
        pageRoot = dirname(yamlPath);
      }
    } else {
      pageRoot = dirname(findFile(tree, ['SUMMARY.md']) ?? '');
    }
    const summaryPath = resolveRelative(pageRoot, summaryName) ?? summaryName;
    const entries = parseGitbookSummary(tree.text(summaryPath) ?? '');
    const order = new Map<string, number>();
    const parents = new Map<string, string>();
    const titles = new Map<string, string>();
    const fileOf = (p: string) => findPageFile(tree, resolveRelative(pageRoot, p) ?? p);
    entries.forEach((e, i) => {
      const file = fileOf(e.path);
      if (!file) return;
      if (!order.has(file)) order.set(file, i);
      titles.set(file, e.title);
      const parent = e.parent ? fileOf(e.parent) : undefined;
      if (parent && parent !== file) parents.set(file, parent);
    });
    const files = tree.files().filter((f) => f.path !== summaryPath);
    const exp = readMarkdownFolder(new SourceTree(files), {
      source: 'gitbook',
      sourceLabel: 'GitBook',
      keepWrapper: true,
      pageRoot,
      order,
      parents,
      titles,
      transform: rewriteGitbookBlocks,
    });
    const site = asSite(exp, pageRoot);
    // GitBook keeps its settings and images in .gitbook/ beside the pages.
    site.consumed = [...(site.consumed ?? []), ...files.map((f) => f.path).filter((p) => /(^|\/)\.gitbook(\.yaml|\/)/.test(p))];
    return site;
  },
};

/**
 * A site's files outside its pages (the build setup, the blog, the config) are
 * not content: they aren't reported as left out, though images there that a
 * page uses are still imported.
 */
function asSite(exp: ImportedExport, pageRoot: string): ImportedExport {
  const consumed = exp.files
    .files()
    .map((f) => f.path)
    .filter(
      (p) =>
        (pageRoot ? !p.startsWith(`${pageRoot}/`) : !p.includes('/') && !/\.(md|mdx)$/i.test(p)) ||
        /(^|\/)_category_\.(json|ya?ml)$/.test(p),
    );
  return { ...exp, consumed: [...(exp.consumed ?? []), ...consumed] };
}

/** The tree without repository files (README, LICENSE...) at the site root and folders that aren't pages. */
function withoutRepoFiles(tree: SourceTree, pageRoot: string, excludedFolders: string[]): SourceTree {
  return new SourceTree(
    tree.files().filter((f) => {
      const rel = pageRoot && f.path.startsWith(`${pageRoot}/`) ? f.path.slice(pageRoot.length + 1) : f.path;
      if (!rel.includes('/') && REPO_FILES.test(rel) && !pageRoot) return false;
      if (excludedFolders.some((d) => rel.startsWith(`${d}/`))) return false;
      return !f.path.split('/').some((seg) => seg === 'node_modules');
    }),
  );
}
