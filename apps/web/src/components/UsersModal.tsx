import { useEffect, useRef, useState, type FormEvent } from 'react';
import { UserPlus, Users, X } from 'lucide-react';
import { api, ApiError, type DistralUser, type UserRole, type WorkspaceGrant } from '../api';
import { useNativeDialog } from '../ui/platform';

const ROLES: Array<{ value: UserRole; label: string; help: string }> = [
  { value: 'owner', label: 'Owner', help: 'Everything, including managing admins' },
  { value: 'admin', label: 'Admin', help: 'All workspaces, users, tokens and the index' },
  { value: 'editor', label: 'Editor', help: 'Read and write' },
  { value: 'viewer', label: 'Viewer', help: 'Read only' },
];

/** "eng:write, handbook:read" ⇄ grants. Blank means every workspace. */
function grantsToText(grants: WorkspaceGrant[]): string {
  return grants.map((g) => `${g.workspace}:${g.access}`).join(', ');
}

function textToGrants(text: string): WorkspaceGrant[] {
  return text
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const [workspace, access] = part.split(':').map((x) => x.trim());
      return { workspace: workspace!, access: access === 'read' ? 'read' : 'write' } as WorkspaceGrant;
    });
}

function errorText(err: unknown, fallback: string): string {
  if (err instanceof ApiError) return err.message || fallback;
  return err instanceof Error ? err.message : fallback;
}

export function UsersModal({
  open,
  onClose,
  currentUserId,
  currentRole,
  onNotify,
}: {
  open: boolean;
  onClose: () => void;
  currentUserId?: string;
  currentRole?: UserRole;
  onNotify?: (message: string) => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [users, setUsers] = useState<DistralUser[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<UserRole>('editor');
  const [grantDrafts, setGrantDrafts] = useState<Record<string, string>>({});
  useNativeDialog(dialogRef, open, onClose);

  const isOwner = currentRole === 'owner';
  const assignable = ROLES.filter((r) => isOwner || r.value === 'editor' || r.value === 'viewer');

  async function refresh() {
    try {
      const res = await api.listUsers();
      setUsers(res.users);
      setGrantDrafts(Object.fromEntries(res.users.map((u) => [u.id, grantsToText(u.grants)])));
      setError(null);
    } catch (err) {
      setUsers([]);
      setError(
        err instanceof ApiError && err.status === 403
          ? 'Only admins and owners can manage members.'
          : errorText(err, 'Could not load members.'),
      );
    }
  }

  useEffect(() => {
    if (open) refresh();
  }, [open]);

  async function run(action: () => Promise<unknown>, done: string) {
    try {
      await action();
      setError(null);
      onNotify?.(done);
    } catch (err) {
      setError(errorText(err, 'That change was not saved.'));
    }
    await refresh();
  }

  async function handleInvite(e: FormEvent) {
    e.preventDefault();
    await run(() => api.inviteUser({ email: email.trim(), role }), `Invited ${email.trim()}`);
    setEmail('');
  }

  const canManage = (u: DistralUser) =>
    u.id !== currentUserId && (isOwner || (u.role !== 'owner' && u.role !== 'admin'));

  return (
    <dialog
      ref={dialogRef}
      {...({ closedby: 'any' } as Record<string, string>)}
      aria-labelledby="users-dialog-title"
      className="app-dialog w-[min(46rem,calc(100vw-2rem))] overflow-hidden"
    >
      <div className="px-5 py-4 border-b border-[var(--border-subtle)] bg-[var(--bg-sidebar)] flex items-center justify-between">
        <div className="flex items-center gap-2.5">
          <div className="w-7 h-7 rounded-lg bg-[var(--accent-soft)] text-[var(--accent)] flex items-center justify-center">
            <Users className="w-4 h-4" aria-hidden="true" />
          </div>
          <div>
            <h2 id="users-dialog-title" className="font-semibold text-sm text-[var(--ink-primary)]">
              Members
            </h2>
            <p className="text-[11.5px] text-[var(--ink-muted)]">Who can sign in, their role, and which workspaces they see</p>
          </div>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close members dialog"
          className="p-1.5 rounded-md text-[var(--ink-muted)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      <div className="p-5 max-h-[75dvh] overflow-y-auto app-scroll space-y-5 text-xs bg-[var(--bg-card)]">
        {error && (
          <div
            role="alert"
            className="rounded-lg border border-[var(--status-red-border)] bg-[var(--status-red-bg)] px-3 py-2 text-[12px] text-[var(--status-red)]"
          >
            {error}
          </div>
        )}

        <form
          onSubmit={handleInvite}
          className="flex flex-wrap items-end gap-3 rounded-xl border border-[var(--border-subtle)] p-4"
        >
          <div className="flex-1 min-w-[14rem]">
            <label htmlFor="invite-email" className="block text-[11.5px] font-medium text-[var(--ink-secondary)] mb-1">
              Invite by email
            </label>
            <input
              id="invite-email"
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="name@company.com"
              className="w-full px-2.5 py-1.5 bg-[var(--bg-canvas)] border border-[var(--border-default)] rounded-lg focus:border-[var(--accent)] focus:outline-none"
            />
          </div>
          <div>
            <label htmlFor="invite-role" className="block text-[11.5px] font-medium text-[var(--ink-secondary)] mb-1">
              Role
            </label>
            <select
              id="invite-role"
              value={role}
              onChange={(e) => setRole(e.target.value as UserRole)}
              className="px-2.5 py-1.5 bg-[var(--bg-canvas)] border border-[var(--border-default)] rounded-lg"
            >
              {assignable.map((r) => (
                <option key={r.value} value={r.value}>
                  {r.label}
                </option>
              ))}
            </select>
          </div>
          <button
            type="submit"
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-[var(--accent-ink)] font-medium rounded-[7px] cursor-pointer"
          >
            <UserPlus className="w-3.5 h-3.5" aria-hidden="true" />
            Invite
          </button>
          <p className="basis-full text-[11.5px] text-[var(--ink-muted)]">
            They join the first time they sign in with that email.
          </p>
        </form>

        <div className="divide-y divide-[var(--border-subtle)] border border-[var(--border-subtle)] rounded-xl overflow-hidden">
          {users.map((u) => {
            const manageable = canManage(u);
            const restricted = u.role === 'editor' || u.role === 'viewer';
            return (
              <div key={u.id} className="px-4 py-3 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="font-medium text-[13px] text-[var(--ink-primary)] truncate">
                      {u.display_name ?? u.email ?? u.subject}
                      {u.id === currentUserId && <span className="ml-1.5 text-[var(--ink-muted)] font-normal">(you)</span>}
                    </div>
                    <div className="text-[11.5px] text-[var(--ink-muted)] truncate">
                      {u.email ?? u.subject}
                      {u.status === 'invited' && ' · invited, has not signed in yet'}
                      {u.status === 'deactivated' && ' · deactivated'}
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <select
                      aria-label={`Role for ${u.email ?? u.subject}`}
                      value={u.role}
                      disabled={!manageable}
                      onChange={(e) =>
                        run(() => api.updateUser(u.id, { role: e.target.value as UserRole }), 'Role updated')
                      }
                      className="px-2 py-1 bg-[var(--bg-canvas)] border border-[var(--border-default)] rounded-md disabled:opacity-60"
                    >
                      {(manageable ? assignable : ROLES).map((r) => (
                        <option key={r.value} value={r.value}>
                          {r.label}
                        </option>
                      ))}
                    </select>
                    {manageable && u.status !== 'invited' && (
                      <button
                        type="button"
                        onClick={() =>
                          run(
                            () => api.updateUser(u.id, { status: u.status === 'deactivated' ? 'active' : 'deactivated' }),
                            u.status === 'deactivated' ? 'Member restored' : 'Member deactivated',
                          )
                        }
                        className="px-2.5 py-1 rounded-md border border-[var(--border-subtle)] hover:border-[var(--border-default)] text-[var(--ink-secondary)] cursor-pointer"
                      >
                        {u.status === 'deactivated' ? 'Restore' : 'Deactivate'}
                      </button>
                    )}
                  </div>
                </div>
                {restricted && (
                  <div className="flex flex-wrap items-center gap-2">
                    <label htmlFor={`grants-${u.id}`} className="text-[11.5px] text-[var(--ink-secondary)]">
                      Workspaces
                    </label>
                    <input
                      id={`grants-${u.id}`}
                      type="text"
                      disabled={!manageable}
                      value={grantDrafts[u.id] ?? ''}
                      onChange={(e) => setGrantDrafts((d) => ({ ...d, [u.id]: e.target.value }))}
                      placeholder="All workspaces"
                      className="flex-1 min-w-[12rem] px-2 py-1 bg-[var(--bg-canvas)] border border-[var(--border-default)] rounded-md font-mono disabled:opacity-60"
                    />
                    {manageable && (grantDrafts[u.id] ?? '') !== grantsToText(u.grants) && (
                      <button
                        type="button"
                        onClick={() =>
                          run(() => api.updateUser(u.id, { grants: textToGrants(grantDrafts[u.id] ?? '') }), 'Access updated')
                        }
                        className="px-2.5 py-1 rounded-md bg-[var(--accent)] text-[var(--accent-ink)] cursor-pointer"
                      >
                        Save
                      </button>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
        <p className="text-[11.5px] text-[var(--ink-muted)]">
          Workspaces: leave blank for all, or list them as <code>engineering:write, handbook:read</code>. Admins and
          owners always see every workspace.
        </p>
      </div>
    </dialog>
  );
}
