import { useEffect, useId, useMemo, useRef, useState } from 'react';
import DOMPurify from 'dompurify';
import { marked } from 'marked';

let mermaidInitialized = false;

async function ensureMermaid() {
  const mod = await import('mermaid');
  const mermaid = mod.default;
  if (!mermaidInitialized) {
    mermaid.initialize({
      startOnLoad: false,
      theme: 'neutral',
      securityLevel: 'strict',
      fontFamily: 'Inter, -apple-system, BlinkMacSystemFont, sans-serif',
    });
    mermaidInitialized = true;
  }
  return mermaid;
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
      <div className="my-4 p-3 border border-[#FECACA] bg-[#FEF2F2] rounded text-xs text-[#991B1B]">
        <div className="font-semibold mb-1">Mermaid diagram could not be rendered</div>
        <pre className="text-[11px] bg-white/80 text-[#141517] p-2 rounded overflow-x-auto">
          {chart}
        </pre>
      </div>
    );
  }

  return (
    <div
      ref={containerRef}
      className="my-5 p-4 bg-white border border-[#E2E4E9] rounded-md overflow-x-auto flex justify-center"
    />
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

function renderHtml(md: string): string {
  const rendered = marked.parse(md, { gfm: true, breaks: false, async: false }) as string;
  return DOMPurify.sanitize(rendered);
}

export function MarkdownRenderer({
  markdown,
  onWikilinkClick,
}: {
  markdown: string;
  onWikilinkClick?: (target: string) => void;
}) {
  const segments = useMemo(() => {
    const linked = markdown.replace(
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
  }, [markdown]);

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
          return (
            <div key={i} className="human-lock-block">
              <div className="human-lock-badge">Human Lock · Protected Section</div>
              <div dangerouslySetInnerHTML={{ __html: renderHtml(seg.text) }} />
            </div>
          );
        }
        return <div key={i} dangerouslySetInnerHTML={{ __html: renderHtml(seg.text) }} />;
      })}
    </div>
  );
}
