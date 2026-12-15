import { useEffect, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  ChevronRight,
  Copy,
  ExternalLink,
  ListTree,
  ShieldAlert,
} from 'lucide-react';
import type { PageReadResponse } from '../api';
import { formatPageSlug, formatSpaceName } from '../ui/platform';
import type { TocHeading } from './MarkdownRenderer';

export function ContextDrawer({
  page,
  headings,
  onSelectPage,
  onCopyMarkdown,
}: {
  page: PageReadResponse;
  headings: TocHeading[];
  onSelectPage: (path: string) => void;
  onCopyMarkdown?: () => void;
}) {
  const { frontmatter, backlinks, outgoing_links } = page;
  const nonSourceLinks = outgoing_links.filter((l) => l.link_type !== 'source');
  const [activeId, setActiveId] = useState<string | null>(headings[0]?.id ?? null);

  useEffect(() => {
    setActiveId(headings[0]?.id ?? null);
    if (headings.length === 0) return;

    const scrollRoot = document.getElementById('reader-scroll-container');
    const elements = headings
      .map((h) => document.getElementById(h.id))
      .filter((el): el is HTMLElement => Boolean(el));

    if (elements.length === 0) return;

    const observer = new IntersectionObserver(
      (entries) => {
        const visible = entries
          .filter((entry) => entry.isIntersecting)
          .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
        if (visible[0]?.target.id) {
          setActiveId(visible[0].target.id);
        }
      },
      {
        root: scrollRoot && getComputedStyle(scrollRoot).overflowY !== 'visible' ? scrollRoot : null,
        rootMargin: '-64px 0px -68% 0px',
        threshold: [0, 1],
      },
    );

    for (const el of elements) {
      observer.observe(el);
    }

    return () => observer.disconnect();
  }, [headings, page.page_path]);

  return (
    <aside
      aria-label="Document outline & provenance"
      className="w-full xl:w-[252px] shrink-0 border-t xl:border-t-0 border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-6 xl:pl-2 xl:pr-6 py-8 xl:py-10 space-y-7 text-[12.5px] xl:overflow-y-auto app-scroll"
    >
      {/* Live SBB Red ScrollSpy On This Page */}
      {headings.length > 0 && (
        <section>
          <h3 className="flex items-center gap-1.5 text-[12px] font-semibold text-[var(--ink-primary)] mb-3">
            <ListTree className="w-3.5 h-3.5 text-[var(--ink-muted)]" aria-hidden="true" />
            <span>On this page</span>
          </h3>
          <ul className="border-l border-[var(--border-subtle)] space-y-0.5">
            {headings.map((h) => {
              const isActive = activeId === h.id;
              return (
                <li key={h.id}>
                  <a
                    href={`#${h.id}`}
                    onClick={() => setActiveId(h.id)}
                    style={{ paddingInlineStart: h.level === 3 ? '1.35rem' : '0.85rem' }}
                    className={`block py-1 -ml-px border-l-2 transition-colors truncate ${
                      isActive
                        ? 'border-[var(--sbb-red)] text-[var(--ink-primary)] font-medium'
                        : 'border-transparent text-[var(--ink-muted)] hover:text-[var(--ink-primary)]'
                    }`}
                  >
                    {h.text}
                  </a>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {/* Provenance & Citations with SBB Sector Index Badges */}
      {frontmatter.sources.length > 0 && (
        <section>
          <h3 className="text-[12px] font-semibold text-[var(--ink-primary)] mb-2.5">
            Provenance &amp; citations ({frontmatter.sources.length})
          </h3>
          <ul className="space-y-1.5">
            {frontmatter.sources.map((src, i) => {
              const sectorCode = `S${String(i + 1).padStart(2, '0')}`;
              return (
                <li
                  key={i}
                  className="group flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-[var(--bg-subtle)]/75 border border-[var(--border-subtle)]"
                >
                  <div className="min-w-0 flex items-center gap-2">
                    <span className="tabular font-mono text-[10.5px] font-semibold px-1.5 py-0.5 rounded bg-[var(--accent-soft)] text-[var(--accent)] shrink-0">
                      {sectorCode}
                    </span>
                    <span className="font-mono text-[11.5px] font-medium text-[var(--ink-primary)] truncate">
                      {src.ref}
                    </span>
                    <span className="text-[11px] text-[var(--ink-muted)] shrink-0">
                      {src.type === 'linear_issue' ? 'Linear' : src.type}
                    </span>
                  </div>
                  {src.url && (
                    <a
                      href={src.url}
                      target="_blank"
                      rel="noreferrer"
                      aria-label={`Open ${src.ref}`}
                      className="text-[var(--ink-faint)] group-hover:text-[var(--accent)] shrink-0 transition-colors"
                    >
                      <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
                    </a>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {/* Relationships & Backlinks */}
      {(backlinks.length > 0 || nonSourceLinks.length > 0) && (
        <section>
          <h3 className="text-[12px] font-semibold text-[var(--ink-primary)] mb-2.5">
            Related pages
          </h3>
          <ul className="space-y-1">
            {backlinks.map((bl, i) => (
              <li key={`in-${i}`}>
                <button
                  type="button"
                  onClick={() => onSelectPage(bl.source_path)}
                  className="w-full text-left flex items-center gap-1.5 py-1 text-[var(--ink-secondary)] hover:text-[var(--accent)] cursor-pointer transition-colors"
                >
                  <ArrowLeft className="w-3 h-3 text-[var(--ink-faint)] shrink-0" aria-hidden="true" />
                  <span className="truncate">{formatSpaceName(formatPageSlug(bl.source_path))}</span>
                </button>
              </li>
            ))}
            {nonSourceLinks.map((l, i) => {
              const targetWiki = l.target_path.startsWith('wiki/')
                ? l.target_path.endsWith('.md')
                  ? l.target_path
                  : `${l.target_path}.md`
                : null;
              return (
                <li key={`out-${i}`}>
                  {targetWiki ? (
                    <button
                      type="button"
                      onClick={() => onSelectPage(targetWiki)}
                      className="w-full text-left flex items-center gap-1.5 py-1 text-[var(--ink-secondary)] hover:text-[var(--accent)] cursor-pointer transition-colors"
                    >
                      <ArrowRight
                        className="w-3 h-3 text-[var(--ink-faint)] shrink-0"
                        aria-hidden="true"
                      />
                      <span className="truncate">{formatSpaceName(formatPageSlug(targetWiki))}</span>
                    </button>
                  ) : (
                    <span className="flex items-center gap-1.5 py-1 text-[var(--ink-muted)] truncate">
                      <ArrowRight className="w-3 h-3 text-[var(--ink-faint)] shrink-0" aria-hidden="true" />
                      <span className="truncate">{l.target_path}</span>
                    </span>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {/* Superseded Decisions Ledger */}
      {(frontmatter.superseded_by || frontmatter.superseded_decisions.length > 0) && (
        <section>
          <h3 className="flex items-center gap-1.5 text-[12px] font-semibold text-[var(--status-amber)] mb-2.5">
            <ShieldAlert className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Decision ledger</span>
          </h3>
          {frontmatter.superseded_by && (
            <button
              type="button"
              onClick={() => onSelectPage(frontmatter.superseded_by!)}
              className="w-full text-left mb-2.5 p-2.5 rounded-lg bg-[var(--status-amber-bg)] border border-[var(--status-amber-border)] text-[var(--status-amber)] hover:underline cursor-pointer"
            >
              Superseded by{' '}
              <span className="font-medium">
                {formatSpaceName(formatPageSlug(frontmatter.superseded_by))}
              </span>
            </button>
          )}
          <ul className="space-y-3">
            {frontmatter.superseded_decisions.map((sd, i) => (
              <li key={i} className="pl-2.5 border-l border-[var(--border-default)] space-y-1">
                <div className="text-[11px] font-mono text-[var(--ink-muted)] tabular">{sd.date}</div>
                <div className="line-through text-[var(--status-red)]">{sd.replaced}</div>
                <div className="text-[var(--status-green)] font-medium">→ {sd.with}</div>
                {sd.rationale && <div className="text-[var(--ink-secondary)]">{sd.rationale}</div>}
              </li>
            ))}
          </ul>
        </section>
      )}

      {/* Progressive Disclosure: Document & Canonical Details */}
      <details className="pt-4 border-t border-[var(--border-subtle)] group">
        <summary className="list-none flex items-center justify-between cursor-pointer text-[12px] font-medium text-[var(--ink-muted)] hover:text-[var(--ink-primary)]">
          <span>Document details</span>
          <ChevronRight
            className="w-3.5 h-3.5 transition-transform group-open:rotate-90"
            aria-hidden="true"
          />
        </summary>
        <div className="mt-3 space-y-3">
          {onCopyMarkdown && (
            <button
              type="button"
              onClick={onCopyMarkdown}
              className="w-full inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-md text-[11.5px] font-medium bg-[var(--bg-subtle)] hover:bg-[var(--bg-active)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] border border-[var(--border-subtle)] cursor-pointer transition-colors"
            >
              <Copy className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Copy raw Markdown</span>
            </button>
          )}
          <dl className="space-y-2 text-[11.5px] font-mono text-[var(--ink-secondary)] tabular">
            <div>
              <dt className="font-sans text-[11px] text-[var(--ink-muted)]">Canonical Path</dt>
              <dd className="break-all">{page.page_path}</dd>
            </div>
            <div>
              <dt className="font-sans text-[11px] text-[var(--ink-muted)]">Page ID</dt>
              <dd className="break-all">{frontmatter.id}</dd>
            </div>
            <div>
              <dt className="font-sans text-[11px] text-[var(--ink-muted)]">Head Commit</dt>
              <dd className="break-all">{page.revision.slice(0, 12)}</dd>
            </div>
            <div>
              <dt className="font-sans text-[11px] text-[var(--ink-muted)]">Content SHA-256</dt>
              <dd className="break-all">{page.content_hash.slice(0, 16)}…</dd>
            </div>
          </dl>
        </div>
      </details>
    </aside>
  );
}
