import { useState, type FormEvent } from 'react';
import { AlertCircle, ArrowRight } from 'lucide-react';
import { api, ApiError } from '../api';
import { BASE_PATH } from '../ui/base-path';
import { BrandWordmark } from './BrandMark';

/** Reads a one-time first-run setup token from `?token=...` when present. */
function readSetupToken(): string {
  if (typeof window === 'undefined') return '';
  return new URL(window.location.href).searchParams.get('token') ?? '';
}

/** An error the server sent back after a provider sign-in (e.g. account not allowed), read once from the URL. */
function takeSignInError(): string | null {
  if (typeof window === 'undefined') return null;
  const url = new URL(window.location.href);
  const message = url.searchParams.get('sign_in_error');
  if (!message) return null;
  url.searchParams.delete('sign_in_error');
  window.history.replaceState(null, '', url.pathname + url.search + url.hash);
  return message;
}

export function LoginScreen({
  authMode,
  setupRequired = false,
  setupTokenRequired = false,
  oidc,
  onLoggedIn,
}: {
  authMode: 'local' | 'oidc';
  setupRequired?: boolean;
  setupTokenRequired?: boolean;
  oidc?: { provider_name: string; start_url: string };
  onLoggedIn: () => void;
}) {
  const [mode, setMode] = useState<'password' | 'pat'>(authMode === 'local' ? 'password' : 'pat');
  // With a provider, people sign in there; the token form is a fallback for agents and admins.
  const [showTokenForm, setShowTokenForm] = useState(!oidc);
  const [initialError] = useState(takeSignInError);
  const [username, setUsername] = useState(setupRequired ? 'admin' : '');
  /** They signed in with the first password they were given, and now pick their own. */
  const [choosing, setChoosing] = useState(false);
  const [newPassword, setNewPassword] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [setupToken, setSetupToken] = useState(readSetupToken);
  const [pat, setPat] = useState('');
  const [error, setError] = useState<string | null>(initialError);
  const [busy, setBusy] = useState(false);

  async function submitSetup(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (password.length < 8) {
      setError('Password must be at least 8 characters.');
      return;
    }
    if (password !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }
    setBusy(true);
    try {
      await api.setup({
        username: username.trim(),
        password,
        ...(setupTokenRequired ? { token: setupToken.trim() } : {}),
      });
      if (typeof window !== 'undefined') {
        window.history.replaceState(null, '', BASE_PATH || '/');
      }
      onLoggedIn();
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : err instanceof TypeError
            ? 'Can’t reach the server. Check your connection and try again.'
            : 'Setup failed',
      );
    } finally {
      setBusy(false);
    }
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (choosing && newPassword !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }
    setBusy(true);
    try {
      if (mode === 'password') {
        await api.login({ username, password, ...(choosing ? { new_password: newPassword } : {}) });
      } else {
        await api.login({ pat });
      }
      onLoggedIn();
    } catch (err) {
      if (err instanceof ApiError && err.code === 'PASSWORD_CHANGE_REQUIRED') {
        setChoosing(true);
        return;
      }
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

  if (setupRequired && authMode === 'local') {
    return (
      <div className="min-h-screen auth-backdrop flex items-center justify-center p-6">
        <div className="w-full max-w-[400px] bg-[var(--bg-card)] auth-card border border-[var(--border-subtle)] rounded-lg shadow-[var(--shadow-dialog)]">
          <div className="p-7 sm:p-8 space-y-6">
            <div className="space-y-3 text-center">
              <div className="flex justify-center">
                <BrandWordmark markClassName="w-11 h-11" textClassName="text-xl" />
              </div>
              <div>
                <h1 className="doc-headline text-xl font-semibold tracking-[-0.02em] text-[var(--ink-primary)]">
                  Set up Distral
                </h1>
                <p className="mt-1 text-sm text-[var(--ink-muted)]">
                  Create your admin account to get started
                </p>
              </div>
            </div>

            {error && (
              <div
                role="alert"
                className="flex items-start gap-2 px-3 py-2.5 rounded-sm text-xs text-[var(--status-red)] bg-[var(--status-red-bg)] border border-[var(--status-red-border)]"
              >
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                <span>{error}</span>
              </div>
            )}

            <form onSubmit={submitSetup} className="space-y-4">
              <div>
                <label
                  htmlFor="setup-username"
                  className="block text-xs font-medium text-[var(--ink-secondary)] mb-1.5"
                >
                  Username
                </label>
                <input
                  id="setup-username"
                  type="text"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  required
                  autoComplete="username"
                  className="w-full px-3 py-2 text-sm bg-[var(--bg-canvas)] text-[var(--ink-primary)] border border-[var(--border-default)] rounded-sm focus:border-[var(--accent)] focus:outline-none transition"
                />
              </div>
              <div>
                <label
                  htmlFor="setup-password"
                  className="block text-xs font-medium text-[var(--ink-secondary)] mb-1.5"
                >
                  Password
                </label>
                <input
                  id="setup-password"
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  required
                  minLength={8}
                  autoComplete="new-password"
                  placeholder="At least 8 characters"
                  className="w-full px-3 py-2 text-sm bg-[var(--bg-canvas)] text-[var(--ink-primary)] border border-[var(--border-default)] rounded-sm focus:border-[var(--accent)] focus:outline-none transition"
                />
              </div>
              <div>
                <label
                  htmlFor="setup-confirm-password"
                  className="block text-xs font-medium text-[var(--ink-secondary)] mb-1.5"
                >
                  Confirm password
                </label>
                <input
                  id="setup-confirm-password"
                  type="password"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  required
                  minLength={8}
                  autoComplete="new-password"
                  className="w-full px-3 py-2 text-sm bg-[var(--bg-canvas)] text-[var(--ink-primary)] border border-[var(--border-default)] rounded-sm focus:border-[var(--accent)] focus:outline-none transition"
                />
              </div>
              {setupTokenRequired && (
                <div>
                  <label
                    htmlFor="setup-token"
                    className="block text-xs font-medium text-[var(--ink-secondary)] mb-1.5"
                  >
                    Setup token
                  </label>
                  <input
                    id="setup-token"
                    type="text"
                    value={setupToken}
                    onChange={(e) => setSetupToken(e.target.value)}
                    required
                    autoComplete="off"
                    className="w-full px-3 py-2 text-sm font-mono bg-[var(--bg-canvas)] text-[var(--ink-primary)] border border-[var(--border-default)] rounded-sm focus:border-[var(--accent)] focus:outline-none transition"
                  />
                  <p className="mt-1 text-2xs text-[var(--ink-muted)]">
                    Open the setup link the installer printed, or copy the token from it. It’s also in the
                    server logs.
                  </p>
                </div>
              )}

              <button
                type="submit"
                disabled={busy}
                className="w-full py-2.5 px-4 text-sm font-medium text-[var(--accent-ink)] bg-[var(--accent)] hover:bg-[var(--accent-hover)] disabled:opacity-50 rounded-sm shadow-[var(--shadow-xs)] flex items-center justify-center gap-2 transition cursor-pointer"
              >
                <span>{busy ? 'Creating account…' : 'Create account'}</span>
                <ArrowRight className="w-4 h-4" aria-hidden="true" />
              </button>
            </form>
          </div>
        </div>
      </div>
    );
  }

  if (choosing) {
    return (
      <div className="min-h-screen auth-backdrop flex items-center justify-center p-6">
        <div className="w-full max-w-[400px] bg-[var(--bg-card)] auth-card border border-[var(--border-subtle)] rounded-lg shadow-[var(--shadow-dialog)]">
          <div className="p-7 sm:p-8 space-y-6">
            <div className="space-y-3 text-center">
              <div className="flex justify-center">
                <BrandWordmark markClassName="w-11 h-11" textClassName="text-xl" />
              </div>
              <div>
                <h1 className="doc-headline text-xl font-semibold tracking-[-0.02em] text-[var(--ink-primary)]">
                  Choose your password
                </h1>
                <p className="mt-1 text-sm text-[var(--ink-muted)]">It replaces the one you were given</p>
              </div>
            </div>

            {error && (
              <div
                role="alert"
                className="flex items-start gap-2 px-3 py-2.5 rounded-sm text-xs text-[var(--status-red)] bg-[var(--status-red-bg)] border border-[var(--status-red-border)]"
              >
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                <span>{error}</span>
              </div>
            )}

            <form onSubmit={submit} className="space-y-4">
              {/* Lets a password manager save the new password under the right name. */}
              <input type="text" name="username" value={username} readOnly hidden autoComplete="username" />
              <div>
                <label htmlFor="choose-password" className="block text-xs font-medium text-[var(--ink-secondary)] mb-1.5">
                  New password
                </label>
                <input
                  id="choose-password"
                  type="password"
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  required
                  autoFocus
                  minLength={8}
                  autoComplete="new-password"
                  placeholder="At least 8 characters"
                  className="w-full px-3 py-2 text-sm bg-[var(--bg-canvas)] text-[var(--ink-primary)] border border-[var(--border-default)] rounded-sm focus:border-[var(--accent)] focus:outline-none transition"
                />
              </div>
              <div>
                <label htmlFor="choose-confirm" className="block text-xs font-medium text-[var(--ink-secondary)] mb-1.5">
                  Confirm password
                </label>
                <input
                  id="choose-confirm"
                  type="password"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  required
                  minLength={8}
                  autoComplete="new-password"
                  className="w-full px-3 py-2 text-sm bg-[var(--bg-canvas)] text-[var(--ink-primary)] border border-[var(--border-default)] rounded-sm focus:border-[var(--accent)] focus:outline-none transition"
                />
              </div>
              <button
                type="submit"
                disabled={busy}
                className="w-full py-2.5 px-4 text-sm font-medium text-[var(--accent-ink)] bg-[var(--accent)] hover:bg-[var(--accent-hover)] disabled:opacity-50 rounded-sm shadow-[var(--shadow-xs)] flex items-center justify-center gap-2 transition cursor-pointer"
              >
                <span>{busy ? 'Saving…' : 'Save and sign in'}</span>
                <ArrowRight className="w-4 h-4" aria-hidden="true" />
              </button>
            </form>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen auth-backdrop flex items-center justify-center p-6">
      <div className="w-full max-w-[400px] bg-[var(--bg-card)] auth-card border border-[var(--border-subtle)] rounded-lg shadow-[var(--shadow-dialog)]">
        <div className="p-7 sm:p-8 space-y-6">
        <div className="space-y-3 text-center">
          <div className="flex justify-center">
            <BrandWordmark markClassName="w-11 h-11" textClassName="text-xl" />
          </div>
          <div>
            <h1 className="doc-headline text-xl font-semibold tracking-[-0.02em] text-[var(--ink-primary)]">
              Sign in to Distral
            </h1>
            <p className="mt-1 text-sm text-[var(--ink-muted)]">
              Your team’s wiki, shared with your AI assistants
            </p>
          </div>
        </div>

        {authMode === 'local' && (
          <div
            role="tablist"
            aria-label="Sign-in method"
            className="grid grid-cols-2 p-0.5 rounded-sm bg-[var(--bg-subtle)]"
          >
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'password'}
              onClick={() => setMode('password')}
              className={`flex items-center justify-center gap-1.5 py-1.5 text-xs font-medium rounded-sm transition cursor-pointer ${
                mode === 'password'
                  ? 'auth-tab-on text-[var(--ink-primary)]'
                  : 'text-[var(--ink-muted)] hover:text-[var(--ink-primary)]'
              }`}
            >
              <span>Password</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'pat'}
              onClick={() => setMode('pat')}
              className={`flex items-center justify-center gap-1.5 py-1.5 text-xs font-medium rounded-sm transition cursor-pointer ${
                mode === 'pat'
                  ? 'auth-tab-on text-[var(--ink-primary)]'
                  : 'text-[var(--ink-muted)] hover:text-[var(--ink-primary)]'
              }`}
            >
              <span>Access token</span>
            </button>
          </div>
        )}

        {oidc && (
          <div className="space-y-3">
            <a
              href={`${oidc.start_url}?return_to=${encodeURIComponent(
                typeof window === 'undefined' ? '/' : window.location.pathname + window.location.search,
              )}`}
              className="w-full py-2.5 px-4 text-sm font-medium text-[var(--accent-ink)] bg-[var(--accent)] hover:bg-[var(--accent-hover)] rounded-sm shadow-[var(--shadow-xs)] flex items-center justify-center gap-2 transition"
            >
              <span>Continue with {oidc.provider_name}</span>
              <ArrowRight className="w-4 h-4" aria-hidden="true" />
            </a>
            {!showTokenForm && (
              <button
                type="button"
                onClick={() => setShowTokenForm(true)}
                className="w-full text-center text-xs text-[var(--ink-muted)] hover:text-[var(--ink-primary)] cursor-pointer"
              >
                Use an access token instead
              </button>
            )}
          </div>
        )}

        {error && (
          <div
            role="alert"
            className="flex items-start gap-2 px-3 py-2.5 rounded-sm text-xs text-[var(--status-red)] bg-[var(--status-red-bg)] border border-[var(--status-red-border)]"
          >
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
            <span>{error}</span>
          </div>
        )}

        {showTokenForm && (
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
                  className="w-full px-3 py-2 text-sm bg-[var(--bg-canvas)] text-[var(--ink-primary)] border border-[var(--border-default)] rounded-sm focus:border-[var(--accent)] focus:outline-none transition"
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
                  className="w-full px-3 py-2 text-sm bg-[var(--bg-canvas)] text-[var(--ink-primary)] border border-[var(--border-default)] rounded-sm focus:border-[var(--accent)] focus:outline-none transition"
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
                className="w-full px-3 py-2 text-sm font-mono bg-[var(--bg-canvas)] text-[var(--ink-primary)] border border-[var(--border-default)] rounded-sm focus:border-[var(--accent)] focus:outline-none transition"
              />
            </div>
          )}

          <button
            type="submit"
            disabled={busy}
            className="w-full py-2.5 px-4 text-sm font-medium text-[var(--accent-ink)] bg-[var(--accent)] hover:bg-[var(--accent-hover)] disabled:opacity-50 rounded-sm shadow-[var(--shadow-xs)] flex items-center justify-center gap-2 transition cursor-pointer"
          >
            <span>{busy ? 'Signing in…' : 'Continue'}</span>
            <ArrowRight className="w-4 h-4" aria-hidden="true" />
          </button>
        </form>
        )}
        </div>
      </div>
    </div>
  );
}
