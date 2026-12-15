import { useState, type FormEvent } from 'react';
import { AlertCircle, ArrowRight, KeyRound, Lock } from 'lucide-react';
import { api, ApiError } from '../api';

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
      setError(err instanceof ApiError ? err.message : 'Sign-in failed');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="min-h-screen bg-[var(--surface-mist)] flex items-center justify-center p-6">
      <div className="w-full max-w-3xl bg-[var(--surface-paper)] border border-[var(--rule-hairline)] grid grid-cols-1 md:grid-cols-12 shadow-sm">
        {/* Swiss Editorial Left Column */}
        <div className="md:col-span-5 bg-[var(--surface-mist)] p-8 border-b md:border-b-0 md:border-r border-[var(--rule-hairline)] flex flex-col justify-between gap-8">
          <div>
            <div className="flex items-center gap-3 mb-6">
              <span className="inline-block w-1.5 h-6 bg-[var(--signal-red)]" aria-hidden="true" />
              <span className="text-base font-bold tracking-tight text-[var(--ink-primary)]">
                Distral
              </span>
              <span className="text-[10px] font-mono uppercase tracking-widest text-[var(--ink-muted)] border border-[var(--rule-medium)] px-1.5 py-0.5">
                Canon
              </span>
            </div>

            <h1 className="swiss-headline text-2xl font-semibold tracking-tight text-[var(--ink-primary)] leading-snug">
              Persistent project memory, built for humans and agents.
            </h1>
            <p className="mt-3 text-sm text-[var(--ink-secondary)] leading-relaxed">
              Canonical Markdown backed by Git, optimistic concurrency, and clear provenance across every assistant you work with.
            </p>
          </div>

          <div className="pt-4 border-t border-[var(--rule-hairline)] text-[11px] font-mono text-[var(--ink-muted)] space-y-1">
            <div>THE ASSISTANT THINKS.</div>
            <div>THE USER DIRECTS PERSISTENCE.</div>
            <div className="text-[var(--ink-primary)] font-medium">DISTRAL REMEMBERS.</div>
          </div>
        </div>

        {/* Minimal Sign-In Form Column */}
        <div className="md:col-span-7 p-8 sm:p-10 flex flex-col justify-center">
          <div className="mb-6">
            <div className="text-[11px] font-mono uppercase tracking-widest text-[var(--ink-muted)]">
              Workspace Access
            </div>
            <h2 className="mt-1 text-lg font-semibold text-[var(--ink-primary)]">
              Sign in to reader
            </h2>
          </div>

          {authMode === 'local' && (
            <div
              role="tablist"
              aria-label="Sign-in method"
              className="inline-flex border-b border-[var(--rule-hairline)] mb-6 gap-6"
            >
              <button
                type="button"
                role="tab"
                aria-selected={mode === 'password'}
                onClick={() => setMode('password')}
                className={`flex items-center gap-1.5 pb-2.5 text-xs font-medium border-b-2 -mb-px transition cursor-pointer ${
                  mode === 'password'
                    ? 'border-[var(--ink-primary)] text-[var(--ink-primary)]'
                    : 'border-transparent text-[var(--ink-muted)] hover:text-[var(--ink-primary)]'
                }`}
              >
                <Lock className="w-3.5 h-3.5" aria-hidden="true" />
                Credentials
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={mode === 'pat'}
                onClick={() => setMode('pat')}
                className={`flex items-center gap-1.5 pb-2.5 text-xs font-medium border-b-2 -mb-px transition cursor-pointer ${
                  mode === 'pat'
                    ? 'border-[var(--ink-primary)] text-[var(--ink-primary)]'
                    : 'border-transparent text-[var(--ink-muted)] hover:text-[var(--ink-primary)]'
                }`}
              >
                <KeyRound className="w-3.5 h-3.5" aria-hidden="true" />
                Access Token
              </button>
            </div>
          )}

          {error && (
            <div
              role="alert"
              className="mb-5 flex items-start gap-2 px-3 py-2.5 text-xs text-[#991B1B] bg-[#FEF2F2] border-l-2 border-[var(--signal-red)]"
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
                    className="w-full px-3 py-2 text-sm bg-white border border-[var(--rule-medium)] rounded-sm focus:border-[var(--signal-cobalt)] focus:outline-none"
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
                    className="w-full px-3 py-2 text-sm bg-white border border-[var(--rule-medium)] rounded-sm focus:border-[var(--signal-cobalt)] focus:outline-none"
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
                  className="w-full px-3 py-2 text-sm font-mono bg-white border border-[var(--rule-medium)] rounded-sm focus:border-[var(--signal-cobalt)] focus:outline-none"
                />
              </div>
            )}

            <button
              type="submit"
              disabled={busy}
              className="w-full mt-2 py-2.5 px-4 text-sm font-medium text-white bg-[var(--ink-primary)] hover:bg-[#262930] disabled:opacity-50 rounded-sm flex items-center justify-center gap-2 transition cursor-pointer"
            >
              <span>{busy ? 'Signing in…' : 'Open Workspace'}</span>
              <ArrowRight className="w-4 h-4" aria-hidden="true" />
            </button>
          </form>
        </div>
      </div>
    </div>
  );
}
