import { Fragment, useEffect, useRef, useState } from 'react';
import { Check } from 'lucide-react';
import { chosenTexts, markChangedWords, type ClashChoice, type ClashReport } from '../ui/clash';

const quietButton =
  'inline-flex items-center px-3 py-1.5 text-xs font-medium text-[var(--ink-primary)] bg-[var(--bg-card)] border border-[var(--border-default)] rounded-sm hover:bg-[var(--bg-subtle)] disabled:opacity-50 transition cursor-pointer';

function Side({
  label,
  text,
  other,
  empty,
  chosen,
  action,
  onChoose,
}: {
  label: string;
  text: string;
  other: string;
  empty: string;
  chosen: boolean;
  action: string;
  onChoose: () => void;
}) {
  return (
    <div
      className={`min-w-0 flex flex-col rounded-lg border bg-[var(--bg-card)] ${
        chosen ? 'border-[var(--accent)] ring-1 ring-[var(--accent)]' : 'border-[var(--border-default)]'
      }`}
    >
      <div className="px-3.5 pt-3 text-xs font-medium text-[var(--ink-muted)]">{label}</div>
      <div className="flex-1 px-3.5 py-2 max-h-72 overflow-y-auto app-scroll text-sm leading-relaxed whitespace-pre-wrap break-words text-[var(--ink-primary)]">
        {text.trim() ? (
          markChangedWords(text, other).map((run, i) =>
            run.changed ? (
              <mark key={i} className="rounded-xs bg-[var(--status-amber-bg)] text-inherit font-medium">
                {run.text}
              </mark>
            ) : (
              <Fragment key={i}>{run.text}</Fragment>
            ),
          )
        ) : (
          <span className="text-[var(--ink-muted)]">{empty}</span>
        )}
      </div>
      <div className="px-3.5 pb-3 pt-1">
        <button type="button" aria-pressed={chosen} onClick={onChoose} className={`${quietButton} gap-1.5`}>
          {chosen && <Check className="w-3.5 h-3.5 text-[var(--accent)]" aria-hidden="true" />}
          <span>{action}</span>
        </button>
      </div>
    </div>
  );
}

/**
 * Lets a person settle a suggestion that touches text someone has changed since: each place shows
 * the page's words beside the suggested ones, and they keep one or write their own.
 */
export function ClashChooser({
  report,
  busy,
  onCancel,
  onSave,
}: {
  report: ClashReport;
  busy: boolean;
  onCancel: () => void;
  onSave: (texts: string[]) => void;
}) {
  const { clashes, lockedSections } = report;
  const [choices, setChoices] = useState<Record<number, ClashChoice>>({});
  const choose = (i: number, choice: ClashChoice) => setChoices((prev) => ({ ...prev, [i]: choice }));
  const texts = chosenTexts(clashes, choices);
  // It takes the place of the diff above the button that was pressed, so bring it into view.
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    box.current?.focus({ preventScroll: true });
    box.current?.scrollIntoView({ block: 'start' });
  }, []);
  const made = Object.keys(choices).length;

  return (
    <div
      ref={box}
      tabIndex={-1}
      className="border-t border-[var(--border-subtle)] px-5 py-4 space-y-5 scroll-mt-20 focus:outline-none"
      role="group"
      aria-label="Choose which text to keep"
    >
      <div className="space-y-1 text-sm">
        <p className="font-medium text-[var(--ink-primary)]">
          {clashes.length === 0 ? 'The page changed after this was suggested.' : 'The page changed after this was suggested. Choose which text to keep.'}
        </p>
        <p className="text-xs text-[var(--ink-muted)]">
          {clashes.length === 0
            ? 'Look over the points below before you save.'
            : 'Everything else in the suggestion is merged for you.'}
        </p>
      </div>

      {lockedSections.length > 0 && (
        <p className="text-xs text-[var(--ink-secondary)]">
          {lockedSections.map((s) => `“${s}”`).join(', ')} {lockedSections.length === 1 ? 'has' : 'have'} locked text. The
          page keeps its own version of it.
        </p>
      )}

      {clashes.map((clash, i) => {
        const choice = choices[i];
        return (
          <section key={i} className="space-y-2.5" aria-label={clash.section_heading || `Part ${i + 1}`}>
            {(clash.section_heading || clashes.length > 1) && (
              <h4 className="text-xs font-medium text-[var(--ink-secondary)]">{clash.section_heading || `Part ${i + 1}`}</h4>
            )}
            <div className="grid gap-3 sm:grid-cols-2">
              <Side
                label="On the page now"
                text={clash.current}
                other={clash.suggested}
                empty="This text was removed from the page."
                chosen={choice?.keep === 'page'}
                action="Keep the page"
                onChoose={() => choose(i, { keep: 'page' })}
              />
              <Side
                label="Suggested"
                text={clash.suggested}
                other={clash.current}
                empty="The suggestion removes this text."
                chosen={choice?.keep === 'suggestion'}
                action="Use the suggestion"
                onChoose={() => choose(i, { keep: 'suggestion' })}
              />
            </div>
            {choice?.keep === 'own' ? (
              <textarea
                autoFocus
                aria-label={`Your text${clash.section_heading ? ` for ${clash.section_heading}` : ''}`}
                value={choice.text}
                rows={Math.min(12, Math.max(3, choice.text.split('\n').length + 1))}
                onChange={(e) => choose(i, { keep: 'own', text: e.target.value })}
                className="w-full p-3 text-sm leading-relaxed rounded-lg bg-[var(--bg-card)] border border-[var(--accent)] ring-1 ring-[var(--accent)] text-[var(--ink-primary)] focus:outline-none"
              />
            ) : (
              <button
                type="button"
                onClick={() => choose(i, { keep: 'own', text: (choice?.keep === 'page' ? clash.current : clash.suggested) || clash.current })}
                className="text-xs text-[var(--accent)] hover:underline cursor-pointer"
              >
                Edit the text yourself
              </button>
            )}
          </section>
        );
      })}

      <div className="flex flex-wrap items-center justify-end gap-2">
        {clashes.length > 1 && !texts && (
          <span className="mr-auto text-xs text-[var(--ink-muted)] tabular" aria-live="polite">
            {made} of {clashes.length} chosen
          </span>
        )}
        <button type="button" disabled={busy} onClick={onCancel} className={quietButton}>
          Decide later
        </button>
        <button
          type="button"
          disabled={busy || !texts}
          onClick={() => texts && onSave(texts)}
          className="inline-flex items-center px-3.5 py-1.5 text-xs font-medium btn-lit disabled:opacity-50 rounded-sm cursor-pointer"
        >
          {busy ? 'Saving…' : 'Save to the page'}
        </button>
      </div>
    </div>
  );
}
