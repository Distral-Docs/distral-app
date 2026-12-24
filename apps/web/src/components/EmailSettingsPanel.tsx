import { useEffect, useState } from 'react';
import { ArrowLeft, Mail } from 'lucide-react';
import { api, type EmailCategory, type EmailMode, type EmailSettings } from '../api';
import { EMAIL_CATEGORY_LABELS, EMAIL_MODE_LABELS, digestTimeLabel, emailStatusLine } from '../ui/email-settings';

const CATEGORIES: EmailCategory[] = ['direct', 'reviews', 'watching'];
const MODES: EmailMode[] = ['instant', 'digest', 'off'];

/** Email settings, shown inside the Notifications menu. */
export function EmailSettingsPanel({ onBack }: { onBack: () => void }) {
  const [settings, setSettings] = useState<EmailSettings | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [testState, setTestState] = useState<string | null>(null);

  useEffect(() => {
    api
      .getEmailSettings()
      .then(setSettings)
      .catch((e: Error) => setError(e.message));
  }, []);

  async function change(category: EmailCategory, mode: EmailMode) {
    if (!settings) return;
    const before = settings;
    setSettings({
      ...settings,
      prefs: { ...settings.prefs, [category]: mode },
    });
    try {
      setSettings(await api.setEmailPrefs({ [category]: mode }));
    } catch (e) {
      setSettings(before);
      setError((e as Error).message);
    }
  }

  async function test() {
    setTestState('Sending…');
    try {
      const res = await api.sendTestEmail();
      setTestState(res.sent ? `Sent to ${res.to}.` : 'Nothing to send.');
    } catch (e) {
      setTestState((e as Error).message);
    }
  }

  const disabled = !settings || !settings.email_enabled || !settings.email;

  return (
    <div className="flex flex-col min-h-0">
      <div className="flex items-center gap-2 px-3 py-2 border-b border-[var(--border-subtle)]">
        <button
          type="button"
          onClick={onBack}
          aria-label="Back to notifications"
          className="p-0.5 -ml-1 rounded text-[var(--ink-muted)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
        >
          <ArrowLeft className="w-3.5 h-3.5" aria-hidden="true" />
        </button>
        <span className="text-xs font-semibold text-[var(--ink-primary)]">Email</span>
      </div>
      <div className="overflow-auto px-3 py-3 space-y-3">
        {error && <p className="text-2xs text-[var(--danger,#c0392b)]">{error}</p>}
        {!settings ? (
          !error && <p className="text-xs text-[var(--ink-muted)]">Loading…</p>
        ) : (
          <>
            <p className="flex gap-2 text-2xs text-[var(--ink-secondary)]">
              <Mail className="w-3.5 h-3.5 shrink-0 mt-px text-[var(--ink-faint)]" aria-hidden="true" />
              <span>{emailStatusLine(settings)}</span>
            </p>
            {CATEGORIES.map((category) => (
              <fieldset key={category} disabled={disabled} className="space-y-1.5 disabled:opacity-50">
                <legend className="text-xs font-medium text-[var(--ink-primary)]">{EMAIL_CATEGORY_LABELS[category].title}</legend>
                <p className="text-2xs text-[var(--ink-muted)]">{EMAIL_CATEGORY_LABELS[category].detail}</p>
                <div
                  role="radiogroup"
                  className="flex rounded-md border border-[var(--border-subtle)] p-0.5 bg-[var(--bg-subtle,transparent)]"
                >
                  {MODES.map((mode) => {
                    const on = settings.prefs[category] === mode;
                    return (
                      <button
                        key={mode}
                        type="button"
                        role="radio"
                        aria-checked={on}
                        onClick={() => change(category, mode)}
                        className={`flex-1 px-2 py-1 text-2xs rounded cursor-pointer disabled:cursor-default ${
                          on
                            ? 'bg-[var(--bg-card)] text-[var(--ink-primary)] font-medium shadow-[var(--shadow-xs)] border border-[var(--border-subtle)]'
                            : 'text-[var(--ink-muted)] hover:text-[var(--ink-primary)] border border-transparent'
                        }`}
                      >
                        {EMAIL_MODE_LABELS[mode]}
                      </button>
                    );
                  })}
                </div>
              </fieldset>
            ))}
            <p className="text-2xs text-[var(--ink-muted)]">
              The daily digest arrives around {digestTimeLabel(settings.digest_hour_utc)} your time.
            </p>
            {!disabled && (
              <div className="flex items-center gap-2 pt-1">
                <button
                  type="button"
                  onClick={test}
                  className="px-2.5 py-1 text-2xs font-medium rounded-md border border-[var(--border-subtle)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                >
                  Send me a test email
                </button>
                {testState && <span className="text-2xs text-[var(--ink-muted)]">{testState}</span>}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
