import { useId, useMemo, useRef, useState } from 'react';
import { ChevronDown, FileText, X } from 'lucide-react';
import { rankPages } from '../ui/editor-logic';
import { useDeveloperMode } from './DeveloperMode';

export interface PickablePage {
  path: string;
  title: string;
  page_type?: string;
}

/**
 * A searchable page field: type to filter by title or path, arrow keys to move,
 * Enter to pick. Pages that can't be picked (wrong type for a relation) are
 * listed after the rest, marked, and disabled.
 */
export function PagePicker({
  value,
  onChange,
  pages,
  isAllowed,
  disallowedNote = 'Not allowed here',
  label,
  invalid,
  describedBy,
  placeholder = 'Search pages…',
}: {
  value: string;
  onChange: (path: string) => void;
  pages: PickablePage[];
  isAllowed?: (page: PickablePage) => boolean;
  disallowedNote?: string;
  label: string;
  invalid?: boolean;
  describedBy?: string;
  placeholder?: string;
}) {
  const listId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const developerMode = useDeveloperMode();
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);

  const selected = pages.find((p) => p.path === value);
  const results = useMemo(() => {
    const ranked = rankPages(pages, query, 40);
    const ok = ranked.filter((p) => !isAllowed || isAllowed(p));
    const blocked = ranked.filter((p) => isAllowed && !isAllowed(p));
    return [...ok.slice(0, 10), ...blocked.slice(0, 3)];
  }, [pages, query, isAllowed]);

  const pickable = (p: PickablePage) => !isAllowed || isAllowed(p);

  function choose(p: PickablePage) {
    if (!pickable(p)) return;
    onChange(p.path);
    setQuery('');
    setOpen(false);
  }

  function move(delta: 1 | -1) {
    if (results.length === 0) return;
    let i = active;
    for (let n = 0; n < results.length; n++) {
      i = (i + delta + results.length) % results.length;
      if (pickable(results[i]!)) break;
    }
    setActive(i);
  }

  const optionId = (i: number) => `${listId}-o${i}`;
  const shown = open ? query : selected ? selected.title : value;

  return (
    <div className="relative min-w-0 flex-1">
      <div
        className={`flex items-center gap-1.5 rounded-sm border bg-[var(--bg-card)] px-2 py-1 focus-within:ring-2 focus-within:ring-[var(--accent-soft)] ${
          invalid ? 'border-[var(--status-red-border)]' : 'border-[var(--border-subtle)] focus-within:border-[var(--accent)]'
        }`}
      >
        <FileText className="w-3.5 h-3.5 shrink-0 text-[var(--ink-muted)]" aria-hidden="true" />
        <input
          ref={inputRef}
          type="text"
          role="combobox"
          aria-label={label}
          aria-expanded={open && results.length > 0}
          aria-controls={open ? listId : undefined}
          aria-activedescendant={open && results.length > 0 ? optionId(active) : undefined}
          aria-autocomplete="list"
          aria-invalid={invalid || undefined}
          aria-describedby={describedBy}
          value={shown}
          placeholder={placeholder}
          onFocus={() => {
            setOpen(true);
            setQuery('');
            setActive(0);
          }}
          onBlur={() => window.setTimeout(() => setOpen(false), 120)}
          onChange={(e) => {
            setQuery(e.target.value);
            setOpen(true);
            setActive(0);
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              if (!open) setOpen(true);
              else move(1);
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              move(-1);
            } else if (e.key === 'Enter') {
              if (open && results[active]) {
                e.preventDefault();
                choose(results[active]!);
              }
            } else if (e.key === 'Escape' && open) {
              e.preventDefault();
              e.stopPropagation();
              setOpen(false);
            }
          }}
          className="min-w-0 flex-1 bg-transparent text-sm text-[var(--ink-primary)] placeholder:text-[var(--ink-faint)] focus:outline-none"
        />
        {value ? (
          <button
            type="button"
            onClick={() => {
              onChange('');
              inputRef.current?.focus();
            }}
            aria-label={`Clear ${label}`}
            className="p-0.5 rounded-sm text-[var(--ink-muted)] hover:text-[var(--ink-primary)] cursor-pointer"
          >
            <X className="w-3.5 h-3.5" aria-hidden="true" />
          </button>
        ) : (
          <ChevronDown className="w-3.5 h-3.5 text-[var(--ink-muted)]" aria-hidden="true" />
        )}
      </div>
      {!open && value && !selected && (
        <p className="mt-1 text-2xs font-mono text-[var(--ink-muted)] truncate">{value}</p>
      )}
      {open && results.length > 0 && (
        <ul
          id={listId}
          role="listbox"
          aria-label={label}
          className="absolute z-30 mt-1 w-full min-w-[240px] max-h-64 overflow-auto app-scroll rounded-lg border border-[var(--border-default)] bg-[var(--bg-card)] shadow-[var(--shadow-dialog)] p-1"
        >
          {results.map((p, i) => {
            const ok = pickable(p);
            return (
              <li
                key={p.path}
                id={optionId(i)}
                role="option"
                aria-selected={i === active}
                aria-disabled={!ok || undefined}
                onMouseDown={(e) => {
                  e.preventDefault();
                  choose(p);
                }}
                onMouseEnter={() => ok && setActive(i)}
                className={`flex items-start gap-2 px-2.5 py-1.5 rounded-sm ${
                  ok ? 'cursor-pointer' : 'cursor-not-allowed opacity-60'
                } ${i === active && ok ? 'bg-[var(--accent-soft)]' : ''}`}
              >
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-medium text-[var(--ink-primary)] truncate">{p.title}</span>
                  {developerMode && (
                    <span className="block text-2xs font-mono text-[var(--ink-muted)] truncate">{p.path}</span>
                  )}
                </span>
                {p.page_type && (
                  <span className="shrink-0 mt-0.5 text-2xs px-1.5 py-0.5 rounded-sm bg-[var(--bg-subtle)] text-[var(--ink-muted)]">
                    {ok ? p.page_type : `${p.page_type} · ${disallowedNote}`}
                  </span>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
