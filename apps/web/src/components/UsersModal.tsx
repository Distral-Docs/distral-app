import { useEffect, useRef, useState, type FormEvent } from 'react';
import { UserPlus, Users, X } from 'lucide-react';
import { api, ApiError, type DistralUser, type UserRole, type WorkspaceGrant } from '../api';
import { copyText, useNativeDialog } from '../ui/platform';
import { withBase } from '../ui/base-path';
import { describeAccess, sameGrants } from '../ui/workspace-access';
import { WorkspaceAccess } from './WorkspaceAccess';

const ROLES: Array<{ value: UserRole; label: string; help: string }> = [
  { value: 'owner', label: 'Owner', help: 'Everything, including managing admins' },
  { value: 'admin', label: 'Admin', help: 'All spaces, members, tokens and the index' },
  { value: 'editor', label: 'Editor', help: 'Read and write' },
  { value: 'viewer', label: 'Viewer', help: 'Read only' },
];

function errorText(err: unknown, fallback: string): string {
  if (err instanceof ApiError) return err.message || fallback;
  return err instanceof Error ? err.message : fallback;
}

interface AccessDraft {
  grants: WorkspaceGrant[];
  /** False while "Only these" has nothing ticked, which must not be saved: no grants means all. */
  complete: boolean;
}
const EVERYTHING: AccessDraft = { grants: [], complete: true };

export function UsersModal({
  open,
  onClose,
  spaces,
  currentUserId,
  currentRole,
  onNotify,
}: {
  open: boolean;
  onClose: () => void;
  /** Workspaces that have pages, to pick from. */
  spaces: readonly string[];
  currentUserId?: string;
  currentRole?: UserRole;
  onNotify?: (message: string) => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [users, setUsers] = useState<DistralUser[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<UserRole>('editor');
  const [inviteAccess, setInviteAccess] = useState<AccessDraft>(EVERYTHING);
  const [inviteLimits, setInviteLimits] = useState(false);
  /** The email invited last, so its link can be shown: Distral sends no email. */
  const [invited, setInvited] = useState<string | null>(null);
  /** The member whose spaces are being changed, and the choice so far. */
  const [editing, setEditing] = useState<({ userId: string } & AccessDraft) | null>(null);
  useNativeDialog(dialogRef, open, onClose);

  const link = `${window.location.origin}${withBase('/')}`;
  const isOwner = currentRole === 'owner';
  const assignable = ROLES.filter((r) => isOwner || r.value === 'editor' || r.value === 'viewer');

  async function refresh() {
    try {
      const res = await api.listUsers();
      setUsers(res.users);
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
    if (!open) return;
    setEditing(null);
    setInvited(null);
    void refresh();
  }, [open]);

  async function run(action: () => Promise<unknown>, done: string): Promise<boolean> {
    let failed: string | null = null;
    try {
      await action();
      if (done) onNotify?.(done);
    } catch (err) {
      failed = errorText(err, 'That change was not saved.');
    }
    await refresh();
    // After the refresh, which clears the last error when it works.
    if (failed) setError(failed);
    return failed === null;
  }

  async function handleInvite(e: FormEvent) {
    e.preventDefault();
    const restricted = role === 'editor' || role === 'viewer';
    const grants = restricted ? inviteAccess.grants : [];
    const to = email.trim();
    setInvited(null);
    if (!(await run(() => api.inviteUser({ email: to, role, grants }), `Invited ${to}`))) return;
    setInvited(to);
    setEmail('');
    setInviteAccess(EVERYTHING);
    setInviteLimits(false);
  }

  async function setActive(u: DistralUser, active: boolean) {
    let answer: Awaited<ReturnType<typeof api.updateUser>> | undefined;
    setInvited(null);
    const done = active ? 'Member restored' : 'Member deactivated';
    if (!(await run(async () => (answer = await api.updateUser(u.id, { status: active ? 'active' : 'deactivated' })), done))) return;
    // On Distral Cloud they left the workspace, so they need the link to come back.
    if (answer?.rejoin && u.email) setInvited(u.email);
    if (answer?.notice) setError(answer.notice);
  }

  async function copyLink() {
    onNotify?.((await copyText(link)) ? 'Link copied' : `Could not copy. The link is ${link}`);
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
      <div className="dialog-head flex items-center justify-between">
        <div className="flex items-center gap-2.5">
          <div>
            <h2 id="users-dialog-title" className="font-semibold text-sm text-[var(--ink-primary)]">
              Members
            </h2>
            <p className="text-2xs text-[var(--ink-muted)]">Who can sign in, their role, and which spaces they see</p>
          </div>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close members dialog"
          className="p-1.5 rounded-sm text-[var(--ink-muted)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      <div className="p-5 max-h-[75dvh] overflow-y-auto app-scroll space-y-5 text-xs bg-[var(--bg-card)]">
        {error && (
          <div
            role="alert"
            className="rounded-sm border border-[var(--status-red-border)] bg-[var(--status-red-bg)] px-3 py-2 text-xs text-[var(--status-red)]"
          >
            {error}
          </div>
        )}

        <form
          onSubmit={handleInvite}
          className="flex flex-wrap items-end gap-3 rounded-lg border border-[var(--border-subtle)] p-4"
        >
          <div className="flex-1 min-w-[14rem]">
            <label htmlFor="invite-email" className="block text-2xs font-medium text-[var(--ink-secondary)] mb-1">
              Invite by email
            </label>
            <input
              id="invite-email"
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="name@company.com"
              className="w-full px-2.5 py-1.5 bg-[var(--bg-canvas)] border border-[var(--border-default)] rounded-sm focus:border-[var(--accent)] focus:outline-none"
            />
          </div>
          <div>
            <label htmlFor="invite-role" className="block text-2xs font-medium text-[var(--ink-secondary)] mb-1">
              Role
            </label>
            <select
              id="invite-role"
              value={role}
              onChange={(e) => setRole(e.target.value as UserRole)}
              className="px-2.5 py-1.5 bg-[var(--bg-canvas)] border border-[var(--border-default)] rounded-sm"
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
            disabled={inviteLimits && !inviteAccess.complete}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 btn-lit font-medium rounded-sm cursor-pointer disabled:opacity-50"
          >
            Invite
          </button>
          {(role === 'editor' || role === 'viewer') &&
            (inviteLimits ? (
              <div className="basis-full">
                <WorkspaceAccess
                  spaces={spaces}
                  grants={inviteAccess.grants}
                  role={role}
                  onChange={(grants, complete) => setInviteAccess({ grants, complete })}
                />
              </div>
            ) : (
              <p className="basis-full text-xs text-[var(--ink-secondary)]">
                They will see all spaces.{' '}
                <button
                  type="button"
                  onClick={() => setInviteLimits(true)}
                  className="font-medium text-[var(--accent)] hover:underline cursor-pointer"
                >
                  Choose spaces
                </button>
              </p>
            ))}
          {invited ? (
            <div
              role="status"
              className="basis-full flex flex-wrap items-center justify-between gap-2 rounded-sm border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2"
            >
              <p className="min-w-0 flex-1 basis-[16rem] text-xs text-[var(--ink-primary)]">
                Send <span className="font-medium">{invited}</span> this link. They join when they sign in with that email.
                <span className="block mt-0.5 font-mono text-2xs text-[var(--ink-muted)] break-all">{link}</span>
              </p>
              <button
                type="button"
                onClick={() => void copyLink()}
                className="px-2.5 py-1 rounded-sm border border-[var(--border-default)] text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
              >
                Copy link
              </button>
            </div>
          ) : (
            <p className="basis-full text-2xs text-[var(--ink-muted)]">
              You get a link to send them. They join when they sign in with that email.
            </p>
          )}
        </form>

        <div className="divide-y divide-[var(--border-subtle)] border border-[var(--border-subtle)] rounded-lg overflow-hidden">
          {users.map((u) => {
            const manageable = canManage(u);
            const restricted = u.role === 'editor' || u.role === 'viewer';
            return (
              <div key={u.id} className="px-4 py-3 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="font-medium text-sm text-[var(--ink-primary)] truncate">
                      {u.display_name ?? u.email ?? u.subject}
                      {u.id === currentUserId && <span className="ml-1.5 text-[var(--ink-muted)] font-normal">(you)</span>}
                    </div>
                    <div className="text-2xs text-[var(--ink-muted)] truncate">
                      {u.email ?? u.subject}
                      {u.status === 'invited' && ', invited, hasn’t joined yet'}
                      {u.status === 'deactivated' && ', deactivated'}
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
                      className="px-2 py-1 bg-[var(--bg-canvas)] border border-[var(--border-default)] rounded-sm disabled:opacity-60"
                    >
                      {(manageable ? assignable : ROLES).map((r) => (
                        <option key={r.value} value={r.value}>
                          {r.label}
                        </option>
                      ))}
                    </select>
                    {manageable && u.status === 'invited' && (
                      <>
                        <button
                          type="button"
                          aria-label={`Copy the link for ${u.email}`}
                          onClick={() => {
                            void copyLink();
                            void run(() => api.repeatInvite(u.id), '');
                          }}
                          className="px-2.5 py-1 rounded-sm border border-[var(--border-subtle)] hover:border-[var(--border-default)] text-[var(--ink-secondary)] cursor-pointer"
                        >
                          Copy link
                        </button>
                        <button
                          type="button"
                          aria-label={`Cancel the invite for ${u.email}`}
                          onClick={() => {
                            if (invited === u.email) setInvited(null);
                            void run(() => api.cancelInvite(u.id), 'Invite cancelled');
                          }}
                          className="px-2.5 py-1 rounded-sm border border-[var(--border-subtle)] hover:border-[var(--border-default)] text-[var(--ink-secondary)] cursor-pointer"
                        >
                          Cancel invite
                        </button>
                      </>
                    )}
                    {manageable && u.status !== 'invited' && (
                      <button
                        type="button"
                        onClick={() => void setActive(u, u.status === 'deactivated')}
                        className="px-2.5 py-1 rounded-sm border border-[var(--border-subtle)] hover:border-[var(--border-default)] text-[var(--ink-secondary)] cursor-pointer"
                      >
                        {u.status === 'deactivated' ? 'Restore' : 'Deactivate'}
                      </button>
                    )}
                  </div>
                </div>
                {restricted &&
                  (editing?.userId === u.id ? (
                    <div className="space-y-2.5 pt-1">
                      <WorkspaceAccess
                        spaces={spaces}
                        grants={editing.grants}
                        role={u.role}
                        onChange={(grants, complete) => setEditing({ userId: u.id, grants, complete })}
                      />
                      <div className="flex justify-end gap-1.5">
                        <button
                          type="button"
                          onClick={() => setEditing(null)}
                          className="px-2.5 py-1 rounded-sm text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          disabled={!editing.complete || sameGrants(editing.grants, u.grants)}
                          onClick={async () => {
                            if (await run(() => api.updateUser(u.id, { grants: editing.grants }), 'Access updated')) setEditing(null);
                          }}
                          className="px-2.5 py-1 rounded-sm btn-lit disabled:opacity-50 cursor-pointer"
                        >
                          Save
                        </button>
                      </div>
                    </div>
                  ) : (
                    <p className="text-xs text-[var(--ink-secondary)]">
                      Sees {describeAccess(u.grants, u.role).replace(/^All/, 'all')}
                      {manageable && (
                        <button
                          type="button"
                          aria-label={`Change spaces for ${u.email ?? u.subject}`}
                          onClick={() => setEditing({ userId: u.id, grants: u.grants, complete: true })}
                          className="ml-2 font-medium text-[var(--accent)] hover:underline cursor-pointer"
                        >
                          Change
                        </button>
                      )}
                    </p>
                  ))}
              </div>
            );
          })}
        </div>
        <p className="text-2xs text-[var(--ink-muted)]">
          Admins and owners always see every space.
        </p>
      </div>
    </dialog>
  );
}
