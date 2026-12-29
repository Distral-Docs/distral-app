import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Copy,
  CornerDownLeft,
  Download,
  FileText,
  Inbox,
  KeyRound,
  Moon,
  Plus,
  Printer,
  Search,
  Sun,
  Upload,
  X,
} from 'lucide-react';
import { api, type SearchHit } from '../api';
import {
  formatSpaceName,
  useNativeDialog,
  type FlatPageItem,
  type ThemeMode,
} from '../ui/platform';
import { buildMatcher, filterHits, highlightParts } from '../ui/search-filter';
import { formatPageSlug } from '../ui/platform';
import { useModeCopy } from './DeveloperMode';

/** The words of a snippet, without the Markdown around them. */
function cleanSnippetText(snippet: string): string {
  return snippet
    // Marks at the start of a line: headings, quotes, callouts, list bullets and to-do boxes.
    .replace(/^[ \t]*#{1,6}[ \t]+/gm, '')
    .replace(/^[ \t]*(?:>[ \t]?)+(?:\[!\w+\][+-]?[ \t]*)?/gm, '')
    .replace(/^[ \t]*[-*+][ \t]+(?:\[[ xX]\][ \t]+)?/gm, '· ')
    // Table rules, then the bars between cells.
    .replace(/^[ \t]*\|?[ \t:|-]*-{3,}[ \t:|-]*$/gm, ' ')
    .replace(/^[ \t]*\|(.*)\|[ \t]*$/gm, (_m, cells: string) => cells.replace(/\s*\|\s*/g, ' · ').trim())
    .replace(/<!--[\s\S]*?(?:-->|$)/g, ' ')
    .replace(/<\/?(?:details|summary|br)\b[^>]*>/gi, ' ')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/(^|[^\]])\[([^\]]+)\]\([^)\s]+(?:\s+"[^"]*")?\)/g, '$1$2')
    .replace(/(\*\*|__)(?=\S)(.+?)\1/g, '$2')
    .replace(/(^|[^*\w])\*(?=[^\s*])([^*\n]+)\*(?!\w)/g, '$1$2')
    // Diagram and code fences are markup, not words from the page.
    .replace(/(```|~~~)[\w-]*/g, ' ')
    .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, '$2')
    .replace(/\[\[([^\]]+)\]\]/g, (_m, target: string) => formatSpaceName(formatPageSlug(target)))
    .replace(/`([^`\n]+)`/g, '$1');
}

/** The snippet without the page's title or heading in front, which the result already shows above it. */
export function snippetBody(hit: Pick<SearchHit, 'title' | 'heading_path' | 'snippet'>): string {
  let text = cleanSnippetText(hit.snippet).replace(/^[\s·]+/, '').trim();
  const heading = hit.heading_path.split(' > ').pop() ?? '';
  for (const lead of [hit.title, heading]) {
    const rest = text.slice(lead.length);
    if (lead && text.startsWith(lead) && /^\s+\S/.test(rest)) text = rest.replace(/^[\s·]+/, '');
  }
  return text;
}

type EmptyCommandEntry =
  | { kind: 'page'; item: FlatPageItem }
  | {
      kind: 'action';
      id: string;
      label: string;
      hint: string;
      icon: 'new' | 'activity' | 'import' | 'tokens' | 'theme' | 'copy' | 'export' | 'print';
      run: () => void;
    };

type CommandEntry = EmptyCommandEntry | { kind: 'hit'; hit: SearchHit };

export function SearchModal({
  open,
  pages,
  theme,
  onClose,
  onSelectPage,
  onOpenNewPage,
  onOpenActivity,
  onOpenImport,
  onOpenTokens,
  onToggleTheme,
  onCopyMarkdown,
  onPrintPage,
  onExportBundle,
}: {
  open: boolean;
  pages: FlatPageItem[];
  theme: ThemeMode;
  onClose: () => void;
  onSelectPage: (path: string) => void;
  onOpenNewPage?: () => void;
  onOpenActivity: () => void;
  onOpenImport?: () => void;
  onOpenTokens: () => void;
  onToggleTheme: () => void;
  onCopyMarkdown?: () => void;
  onPrintPage?: () => void;
  onExportBundle?: () => void;
}) {
  const copy = useModeCopy();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const [query, setQuery] = useState('');
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [useRegex, setUseRegex] = useState(false);
  const [wholeWord, setWholeWord] = useState(false);
  const [includeRaw, setIncludeRaw] = useState(false);
  const [rawHits, setRawHits] = useState<SearchHit[]>([]);
  const [loading, setLoading] = useState(false);
  /** The search the results on screen answer, so Enter never opens a page from an earlier one. */
  const [settled, setSettled] = useState<string | null>(null);
  /** The search Enter was pressed for while it was still running. */
  const enterFor = useRef<string | null>(null);
  /** The words the results are for, when a misspelled one was put right. */
  const [corrected, setCorrected] = useState<string | null>(null);
  const [searchError, setSearchError] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const [activeIndex, setActiveIndex] = useState(0);

  useNativeDialog(dialogRef, open, onClose);

  useEffect(() => {
    if (open) {
      setActiveIndex(0);
      requestAnimationFrame(() => {
        inputRef.current?.focus();
        // The last search is still there to go back to; typing replaces it.
        inputRef.current?.select();
      });
    }
    enterFor.current = null;
  }, [open]);

  const searchKey = `${includeRaw ? 'raw' : 'pages'}:${query}`;
  useEffect(() => {
    if (!open) return;
    if (!query.trim()) {
      setRawHits([]);
      setSearchError(null);
      setActiveIndex(0);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(async () => {
      setLoading(true);
      try {
        const res = await api.search(query, { include_raw: includeRaw });
        if (cancelled) return;
        setRawHits(res.hits);
        setCorrected(res.corrected_query ?? null);
        setSearchError(null);
        setActiveIndex(0);
      } catch (err) {
        if (cancelled) return;
        setRawHits([]);
        setSearchError(
          err instanceof TypeError
            ? 'Search can’t reach the server. Check your connection and try again.'
            : 'Search failed on the server. Try again in a moment.',
        );
      } finally {
        if (!cancelled) {
          setLoading(false);
          setSettled(searchKey);
        }
      }
    }, 120);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [query, includeRaw, open]);

  const toggles = useMemo(
    () => ({ caseSensitive, regex: useRegex, wholeWord }),
    [caseSensitive, useRegex, wholeWord],
  );
  const matcher = useMemo(() => buildMatcher(query, toggles), [query, toggles]);
  const hits = useMemo(() => filterHits(rawHits, matcher), [rawHits, matcher]);

  const emptyEntries = useMemo<EmptyCommandEntry[]>(() => {
    const pageEntries: EmptyCommandEntry[] = pages.slice(0, 6).map((item) => ({
      kind: 'page',
      item,
    }));
    const actions: EmptyCommandEntry[] = [
      ...(onCopyMarkdown
        ? [
            {
              kind: 'action' as const,
              id: 'copy-md',
              label: 'Copy current page Markdown',
              hint: 'Document',
              icon: 'copy' as const,
              run: () => {
                onCopyMarkdown();
                onClose();
              },
            },
          ]
        : []),
      ...(onPrintPage
        ? [
            {
              kind: 'action' as const,
              id: 'print-pdf',
              label: 'Print / Save page as PDF',
              hint: 'Document',
              icon: 'print' as const,
              run: () => {
                onClose();
                onPrintPage();
              },
            },
          ]
        : []),
      ...(onExportBundle
        ? [
            {
              kind: 'action' as const,
              id: 'export-zip',
              label: 'Export knowledge base (.zip)',
              hint: 'Multi-page export',
              icon: 'export' as const,
              run: () => {
                onExportBundle();
                onClose();
              },
            },
          ]
        : []),
      ...(onOpenNewPage
        ? [
            {
              kind: 'action' as const,
              id: 'new-doc',
              label: 'Create new document',
              hint: 'Editor',
              icon: 'new' as const,
              run: () => {
                onClose();
                onOpenNewPage();
              },
            },
          ]
        : []),
      {
        kind: 'action',
        id: 'activity',
        label: 'Open Review & Activity',
        hint: copy.mode === 'simple' ? 'Reviews & history' : 'Proposals & log',
        icon: 'activity',
        run: () => {
          onClose();
          onOpenActivity();
        },
      },
      ...(onOpenImport
        ? [
            {
              kind: 'action' as const,
              id: 'import-triage',
              label: 'Import & Triage documents',
              hint: 'Add pages',
              icon: 'import' as const,
              run: () => {
                onClose();
                onOpenImport();
              },
            },
          ]
        : []),
      {
        kind: 'action',
        id: 'tokens',
        label: copy.connectAiLabel,
        hint: copy.mode === 'simple' ? 'AI assistants' : 'Access control',
        icon: 'tokens',
        run: () => {
          onClose();
          onOpenTokens();
        },
      },
      {
        kind: 'action',
        id: 'theme',
        label: theme === 'dark' ? 'Switch to Light Mode' : 'Switch to Dark Mode',
        hint: 'Appearance',
        icon: 'theme',
        run: () => {
          onToggleTheme();
          onClose();
        },
      },
    ];
    return [...pageEntries, ...actions];
  }, [pages, theme, copy.mode, copy.connectAiLabel, onClose, onOpenNewPage, onOpenActivity, onOpenImport, onOpenTokens, onToggleTheme, onCopyMarkdown, onPrintPage, onExportBundle]);

  const entries: CommandEntry[] = useMemo(() => {
    if (!query.trim()) return emptyEntries;
    return hits.map((hit) => ({ kind: 'hit', hit }));
  }, [query, emptyEntries, hits]);

  const optionId = (idx: number) => `search-option-${idx}`;

  useEffect(() => {
    if (!open) return;
    const el = document.getElementById(optionId(activeIndex));
    el?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex, open, entries.length]);

  const runEntry = (entry: CommandEntry) => {
    if (entry.kind === 'page') {
      onSelectPage(entry.item.path);
      onClose();
    } else if (entry.kind === 'action') {
      entry.run();
    } else {
      if (entry.hit.is_raw) return;
      onSelectPage(entry.hit.page_path);
      onClose();
    }
  };

  // Enter pressed before the results arrived opens the best one when they do.
  useEffect(() => {
    if (!open || settled !== searchKey || enterFor.current !== searchKey) return;
    enterFor.current = null;
    if (entries[0]?.kind === 'hit') runEntry(entries[0]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, settled, searchKey, entries]);

  return (
    <dialog
      ref={dialogRef}
      {...({ closedby: 'any' } as Record<string, string>)}
      aria-labelledby="search-dialog-title"
      className="app-dialog app-dialog-top w-[min(42rem,calc(100vw-2rem))] overflow-hidden"
    >
      <h2 id="search-dialog-title" className="sr-only">
        Command palette and search
      </h2>

      {/* Input Row */}
      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-2 px-4 py-3.5 border-b border-[var(--border-subtle)] bg-[var(--bg-card)]">
        <Search className="w-4 h-4 text-[var(--ink-muted)] shrink-0" aria-hidden="true" />
        <input
          ref={inputRef}
          type="text"
          role="combobox"
          aria-label="Search pages or run a command"
          aria-expanded={entries.length > 0}
          aria-controls="search-results"
          aria-autocomplete="list"
          aria-activedescendant={entries[activeIndex] ? optionId(activeIndex) : undefined}
          autoComplete="off"
          spellCheck={false}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown' && entries.length > 0) {
              e.preventDefault();
              setActiveIndex((i) => (i + 1) % entries.length);
            } else if (e.key === 'ArrowUp' && entries.length > 0) {
              e.preventDefault();
              setActiveIndex((i) => (i - 1 + entries.length) % entries.length);
            } else if (e.key === 'Home' && entries.length > 0 && !query) {
              e.preventDefault();
              setActiveIndex(0);
            } else if (e.key === 'End' && entries.length > 0 && !query) {
              e.preventDefault();
              setActiveIndex(entries.length - 1);
            } else if (e.key === 'Enter' && query.trim() && settled !== searchKey) {
              e.preventDefault();
              enterFor.current = searchKey;
            } else if (e.key === 'Enter' && entries[activeIndex]) {
              e.preventDefault();
              runEntry(entries[activeIndex]!);
            }
          }}
          placeholder="Search docs, headings, or run an action…"
          className="flex-1 min-w-0 text-base bg-transparent focus:outline-none text-[var(--ink-primary)] placeholder:text-[var(--ink-faint)]"
        />

        {/* On a phone the filters get their own row, so typing keeps the width. */}
        <div className="order-last basis-full sm:order-none sm:basis-auto pl-5 sm:pl-0 flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            aria-pressed={caseSensitive}
            onClick={() => setCaseSensitive((c) => !c)}
            title="Match case"
            aria-label="Match case"
            className={`px-2 py-1 text-2xs font-mono rounded-sm border transition cursor-pointer ${
              caseSensitive
                ? 'bg-[var(--bg-active)] text-[var(--ink-primary)] border-transparent'
                : 'text-[var(--ink-muted)] border-transparent hover:text-[var(--ink-primary)] hover:bg-[var(--bg-hover)]'
            }`}
          >
            Aa
          </button>

          <button
            type="button"
            aria-pressed={wholeWord}
            onClick={() => setWholeWord((w) => !w)}
            title="Match whole words"
            aria-label="Match whole words"
            className={`px-2 py-1 text-2xs font-mono rounded-sm border transition cursor-pointer ${
              wholeWord
                ? 'bg-[var(--bg-active)] text-[var(--ink-primary)] border-transparent'
                : 'text-[var(--ink-muted)] border-transparent hover:text-[var(--ink-primary)] hover:bg-[var(--bg-hover)]'
            }`}
          >
            W
          </button>

          <button
            type="button"
            aria-pressed={useRegex}
            onClick={() => setUseRegex((r) => !r)}
            title="Use regular expression"
            aria-label="Use regular expression"
            className={`px-2 py-1 text-2xs font-mono rounded-sm border transition cursor-pointer ${
              useRegex
                ? 'bg-[var(--bg-active)] text-[var(--ink-primary)] border-transparent'
                : 'text-[var(--ink-muted)] border-transparent hover:text-[var(--ink-primary)] hover:bg-[var(--bg-hover)]'
            }`}
          >
            .*
          </button>

          {copy.mode === 'developer' && (
            <button
              type="button"
              aria-pressed={includeRaw}
              onClick={() => setIncludeRaw((r) => !r)}
              title="Include raw captures"
              aria-label="Include raw captures"
              className={`px-2 py-1 text-2xs font-mono rounded-sm border transition cursor-pointer ${
                includeRaw
                  ? 'bg-[var(--bg-active)] text-[var(--ink-primary)] border-transparent'
                  : 'text-[var(--ink-muted)] border-transparent hover:text-[var(--ink-primary)] hover:bg-[var(--bg-hover)]'
              }`}
            >
              /raw/
            </button>
          )}
        </div>

        <button
          type="button"
          onClick={onClose}
          aria-label="Close command palette"
          className="p-1 rounded-sm text-[var(--ink-muted)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] cursor-pointer shrink-0"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Results & Quick Actions */}
      <div
        ref={listRef}
        id="search-results"
        role="listbox"
        aria-label={query.trim() ? 'Search results' : 'Pages and commands'}
        className="max-h-[56dvh] overflow-y-auto app-scroll p-2 space-y-1 bg-[var(--bg-card)]"
      >
        {loading && (
          <div role="status" className="px-3 py-8 text-xs text-[var(--ink-muted)] text-center">
            Searching documentation…
          </div>
        )}

        {!loading && query.trim() && searchError && (
          <div role="alert" className="px-3 py-8 text-xs text-[var(--status-red)] text-center">
            {searchError}
          </div>
        )}

        {!loading && query.trim() && !searchError && !matcher.ok && (
          <div role="alert" className="px-3 py-8 text-xs text-[var(--status-amber)] text-center">
            That regular expression isn’t valid: {matcher.error}
          </div>
        )}

        {!loading && query.trim() && !searchError && matcher.ok && hits.length === 0 && (
          <div role="status" className="px-3 py-8 text-center space-y-1">
            <div className="text-xs text-[var(--ink-secondary)]">
              Nothing matches “{query}”.
            </div>
            <div className="text-2xs text-[var(--ink-muted)]">
              {rawHits.length > 0 && matcher.active
                ? `${rawHits.length} page${rawHits.length === 1 ? '' : 's'} matched before the Aa, W or .* filters. Turn one off to see them.`
                : includeRaw
                  ? 'Try fewer or different words.'
                  : 'Try fewer words, or include raw captures with /raw/.'}
            </div>
          </div>
        )}

        {!loading && !query.trim() && (
          <>
            {pages.length > 0 && (
              <div role="presentation" className="px-2.5 pt-1 pb-1 text-2xs font-medium text-[var(--ink-muted)]">
                Pages
              </div>
            )}
            {emptyEntries.map((entry, idx) => {
              const isSelected = idx === activeIndex;
              const isFirstAction =
                entry.kind === 'action' && (idx === 0 || emptyEntries[idx - 1]?.kind !== 'action');

              return (
                <div role="presentation" key={entry.kind === 'page' ? entry.item.path : entry.id}>
                  {isFirstAction && (
                    <div role="presentation" className="px-2.5 pt-2.5 pb-1 text-2xs font-medium text-[var(--ink-muted)]">
                      Quick actions
                    </div>
                  )}
                  <button
                    type="button"
                    id={optionId(idx)}
                    role="option"
                    aria-selected={isSelected}
                    tabIndex={-1}
                    onMouseEnter={() => setActiveIndex(idx)}
                    onClick={() => runEntry(entry)}
                    className={`w-full text-left px-3 py-2 rounded-sm flex items-center justify-between gap-3 transition-colors cursor-pointer ${
                      isSelected ? 'bg-[var(--bg-active)]' : 'hover:bg-[var(--bg-hover)]'
                    }`}
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      {entry.kind === 'page' ? (
                        <FileText
                          className={`w-4 h-4 shrink-0 ${
                            isSelected ? 'text-[var(--ink-secondary)]' : 'text-[var(--ink-faint)]'
                          }`}
                          aria-hidden="true"
                        />
                      ) : entry.icon === 'copy' ? (
                        <Copy className="w-4 h-4 text-[var(--ink-muted)] shrink-0" aria-hidden="true" />
                      ) : entry.icon === 'print' ? (
                        <Printer className="w-4 h-4 text-[var(--ink-muted)] shrink-0" aria-hidden="true" />
                      ) : entry.icon === 'export' ? (
                        <Download className="w-4 h-4 text-[var(--ink-muted)] shrink-0" aria-hidden="true" />
                      ) : entry.icon === 'new' ? (
                        <Plus className="w-4 h-4 text-[var(--ink-muted)] shrink-0" aria-hidden="true" />
                      ) : entry.icon === 'activity' ? (
                        <Inbox className="w-4 h-4 text-[var(--ink-muted)] shrink-0" aria-hidden="true" />
                      ) : entry.icon === 'import' ? (
                        <Upload className="w-4 h-4 text-[var(--ink-muted)] shrink-0" aria-hidden="true" />
                      ) : entry.icon === 'tokens' ? (
                        <KeyRound className="w-4 h-4 text-[var(--ink-muted)] shrink-0" aria-hidden="true" />
                      ) : theme === 'dark' ? (
                        <Sun className="w-4 h-4 text-[var(--ink-muted)] shrink-0" aria-hidden="true" />
                      ) : (
                        <Moon className="w-4 h-4 text-[var(--ink-muted)] shrink-0" aria-hidden="true" />
                      )}

                      <span className="text-sm font-medium text-[var(--ink-primary)] truncate">
                        {entry.kind === 'page' ? entry.item.title : entry.label}
                      </span>
                    </div>

                    <span className="text-xs text-[var(--ink-muted)] shrink-0">
                      {entry.kind === 'page' ? formatSpaceName(entry.item.workspace) : entry.hint}
                    </span>
                  </button>
                </div>
              );
            })}
          </>
        )}

        {!loading && query.trim() && corrected && hits.length > 0 && (
          <p role="status" className="px-3 pt-1.5 pb-1 text-xs text-[var(--ink-secondary)] break-words">
            No page says “{query.trim()}”. Showing results for{' '}
            <button
              type="button"
              onClick={() => {
                setQuery(corrected);
                inputRef.current?.focus();
              }}
              title="Search for this instead"
              className="font-semibold text-[var(--ink-primary)] hover:underline underline-offset-2 cursor-pointer"
            >
              {corrected.trim()}
            </button>
            .
          </p>
        )}

        {!loading &&
          query.trim() &&
          hits.map((hit, idx) => {
            const isSelected = idx === activeIndex;
            const snippetParts = highlightParts(snippetBody(hit), corrected ?? query, toggles);
            return (
              <button
                key={`${hit.page_path}:${hit.heading_path}`}
                type="button"
                id={optionId(idx)}
                role="option"
                aria-selected={isSelected}
                aria-disabled={hit.is_raw || undefined}
                tabIndex={-1}
                onMouseEnter={() => setActiveIndex(idx)}
                onClick={() => selectHitIfValid(hit)}
                className={`w-full text-left px-3 py-2.5 rounded-sm transition-colors cursor-pointer ${
                  isSelected ? 'bg-[var(--bg-active)]' : 'hover:bg-[var(--bg-hover)]'
                }`}
              >
                <div className="flex items-center justify-between gap-3 mb-1">
                  <div className="flex items-center gap-2 min-w-0">
                    <FileText
                      className={`w-4 h-4 shrink-0 ${
                        isSelected ? 'text-[var(--accent)]' : 'text-[var(--ink-faint)]'
                      }`}
                      aria-hidden="true"
                    />
                    <span className="text-sm font-semibold text-[var(--ink-primary)] truncate">
                      {hit.title}
                    </span>
                    {hit.heading_path !== hit.title && (
                      <span className="text-2xs text-[var(--ink-muted)] truncate">{hit.heading_path}</span>
                    )}
                  </div>
                  <span className="text-xs text-[var(--ink-muted)] shrink-0">
                    {hit.is_raw ? 'Raw capture, read only' : formatSpaceName(hit.workspace)}
                  </span>
                </div>
                <p className="text-xs text-[var(--ink-secondary)] line-clamp-2 pl-6">
                  {snippetParts.map((part, pIdx) =>
                    part.match ? (
                      <mark
                        key={pIdx}
                        className="bg-[var(--accent-soft)] text-[var(--accent)] font-medium px-0.5 rounded-sm"
                      >
                        {part.text}
                      </mark>
                    ) : (
                      <span key={pIdx}>{part.text}</span>
                    ),
                  )}
                </p>
              </button>
            );

            function selectHitIfValid(item: SearchHit) {
              if (item.is_raw) return;
              onSelectPage(item.page_path);
              onClose();
            }
          })}
      </div>

      {/* Footer Hints */}
      <div className="px-4 py-2.5 border-t border-[var(--border-subtle)] flex items-center justify-between text-2xs text-[var(--ink-muted)]">
        <div className="flex items-center gap-3">
          <span>↑↓ Navigate</span>
          <span className="inline-flex items-center gap-1">
            <CornerDownLeft className="w-3 h-3" aria-hidden="true" /> Open
          </span>
          <span>Esc Close</span>
        </div>
        <span className="tabular">
          {query.trim()
            ? `${hits.length} result${hits.length === 1 ? '' : 's'}`
            : `${entries.length} commands`}
        </span>
      </div>
    </dialog>
  );
}
