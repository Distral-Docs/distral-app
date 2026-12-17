import { useEffect, useState } from 'react';
import { api, ApiError, type ConnectRelaySetting } from '../api';

/**
 * Admin-only switch for Distral Connect: whether people can reach this server through
 * mcp.distral.app (the official Claude and ChatGPT listings) instead of its own address.
 */
export function ConnectRelaySection({ open, onNotify }: { open: boolean; onNotify?: (message: string) => void }) {
  const [setting, setSetting] = useState<ConnectRelaySetting | null>(null);
  const [hidden, setHidden] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);
    api
      .getConnectRelay()
      .then((s) => {
        setSetting(s);
        setHidden(false);
      })
      .catch((err) => {
        if (err instanceof ApiError && [401, 403, 404].includes(err.status)) setHidden(true);
        else setError(err instanceof Error ? err.message : 'Could not load the Distral Connect setting.');
      });
  }, [open]);

  if (hidden || !setting) return null;
  const allowed = setting.mode === 'allow';

  async function toggle() {
    setSaving(true);
    try {
      const next = await api.setConnectRelay(allowed ? 'deny' : 'allow');
      setSetting(next);
      setError(null);
      onNotify?.(next.mode === 'allow' ? 'Distral Connect turned on' : 'Distral Connect turned off. Existing links have ended.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save the setting.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <section aria-labelledby="connect-relay-title" className="space-y-2">
      <div className="flex items-center justify-between gap-3 rounded-lg border border-[var(--border-subtle)] p-4">
        <div className="min-w-0 space-y-1">
          <h3 id="connect-relay-title" className="text-xs font-semibold text-[var(--ink-primary)]">
            Distral Connect
          </h3>
          <p className="text-2xs text-[var(--ink-muted)]">
            Lets people add this server from the official Distral listing in Claude and ChatGPT, through{' '}
            <span className="font-mono">mcp.distral.app</span>. Requests then pass through Distral's relay, which
            never stores them. People still sign in here, with their own role and workspaces. Turning it off ends
            existing links at once; direct connections to this server keep working.
          </p>
          {setting.source === 'default' && (
            <p className="text-2xs text-[var(--ink-muted)]">Using the server default (CONNECT_RELAY={setting.default}).</p>
          )}
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={allowed}
          aria-labelledby="connect-relay-title"
          disabled={saving}
          onClick={toggle}
          className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition cursor-pointer disabled:opacity-60 ${
            allowed ? 'bg-[var(--accent)] border-[var(--accent)]' : 'bg-[var(--bg-subtle)] border-[var(--border-default)]'
          }`}
        >
          <span
            aria-hidden="true"
            className={`inline-block h-3.5 w-3.5 rounded-full bg-white shadow transition-transform ${allowed ? 'translate-x-4' : 'translate-x-0.5'}`}
          />
        </button>
      </div>
      {error && (
        <div
          role="alert"
          className="rounded-sm border border-[var(--status-red-border)] bg-[var(--status-red-bg)] px-3 py-2 text-xs text-[var(--status-red)]"
        >
          {error}
        </div>
      )}
    </section>
  );
}
