import { ArrowLeft, ArrowRight, ChevronRight, ExternalLink, ShieldAlert } from 'lucide-react';
import type { PageReadResponse } from '../api';
import { formatPageSlug, formatSpaceName } from '../ui/platform';
import type { TocHeading } from './MarkdownRenderer';

export function ContextDrawer({
  page,
  headings,
  onSelectPage,
}: {
  page: PageReadResponse;
  headings: TocHeading[];
  onSelectPage: (path: string) => void;
}) {
  const { frontmatter, backlinks, outgoing_links } = page;
  const nonSourceLinks = outgoing_links.filter((l) => l.link_type !== 'source');

  return (
    <aside
      aria-label="Document margin & provenance"
      className="w-full xl:w-72 shrink-0 border-t xl:border-t-0 xl:border-l border-[var(--rule-hairline)] bg-[var(--surface-margin)] p-6 space-y-7 text-xs xl:overflow-y-auto swiss-scroll"
    >
      {/* On This Page */}
      {headings.length > 0 && (
        <section>
          <h3 className="text-[10px] font-mono uppercase tracking-[0.1em] text-[var(--ink-muted)] mb-2.5">
            On This Page
          </h3>
          <ul className="space-y-1">
            {headings.map((h) => (
              <li key={h.id} style={{ paddingInlineStart: h.level === 3 ? '0.75rem' : '0' }}>
                <a
                  href={`#${h.id}`}
                  className="block py-0.5 text-[12.5px] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] transition truncate"
                >
                  {h.text}
                </a>
              </li>
            ))}
          </ul>
        </section>
      )}

      {/* Provenance & Sources */}
      <section>
        <h3 className="text-[10px] font-mono uppercase tracking-[0.1em] text-[var(--ink-muted)] mb-2.5">
          Sources &amp; Citations ({frontmatter.sources.length})
        </h3>
        {frontmatter.sources.length === 0 ? (
          <p className="text-[var(--ink-muted)]">No external citations linked.</p>
        ) : (
          <ul className="space-y-1.5">
            {frontmatter.sources.map((src, i) => (
              <li key={i} className="flex items-center justify-between gap-2 py-1 border-b border-[var(--rule-hairline)] last:border-b-0">
                <div className="min-w-0">
                  <span className="text-[10px] font-mono uppercase text-[var(--ink-muted)] mr-1.5">
                    {src.type === 'linear_issue' ? 'Linear' : src.type}
                  </span>
                  <span className="font-mono font-medium text-[var(--ink-primary)]">{src.ref}</span>
                </div>
                {src.url && (
                  <a
                    href={src.url}
                    target="_blank"
                    rel="noreferrer"
                    aria-label={`Open ${src.ref}`}
                    className="text-[var(--signal-cobalt)] hover:underline shrink-0"
                  >
                    <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
                  </a>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* Relationships & Backlinks */}
      <section>
        <h3 className="text-[10px] font-mono uppercase tracking-[0.1em] text-[var(--ink-muted)] mb-2.5">
          Relationships
        </h3>
        {backlinks.length === 0 && nonSourceLinks.length === 0 ? (
          <p className="text-[var(--ink-muted)]">No linked pages yet.</p>
        ) : (
          <ul className="space-y-1.5">
            {backlinks.map((bl, i) => (
              <li key={`in-${i}`}>
                <button
                  type="button"
                  onClick={() => onSelectPage(bl.source_path)}
                  className="w-full text-left flex items-center gap-1.5 py-0.5 text-[12.5px] text-[var(--signal-cobalt)] hover:underline cursor-pointer"
                >
                  <ArrowLeft className="w-3 h-3 shrink-0" aria-hidden="true" />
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
                      className="w-full text-left flex items-center gap-1.5 py-0.5 text-[12.5px] text-[var(--ink-secondary)] hover:text-[var(--signal-cobalt)] cursor-pointer"
                    >
                      <ArrowRight className="w-3 h-3 shrink-0" aria-hidden="true" />
                      <span className="truncate">{formatSpaceName(formatPageSlug(targetWiki))}</span>
                    </button>
                  ) : (
                    <span className="flex items-center gap-1.5 py-0.5 text-[12px] text-[var(--ink-muted)] truncate">
                      <ArrowRight className="w-3 h-3 shrink-0" aria-hidden="true" />
                      <span className="truncate">{l.target_path}</span>
                    </span>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {/* Superseded Decisions Ledger */}
      {(frontmatter.superseded_by || frontmatter.superseded_decisions.length > 0) && (
        <section>
          <h3 className="flex items-center gap-1.5 text-[10px] font-mono uppercase tracking-[0.1em] text-[var(--signal-amber)] mb-2.5">
            <ShieldAlert className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Decision Ledger</span>
          </h3>
          {frontmatter.superseded_by && (
            <button
              type="button"
              onClick={() => onSelectPage(frontmatter.superseded_by!)}
              className="w-full text-left mb-2.5 p-2.5 bg-[var(--signal-amber-soft)] border-l-2 border-[var(--signal-amber)] text-[var(--signal-amber)] hover:underline cursor-pointer"
            >
              Superseded by{' '}
              <span className="font-medium">
                {formatSpaceName(formatPageSlug(frontmatter.superseded_by))}
              </span>
            </button>
          )}
          <ul className="space-y-3">
            {frontmatter.superseded_decisions.map((sd, i) => (
              <li key={i} className="pl-2.5 border-l border-[var(--rule-medium)] space-y-1">
                <div className="text-[10px] font-mono text-[var(--ink-muted)] tabular">{sd.date}</div>
                <div className="line-through text-[#991B1B]">{sd.replaced}</div>
                <div className="text-[var(--signal-forest)] font-medium">→ {sd.with}</div>
                {sd.rationale && <div className="text-[var(--ink-secondary)]">{sd.rationale}</div>}
              </li>
            ))}
          </ul>
        </section>
      )}

      {/* Progressive Disclosure: Technical Metadata */}
      <details className="pt-4 border-t border-[var(--rule-hairline)] group">
        <summary className="list-none flex items-center justify-between cursor-pointer text-[10px] font-mono uppercase tracking-[0.1em] text-[var(--ink-muted)] hover:text-[var(--ink-primary)]">
          <span>Technical Details</span>
          <ChevronRight className="w-3.5 h-3.5 transition-transform group-open:rotate-90" aria-hidden="true" />
        </summary>
        <dl className="mt-3 space-y-1.5 text-[11px] font-mono text-[var(--ink-secondary)] tabular">
          <div>
            <dt className="text-[10px] text-[var(--ink-muted)]">Canonical Path</dt>
            <dd className="break-all">{page.page_path}</dd>
          </div>
          <div>
            <dt className="text-[10px] text-[var(--ink-muted)]">Page ID</dt>
            <dd className="break-all">{frontmatter.id}</dd>
          </div>
          <div>
            <dt className="text-[10px] text-[var(--ink-muted)]">Head Commit</dt>
            <dd className="break-all">{page.revision}</dd>
          </div>
          <div>
            <dt className="text-[10px] text-[var(--ink-muted)]">Content SHA-256</dt>
            <dd className="break-all">{page.content_hash.slice(0, 16)}…</dd>
          </div>
        </dl>
      </details>
    </aside>
  );
}
