import { useEffect, useMemo, useRef, useState } from 'react';
import { CornerDownLeft, FileText, Search, X } from 'lucide-react';
import { api, type SearchHit } from '../api';
import { formatSpaceName, useNativeDialog } from '../ui/platform';

function highlightSnippet(text: string, query: string): Array<{ text: string; match: boolean }> {
  const terms = query
    .trim()
    .split(/\s+/)
    .filter((t) => t.length >= 2)
    .map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  if (terms.length === 0) return [{ text, match: false }];

  const regex = new RegExp(`(${terms.join('|')})`, 'gi');
  const parts = text.split(regex);
  return parts
    .filter((p) => p.length > 0)
    .map((part) => ({
      text: part,
      match: terms.some((t) => new RegExp(`^${t}$`, 'i').test(part)),
    }));
}

export function SearchModal({
  open,
  onClose,
  onSelectPage,
}: {
  open: boolean;
  onClose: () => void;
  onSelectPage: (path: string) => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const [query, setQuery] = useState('');
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [includeRaw, setIncludeRaw] = useState(false);
  const [rawHits, setRawHits] = useState<SearchHit[]>([]);
  const [loading, setLoading] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);

  useNativeDialog(dialogRef, open, onClose);

  useEffect(() => {
    if (open) {
      requestAnimationFrame(() => inputRef.current?.focus());
    }
  }, [open]);

  useEffect(() => {
    if (!open) return;
    if (!query.trim()) {
      setRawHits([]);
      return;
    }
    const timer = setTimeout(async () => {
      setLoading(true);
      try {
        const res = await api.search(query, { include_raw: includeRaw });
        setRawHits(res.hits);
        setActiveIndex(0);
      } catch {
        setRawHits([]);
      } finally {
        setLoading(false);
      }
    }, 130);
    return () => clearTimeout(timer);
  }, [query, includeRaw, open]);

  const hits = useMemo(() => {
    if (!caseSensitive || !query.trim()) return rawHits;
    const terms = query.trim().split(/\s+/).filter(Boolean);
    return rawHits.filter((h) =>
      terms.every((t) => h.title.includes(t) || h.snippet.includes(t) || h.heading_path.includes(t)),
    );
  }, [rawHits, caseSensitive, query]);

  const selectHit = (hit: SearchHit) => {
    if (hit.is_raw) return;
    onSelectPage(hit.page_path);
    onClose();
  };

  return (
    <dialog
      ref={dialogRef}
      {...({ closedby: 'any' } as Record<string, string>)}
      aria-labelledby="search-dialog-title"
      className="swiss-dialog w-[min(42rem,calc(100vw-2rem))] overflow-hidden"
    >
      <h2 id="search-dialog-title" className="sr-only">
        Search canonical knowledge
      </h2>

      {/* Grep-style Search Bar */}
      <div className="flex items-center gap-2.5 px-4 py-3 border-b border-[var(--rule-hairline)] bg-[var(--surface-sheet)]">
        <Search className="w-4 h-4 text-[var(--ink-muted)] shrink-0" aria-hidden="true" />
        <input
          ref={inputRef}
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown' && hits.length > 0) {
              e.preventDefault();
              setActiveIndex((i) => (i + 1) % hits.length);
            } else if (e.key === 'ArrowUp' && hits.length > 0) {
              e.preventDefault();
              setActiveIndex((i) => (i - 1 + hits.length) % hits.length);
            } else if (e.key === 'Enter' && hits[activeIndex]) {
              e.preventDefault();
              selectHit(hits[activeIndex]!);
            }
          }}
          placeholder="Search canonical pages, headings, decisions…"
          className="flex-1 text-sm bg-transparent focus:outline-none text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)]"
        />

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            aria-pressed={caseSensitive}
            onClick={() => setCaseSensitive((c) => !c)}
            title="Case-sensitive match"
            className={`px-1.5 py-0.5 text-[11px] font-mono rounded-sm border transition cursor-pointer ${
              caseSensitive
                ? 'bg-[var(--ink-primary)] text-white border-[var(--ink-primary)]'
                : 'bg-[var(--surface-mist)] text-[var(--ink-secondary)] border-[var(--rule-hairline)]'
            }`}
          >
            Aa
          </button>

          <label className="flex items-center gap-1.5 text-[11px] text-[var(--ink-secondary)] px-1.5 py-0.5 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={includeRaw}
              onChange={(e) => setIncludeRaw(e.target.checked)}
              className="accent-[var(--signal-cobalt)]"
            />
            <span>/raw/</span>
          </label>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close search"
            className="p-1 text-[var(--ink-muted)] hover:text-[var(--ink-primary)] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Results */}
      <div className="max-h-[58dvh] swiss-scroll scroll-shadow divide-y divide-[var(--rule-hairline)] bg-[var(--surface-paper)]">
        {loading && (
          <div className="px-4 py-8 text-xs text-[var(--ink-muted)] text-center font-mono">
            Searching index…
          </div>
        )}

        {!loading && !query.trim() && (
          <div className="px-4 py-8 text-xs text-[var(--ink-muted)] text-center">
            Type keywords, decision topics, or headings. Press{' '}
            <kbd className="px-1 py-0.5 bg-[var(--surface-mist)] border border-[var(--rule-hairline)] font-mono">
              Esc
            </kbd>{' '}
            to dismiss.
          </div>
        )}

        {!loading && query.trim() && hits.length === 0 && (
          <div className="px-4 py-8 text-xs text-[var(--ink-muted)] text-center">
            No matching pages found for “{query}”.
          </div>
        )}

        {!loading &&
          hits.map((hit, idx) => {
            const isSelected = idx === activeIndex;
            const snippetParts = highlightSnippet(hit.snippet, query);
            return (
              <button
                key={`${hit.page_path}:${hit.heading_path}`}
                type="button"
                onMouseEnter={() => setActiveIndex(idx)}
                onClick={() => selectHit(hit)}
                className={`w-full text-left px-4 py-3 transition cursor-pointer ${
                  isSelected ? 'bg-[var(--surface-mist)]' : 'hover:bg-[var(--surface-hover)]'
                }`}
              >
                <div className="flex items-center justify-between gap-3 mb-1">
                  <div className="flex items-center gap-2 min-w-0">
                    <FileText
                      className={`w-3.5 h-3.5 shrink-0 ${
                        isSelected ? 'text-[var(--signal-red)]' : 'text-[var(--ink-muted)]'
                      }`}
                      aria-hidden="true"
                    />
                    <span className="text-sm font-semibold text-[var(--ink-primary)] truncate">
                      {hit.title}
                    </span>
                    <span className="text-[11px] font-mono text-[var(--ink-muted)] truncate">
                      {hit.heading_path}
                    </span>
                  </div>
                  <span className="text-[10px] font-mono uppercase tracking-wider px-1.5 py-0.5 bg-[var(--surface-sheet)] border border-[var(--rule-hairline)] text-[var(--ink-secondary)] shrink-0">
                    {formatSpaceName(hit.workspace)}
                  </span>
                </div>
                <p className="text-xs text-[var(--ink-secondary)] line-clamp-2 pl-5">
                  {snippetParts.map((part, pIdx) =>
                    part.match ? (
                      <mark
                        key={pIdx}
                        className="bg-[var(--signal-cobalt-soft)] text-[var(--signal-cobalt)] font-medium px-0.5 rounded-xs"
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
          })}
      </div>

      {/* Footer Key Hints */}
      <div className="px-4 py-2 border-t border-[var(--rule-hairline)] bg-[var(--surface-mist)] flex items-center justify-between text-[11px] text-[var(--ink-muted)] font-mono">
        <div className="flex items-center gap-3">
          <span>↑↓ navigate</span>
          <span className="inline-flex items-center gap-1">
            <CornerDownLeft className="w-3 h-3" aria-hidden="true" /> open
          </span>
        </div>
        <span>{hits.length} result{hits.length === 1 ? '' : 's'}</span>
      </div>
    </dialog>
  );
}
