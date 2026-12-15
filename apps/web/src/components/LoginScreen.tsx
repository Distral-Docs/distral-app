import { useState, type FormEvent } from 'react';
import { KeyRound, Lock } from 'lucide-react';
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
    <div className="min-h-screen bg-[#F4F5F7] flex items-center justify-center p-4">
      <div className="w-full max-w-md bg-[#FCFBF9] border border-[#E2E4E9] rounded-lg shadow-xs p-7">
        <div className="flex items-center gap-2.5 mb-2">
          <span className="inline-block w-2.5 h-6 bg-[#E60000] rounded-xs" />
          <h1 className="text-lg font-semibold tracking-tight text-[#141517]">Distral Docs</h1>
        </div>
        <p className="text-sm text-[#4B5563] mb-6">
          Canonical team knowledge reader &amp; review console.
        </p>

        {authMode === 'local' && (
          <div className="grid grid-cols-2 gap-1 bg-[#F4F5F7] p-1 rounded-md mb-5 border border-[#E2E4E9]">
            <button
              type="button"
              onClick={() => setMode('password')}
              className={`flex items-center justify-center gap-1.5 py-1.5 text-xs font-medium rounded transition ${
                mode === 'password'
                  ? 'bg-[#FCFBF9] text-[#141517] shadow-xs'
                  : 'text-[#6B7280] hover:text-[#141517]'
              }`}
            >
              <Lock className="w-3.5 h-3.5" />
              Credentials
            </button>
            <button
              type="button"
              onClick={() => setMode('pat')}
              className={`flex items-center justify-center gap-1.5 py-1.5 text-xs font-medium rounded transition ${
                mode === 'pat'
                  ? 'bg-[#FCFBF9] text-[#141517] shadow-xs'
                  : 'text-[#6B7280] hover:text-[#141517]'
              }`}
            >
              <KeyRound className="w-3.5 h-3.5" />
              Access Token
            </button>
          </div>
        )}

        {error && (
          <div className="mb-4 px-3 py-2 text-xs text-[#991B1B] bg-[#FEF2F2] border border-[#FECACA] rounded">
            {error}
          </div>
        )}

        <form onSubmit={submit} className="space-y-4">
          {mode === 'password' ? (
            <>
              <div>
                <label className="block text-xs font-medium text-[#374151] mb-1">Username</label>
                <input
                  type="text"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  required
                  autoComplete="username"
                  className="w-full px-3 py-2 text-sm bg-white border border-[#D1D5DB] rounded focus:outline-none focus:border-[#1D4ED8]"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-[#374151] mb-1">Password</label>
                <input
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  required
                  autoComplete="current-password"
                  className="w-full px-3 py-2 text-sm bg-white border border-[#D1D5DB] rounded focus:outline-none focus:border-[#1D4ED8]"
                />
              </div>
            </>
          ) : (
            <div>
              <label className="block text-xs font-medium text-[#374151] mb-1">
                Personal Access Token
              </label>
              <input
                type="password"
                value={pat}
                onChange={(e) => setPat(e.target.value)}
                placeholder="dst_pat_..."
                required
                className="w-full px-3 py-2 text-sm font-mono bg-white border border-[#D1D5DB] rounded focus:outline-none focus:border-[#1D4ED8]"
              />
            </div>
          )}

          <button
            type="submit"
            disabled={busy}
            className="w-full py-2.5 px-4 text-sm font-medium text-white bg-[#141517] hover:bg-[#272A2E] disabled:opacity-50 rounded transition cursor-pointer"
          >
            {busy ? 'Signing in...' : 'Sign in'}
          </button>
        </form>
      </div>
    </div>
  );
}
