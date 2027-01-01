import { useEffect, useId, useMemo, useRef, useState } from 'react';
import DOMPurify from 'dompurify';
import { Check, Copy, Lock, Maximize2, X } from 'lucide-react';
import { copyText, useNativeDialog, type ThemeMode } from '../ui/platform';
import type { Notify } from './Toast';
import { linkifyWikilinks, renderMarkdownHtml, slugifyHeading } from '../ui/markdown-render';
import { diagramSvgPurifyConfig, htmlToPlainText } from '../ui/html-text';
import { parseLocation } from '../ui/routes';
import { taskItems } from '../ui/task-items';
import { BASE_PATH, withBase } from '../ui/base-path';
import { useModeCopy } from './DeveloperMode';
import { isFenceClose, matchFenceOpen } from '../ui/markdown-blocks';
import { findBlock, useExtensionBlocks } from '../ui/extension-blocks';
import { ExtensionBlockFrame } from './ExtensionBlockFrame';
import { OpenApiReferenceBlock } from './OpenApiReferenceBlock';

let lastMermaidTheme: ThemeMode | null = null;
let renderSequence = 0;

async function ensureMermaid(theme: ThemeMode) {
  const mod = await import('mermaid');
  const mermaid = mod.default;
  if (lastMermaidTheme !== theme) {
    mermaid.initialize({
      startOnLoad: false,
      theme: 'base',
      securityLevel: 'strict',
      // Flat nodes with the app's own corner radius; the base theme adds a hard drop shadow.
      themeCSS:
        '.node rect, .cluster rect { rx: 6px; ry: 6px; } .node rect, .node circle, .node ellipse, .node polygon, .node path { filter: none !important; }',
      fontFamily: '"Geist Variable", "Geist", -apple-system, BlinkMacSystemFont, sans-serif',
      themeVariables:
        theme === 'dark'
          ? {
              useGradient: false,
              background: '#1E1E21',
              primaryColor: '#27272A',
              primaryTextColor: '#EDEDEF',
              primaryBorderColor: '#4A4A50',
              lineColor: '#A9A9B0',
              secondaryColor: '#221C38',
              secondaryTextColor: '#D9CFFF',
              tertiaryColor: '#232326',
              edgeLabelBackground: '#1E1E21',
              fontSize: '13px',
            }
          : {
              useGradient: false,
              background: '#FFFFFF',
              primaryColor: '#FFFFFF',
              primaryTextColor: '#1B1B1E',
              primaryBorderColor: '#C4C4CA',
              lineColor: '#67676F',
              secondaryColor: '#F1ECFF',
              secondaryTextColor: '#4824B3',
              tertiaryColor: '#F4F4F5',
              edgeLabelBackground: '#FFFFFF',
              fontSize: '13px',
            },
    });
    lastMermaidTheme = theme;
  }
  return mermaid;
}

export interface TocHeading {
  id: string;
  level: 2 | 3;
  text: string;
}

/**
 * Strips a redundant leading `# H1` when the page already renders its canonical frontmatter title.
 */
export function stripLeadingMatchingH1(markdown: string, pageTitle?: string): string {
  if (!pageTitle) return markdown;
  const trimmed = markdown.replace(/^\s+/, '');
  const match = trimmed.match(/^#\s+(.+?)\r?\n([\s\S]*)$/);
  if (!match) return markdown;
  return match[2]!.replace(/^\r?\n+/, '');
}

export function extractHeadings(markdown: string, pageTitle?: string): TocHeading[] {
  const clean = stripLeadingMatchingH1(markdown, pageTitle);
  const lines = clean.split(/\r?\n/);
  const headings: TocHeading[] = [];
  const counts = new Map<string, number>();
  let fence: string | null = null;

  for (const line of lines) {
    if (fence) {
      if (isFenceClose(line, fence)) fence = null;
      continue;
    }
    const open = matchFenceOpen(line);
    if (open) {
      fence = open.fence;
      continue;
    }
    const m = line.match(/^(#{2,3})\s+(.+?)\s*$/);
    if (!m) continue;
    const level = m[1]!.length as 2 | 3;
    const text = htmlToPlainText(m[2]!.trim());
    const base = slugifyHeading(text);
    const n = (counts.get(base) ?? 0) + 1;
    counts.set(base, n);
    const id = n === 1 ? base : `${base}-${n}`;
    headings.push({ id, level, text });
  }
  return headings;
}

function CodeBlock({
  language,
  code,
  onNotify,
}: {
  language: string;
  code: string;
  onNotify?: Notify;
}) {
  const [copied, setCopied] = useState(false);

  async function copyCode() {
    const ok = await copyText(code);
    setCopied(ok);
    if (!ok) return onNotify?.('Could not copy. Select the code and copy it manually.', 'error');
    onNotify?.('Code copied');
    setTimeout(() => setCopied(false), 1600);
  }

  return (
    <div className="my-5 rounded-lg border border-[var(--code-border)] bg-[var(--code-bg)] overflow-hidden">
      <div className="flex items-center justify-between pl-4 pr-2 pt-2 bg-[var(--code-header-bg)] text-2xs">
        <span className="font-mono text-[var(--ink-muted)]">{language || 'text'}</span>
        <button
          type="button"
          onClick={copyCode}
          className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-sm text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] transition cursor-pointer"
        >
          {copied ? (
            <>
              <Check className="w-3 h-3 text-[var(--status-green)]" aria-hidden="true" />
              <span>Copied</span>
            </>
          ) : (
            <>
              <Copy className="w-3 h-3" aria-hidden="true" />
              <span>Copy</span>
            </>
          )}
        </button>
      </div>
      <pre className="!my-0 !border-0 !rounded-none !bg-transparent px-4 pt-1.5 pb-4 overflow-x-auto text-sm font-mono text-[var(--code-ink)] leading-relaxed app-scroll">
        <code>{code}</code>
      </pre>
    </div>
  );
}

function MermaidBlock({
  chart,
  theme,
  onNotify,
}: {
  chart: string;
  theme: ThemeMode;
  onNotify?: Notify;
}) {
  const idBase = useId().replace(/:/g, '_');
  const containerRef = useRef<HTMLDivElement>(null);
  const lightboxRef = useRef<HTMLDialogElement>(null);
  const [svgMarkup, setSvgMarkup] = useState<string>('');
  const [error, setError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(false);

  useNativeDialog(lightboxRef, expanded, () => setExpanded(false));

  useEffect(() => {
    let cancelled = false;
    renderSequence += 1;
    const renderId = `mmd_${idBase}_${renderSequence}`;
    (async () => {
      try {
        const mermaid = await ensureMermaid(theme);
        await mermaid.parse(chart);
        const target = containerRef.current;
        if (!target || cancelled) return;
        const { svg } = await mermaid.render(renderId, chart, target);
        if (!cancelled) {
          setSvgMarkup(DOMPurify.sanitize(svg, diagramSvgPurifyConfig()));
          setError(null);
        }
      } catch (err) {
        document.getElementById(`d${renderId}`)?.remove();
        document.getElementById(renderId)?.remove();
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Diagram render error');
        }
      }
    })();
    return () => {
      cancelled = true;
      document.getElementById(`d${renderId}`)?.remove();
      document.getElementById(renderId)?.remove();
    };
  }, [chart, idBase, theme]);

  if (error) {
    return (
      <div className="my-5 p-4 rounded-lg border border-[var(--status-red-border)] bg-[var(--status-red-bg)] text-xs text-[var(--status-red)]">
        <div className="font-semibold mb-2">Diagram syntax could not be rendered</div>
        <pre className="!my-0 text-2xs bg-[var(--bg-card)] text-[var(--ink-primary)] p-3 rounded-sm border border-[var(--border-subtle)] overflow-x-auto">
          {chart}
        </pre>
      </div>
    );
  }

  return (
    <>
      <figure className="group relative my-6 p-4 sm:p-6 bg-[var(--bg-card)] border border-[var(--border-subtle)] rounded-lg overflow-x-auto">
        <div className="absolute top-2.5 right-2.5 z-10 flex items-center gap-1 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity">
          <button
            type="button"
            onClick={async () => {
              if (!await copyText(chart)) return onNotify?.('Could not copy the diagram source. Check clipboard access.', 'error');
              onNotify?.('Mermaid source copied');
            }}
            className="inline-flex items-center gap-1 px-2 py-1 text-2xs font-medium rounded-sm bg-[var(--bg-subtle)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] border border-[var(--border-subtle)] cursor-pointer"
          >
            <Copy className="w-3 h-3" aria-hidden="true" />
            <span>Copy</span>
          </button>
          <button
            type="button"
            onClick={() => setExpanded(true)}
            aria-label="Expand diagram"
            title="Expand diagram"
            className="p-1.5 rounded-sm bg-[var(--bg-subtle)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] border border-[var(--border-subtle)] cursor-pointer"
          >
            <Maximize2 className="w-3 h-3" aria-hidden="true" />
          </button>
        </div>

        <div
          ref={containerRef}
          className="w-full flex justify-center [&>svg]:w-full [&>svg]:h-auto [&>svg]:max-w-full"
          dangerouslySetInnerHTML={svgMarkup ? { __html: svgMarkup } : undefined}
        />
      </figure>

      <dialog
        ref={lightboxRef}
        {...({ closedby: 'any' } as Record<string, string>)}
        aria-label="Expanded diagram view"
        className="app-dialog w-[min(80rem,calc(100vw-2rem))] overflow-hidden"
      >
        <div className="px-4 py-3 border-b border-[var(--border-subtle)] flex items-center justify-between bg-[var(--bg-sidebar)]">
          <span className="text-xs font-medium text-[var(--ink-secondary)]">Diagram Preview</span>
          <button
            type="button"
            onClick={() => setExpanded(false)}
            aria-label="Close diagram preview"
            className="p-1 rounded-sm text-[var(--ink-muted)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
        <div className="p-6 sm:p-8 max-h-[80dvh] overflow-auto app-scroll bg-[var(--bg-card)] flex justify-center">
          <div
            className="w-full flex justify-center [&>svg]:w-full [&>svg]:h-auto [&>svg]:max-w-[1200px]"
            dangerouslySetInnerHTML={{ __html: svgMarkup }}
          />
        </div>
      </dialog>
    </>
  );
}

type Segment =
  | { kind: 'markdown'; text: string }
  | { kind: 'code'; language: string; code: string }
  | { kind: 'mermaid'; chart: string }
  | { kind: 'openapi'; source: string }
  | { kind: 'human_lock'; text: string };

function parseOpenApiFenceRef(raw: string): { spec_source?: string; operation_id?: string; method?: string; path?: string } | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('{')) {
    try {
      const obj = JSON.parse(trimmed) as Record<string, unknown>;
      if (typeof obj.spec_source === 'string') {
        return {
          spec_source: obj.spec_source,
          ...(typeof obj.operation_id === 'string' ? { operation_id: obj.operation_id } : {}),
          ...(typeof obj.method === 'string' ? { method: obj.method } : {}),
          ...(typeof obj.path === 'string' ? { path: obj.path } : {}),
        };
      }
    } catch {
      return null;
    }
  }
  const out: Record<string, string> = {};
  for (const line of trimmed.split(/\r?\n/)) {
    const m = line.match(/^\s*(spec_source|operation_id|method|path)\s*:\s*['"]?([^'"]+)['"]?\s*$/);
    if (m) out[m[1]!] = m[2]!.trim();
  }
  return out.spec_source ? out : null;
}

/**
 * Splits page Markdown into prose, fenced code (``` or ~~~, any length), Mermaid diagrams and
 * locked sections, line by line, so fences are read the same way the editor reads them.
 */
export function splitSegments(markdown: string): Segment[] {
  const segments: Segment[] = [];
  const lines = markdown.split(/\r?\n/);
  let prose: string[] = [];
  const flushProse = () => {
    if (prose.length > 0) segments.push({ kind: 'markdown', text: prose.join('\n') });
    prose = [];
  };

  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    const lockOpen = line.match(/^\s*<!--\s*(distral:lock|human:lock)\s*-->/);
    if (lockOpen) {
      const tag = lockOpen[1]!;
      const closeRe = tag === 'distral:lock' ? /<!--\s*\/distral:lock\s*-->/ : /<!--\s*\/human:lock\s*-->/;
      const openStripRe =
        tag === 'distral:lock' ? /^\s*<!--\s*distral:lock\s*-->\r?\n?/ : /^\s*<!--\s*human:lock\s*-->\r?\n?/;
      const closeStripRe =
        tag === 'distral:lock' ? /\r?\n?<!--\s*\/distral:lock\s*-->[^\n]*$/ : /\r?\n?<!--\s*\/human:lock\s*-->[^\n]*$/;
      const closeAt = lines.findIndex((l, k) => k >= i && closeRe.test(l));
      if (closeAt !== -1) {
        flushProse();
        const raw = lines.slice(i, closeAt + 1).join('\n');
        const inner = raw.replace(openStripRe, '').replace(closeStripRe, '');
        segments.push({ kind: 'human_lock', text: inner });
        i = closeAt + 1;
        continue;
      }
    }
    const open = matchFenceOpen(line);
    if (open) {
      let close = i + 1;
      while (close < lines.length && !isFenceClose(lines[close]!, open.fence)) close += 1;
      if (close < lines.length) {
        flushProse();
        const body = lines.slice(i + 1, close).join('\n');
        const lang = open.info.split(/\s+/)[0] ?? '';
        if (lang.toLowerCase() === 'mermaid') segments.push({ kind: 'mermaid', chart: body });
        else if (lang.toLowerCase() === 'openapi') segments.push({ kind: 'openapi', source: body });
        else segments.push({ kind: 'code', language: lang, code: body });
        i = close + 1;
        continue;
      }
    }
    prose.push(line);
    i += 1;
  }
  flushProse();
  return segments;
}

// Pages store this server's own links without its base path (`/p/eng`, `/api/assets/...`), so
// they keep working if the wiki moves. On a server under a prefix (Distral Cloud's /w/<name>),
// rendered links and images get the prefix here, after sanitizing.
if (BASE_PATH) {
  DOMPurify.addHook('afterSanitizeAttributes', (node) => {
    for (const attr of ['href', 'src']) {
      const value = node.getAttribute(attr);
      if (value && value.startsWith('/') && !value.startsWith('//')) node.setAttribute(attr, withBase(value));
    }
  });
}

/** Links to a page that isn't there (deleted, never written, or not shared with this reader). */
function markMissingPages(root: Element, pages: ReadonlyMap<string, unknown>): void {
  for (const link of root.querySelectorAll('a[href^="/"]')) {
    const href = link.getAttribute('href')!;
    if (href.startsWith('//')) continue;
    const url = new URL(href, 'https://wiki.invalid');
    const route = parseLocation(url.pathname, url.search);
    if (route.kind !== 'page' || pages.has(route.path)) continue;
    link.classList.add('doc-link-missing');
    link.setAttribute('title', 'There is no page here, or it isn’t shared with you');
  }
}

/**
 * Page HTML, sanitized and then finished as a DOM tree: heading anchors, scrollable tables, lazy
 * images and `[S01]` source chips. Working on the tree rather than the HTML text means nothing
 * inside an attribute (an image's alt text, say) can be taken for markup after sanitizing.
 */
export function renderHtmlWithHeadingIds(
  md: string,
  headingCounts: Map<string, number>,
  /** Every page the reader can open; links to any other page are marked. */
  pages?: ReadonlyMap<string, unknown>,
): string {
  const root = document.createElement('div');
  root.append(
    DOMPurify.sanitize(renderMarkdownHtml(md), {
      RETURN_DOM_FRAGMENT: true,
      // Page text can't restyle the app around it or put up a form of its own.
      FORBID_TAGS: ['style', 'form'],
    }) ?? '',
  );

  for (const heading of root.querySelectorAll('h2, h3')) {
    const plain = (heading.textContent ?? '').trim();
    const base = slugifyHeading(plain);
    const n = (headingCounts.get(base) ?? 0) + 1;
    headingCounts.set(base, n);
    heading.id = n === 1 ? base : `${base}-${n}`;
    const anchor = document.createElement('button');
    anchor.type = 'button';
    anchor.className = 'doc-heading-anchor';
    anchor.dataset.copyAnchor = heading.id;
    anchor.setAttribute('aria-label', `Copy link to ${plain}`);
    anchor.title = 'Copy link to section';
    anchor.textContent = '#';
    heading.append(anchor);
  }

  for (const table of root.querySelectorAll('table')) {
    const wrap = document.createElement('div');
    wrap.className = 'doc-table-wrap';
    table.replaceWith(wrap);
    wrap.append(table);
  }

  for (const img of root.querySelectorAll('img:not([loading])')) img.setAttribute('loading', 'lazy');

  if (pages && pages.size > 0) markMissingPages(root, pages);

  addSourceChips(root);
  return root.innerHTML;
}

/** Turns `[S01]` in text (not in code or links) into a button that opens that source. */
function addSourceChips(root: HTMLElement): void {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const texts: Text[] = [];
  while (walker.nextNode()) texts.push(walker.currentNode as Text);
  for (const text of texts) {
    const parts = text.data.split(/\[S(\d{2})\]/);
    if (parts.length === 1 || text.parentElement?.closest('code, pre, button, a')) continue;
    const out = document.createDocumentFragment();
    parts.forEach((part, i) => {
      if (i % 2 === 0) {
        out.append(part);
        return;
      }
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'source-chip';
      chip.dataset.sourceIndex = String(Math.max(0, Number.parseInt(part, 10) - 1));
      chip.title = `Inspect citation S${part}`;
      chip.textContent = `S${part}`;
      out.append(chip);
    });
    text.replaceWith(out);
  }
}

export function MarkdownRenderer({
  markdown,
  pageTitle,
  pageTitles,
  theme = 'light',
  onWikilinkClick,
  onOpenSourceIndex,
  onNotify,
  onToggleTask,
  workspace,
  isPublic = false,
}: {
  markdown: string;
  /** Workspace of the page, so extension blocks show only where their extension is allowed. */
  workspace?: string;
  isPublic?: boolean;
  pageTitle?: string;
  /** Page path to title, so `[[path]]` links show titles. */
  pageTitles?: ReadonlyMap<string, string>;
  theme?: ThemeMode;
  /** `heading` is the id of the heading to open at, when the link names one. */
  onWikilinkClick?: (target: string, heading?: string) => void;
  onOpenSourceIndex?: (indexZeroBased: number) => void;
  onNotify?: Notify;
  /** Makes the page's checkboxes tickable. Resolves to false when the change wasn't saved. */
  onToggleTask?: (index: number, checked: boolean) => Promise<boolean>;
}) {
  const copy = useModeCopy();
  const rootRef = useRef<HTMLDivElement>(null);
  const tasks = useMemo(() => taskItems(markdown), [markdown]);
  const extensionBlocks = useExtensionBlocks();
  const segments = useMemo(() => {
    const body = stripLeadingMatchingH1(markdown, pageTitle);
    return splitSegments(body).map((seg) =>
      seg.kind === 'markdown' || seg.kind === 'human_lock'
        ? { ...seg, text: linkifyWikilinks(seg.text, pageTitles) }
        : seg,
    );
  }, [markdown, pageTitle, pageTitles]);

  // After each render, since new Markdown replaces the boxes. Only when the page shows exactly the
  // checkboxes found in its Markdown: otherwise a tick could land on another line.
  useEffect(() => {
    const boxes = [...(rootRef.current?.querySelectorAll<HTMLInputElement>("li input[type='checkbox']") ?? [])];
    const tickable = Boolean(onToggleTask) && boxes.length === tasks.length;
    boxes.forEach((box, i) => {
      box.disabled = !tickable;
      if (tickable) box.dataset.task = String(i);
      if (boxes.length === tasks.length) box.setAttribute('aria-label', tasks[i]!.text);
    });
  });

  // The boxes come from the page's HTML, which React doesn't manage, so its onChange never hears them.
  useEffect(() => {
    const root = rootRef.current;
    if (!root || !onToggleTask) return;
    const onChange = async (e: Event) => {
      const box = e.target as HTMLInputElement;
      if (box.dataset.task === undefined) return;
      const checked = box.checked;
      if (await onToggleTask(Number(box.dataset.task), checked)) return;
      if (box.isConnected) box.checked = !checked;
    };
    root.addEventListener('change', onChange);
    return () => root.removeEventListener('change', onChange);
  }, [onToggleTask]);

  const headingCounts = new Map<string, number>();

  return (
    <div
      ref={rootRef}
      className="doc-prose"
      onClick={async (e) => {
        const target = e.target as HTMLElement;
        const copyBtn = target.closest<HTMLElement>('[data-copy-anchor]');
        if (copyBtn) {
          e.preventDefault();
          const anchorId = copyBtn.getAttribute('data-copy-anchor');
          if (anchorId) {
            const url = new URL(window.location.href);
            url.hash = anchorId;
            window.history.replaceState(null, '', url);
            if (!await copyText(url.href)) return onNotify?.('Could not copy. Copy the section link from the address bar.', 'error');
            onNotify?.('Section link copied');
          }
          return;
        }

        const sourceChip = target.closest<HTMLElement>('[data-source-index]');
        if (sourceChip) {
          e.preventDefault();
          const rawIdx = Number.parseInt(sourceChip.getAttribute('data-source-index') ?? '-1', 10);
          if (rawIdx >= 0) {
            onOpenSourceIndex?.(rawIdx);
          }
          return;
        }

        const anchor = target.closest('a');
        if (!anchor || !onWikilinkClick) return;
        // Let modifier clicks open a new tab or window as usual.
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
        const href = anchor.getAttribute('href') || '';
        if (href.length > 1 && href.startsWith('#')) {
          // The document has a <base>, so the browser would leave the page for a bare "#heading".
          e.preventDefault();
          window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}${href}`);
          document.getElementById(href.slice(1))?.scrollIntoView();
          return;
        }
        if (!href.startsWith('/') || href.startsWith('//')) return;
        const url = new URL(href, window.location.origin);
        const route = parseLocation(url.pathname, url.search);
        if (route.kind === 'page') {
          e.preventDefault();
          onWikilinkClick(route.path, url.hash.slice(1) || undefined);
        }
      }}
    >
      {segments.map((seg, i) => {
        if (seg.kind === 'mermaid') {
          return <MermaidBlock key={i} chart={seg.chart} theme={theme} onNotify={onNotify} />;
        }
        if (seg.kind === 'openapi') {
          const ref = parseOpenApiFenceRef(seg.source);
          if (ref?.spec_source) {
            const qs = new URLSearchParams({ spec_source: ref.spec_source });
            if (ref.operation_id) qs.set('operation_id', ref.operation_id);
            if (ref.method) qs.set('method', ref.method);
            if (ref.path) qs.set('path', ref.path);
            const base = isPublic ? '/public/api/openapi/operation' : '/api/openapi/operation';
            return <OpenApiReferenceBlock key={i} endpointUrl={withBase(`${base}?${qs.toString()}`)} />;
          }
          return <CodeBlock key={i} language="openapi" code={seg.source} onNotify={onNotify} />;
        }
        if (seg.kind === 'code') {
          const extBlock = seg.language.startsWith('ext:') ? findBlock(extensionBlocks, seg.language, workspace) : null;
          if (extBlock) return <ExtensionBlockFrame key={i} block={extBlock} source={seg.code} theme={theme} />;
          return (
            <CodeBlock
              key={i}
              language={seg.language}
              code={seg.code}
              onNotify={onNotify}
            />
          );
        }
        if (seg.kind === 'human_lock') {
          const html = renderHtmlWithHeadingIds(seg.text, headingCounts, pageTitles);
          return (
            <div key={i} className="human-lock-block">
              <div className="human-lock-pill">
                <Lock className="w-3.5 h-3.5" aria-hidden="true" />
                <span>{copy.lockPill}</span>
              </div>
              <div dangerouslySetInnerHTML={{ __html: html }} />
            </div>
          );
        }
        const html = renderHtmlWithHeadingIds(seg.text, headingCounts, pageTitles);
        return <div key={i} dangerouslySetInnerHTML={{ __html: html }} />;
      })}
    </div>
  );
}
