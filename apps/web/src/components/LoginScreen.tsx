import { useState, type FormEvent } from 'react';
import { AlertCircle, ArrowRight, KeyRound, Lock } from 'lucide-react';
import { api, ApiError } from '../api';
import { BrandWordmark } from './BrandMark';

export function LoginScreen({
  authMode,
  onLoggedIn,
}: {
  authMode: 'local' | 'oidc';
  onLoggedIn: () => void;
}) {
  const [mode, setMode] = useState<'password' | 'pat'>(authMode === 'local' ? 'password' : 'pat');
  const [username, setUsername] = useState('admin');
  const [password, setPassword] = useState('');
  const [pat, setPat] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      if (mode === 'password') {
        await api.login({ username, password });
      } else {
        await api.login({ pat });
      }
      onLoggedIn();
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : err instanceof TypeError
            ? 'Can’t reach the server. Check your connection and try again.'
            : 'Sign-in failed',
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="min-h-screen auth-backdrop flex items-center justify-center p-6">
      <div className="w-full max-w-[400px] bg-[var(--bg-card)] border border-[var(--border-subtle)] rounded-2xl overflow-hidden shadow-[var(--shadow-dialog)]">
        <div className="h-[3px] w-full bg-[image:var(--signal-glow)]" aria-hidden="true" />
        <div className="p-7 sm:p-8 space-y-6">
        <div className="space-y-3 text-center">
          <div className="flex justify-center">
            <BrandWordmark markClassName="w-11 h-11" textClassName="text-[26px]" />
          </div>
          <div>
            <h1 className="doc-headline text-xl font-semibold tracking-[-0.02em] text-[var(--ink-primary)]">
              Sign in to Distral
            </h1>
            <p className="mt-1 text-[13px] text-[var(--ink-muted)]">
              Canonical project memory for humans and agents
            </p>
          </div>
        </div>

        {authMode === 'local' && (
          <div
            role="tablist"
            aria-label="Sign-in method"
            className="grid grid-cols-2 p-1 rounded-lg bg-[var(--bg-subtle)] border border-[var(--border-subtle)]"
          >
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'password'}
              onClick={() => setMode('password')}
              className={`flex items-center justify-center gap-1.5 py-1.5 text-xs font-medium rounded-md transition cursor-pointer ${
                mode === 'password'
                  ? 'bg-[var(--bg-card)] text-[var(--ink-primary)] shadow-[var(--shadow-xs)]'
                  : 'text-[var(--ink-muted)] hover:text-[var(--ink-primary)]'
              }`}
            >
              <Lock className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Password</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'pat'}
              onClick={() => setMode('pat')}
              className={`flex items-center justify-center gap-1.5 py-1.5 text-xs font-medium rounded-md transition cursor-pointer ${
                mode === 'pat'
                  ? 'bg-[var(--bg-card)] text-[var(--ink-primary)] shadow-[var(--shadow-xs)]'
                  : 'text-[var(--ink-muted)] hover:text-[var(--ink-primary)]'
              }`}
            >
              <KeyRound className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Access Token</span>
            </button>
          </div>
        )}

        {error && (
          <div
            role="alert"
            className="flex items-start gap-2 px-3 py-2.5 rounded-lg text-xs text-[var(--status-red)] bg-[var(--status-red-bg)] border border-[var(--status-red-border)]"
          >
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
            <span>{error}</span>
          </div>
        )}

        <form onSubmit={submit} className="space-y-4">
          {mode === 'password' ? (
            <>
              <div>
                <label
                  htmlFor="login-username"
                  className="block text-xs font-medium text-[var(--ink-secondary)] mb-1.5"
                >
                  Username
                </label>
                <input
                  id="login-username"
                  type="text"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  required
                  autoComplete="username"
                  className="w-full px-3 py-2 text-sm bg-[var(--bg-canvas)] text-[var(--ink-primary)] border border-[var(--border-default)] rounded-lg focus:border-[var(--accent)] focus:outline-none transition"
                />
              </div>
              <div>
                <label
                  htmlFor="login-password"
                  className="block text-xs font-medium text-[var(--ink-secondary)] mb-1.5"
                >
                  Password
                </label>
                <input
                  id="login-password"
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  required
                  autoComplete="current-password"
                  className="w-full px-3 py-2 text-sm bg-[var(--bg-canvas)] text-[var(--ink-primary)] border border-[var(--border-default)] rounded-lg focus:border-[var(--accent)] focus:outline-none transition"
                />
              </div>
            </>
          ) : (
            <div>
              <label
                htmlFor="login-pat"
                className="block text-xs font-medium text-[var(--ink-secondary)] mb-1.5"
              >
                Personal Access Token
              </label>
              <input
                id="login-pat"
                type="password"
                value={pat}
                onChange={(e) => setPat(e.target.value)}
                placeholder="dst_pat_..."
                required
                className="w-full px-3 py-2 text-sm font-mono bg-[var(--bg-canvas)] text-[var(--ink-primary)] border border-[var(--border-default)] rounded-lg focus:border-[var(--accent)] focus:outline-none transition"
              />
            </div>
          )}

          <button
            type="submit"
            disabled={busy}
            className="w-full py-2.5 px-4 text-sm font-medium text-[var(--accent-ink)] bg-[var(--accent)] hover:bg-[var(--accent-hover)] disabled:opacity-50 rounded-lg shadow-[var(--shadow-xs)] flex items-center justify-center gap-2 transition cursor-pointer"
          >
            <span>{busy ? 'Signing in…' : 'Continue'}</span>
            <ArrowRight className="w-4 h-4" aria-hidden="true" />
          </button>
        </form>
        </div>
      </div>
    </div>
  );
}
