import { useEffect, useId, useMemo, useRef, useState } from 'react';
import DOMPurify from 'dompurify';
import { Lock } from 'lucide-react';
import { marked } from 'marked';

let mermaidInitialized = false;

async function ensureMermaid() {
  const mod = await import('mermaid');
  const mermaid = mod.default;
  if (!mermaidInitialized) {
    mermaid.initialize({
      startOnLoad: false,
      theme: 'base',
      securityLevel: 'strict',
      fontFamily: '"IBM Plex Sans", -apple-system, BlinkMacSystemFont, sans-serif',
      themeVariables: {
        background: '#FFFFFF',
        primaryColor: '#F3F4F6',
        primaryTextColor: '#121316',
        primaryBorderColor: '#434854',
        lineColor: '#434854',
        secondaryColor: '#EEF3FF',
        tertiaryColor: '#FCFBF9',
        fontSize: '13px',
      },
    });
    mermaidInitialized = true;
  }
  return mermaid;
}

export interface TocHeading {
  id: string;
  level: 2 | 3;
  text: string;
}

function slugifyHeading(text: string): string {
  return (
    text
      .toLowerCase()
      .replace(/[`*_~[\]()]/g, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'section'
  );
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
  let inFence = false;

  for (const line of lines) {
    if (/^\s*```/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const m = line.match(/^(#{2,3})\s+(.+?)\s*$/);
    if (!m) continue;
    const level = m[1]!.length as 2 | 3;
    const text = m[2]!.trim();
    const base = slugifyHeading(text);
    const n = (counts.get(base) ?? 0) + 1;
    counts.set(base, n);
    const id = n === 1 ? base : `${base}-${n}`;
    headings.push({ id, level, text });
  }
  return headings;
}

function MermaidBlock({ chart }: { chart: string }) {
  const id = useId().replace(/:/g, '_');
  const containerRef = useRef<HTMLDivElement>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const renderId = `mmd_${id}`;
    (async () => {
      try {
        const mermaid = await ensureMermaid();
        await mermaid.parse(chart);
        const target = containerRef.current;
        if (!target || cancelled) return;
        const { svg } = await mermaid.render(renderId, chart, target);
        if (!cancelled && containerRef.current) {
          containerRef.current.innerHTML = svg;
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
    };
  }, [chart, id]);

  if (error) {
    return (
      <div className="my-5 p-3.5 border-l-2 border-[var(--signal-red)] bg-[#FEF2F2] text-xs text-[#991B1B]">
        <div className="font-semibold mb-1.5">Diagram syntax could not be rendered</div>
        <pre className="text-[11px] bg-white text-[var(--ink-primary)] p-2.5 border border-[var(--rule-hairline)] overflow-x-auto">
          {chart}
        </pre>
      </div>
    );
  }

  return (
    <figure className="my-6 p-4 sm:p-5 bg-[var(--surface-sheet)] border border-[var(--rule-hairline)] rounded-sm overflow-x-auto">
      <div
        ref={containerRef}
        className="w-full flex justify-center [&>svg]:w-full [&>svg]:h-auto [&>svg]:max-w-[660px]"
      />
    </figure>
  );
}

type Segment =
  | { kind: 'markdown'; text: string }
  | { kind: 'mermaid'; chart: string }
  | { kind: 'human_lock'; text: string };

function splitSegments(markdown: string): Segment[] {
  const segments: Segment[] = [];
  const tokenRegex =
    /(<!--\s*human:lock\s*-->[\s\S]*?<!--\s*\/human:lock\s*-->|```mermaid\r?\n[\s\S]*?\r?\n```)/g;

  let lastIndex = 0;
  for (const match of markdown.matchAll(tokenRegex)) {
    const idx = match.index ?? 0;
    if (idx > lastIndex) {
      segments.push({ kind: 'markdown', text: markdown.slice(lastIndex, idx) });
    }
    const raw = match[0];
    if (raw.startsWith('```mermaid')) {
      const chart = raw.replace(/^```mermaid\r?\n/, '').replace(/\r?\n```$/, '');
      segments.push({ kind: 'mermaid', chart });
    } else {
      const inner = raw
        .replace(/^<!--\s*human:lock\s*-->\r?\n?/, '')
        .replace(/\r?\n?<!--\s*\/human:lock\s*-->$/, '');
      segments.push({ kind: 'human_lock', text: inner });
    }
    lastIndex = idx + raw.length;
  }

  if (lastIndex < markdown.length) {
    segments.push({ kind: 'markdown', text: markdown.slice(lastIndex) });
  }
  return segments;
}

function renderHtmlWithHeadingIds(md: string, headingCounts: Map<string, number>): string {
  const rendered = marked.parse(md, { gfm: true, breaks: false, async: false }) as string;
  const clean = DOMPurify.sanitize(rendered);

  return clean.replace(/<(h[23])>([\s\S]*?)<\/\1>/gi, (_full, tag: string, innerHtml: string) => {
    const plain = innerHtml.replace(/<[^>]+>/g, '').trim();
    const base = slugifyHeading(plain);
    const n = (headingCounts.get(base) ?? 0) + 1;
    headingCounts.set(base, n);
    const id = n === 1 ? base : `${base}-${n}`;
    return `<${tag} id="${id}">${innerHtml}</${tag}>`;
  });
}

export function MarkdownRenderer({
  markdown,
  pageTitle,
  onWikilinkClick,
}: {
  markdown: string;
  pageTitle?: string;
  onWikilinkClick?: (target: string) => void;
}) {
  const segments = useMemo(() => {
    const body = stripLeadingMatchingH1(markdown, pageTitle);
    const linked = body.replace(
      /\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g,
      (_full, target: string, label?: string) => {
        const clean = target.trim();
        const normalized = clean.startsWith('wiki/')
          ? clean.endsWith('.md')
            ? clean
            : `${clean}.md`
          : `wiki/${clean.endsWith('.md') ? clean : `${clean}.md`}`;
        const text = (label ?? clean).trim();
        return `[${text}](distral://${encodeURIComponent(normalized)})`;
      },
    );
    return splitSegments(linked);
  }, [markdown, pageTitle]);

  const headingCounts = new Map<string, number>();

  return (
    <div
      className="swiss-prose"
      onClick={(e) => {
        const anchor = (e.target as HTMLElement).closest('a');
        if (!anchor) return;
        const href = anchor.getAttribute('href') || '';
        if (href.startsWith('distral://')) {
          e.preventDefault();
          onWikilinkClick?.(decodeURIComponent(href.slice('distral://'.length)));
        }
      }}
    >
      {segments.map((seg, i) => {
        if (seg.kind === 'mermaid') {
          return <MermaidBlock key={i} chart={seg.chart} />;
        }
        if (seg.kind === 'human_lock') {
          const html = renderHtmlWithHeadingIds(seg.text, headingCounts);
          return (
            <div key={i} className="human-lock-block">
              <div className="human-lock-pill">
                <Lock className="w-3 h-3" aria-hidden="true" />
                <span>Human Lock · Protected</span>
              </div>
              <div dangerouslySetInnerHTML={{ __html: html }} />
            </div>
          );
        }
        const html = renderHtmlWithHeadingIds(seg.text, headingCounts);
        return <div key={i} dangerouslySetInnerHTML={{ __html: html }} />;
      })}
    </div>
  );
}
