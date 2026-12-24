import { useRef, useState, type KeyboardEvent, type TextareaHTMLAttributes } from 'react';
import { Bot } from 'lucide-react';
import type { MentionTarget } from '../api';
import { activeMentionQuery, filterMentionTargets, insertMention } from '../ui/mentions';
import { initials } from '../ui/comment-logic';

/**
 * A textarea that suggests people and agents after "@". Arrow keys move through the list,
 * Enter or Tab picks, Escape closes it. Picking writes `@handle ` into the text; the server
 * reads mentions from the text itself, so nothing else is sent.
 */
export function MentionTextarea({
  value,
  onValueChange,
  targets,
  className,
  ...rest
}: Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, 'value' | 'onChange'> & {
  value: string;
  onValueChange: (value: string) => void;
  targets: MentionTarget[];
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const [query, setQuery] = useState<{ start: number; query: string } | null>(null);
  const [active, setActive] = useState(0);
  const matches = query ? filterMentionTargets(targets, query.query) : [];
  const open = matches.length > 0;

  function refresh(text: string, caret: number) {
    const q = activeMentionQuery(text, caret);
    setQuery(q);
    setActive(0);
  }

  function pick(target: MentionTarget) {
    const el = ref.current;
    if (!el || !query) return;
    const next = insertMention(value, query.start, el.selectionStart ?? value.length, target.handle);
    onValueChange(next.text);
    setQuery(null);
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(next.caret, next.caret);
    });
  }

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (!open) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActive((i) => (i + 1) % matches.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((i) => (i - 1 + matches.length) % matches.length);
    } else if (e.key === 'Enter' || e.key === 'Tab') {
      e.preventDefault();
      pick(matches[active]!);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      setQuery(null);
    }
  }

  const listId = `${rest.id ?? 'mention'}-suggestions`;
  return (
    <div className="relative">
      <textarea
        {...rest}
        ref={ref}
        value={value}
        className={className}
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-activedescendant={open ? `${listId}-${active}` : undefined}
        onChange={(e) => {
          onValueChange(e.target.value);
          refresh(e.target.value, e.target.selectionStart ?? e.target.value.length);
        }}
        onKeyDown={onKeyDown}
        onClick={(e) => refresh(value, e.currentTarget.selectionStart ?? value.length)}
        onBlur={() => setTimeout(() => setQuery(null), 120)}
      />
      {open && (
        <ul
          id={listId}
          role="listbox"
          aria-label="People and agents to mention"
          className="absolute z-30 left-0 right-0 mt-1 max-h-56 overflow-auto rounded-md border border-[var(--border-subtle)] bg-[var(--bg-card)] shadow-[var(--shadow-md,0_8px_24px_rgba(0,0,0,0.12))] py-1"
        >
          {matches.map((t, i) => (
            <li
              key={`${t.kind}:${t.handle}`}
              id={`${listId}-${i}`}
              role="option"
              aria-selected={i === active}
              onMouseDown={(e) => {
                e.preventDefault();
                pick(t);
              }}
              onMouseEnter={() => setActive(i)}
              className={`flex items-center gap-2 px-2.5 py-1.5 text-xs cursor-pointer ${
                i === active ? 'bg-[var(--bg-active)]' : ''
              }`}
            >
              {t.kind === 'agent' ? (
                <span aria-hidden="true" className="w-5 h-5 rounded-full bg-[var(--bg-active)] text-[var(--ink-secondary)] inline-flex items-center justify-center shrink-0">
                  <Bot className="w-3 h-3" />
                </span>
              ) : (
                <span aria-hidden="true" className="w-5 h-5 rounded-full bg-[var(--accent-soft)] text-[var(--accent)] text-2xs font-semibold inline-flex items-center justify-center shrink-0">
                  {initials(t.name)}
                </span>
              )}
              <span className="font-medium text-[var(--ink-primary)] truncate">{t.name}</span>
              <span className="ml-auto text-2xs text-[var(--ink-muted)] truncate">@{t.handle}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
