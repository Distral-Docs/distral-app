import { Bot } from 'lucide-react';
import { initials, paletteFor, presenceSummary, type PresenceMember } from './presence-logic';

const MAX_FACES = 4;

/** Overlapping faces of the other people on a page. Editors get a small pencil-coloured dot. */
export function PresenceAvatars({ members, className = '' }: { members: PresenceMember[]; className?: string }) {
  if (members.length === 0) return null;
  const shown = members.slice(0, MAX_FACES);
  const extra = members.length - shown.length;
  const summary = presenceSummary(members);
  return (
    <div
      role="group"
      aria-label={`Also on this page: ${members.map((m) => `${m.name} (${m.state})`).join(', ')}`}
      title={summary}
      className={`no-print flex items-center ${className}`}
      data-testid="presence-avatars"
    >
      <div className="flex gap-1">
        {shown.map((m) => {
          const tone = paletteFor(m.color);
          return (
            <span
              key={m.user_key}
              title={`${m.name} · ${m.state === 'editing' ? 'editing' : 'viewing'}`}
              className="relative inline-flex items-center justify-center w-7 h-7 rounded-full text-[11px] font-semibold tracking-tight select-none"
              style={{ backgroundColor: tone.bg, color: tone.fg }}
            >
              {m.kind === 'agent' ? <Bot className="w-3.5 h-3.5" aria-hidden="true" /> : initials(m.name)}
              {m.state === 'editing' && (
                <span
                  aria-hidden="true"
                  className="absolute -bottom-0.5 -right-0.5 w-2.5 h-2.5 rounded-full bg-[var(--status-green)] ring-2 ring-[var(--bg-canvas)]"
                />
              )}
            </span>
          );
        })}
        {extra > 0 && (
          <span className="inline-flex items-center justify-center w-7 h-7 rounded-full text-[11px] font-semibold bg-[var(--bg-subtle)] text-[var(--ink-secondary)] ring-2 ring-[var(--bg-canvas)]">
            +{extra}
          </span>
        )}
      </div>
      <span className="sr-only">{summary}</span>
    </div>
  );
}
