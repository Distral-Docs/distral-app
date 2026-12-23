import { useEffect, useState, type FormEvent } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronRight,
  Copy,
  ExternalLink,
  GitMerge,
  ListChecks,
  ListTree,
  MessageSquare,
  RotateCcw,
  ShieldAlert,
  Trash2,
} from 'lucide-react';
import { api, ApiError, type ExtractedActionItem, type PageComment, type PageReadResponse, type SourceRef } from '../api';
import { formatPageSlug, formatShortDate, formatSpaceName } from '../ui/platform';
import { wikiTargetToPath } from '../ui/markdown-render';
import { useDeveloperMode, useModeCopy } from './DeveloperMode';
import type { TocHeading } from './MarkdownRenderer';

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
  onNotify?: (msg: string) => void;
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

  // Inline comment threads state
  const [comments, setComments] = useState<PageComment[]>([]);
  const [actions, setActions] = useState<ExtractedActionItem[]>([]);
  const [copiedActions, setCopiedActions] = useState(false);
  const [loadingComments, setLoadingComments] = useState(false);
  const [commentBody, setCommentBody] = useState('');
  const [sectionAnchor, setSectionAnchor] = useState('');
  const [suggestedMd, setSuggestedMd] = useState('');
  const [showSuggestionBox, setShowSuggestionBox] = useState(false);
  const [posting, setPosting] = useState(false);
  const [busyCommentId, setBusyCommentId] = useState<string | null>(null);
  const [commentError, setCommentError] = useState<string | null>(null);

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

  useEffect(() => {
    let cancelled = false;
    setLoadingComments(true);
    setCommentError(null);
    api
      .listComments(page.page_path)
      .then((res) => {
        if (!cancelled) setComments(res.comments);
      })
      .catch(() => {
        if (!cancelled) setComments([]);
      })
      .finally(() => {
        if (!cancelled) setLoadingComments(false);
      });
    return () => {
      cancelled = true;
    };
  }, [page.page_path, page.revision]);

  const openComments = comments.filter((c) => c.status === 'open');
  const closedComments = comments.filter((c) => c.status !== 'open');

  async function handlePostComment(e: FormEvent) {
    e.preventDefault();
    if (!commentBody.trim()) return;
    setPosting(true);
    setCommentError(null);
    try {
      const res = await api.createComment({
        page_path: page.page_path,
        section_heading: sectionAnchor || undefined,
        body: commentBody.trim(),
        suggested_markdown: showSuggestionBox && suggestedMd.trim() ? suggestedMd.trim() : undefined,
      });
      setComments((prev) => [res.comment, ...prev]);
      setCommentBody('');
      setSuggestedMd('');
      setShowSuggestionBox(false);
      onNotify?.('Comment added');
    } catch (err) {
      setCommentError(err instanceof ApiError ? err.message : 'Failed to post comment');
    } finally {
      setPosting(false);
    }
  }

  async function handleResolveComment(
    id: string,
    action: 'resolve' | 'reopen' | 'merge',
  ) {
    setBusyCommentId(id);
    setCommentError(null);
    try {
      const res = await api.resolveComment(id, {
        action,
        expected_revision: action === 'merge' ? page.revision : undefined,
      });
      setComments((prev) => prev.map((c) => (c.id === id ? res.comment : c)));
      if (action === 'merge') {
        onNotify?.('Merged comment into canonical page');
        onCommentMerged();
      } else if (action === 'resolve') {
        onNotify?.('Comment resolved');
      }
    } catch (err) {
      setCommentError(err instanceof ApiError ? err.message : 'Action failed');
    } finally {
      setBusyCommentId(null);
    }
  }

  async function handleDeleteComment(id: string) {
    setBusyCommentId(id);
    try {
      await api.deleteComment(id);
      setComments((prev) => prev.filter((c) => c.id !== id));
    } finally {
      setBusyCommentId(null);
    }
  }

  return (
    <aside
      aria-label="Document outline, provenance & comments"
      className="w-full xl:w-[276px] shrink-0 border-t xl:border-t-0 xl:border-l border-[var(--border-subtle)] bg-[var(--bg-canvas)] xl:bg-[var(--bg-sidebar)]/45 px-6 xl:px-5 py-7 xl:py-8 space-y-6 text-xs xl:overflow-y-auto app-scroll"
    >
      {/* Unified margin mode switcher */}
      <div
        role="tablist"
        aria-label="Margin panel"
        className="grid grid-cols-2 p-0.5 rounded-sm bg-[var(--bg-subtle)] border border-[var(--border-subtle)]"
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
          <ListTree className="w-3.5 h-3.5" aria-hidden="true" />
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
          <MessageSquare className="w-3.5 h-3.5" aria-hidden="true" />
          <span>Comments</span>
          {openComments.length > 0 && (
            <span className="tabular px-1.5 py-0.2 text-2xs font-semibold rounded-full bg-[var(--accent)] text-[var(--accent-ink)]">
              {openComments.length}
            </span>
          )}
        </button>
      </div>

      {tab === 'outline' ? (
        <div className="space-y-7">
          {/* Live signal-red scrollspy: on this page */}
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
                        href={`#${h.id}`}
                        onClick={() => setActiveId(h.id)}
                        style={{ paddingInlineStart: h.level === 3 ? '1.35rem' : '0.85rem' }}
                        className={`block py-1 -ml-px border-l-2 transition-colors truncate ${
                          isActive
                            ? 'glow-edge text-[var(--ink-primary)] font-medium'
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

          {/* Typed properties from the ontology */}
          {properties.length > 0 && (
            <section>
              <h3 className="text-xs font-semibold text-[var(--ink-primary)] mb-2.5">Properties</h3>
              <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
                {properties.map(([name, value]) => (
                  <div key={name} className="contents">
                    <dt className="text-[var(--ink-muted)]">{name.replace(/_/g, ' ')}</dt>
                    <dd className="text-[var(--ink-primary)] font-medium truncate">
                      {Array.isArray(value) ? value.join(', ') : String(value)}
                    </dd>
                  </div>
                ))}
              </dl>
            </section>
          )}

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
              <ul className="space-y-1.5">
                {frontmatter.sources.map((src, i) => {
                  const sectorCode = `S${String(i + 1).padStart(2, '0')}`;
                  return (
                    <li key={i}>
                      <button
                        type="button"
                        onClick={() => onOpenSource(src, sectorCode)}
                        className="w-full group flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-sm bg-[var(--bg-subtle)]/75 hover:bg-[var(--bg-active)] border border-[var(--border-subtle)] transition cursor-pointer text-left"
                      >
                        <div className="min-w-0 flex items-center gap-2">
                          {developerMode && (
                            <span className="tabular font-mono text-2xs font-semibold px-1.5 py-0.5 rounded-sm bg-[var(--accent-soft)] text-[var(--accent)] shrink-0">
                              {sectorCode}
                            </span>
                          )}
                          <span
                            className={`text-2xs font-medium text-[var(--ink-primary)] truncate ${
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

          {/* Extracted Follow-up Tickets */}
          {actions.length > 0 && (
            <section className="space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <h3 className="flex items-center gap-1.5 text-xs font-semibold text-[var(--ink-primary)]">
                  <ListChecks className="w-3.5 h-3.5 text-[var(--accent)]" aria-hidden="true" />
                  <span>Follow-up Tickets ({actions.length})</span>
                </h3>
                <button
                  type="button"
                  onClick={async () => {
                    const md = actions
                      .map(
                        (a) =>
                          `- [ ] [${a.priority.toUpperCase()}] ${a.title} (${a.tracker}${a.owner ? `, @${a.owner}` : ''})`,
                      )
                      .join('\n');
                    await navigator.clipboard?.writeText(md);
                    setCopiedActions(true);
                    onNotify?.('Follow-up tickets copied');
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
                    className="p-2 rounded-sm border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 space-y-1"
                  >
                    <div className="text-xs font-medium text-[var(--ink-primary)] leading-snug">
                      {a.title}
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5 text-2xs font-mono text-[var(--ink-muted)]">
                      <span
                        className={`px-1.5 py-0.5 rounded-full capitalize ${
                          a.priority === 'urgent' || a.priority === 'high'
                            ? 'bg-[var(--status-amber-bg)] text-[var(--status-amber)]'
                            : 'bg-[var(--bg-card)] text-[var(--ink-secondary)] border border-[var(--border-subtle)]'
                        }`}
                      >
                        {a.priority}
                      </span>
                      <span>{a.tracker}</span>
                      {a.owner && <span>· {a.owner}</span>}
                    </div>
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
                    <div className="text-[var(--status-green)] font-medium">→ {sd.with}</div>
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
      ) : (
        <div className="space-y-4">
          {commentError && (
            <div
              role="alert"
              className="p-2.5 rounded-sm text-2xs bg-[var(--status-red-bg)] text-[var(--status-red)] border border-[var(--status-red-border)]"
            >
              {commentError}
            </div>
          )}

          {/* Add Margin Comment Form */}
          {canWrite && (
            <form
              onSubmit={handlePostComment}
              className="p-3 rounded-lg bg-[var(--bg-card)] border border-[var(--border-subtle)] shadow-[var(--shadow-xs)] space-y-2.5"
            >
            {headings.length > 0 && (
              <select
                aria-label="Target section"
                value={sectionAnchor}
                onChange={(e) => setSectionAnchor(e.target.value)}
                className="w-full px-2 py-1 text-2xs rounded-sm bg-[var(--bg-card)] border border-[var(--border-subtle)] text-[var(--ink-secondary)] focus:outline-none"
              >
                <option value="">General page thread</option>
                {headings.map((h) => (
                  <option key={h.id} value={h.text}>
                    Section: {h.text}
                  </option>
                ))}
              </select>
            )}

            <textarea
              value={commentBody}
              onChange={(e) => setCommentBody(e.target.value)}
              placeholder="Add review note or canonical update…"
              rows={3}
              required
              className="w-full p-2 text-xs rounded-sm bg-[var(--bg-card)] border border-[var(--border-subtle)] text-[var(--ink-primary)] placeholder:text-[var(--ink-faint)] focus:border-[var(--accent)] focus:outline-none resize-none"
            />

            {showSuggestionBox && (
              <textarea
                value={suggestedMd}
                onChange={(e) => setSuggestedMd(e.target.value)}
                placeholder="Optional Markdown to merge directly into doc…"
                rows={3}
                className="w-full p-2 text-2xs font-mono rounded-sm bg-[var(--bg-card)] border border-[var(--border-subtle)] text-[var(--ink-primary)] placeholder:text-[var(--ink-faint)] focus:border-[var(--accent)] focus:outline-none resize-none"
              />
            )}

            <div className="flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => setShowSuggestionBox((s) => !s)}
                className="text-2xs font-medium text-[var(--accent)] hover:underline cursor-pointer"
              >
                {showSuggestionBox ? 'Hide doc snippet' : '+ Suggest doc edit'}
              </button>
              <button
                type="submit"
                disabled={posting || !commentBody.trim()}
                className="px-3 py-1 rounded-sm text-xs font-medium text-[var(--accent-ink)] bg-[var(--accent)] hover:bg-[var(--accent-hover)] disabled:opacity-50 cursor-pointer"
              >
                {posting ? 'Posting…' : 'Post'}
              </button>
            </div>
          </form>
          )}

          {loadingComments && comments.length === 0 ? (
            <div className="text-center py-4 text-[var(--ink-muted)]">Loading comments…</div>
          ) : openComments.length === 0 ? (
            <div className="py-4 text-center text-xs text-[var(--ink-muted)]">
              No open margin comments on this page.
            </div>
          ) : (
            <div className="space-y-3">
              {openComments.map((cmt) => (
                <article
                  key={cmt.id}
                  className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] shadow-[var(--shadow-xs)] overflow-hidden"
                >
                  <div className="p-3 space-y-2">
                    <div className="flex items-center gap-2">
                      <span
                        aria-hidden="true"
                        className="w-5 h-5 rounded-full bg-[var(--accent-soft)] text-[var(--accent)] text-2xs font-semibold inline-flex items-center justify-center shrink-0"
                      >
                        {cmt.author.charAt(0).toUpperCase()}
                      </span>
                      <span className="font-medium text-[var(--ink-primary)] truncate">{cmt.author}</span>
                      <span className="ml-auto text-2xs text-[var(--ink-muted)] tabular shrink-0">
                        {formatShortDate(cmt.created_at)}
                      </span>
                    </div>

                    {cmt.section_heading && (
                      <div className="text-2xs text-[var(--ink-muted)] truncate">
                        On <span className="font-medium text-[var(--ink-secondary)]">{cmt.section_heading}</span>
                      </div>
                    )}

                    <p className="text-xs text-[var(--ink-body)] leading-relaxed whitespace-pre-wrap break-words">
                      {cmt.body}
                    </p>

                    {cmt.suggested_markdown && (
                      <div className="rounded-sm bg-[var(--status-green-bg)] px-2.5 py-2">
                        <div className="text-2xs font-medium text-[var(--status-green)]">Suggested text</div>
                        <pre className="mt-1 text-2xs font-mono text-[var(--ink-primary)] whitespace-pre-wrap break-words">
                          {cmt.suggested_markdown}
                        </pre>
                      </div>
                    )}
                  </div>

                  {canWrite && (
                    <div className="px-2 py-1.5 flex items-center gap-1 border-t border-[var(--border-subtle)] bg-[var(--bg-sidebar)]">
                      <button
                        type="button"
                        disabled={busyCommentId === cmt.id}
                        onClick={() => handleResolveComment(cmt.id, 'resolve')}
                        className="inline-flex items-center gap-1 px-2 py-1 rounded-sm text-2xs font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-50 transition cursor-pointer"
                      >
                        <Check className="w-3 h-3" aria-hidden="true" />
                        <span>Resolve</span>
                      </button>
                      {/* Filled only when there is suggested text; otherwise merging adds the comment itself. */}
                      <button
                        type="button"
                        disabled={busyCommentId === cmt.id}
                        onClick={() => handleResolveComment(cmt.id, 'merge')}
                        className={`inline-flex items-center gap-1 px-2 py-1 rounded-sm text-2xs font-medium disabled:opacity-50 transition cursor-pointer ${
                          cmt.suggested_markdown
                            ? 'text-[var(--accent-ink)] bg-[var(--accent)] hover:bg-[var(--accent-hover)]'
                            : 'text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-hover)]'
                        }`}
                      >
                        <GitMerge className="w-3 h-3" aria-hidden="true" />
                        <span>Merge into Doc</span>
                      </button>
                      <button
                        type="button"
                        disabled={busyCommentId === cmt.id}
                        onClick={() => handleDeleteComment(cmt.id)}
                        aria-label="Delete comment"
                        className="ml-auto p-1.5 rounded-sm text-[var(--ink-faint)] hover:text-[var(--status-red)] hover:bg-[var(--bg-hover)] cursor-pointer"
                      >
                        <Trash2 className="w-3 h-3" aria-hidden="true" />
                      </button>
                    </div>
                  )}
                </article>
              ))}
            </div>
          )}

          {closedComments.length > 0 && (
            <details className="pt-3 border-t border-[var(--border-subtle)] group">
              <summary className="list-none flex items-center justify-between cursor-pointer text-2xs font-medium text-[var(--ink-muted)] hover:text-[var(--ink-primary)]">
                <span>Resolved &amp; merged ({closedComments.length})</span>
                <ChevronRight
                  className="w-3.5 h-3.5 transition-transform group-open:rotate-90"
                  aria-hidden="true"
                />
              </summary>
              <div className="mt-2.5 space-y-2">
                {closedComments.map((cmt) => (
                  <div
                    key={cmt.id}
                    className="p-2.5 rounded-sm border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 space-y-1.5 text-2xs"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span
                        className={`px-1.5 py-0.2 rounded-full text-2xs font-medium ${
                          cmt.status === 'merged'
                            ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                            : 'bg-[var(--status-green-bg)] text-[var(--status-green)]'
                        }`}
                      >
                        {cmt.status === 'merged'
                          ? developerMode && cmt.merged_revision
                            ? `Merged · ${cmt.merged_revision.slice(0, 7)}`
                            : 'Merged'
                          : 'Resolved'}
                      </span>
                      {canWrite && (
                        <button
                          type="button"
                          onClick={() => handleResolveComment(cmt.id, 'reopen')}
                          className="inline-flex items-center gap-1 text-2xs text-[var(--ink-muted)] hover:text-[var(--ink-primary)] cursor-pointer"
                        >
                          <RotateCcw className="w-3 h-3" aria-hidden="true" />
                          <span>Reopen</span>
                        </button>
                      )}
                    </div>
                    <div className="text-[var(--ink-secondary)] line-clamp-2">{cmt.body}</div>
                  </div>
                ))}
              </div>
            </details>
          )}
        </div>
      )}
    </aside>
  );
}
