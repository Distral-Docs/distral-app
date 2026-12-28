import { useEffect, useState, type ComponentProps } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronRight,
  Copy,
  ExternalLink,
  ShieldAlert,
} from 'lucide-react';
import { api, type ExtractedActionItem, type PageReadResponse, type SourceRef } from '../api';
import { CommentsPanel } from './CommentsPanel';
import type { Notify } from './Toast';
import { copyText, formatPageSlug, formatShortDate, formatSpaceName } from '../ui/platform';
import { wikiTargetToPath } from '../ui/markdown-render';
import { routeHref } from '../ui/routes';
import { useDeveloperMode, useModeCopy } from './DeveloperMode';
import type { TocHeading } from './MarkdownRenderer';

/**
 * What a task on the page says about itself. A plain checkbox names no priority, owner or tracker,
 * so it gets none; a row of a tickets table names them.
 */
export function describeTask(task: ExtractedActionItem): string[] {
  if (task.source !== 'table') return task.owner ? [task.owner] : [];
  const tracker = { linear: 'Linear', jira: 'Jira', github: 'GitHub', other: '' }[task.tracker];
  return [`${task.priority.charAt(0).toUpperCase()}${task.priority.slice(1)}`, task.owner ?? '', tracker].filter(Boolean);
}

export function ContextDrawer({
  page,
  headings,
  pageTitles,
  canWrite = true,
  onSelectPage,
  onOpenSource,
  onCopyMarkdown,
  onCommentMerged,
  onNotify,
  viewer = { subject: null, isAdmin: false },
  focusThreadId = null,
  comments = {},
}: {
  page: PageReadResponse;
  headings: TocHeading[];
  pageTitles?: ReadonlyMap<string, string>;
  /** False on read-only previews and for viewers: hides comment creation and resolution actions. */
  canWrite?: boolean;
  onSelectPage: (path: string) => void;
  onOpenSource: (source: SourceRef, sectorCode: string) => void;
  onCopyMarkdown?: () => void;
  onCommentMerged: () => void;
  onNotify?: Notify;
  /** Who is signed in, to decide which comments they may edit or delete. */
  viewer?: { subject: string | null; isAdmin: boolean };
  /** Open the Comments tab on this thread (from a notification). */
  focusThreadId?: string | null;
  /** What ties the threads to the words on the page; passed on to the Comments tab. */
  comments?: Pick<
    ComponentProps<typeof CommentsPanel>,
    'quote' | 'onQuoteChange' | 'commentsVersion' | 'onThreadsChange' | 'onShowQuote'
  >;
}) {
  const developerMode = useDeveloperMode();
  const copy = useModeCopy();
  const { frontmatter, backlinks, outgoing_links } = page;
  const rawNonSourceLinks = outgoing_links.filter((l) => l.link_type !== 'source');
  // Deduplicate links to the same page (e.g., both a typed relation and an inline wikilink),
  // preferring the typed `rel:*` entry when both exist.
  const dedupedBacklinks = (() => {
    const map = new Map<string, (typeof backlinks)[number]>();
    for (const bl of backlinks) {
      const prev = map.get(bl.source_path);
      if (!prev || (!prev.link_type.startsWith('rel:') && bl.link_type.startsWith('rel:'))) {
        map.set(bl.source_path, bl);
      }
    }
    return [...map.values()];
  })();
  const nonSourceLinks = (() => {
    const map = new Map<string, (typeof rawNonSourceLinks)[number]>();
    for (const l of rawNonSourceLinks) {
      const key = /^[a-z][a-z0-9+.-]*:/i.test(l.target_path)
        ? l.target_path
        : (wikiTargetToPath(l.target_path) ?? l.target_path);
      const prev = map.get(key);
      if (!prev || (!prev.link_type.startsWith('rel:') && l.link_type.startsWith('rel:'))) {
        map.set(key, l);
      }
    }
    return [...map.values()];
  })();
  const formatSourceType = (type: SourceRef['type']): string => {
    switch (type) {
      case 'linear_issue':
        return 'Linear';
      case 'pr':
        return 'PR';
      case 'url':
        return 'Link';
      case 'commit':
        return 'Commit';
      case 'raw_capture':
        return 'Capture';
      default:
        return 'Source';
    }
  };
  const properties = Object.entries(frontmatter.properties ?? {});
  const relations = frontmatter.relations ?? [];
  const titleFor = (path: string) =>
    pageTitles?.get(path) ?? formatSpaceName(formatPageSlug(path));
  const relationLabel = (linkType: string) =>
    linkType.startsWith('rel:') ? linkType.slice(4).replace(/_/g, ' ') : null;
  const [tab, setTab] = useState<'outline' | 'comments'>('outline');
  const [activeId, setActiveId] = useState<string | null>(headings[0]?.id ?? null);

  const [actions, setActions] = useState<ExtractedActionItem[]>([]);
  const [copiedActions, setCopiedActions] = useState(false);
  const [openCommentCount, setOpenCommentCount] = useState(0);

  useEffect(() => {
    if (focusThreadId) setTab('comments');
  }, [focusThreadId]);

  const quote = comments.quote;
  useEffect(() => {
    if (quote) setTab('comments');
  }, [quote]);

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

  useEffect(() => {
    let cancelled = false;
    setCopiedActions(false);
    api
      .extractPageActions(page.page_path)
      .then((res) => {
        if (!cancelled) setActions(res.actions);
      })
      .catch(() => {
        if (!cancelled) setActions([]);
      });
    return () => {
      cancelled = true;
    };
  }, [page.page_path, page.revision]);

  return (
    <aside
      aria-label="Document outline, provenance & comments"
      className="w-full xl:w-[276px] shrink-0 border-t xl:border-t-0 border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-6 xl:pl-2 xl:pr-6 py-7 xl:pt-10 space-y-6 text-xs xl:overflow-y-auto app-scroll"
    >
      {/* Unified margin mode switcher */}
      <div
        role="tablist"
        aria-label="Margin panel"
        className="grid grid-cols-2 p-0.5 rounded-sm bg-[var(--bg-subtle)]"
      >
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'outline'}
          onClick={() => setTab('outline')}
          className={`flex items-center justify-center gap-1.5 py-1.5 text-xs font-medium rounded-sm transition cursor-pointer ${
            tab === 'outline'
              ? 'bg-[var(--bg-card)] text-[var(--ink-primary)] shadow-[var(--shadow-xs)]'
              : 'text-[var(--ink-muted)] hover:text-[var(--ink-primary)]'
          }`}
        >
          <span>Outline</span>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={tab === 'comments'}
          onClick={() => setTab('comments')}
          className={`flex items-center justify-center gap-1.5 py-1.5 text-xs font-medium rounded-sm transition cursor-pointer ${
            tab === 'comments'
              ? 'bg-[var(--bg-card)] text-[var(--ink-primary)] shadow-[var(--shadow-xs)]'
              : 'text-[var(--ink-muted)] hover:text-[var(--ink-primary)]'
          }`}
        >
          <span>Comments</span>
          {openCommentCount > 0 && (
            <span className="tabular font-normal text-[var(--ink-muted)]">
              {openCommentCount}
            </span>
          )}
        </button>
      </div>

      {tab === 'outline' ? (
        <div className="space-y-7">
          {headings.length > 0 && (
            <section>
              <h3 className="text-xs font-semibold text-[var(--ink-primary)] mb-3">
                On this page
              </h3>
              <ul className="border-l border-[var(--border-subtle)] space-y-0.5">
                {headings.map((h) => {
                  const isActive = activeId === h.id;
                  return (
                    <li key={h.id}>
                      <a
                        href={`${routeHref({ kind: 'page', path: page.page_path })}#${h.id}`}
                        data-outline-link
                        onClick={() => setActiveId(h.id)}
                        style={{ paddingInlineStart: h.level === 3 ? '1.35rem' : '0.85rem' }}
                        className={`block py-1 -ml-px border-l-[1.5px] transition-colors truncate ${
                          isActive
                            ? 'lit-edge text-[var(--ink-primary)] font-medium'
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

          {/* Tracked code paths for automated doc-sync matching */}
          {frontmatter.code_paths && frontmatter.code_paths.length > 0 && (
            <section>
              <h3 className="text-xs font-semibold text-[var(--ink-primary)] mb-2">Tracked code</h3>
              <ul className="flex flex-wrap gap-1.5">
                {frontmatter.code_paths.map((glob) => (
                  <li key={glob}>
                    <code className="inline-block font-mono text-2xs px-1.5 py-0.5 rounded-sm bg-[var(--bg-subtle)] border border-[var(--border-subtle)] text-[var(--ink-secondary)] break-all">
                      {glob}
                    </code>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {/* Page type, tags, and typed properties from the ontology */}
          <section>
              <h3 className="text-xs font-semibold text-[var(--ink-primary)] mb-2.5">Properties</h3>
              <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-xs">
                <dt className="text-[var(--ink-muted)]">Type</dt>
                <dd className="text-[var(--ink-primary)]">{formatSpaceName(frontmatter.page_type)}</dd>
                {frontmatter.tags.length > 0 && (
                  <>
                    <dt className="text-[var(--ink-muted)]">Tags</dt>
                    <dd className="text-[var(--ink-primary)]">{frontmatter.tags.join(', ')}</dd>
                  </>
                )}
                {properties.map(([name, value]) => (
                  <div key={name} className="contents">
                    <dt className="text-[var(--ink-muted)]">{formatSpaceName(name.replace(/_/g, ' '))}</dt>
                    <dd className="text-[var(--ink-primary)] truncate">
                      {Array.isArray(value) ? value.join(', ') : String(value)}
                    </dd>
                  </div>
                ))}
              </dl>
          </section>

          {/* Typed relations from the ontology (Developer mode only; Simple mode shows them under Related pages) */}
          {developerMode && relations.length > 0 && (
            <section>
              <h3 className="text-xs font-semibold text-[var(--ink-primary)] mb-2.5">
                Relations ({relations.length})
              </h3>
              <ul className="space-y-1">
                {relations.map((r, i) => (
                  <li key={`${r.rel}-${r.to}-${i}`}>
                    <button
                      type="button"
                      disabled={!r.to.endsWith('.md')}
                      onClick={() => onSelectPage(r.to)}
                      className="w-full flex items-center gap-2 px-2 py-1 rounded-sm enabled:hover:bg-[var(--bg-hover)] text-left enabled:cursor-pointer"
                    >
                      <span className="shrink-0 text-2xs px-1.5 py-0.5 rounded-sm bg-[var(--accent-soft)] text-[var(--accent)]">
                        {r.rel.replace(/_/g, ' ')}
                      </span>
                      <span className="min-w-0 truncate font-mono text-2xs text-[var(--ink-primary)]">{r.to}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {/* Interactive Provenance & Citations */}
          {frontmatter.sources.length > 0 && (
            <section>
              <h3 className="text-xs font-semibold text-[var(--ink-primary)] mb-2.5">
                {copy.sourcesHeading(frontmatter.sources.length)}
              </h3>
              <ul>
                {frontmatter.sources.map((src, i) => {
                  const sectorCode = `S${String(i + 1).padStart(2, '0')}`;
                  return (
                    <li key={i}>
                      <button
                        type="button"
                        onClick={() => onOpenSource(src, sectorCode)}
                        className="group flex items-center justify-between gap-2 -mx-2 w-[calc(100%+1rem)] px-2 py-1.5 rounded-sm hover:bg-[var(--bg-hover)] transition-colors cursor-pointer text-left"
                      >
                        <div className="min-w-0 flex items-center gap-2">
                          {developerMode && (
                            <span className="tabular font-mono text-2xs font-semibold px-1.5 py-0.5 rounded-sm bg-[var(--accent-soft)] text-[var(--accent)] shrink-0">
                              {sectorCode}
                            </span>
                          )}
                          <span
                            className={`text-xs text-[var(--ink-secondary)] group-hover:text-[var(--ink-primary)] truncate ${
                              developerMode ? 'font-mono' : ''
                            }`}
                          >
                            {developerMode ? src.ref : src.title || src.ref}
                          </span>
                          <span className="text-2xs text-[var(--ink-muted)] shrink-0">
                            {formatSourceType(src.type)}
                          </span>
                        </div>
                        <ExternalLink
                          className="w-3.5 h-3.5 text-[var(--ink-faint)] group-hover:text-[var(--accent)] shrink-0 transition-colors"
                          aria-hidden="true"
                        />
                      </button>
                    </li>
                  );
                })}
              </ul>
            </section>
          )}

          {/* Tasks still open on the page */}
          {actions.length > 0 && (
            <section className="space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <h3 className="flex items-center gap-1.5 text-xs font-semibold text-[var(--ink-primary)]">
                  <span>Open tasks ({actions.length})</span>
                </h3>
                <button
                  type="button"
                  onClick={async () => {
                    const md = actions
                      .map(
                        (a) =>
                          `- [ ] ${a.title}${describeTask(a).length > 0 ? ` (${describeTask(a).join(', ')})` : ''}`,
                      )
                      .join('\n');
                    const ok = await copyText(md);
                    setCopiedActions(ok);
                    if (!ok) {
                      onNotify?.('Could not copy the tasks. Select the text and copy it manually.', 'error');
                      return;
                    }
                    onNotify?.('Open tasks copied');
                    setTimeout(() => setCopiedActions(false), 1600);
                  }}
                  className="inline-flex items-center gap-1 text-2xs font-medium text-[var(--ink-muted)] hover:text-[var(--ink-primary)] cursor-pointer"
                >
                  {copiedActions ? (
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
              <ul className="space-y-1.5">
                {actions.map((a, idx) => (
                  <li
                    key={`${a.title}-${idx}`}
                    className="py-1 space-y-0.5"
                  >
                    <div className="text-xs font-medium text-[var(--ink-primary)] leading-snug">
                      {a.title}
                    </div>
                    {describeTask(a).length > 0 && (
                      <div className="text-2xs text-[var(--ink-muted)]">{describeTask(a).join(' · ')}</div>
                    )}
                  </li>
                ))}
              </ul>
            </section>
          )}

          {/* Relationships & Backlinks */}
          {(dedupedBacklinks.length > 0 || nonSourceLinks.length > 0) && (
            <section>
              <h3 className="text-xs font-semibold text-[var(--ink-primary)] mb-2.5">
                Related pages
              </h3>
              <ul className="space-y-1">
                {dedupedBacklinks.map((bl, i) => (
                  <li key={`in-${i}`}>
                    <button
                      type="button"
                      onClick={() => onSelectPage(bl.source_path)}
                      className="w-full text-left flex items-center gap-1.5 py-1 text-[var(--ink-secondary)] hover:text-[var(--accent)] cursor-pointer transition-colors"
                    >
                      <ArrowLeft className="w-3 h-3 text-[var(--ink-faint)] shrink-0" aria-hidden="true" />
                      <span className="truncate">{titleFor(bl.source_path)}</span>
                      {developerMode && relationLabel(bl.link_type) && (
                        <span className="ml-auto shrink-0 text-2xs text-[var(--ink-muted)]">
                          {relationLabel(bl.link_type)} this
                        </span>
                      )}
                    </button>
                  </li>
                ))}
                {nonSourceLinks.map((l, i) => {
                  const targetWiki = /^[a-z][a-z0-9+.-]*:/i.test(l.target_path)
                    ? null
                    : wikiTargetToPath(l.target_path);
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
                          <span className="truncate">{titleFor(targetWiki)}</span>
                          {developerMode && relationLabel(l.link_type) && (
                            <span className="ml-auto shrink-0 text-2xs text-[var(--ink-muted)]">
                              {relationLabel(l.link_type)}
                            </span>
                          )}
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
              <h3 className="flex items-center gap-1.5 text-xs font-semibold text-[var(--status-amber)] mb-2.5">
                <ShieldAlert className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Decision ledger</span>
              </h3>
              {frontmatter.superseded_by && (
                <button
                  type="button"
                  onClick={() => onSelectPage(frontmatter.superseded_by!)}
                  className="w-full text-left mb-2.5 p-2.5 rounded-sm bg-[var(--status-amber-bg)] border border-[var(--status-amber-border)] text-[var(--status-amber)] hover:underline cursor-pointer"
                >
                  Superseded by{' '}
                  <span className="font-medium">
                    {titleFor(frontmatter.superseded_by)}
                  </span>
                </button>
              )}
              <ul className="space-y-3">
                {frontmatter.superseded_decisions.map((sd, i) => (
                  <li key={i} className="pl-2.5 border-l border-[var(--border-default)] space-y-1">
                    <div className="text-2xs font-mono text-[var(--ink-muted)] tabular">{sd.date}</div>
                    <div className="line-through text-[var(--status-red)]">{sd.replaced}</div>
                    <div className="text-[var(--status-green)] font-medium">{sd.with}</div>
                    {sd.rationale && <div className="text-[var(--ink-secondary)]">{sd.rationale}</div>}
                  </li>
                ))}
              </ul>
            </section>
          )}

          {/* Progressive Disclosure: Document Details */}
          <details className="pt-4 border-t border-[var(--border-subtle)] group">
            <summary className="list-none flex items-center justify-between cursor-pointer text-xs font-medium text-[var(--ink-muted)] hover:text-[var(--ink-primary)]">
              <span>{copy.detailsHeading}</span>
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
                  className="w-full inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-sm text-2xs font-medium bg-[var(--bg-subtle)] hover:bg-[var(--bg-active)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] border border-[var(--border-subtle)] cursor-pointer transition-colors"
                >
                  <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>{developerMode ? 'Copy raw Markdown' : 'Copy Markdown'}</span>
                </button>
              )}
              {developerMode ? (
                <dl className="space-y-2 text-2xs font-mono text-[var(--ink-secondary)] tabular">
                  <div>
                    <dt className="font-sans text-2xs text-[var(--ink-muted)]">Canonical Path</dt>
                    <dd className="break-all">{page.page_path}</dd>
                  </div>
                  <div>
                    <dt className="font-sans text-2xs text-[var(--ink-muted)]">Page ID</dt>
                    <dd className="break-all">{frontmatter.id}</dd>
                  </div>
                  <div>
                    <dt className="font-sans text-2xs text-[var(--ink-muted)]">Head Commit</dt>
                    <dd className="break-all">{page.revision.slice(0, 12)}</dd>
                  </div>
                  <div>
                    <dt className="font-sans text-2xs text-[var(--ink-muted)]">Content SHA-256</dt>
                    <dd className="break-all">{page.content_hash.slice(0, 16)}…</dd>
                  </div>
                </dl>
              ) : (
                <dl className="space-y-2 text-2xs text-[var(--ink-secondary)] tabular">
                  <div>
                    <dt className="text-[var(--ink-muted)]">Last updated</dt>
                    <dd>{formatShortDate(frontmatter.updated_at)}</dd>
                  </div>
                </dl>
              )}
            </div>
          </details>
        </div>
      ) : null}

      <CommentsPanel
        page={page}
        headings={headings}
        canWrite={canWrite}
        viewer={viewer}
        hidden={tab !== 'comments'}
        focusThreadId={focusThreadId}
        {...comments}
        onOpenCountChange={setOpenCommentCount}
        onCommentMerged={onCommentMerged}
        onNotify={onNotify}
      />
    </aside>
  );
}
