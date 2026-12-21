import { useEffect, useRef, useState, type FormEvent } from 'react';
import { AlertCircle, KeyRound, X } from 'lucide-react';
import { api, ApiError } from '../api';
import { useNativeDialog } from '../ui/platform';

export function ChangePasswordModal({
  open,
  onClose,
  managedBy,
  onNotify,
}: {
  open: boolean;
  onClose: () => void;
  managedBy?: 'env' | 'db' | 'legacy_file' | 'unclaimed';
  onNotify?: (message: string) => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useNativeDialog(dialogRef, open, onClose);

  useEffect(() => {
    if (open) {
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setError(null);
    }
  }, [open]);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (newPassword.length < 8) {
      setError('New password must be at least 8 characters.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setError('New passwords do not match.');
      return;
    }
    setBusy(true);
    try {
      await api.changePassword({
        current_password: currentPassword,
        new_password: newPassword,
      });
      onNotify?.('Password updated. Other sessions have been signed out.');
      onClose();
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : err instanceof Error
            ? err.message
            : 'Could not update password.',
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <dialog
      ref={dialogRef}
      {...({ closedby: 'any' } as Record<string, string>)}
      aria-labelledby="change-password-title"
      className="app-dialog app-modal w-full max-w-[420px] p-0"
    >
      <div className="bg-[var(--bg-card)] border border-[var(--border-subtle)] rounded-lg shadow-[var(--shadow-dialog)] overflow-hidden">
        <div className="flex items-center justify-between px-5 py-4 border-b border-[var(--border-subtle)]">
          <div className="flex items-center gap-2">
            <KeyRound className="w-4 h-4 text-[var(--accent)]" aria-hidden="true" />
            <h2 id="change-password-title" className="text-sm font-semibold text-[var(--ink-primary)]">
              Change password
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="p-1 rounded-sm text-[var(--ink-muted)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] transition cursor-pointer"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>

        <div className="p-5">
          {managedBy === 'env' ? (
            <div className="space-y-4">
              <p className="text-sm text-[var(--ink-secondary)]">
                Your admin password is set by <code className="font-mono text-xs px-1 py-0.5 rounded bg-[var(--bg-subtle)]">LOCAL_ADMIN_PASSWORD</code> in your environment (<code className="font-mono text-xs">.env</code>).
              </p>
              <p className="text-xs text-[var(--ink-muted)]">
                Update it there and restart the server, or remove that variable to manage your password directly inside Distral.
              </p>
              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={onClose}
                  className="px-3.5 py-2 text-xs font-medium rounded-sm bg-[var(--bg-subtle)] text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)] transition cursor-pointer"
                >
                  Close
                </button>
              </div>
            </div>
          ) : (
            <form onSubmit={handleSubmit} className="space-y-4">
              {error && (
                <div
                  role="alert"
                  className="flex items-start gap-2 px-3 py-2.5 rounded-sm text-xs text-[var(--status-red)] bg-[var(--status-red-bg)] border border-[var(--status-red-border)]"
                >
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                  <span>{error}</span>
                </div>
              )}

              <div>
                <label
                  htmlFor="cp-current"
                  className="block text-xs font-medium text-[var(--ink-secondary)] mb-1.5"
                >
                  Current password
                </label>
                <input
                  id="cp-current"
                  type="password"
                  value={currentPassword}
                  onChange={(e) => setCurrentPassword(e.target.value)}
                  required
                  autoComplete="current-password"
                  className="w-full px-3 py-2 text-sm bg-[var(--bg-canvas)] text-[var(--ink-primary)] border border-[var(--border-default)] rounded-sm focus:border-[var(--accent)] focus:outline-none transition"
                />
              </div>

              <div>
                <label
                  htmlFor="cp-new"
                  className="block text-xs font-medium text-[var(--ink-secondary)] mb-1.5"
                >
                  New password
                </label>
                <input
                  id="cp-new"
                  type="password"
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  required
                  minLength={8}
                  autoComplete="new-password"
                  placeholder="At least 8 characters"
                  className="w-full px-3 py-2 text-sm bg-[var(--bg-canvas)] text-[var(--ink-primary)] border border-[var(--border-default)] rounded-sm focus:border-[var(--accent)] focus:outline-none transition"
                />
              </div>

              <div>
                <label
                  htmlFor="cp-confirm"
                  className="block text-xs font-medium text-[var(--ink-secondary)] mb-1.5"
                >
                  Confirm new password
                </label>
                <input
                  id="cp-confirm"
                  type="password"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  required
                  minLength={8}
                  autoComplete="new-password"
                  className="w-full px-3 py-2 text-sm bg-[var(--bg-canvas)] text-[var(--ink-primary)] border border-[var(--border-default)] rounded-sm focus:border-[var(--accent)] focus:outline-none transition"
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={onClose}
                  className="px-3.5 py-2 text-xs font-medium rounded-sm text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] transition cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={busy}
                  className="px-3.5 py-2 text-xs font-medium rounded-sm text-[var(--accent-ink)] bg-[var(--accent)] hover:bg-[var(--accent-hover)] disabled:opacity-50 transition cursor-pointer"
                >
                  {busy ? 'Saving…' : 'Update password'}
                </button>
              </div>
            </form>
          )}
        </div>
      </div>
    </dialog>
  );
}
