import { useEffect, useRef, useState, type FormEvent } from 'react';
import { AlertTriangle, Mic, MicOff, Plus, Trash2, X } from 'lucide-react';
import {
  api,
  ApiError,
  type CaptureBrainstormResponse,
  type FollowUpTicketDraft,
} from '../api';
import { useNativeDialog } from '../ui/platform';

interface SpeechRecognitionResultLike {
  isFinal: boolean;
  0: { transcript: string };
}

interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: ArrayLike<SpeechRecognitionResultLike>;
}

interface SpeechRecognitionInstance {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((ev: SpeechRecognitionEventLike) => void) | null;
  onerror: ((ev: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

type SpeechRecognitionCtor = new () => SpeechRecognitionInstance;

function getSpeechRecognitionCtor(): SpeechRecognitionCtor | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

export function VoiceCaptureModal({
  open,
  defaultWorkspace = 'default',
  onClose,
  onCaptured,
}: {
  open: boolean;
  defaultWorkspace?: string;
  onClose: () => void;
  onCaptured: (result: CaptureBrainstormResponse) => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const recognitionRef = useRef<SpeechRecognitionInstance | null>(null);
  const speechSupported = Boolean(getSpeechRecognitionCtor());

  const [topic, setTopic] = useState('');
  const [summary, setSummary] = useState('');
  const [workspace, setWorkspace] = useState(defaultWorkspace);
  const [mode, setMode] = useState<'auto' | 'propose' | 'create'>('auto');
  const [decisions, setDecisions] = useState<Array<{ decision: string; rationale: string }>>([]);
  const [tickets, setTickets] = useState<FollowUpTicketDraft[]>([]);
  const [listening, setListening] = useState(false);
  const [interimText, setInterimText] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useNativeDialog(dialogRef, open, () => {
    stopListening();
    onClose();
  });

  useEffect(() => {
    if (open) {
      setWorkspace(defaultWorkspace);
      setError(null);
      setInterimText('');
    } else {
      stopListening();
    }
  }, [open, defaultWorkspace]);

  function stopListening() {
    if (recognitionRef.current) {
      try {
        recognitionRef.current.stop();
      } catch {
        // Ignore already-stopped recognition instances.
      }
      recognitionRef.current = null;
    }
    setListening(false);
    setInterimText('');
  }

  function toggleDictation() {
    if (listening) {
      stopListening();
      return;
    }
    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) return;
    setError(null);
    const rec = new Ctor();
    rec.continuous = true;
    rec.interimResults = true;
    rec.lang = typeof navigator !== 'undefined' ? navigator.language || 'en-US' : 'en-US';
    rec.onresult = (ev) => {
      let finals = '';
      let interim = '';
      for (let i = ev.resultIndex; i < ev.results.length; i += 1) {
        const res = ev.results[i];
        if (!res) continue;
        const transcript = res[0]?.transcript ?? '';
        if (res.isFinal) finals += `${transcript} `;
        else interim += transcript;
      }
      if (finals.trim()) {
        setSummary((prev) => `${prev.trimEnd()}${prev.trim() ? ' ' : ''}${finals.trim()}`);
      }
      setInterimText(interim.trim());
    };
    rec.onerror = (ev) => {
      setError(
        ev.error === 'not-allowed'
          ? 'Microphone access was denied. Type or paste your notes below.'
          : `Dictation stopped (${ev.error ?? 'error'}). You can keep editing below.`,
      );
      stopListening();
    };
    rec.onend = () => {
      setListening(false);
      setInterimText('');
      recognitionRef.current = null;
    };
    recognitionRef.current = rec;
    try {
      rec.start();
      setListening(true);
    } catch {
      setError('Could not start microphone dictation on this device.');
      stopListening();
    }
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    stopListening();
    setError(null);
    setSubmitting(true);
    try {
      const cleanDecisions = decisions
        .map((d) => ({ decision: d.decision.trim(), rationale: d.rationale.trim() }))
        .filter((d) => d.decision && d.rationale);
      const cleanTickets = tickets
        .map((t) => ({
          title: t.title.trim(),
          priority: t.priority ?? 'medium',
          tracker: t.tracker ?? 'linear',
          ...(t.owner?.trim() ? { owner: t.owner.trim() } : {}),
          ...(t.acceptance_criteria?.trim()
            ? { acceptance_criteria: t.acceptance_criteria.trim() }
            : {}),
        }))
        .filter((t) => t.title);

      const res = await api.captureBrainstorm({
        topic: topic.trim(),
        summary: summary.trim(),
        workspace: workspace.trim() || defaultWorkspace,
        mode,
        decisions: cleanDecisions,
        follow_up_tickets: cleanTickets,
      });
      setTopic('');
      setSummary('');
      setDecisions([]);
      setTickets([]);
      onCaptured(res);
      onClose();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to save voice brainstorm.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <dialog
      ref={dialogRef}
      {...({ closedby: 'any' } as Record<string, string>)}
      aria-labelledby="voice-capture-title"
      className="app-dialog w-[min(40rem,calc(100vw-1.5rem))] overflow-hidden"
    >
      <div className="px-5 py-4 border-b border-[var(--border-subtle)] bg-[var(--bg-sidebar)] flex items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-7 h-7 rounded-sm bg-[var(--accent-soft)] text-[var(--accent)] flex items-center justify-center shrink-0">
            <Mic className="w-4 h-4" aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <h2
              id="voice-capture-title"
              className="font-semibold text-sm text-[var(--ink-primary)] truncate"
            >
              Voice Capture
            </h2>
            <p className="text-2xs text-[var(--ink-muted)]">
              Turn spoken ideas into versioned docs and follow-up tickets.
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => {
            stopListening();
            onClose();
          }}
          aria-label="Close voice capture"
          className="p-1.5 rounded-sm text-[var(--ink-muted)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] cursor-pointer shrink-0"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      <form
        onSubmit={(e) => void handleSubmit(e)}
        className="p-5 max-h-[78dvh] overflow-y-auto app-scroll space-y-4 text-xs bg-[var(--bg-card)]"
      >
        {error && (
          <div
            role="alert"
            className="p-3 rounded-lg text-xs text-[var(--status-red)] bg-[var(--status-red-bg)] border border-[var(--status-red-border)] flex items-start gap-2"
          >
            <AlertTriangle className="w-4 h-4 shrink-0 mt-px" aria-hidden="true" />
            <span>{error}</span>
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div className="sm:col-span-2">
            <label
              htmlFor="vc-topic"
              className="block text-2xs font-medium text-[var(--ink-secondary)] mb-1"
            >
              Topic
            </label>
            <input
              id="vc-topic"
              type="text"
              required
              minLength={2}
              value={topic}
              onChange={(e) => setTopic(e.target.value)}
              placeholder="e.g. Offline mobile cache strategy"
              className="w-full px-3 py-2 text-sm bg-[var(--bg-canvas)] border border-[var(--border-default)] rounded-sm focus:border-[var(--accent)] focus:outline-none"
            />
          </div>
          <div>
            <label
              htmlFor="vc-workspace"
              className="block text-2xs font-medium text-[var(--ink-secondary)] mb-1"
            >
              Workspace
            </label>
            <input
              id="vc-workspace"
              type="text"
              value={workspace}
              onChange={(e) => setWorkspace(e.target.value)}
              placeholder="default"
              className="w-full px-3 py-2 text-sm font-mono bg-[var(--bg-canvas)] border border-[var(--border-default)] rounded-sm focus:border-[var(--accent)] focus:outline-none"
            />
          </div>
        </div>

        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label
              htmlFor="vc-summary"
              className="text-2xs font-medium text-[var(--ink-secondary)]"
            >
              Summary &amp; notes
            </label>
            {speechSupported ? (
              <button
                type="button"
                onClick={toggleDictation}
                aria-pressed={listening}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-2xs font-medium border cursor-pointer transition ${
                  listening
                    ? 'bg-[var(--status-red-bg)] text-[var(--status-red)] border-[var(--status-red-border)]'
                    : 'bg-[var(--accent-soft)] text-[var(--accent)] border-[var(--accent)]/30 hover:opacity-90'
                }`}
              >
                {listening ? (
                  <>
                    <MicOff className="w-3 h-3" aria-hidden="true" />
                    <span>Stop dictation</span>
                  </>
                ) : (
                  <>
                    <Mic className="w-3 h-3" aria-hidden="true" />
                    <span>Dictate</span>
                  </>
                )}
              </button>
            ) : (
              <span className="text-2xs text-[var(--ink-muted)]">
                Browser dictation unavailable — use keyboard mic or type below.
              </span>
            )}
          </div>
          <textarea
            id="vc-summary"
            required
            rows={4}
            value={summary}
            onChange={(e) => setSummary(e.target.value)}
            placeholder="Summarize the key points, constraints, and trade-offs from your brainstorm…"
            className="w-full px-3 py-2 text-sm bg-[var(--bg-canvas)] border border-[var(--border-default)] rounded-sm focus:border-[var(--accent)] focus:outline-none resize-y"
          />
          {listening && interimText && (
            <p className="text-2xs text-[var(--ink-muted)] italic">Listening: {interimText}</p>
          )}
        </div>

        {/* Key Decisions */}
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-2xs font-semibold text-[var(--ink-secondary)]">
              Key Decisions ({decisions.length})
            </span>
            <button
              type="button"
              onClick={() => setDecisions((prev) => [...prev, { decision: '', rationale: '' }])}
              className="inline-flex items-center gap-1 text-2xs font-medium text-[var(--accent)] hover:underline cursor-pointer"
            >
              <Plus className="w-3 h-3" aria-hidden="true" />
              <span>Add decision</span>
            </button>
          </div>
          {decisions.map((item, idx) => (
            <div
              key={idx}
              className="p-2.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 space-y-2"
            >
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  value={item.decision}
                  onChange={(e) =>
                    setDecisions((prev) =>
                      prev.map((d, i) => (i === idx ? { ...d, decision: e.target.value } : d)),
                    )
                  }
                  placeholder="Decision made"
                  className="flex-1 px-2.5 py-1.5 text-xs bg-[var(--bg-card)] border border-[var(--border-default)] rounded-sm focus:border-[var(--accent)] focus:outline-none"
                />
                <button
                  type="button"
                  aria-label="Remove decision"
                  onClick={() => setDecisions((prev) => prev.filter((_, i) => i !== idx))}
                  className="p-1 text-[var(--ink-muted)] hover:text-[var(--status-red)] cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                </button>
              </div>
              <input
                type="text"
                value={item.rationale}
                onChange={(e) =>
                  setDecisions((prev) =>
                    prev.map((d, i) => (i === idx ? { ...d, rationale: e.target.value } : d)),
                  )
                }
                placeholder="Rationale / why this approach was chosen"
                className="w-full px-2.5 py-1.5 text-xs bg-[var(--bg-card)] border border-[var(--border-default)] rounded-sm focus:border-[var(--accent)] focus:outline-none"
              />
            </div>
          ))}
        </div>

        {/* Follow-up Tickets */}
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-2xs font-semibold text-[var(--ink-secondary)]">
              Follow-up Tickets ({tickets.length})
            </span>
            <button
              type="button"
              onClick={() =>
                setTickets((prev) => [
                  ...prev,
                  { title: '', priority: 'medium', tracker: 'linear', owner: '' },
                ])
              }
              className="inline-flex items-center gap-1 text-2xs font-medium text-[var(--accent)] hover:underline cursor-pointer"
            >
              <Plus className="w-3 h-3" aria-hidden="true" />
              <span>Add ticket</span>
            </button>
          </div>
          {tickets.map((t, idx) => (
            <div
              key={idx}
              className="p-2.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 space-y-2"
            >
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  value={t.title}
                  onChange={(e) =>
                    setTickets((prev) =>
                      prev.map((row, i) => (i === idx ? { ...row, title: e.target.value } : row)),
                    )
                  }
                  placeholder="Follow-up ticket title"
                  className="flex-1 px-2.5 py-1.5 text-xs bg-[var(--bg-card)] border border-[var(--border-default)] rounded-sm focus:border-[var(--accent)] focus:outline-none"
                />
                <button
                  type="button"
                  aria-label="Remove ticket"
                  onClick={() => setTickets((prev) => prev.filter((_, i) => i !== idx))}
                  className="p-1 text-[var(--ink-muted)] hover:text-[var(--status-red)] cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                </button>
              </div>
              <div className="grid grid-cols-3 gap-2">
                <select
                  aria-label="Ticket priority"
                  value={t.priority ?? 'medium'}
                  onChange={(e) =>
                    setTickets((prev) =>
                      prev.map((row, i) =>
                        i === idx
                          ? { ...row, priority: e.target.value as FollowUpTicketDraft['priority'] }
                          : row,
                      ),
                    )
                  }
                  className="px-2 py-1 text-xs bg-[var(--bg-card)] border border-[var(--border-default)] rounded-sm"
                >
                  <option value="urgent">Urgent</option>
                  <option value="high">High</option>
                  <option value="medium">Medium</option>
                  <option value="low">Low</option>
                </select>
                <select
                  aria-label="Ticket tracker"
                  value={t.tracker ?? 'linear'}
                  onChange={(e) =>
                    setTickets((prev) =>
                      prev.map((row, i) =>
                        i === idx
                          ? { ...row, tracker: e.target.value as FollowUpTicketDraft['tracker'] }
                          : row,
                      ),
                    )
                  }
                  className="px-2 py-1 text-xs bg-[var(--bg-card)] border border-[var(--border-default)] rounded-sm"
                >
                  <option value="linear">Linear</option>
                  <option value="github">GitHub</option>
                  <option value="jira">Jira</option>
                  <option value="other">Other</option>
                </select>
                <input
                  type="text"
                  value={t.owner ?? ''}
                  onChange={(e) =>
                    setTickets((prev) =>
                      prev.map((row, i) => (i === idx ? { ...row, owner: e.target.value } : row)),
                    )
                  }
                  placeholder="Owner"
                  className="px-2 py-1 text-xs bg-[var(--bg-card)] border border-[var(--border-default)] rounded-sm focus:border-[var(--accent)] focus:outline-none"
                />
              </div>
            </div>
          ))}
        </div>

        {/* Mode & Submit */}
        <div className="pt-3 border-t border-[var(--border-subtle)] flex flex-wrap items-center justify-between gap-3">
          <div className="inline-flex rounded-sm border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-0.5 text-2xs">
            {(
              [
                ['auto', 'Auto-route'],
                ['propose', 'Propose draft'],
                ['create', 'New page'],
              ] as const
            ).map(([val, label]) => (
              <button
                key={val}
                type="button"
                aria-pressed={mode === val}
                onClick={() => setMode(val)}
                className={`px-2.5 py-1 rounded-sm font-medium cursor-pointer transition ${
                  mode === val
                    ? 'bg-[var(--bg-card)] text-[var(--ink-primary)] shadow-[var(--shadow-xs)]'
                    : 'text-[var(--ink-muted)] hover:text-[var(--ink-primary)]'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
          <button
            type="submit"
            disabled={submitting}
            className="px-4 py-2 rounded-sm bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-[var(--accent-ink)] font-medium text-xs shadow-[var(--shadow-xs)] disabled:opacity-50 cursor-pointer"
          >
            {submitting ? 'Saving…' : 'Save brainstorm'}
          </button>
        </div>
      </form>
    </dialog>
  );
}
