import { useEffect, useRef, useState, type FormEvent } from 'react';
import { UserPlus, Users, X } from 'lucide-react';
import { api, ApiError, type DistralUser, type UserRole, type WorkspaceGrant } from '../api';
import { suggestPassword } from '../ui/first-password';
import { copyText, useNativeDialog } from '../ui/platform';
import { publicUrl } from '../ui/base-path';
import { describeAccess, sameGrants } from '../ui/workspace-access';
import { WorkspaceAccess } from './WorkspaceAccess';

const ROLES: Array<{ value: UserRole; label: string; help: string }> = [
  { value: 'owner', label: 'Owner', help: 'Everything, including managing admins' },
  { value: 'admin', label: 'Admin', help: 'All spaces, members, tokens and the index' },
  { value: 'editor', label: 'Editor', help: 'Read and write' },
  { value: 'viewer', label: 'Viewer', help: 'Read only' },
];

/** On Community everyone is an owner or a member. The other names are for roles given before that. */
function communityRole(u: DistralUser): string {
  if (u.role === 'owner') return 'Owner';
  if (u.role === 'admin') return 'Admin';
  return u.role === 'viewer' ? 'Read only' : 'Member';
}

function errorText(err: unknown, fallback: string): string {
  if (err instanceof ApiError) return err.message || fallback;
  return err instanceof Error ? err.message : fallback;
}

interface AccessDraft {
  grants: WorkspaceGrant[];
  /** False while "Only these" has nothing ticked, which must not be saved: no grants means all. */
  complete: boolean;
}
/** What the owner passes on after adding someone, shown once. */
interface SignInDetails {
  name: string;
  username: string;
  password: string;
}
const EVERYTHING: AccessDraft = { grants: [], complete: true };

/** A password the owner picks for someone else. Shown as typed, since they pass it on. */
function FirstPasswordField({ id, label, value, onChange }: { id: string; label: string; value: string; onChange: (value: string) => void }) {
  return (
    <>
      <div className="flex items-baseline justify-between mb-1">
        <label htmlFor={id} className="text-2xs font-medium text-[var(--ink-secondary)]">
          {label}
        </label>
        <button
          type="button"
          onClick={() => onChange(suggestPassword())}
          className="text-2xs font-medium text-[var(--accent)] hover:underline cursor-pointer"
        >
          Suggest one
        </button>
      </div>
      <input
        id={id}
        type="text"
        required
        minLength={8}
        maxLength={256}
        autoComplete="off"
        autoCapitalize="none"
        spellCheck={false}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder="At least 8 characters"
        className="w-full px-2.5 py-1.5 font-mono bg-[var(--bg-canvas)] border border-[var(--border-default)] rounded-sm focus:border-[var(--accent)] focus:outline-none"
      />
    </>
  );
}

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
  /** Whether each person's role and spaces can be chosen here. Community has owners and members only. */
  const [choosesRoles, setChoosesRoles] = useState(false);
  /** Without a sign-in provider, people get a username and password here instead of an email invite. */
  const [byPassword, setByPassword] = useState(false);
  const [newName, setNewName] = useState('');
  const [newUsername, setNewUsername] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [details, setDetails] = useState<SignInDetails | null>(null);
  const [resetting, setResetting] = useState<{ userId: string; password: string } | null>(null);
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<UserRole>('editor');
  const [inviteAccess, setInviteAccess] = useState<AccessDraft>(EVERYTHING);
  const [inviteLimits, setInviteLimits] = useState(false);
  /** The email invited last, so its link can be shown. `emailed`: Distral Cloud sent it to them already. */
  const [invited, setInvited] = useState<{ email: string; emailed: boolean } | null>(null);
  /** Distral Cloud emails the people invited here. Elsewhere the link is passed on by hand. */
  const [sendsEmail, setSendsEmail] = useState(false);
  /** The member whose spaces are being changed, and the choice so far. */
  const [editing, setEditing] = useState<({ userId: string } & AccessDraft) | null>(null);
  useNativeDialog(dialogRef, open, onClose);

  const link = `${publicUrl()}/`;
  const isOwner = currentRole === 'owner';
  const assignable = ROLES.filter((r) => isOwner || r.value === 'editor' || r.value === 'viewer');

  async function refresh() {
    try {
      const [res, chooses] = await Promise.all([api.listUsers(), api.choosesRoles()]);
      setChoosesRoles(chooses);
      setByPassword(res.added_by === 'password');
      setSendsEmail(res.emails_invites ?? false);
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
    setDetails(null);
    setResetting(null);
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
    setInvited(null);
    setDetails(null);
    if (byPassword) {
      const name = newName.trim();
      let added: DistralUser | undefined;
      const add = async () => {
        ({ user: added } = await api.addMember({
          username: newUsername,
          password: newPassword,
          ...(name ? { display_name: name } : {}),
          ...(choosesRoles ? { role, grants } : {}),
        }));
      };
      if (!(await run(add, '')) || !added?.subject) return;
      setDetails({ name: name || added.subject, username: added.subject, password: newPassword });
      setNewName('');
      setNewUsername('');
      setNewPassword('');
      setInviteAccess(EVERYTHING);
      setInviteLimits(false);
      return;
    }
    const to = email.trim();
    const invite = choosesRoles ? { email: to, role, grants } : { email: to };
    let emailed = false;
    if (!(await run(async () => ({ emailed } = await api.inviteUser(invite)), `Invited ${to}`))) return;
    setInvited({ email: to, emailed });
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
    if (answer?.rejoin && u.email) setInvited({ email: u.email, emailed: answer.emailed ?? false });
    if (answer?.notice) setError(answer.notice);
  }

  /** Emails an open invite again. Without an email, the link is there to pass on. */
  async function sendAgain(u: DistralUser) {
    let emailed = false;
    setInvited(null);
    if (await run(async () => ({ emailed } = await api.repeatInvite(u.id, true)), '')) setInvited({ email: u.email!, emailed });
  }

  async function resetPassword(u: DistralUser, password: string) {
    setDetails(null);
    if (!(await run(() => api.resetMemberPassword(u.id, password), ''))) return;
    setResetting(null);
    setDetails({ name: u.display_name ?? u.subject!, username: u.subject!, password });
  }

  async function copyDetails(d: SignInDetails) {
    const text = `${link}\nUsername: ${d.username}\nPassword: ${d.password}`;
    onNotify?.((await copyText(text)) ? 'Sign-in details copied' : 'Could not copy. Select the details and copy them yourself.');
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
            <p className="text-2xs text-[var(--ink-muted)]">{choosesRoles ? 'Who can sign in, their role, and which spaces they see' : 'Who can sign in'}</p>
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
          {byPassword ? (
            <>
              <div className="flex-1 basis-[9rem]">
                <label htmlFor="add-username" className="block text-2xs font-medium text-[var(--ink-secondary)] mb-1">
                  Username
                </label>
                <input
                  id="add-username"
                  type="text"
                  required
                  maxLength={64}
                  autoComplete="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  value={newUsername}
                  onChange={(e) => setNewUsername(e.target.value)}
                  className="w-full px-2.5 py-1.5 bg-[var(--bg-canvas)] border border-[var(--border-default)] rounded-sm focus:border-[var(--accent)] focus:outline-none"
                />
              </div>
              <div className="flex-1 basis-[9rem]">
                <label htmlFor="add-name" className="block text-2xs font-medium text-[var(--ink-secondary)] mb-1">
                  Name <span className="text-[var(--ink-muted)] font-normal">(optional)</span>
                </label>
                <input
                  id="add-name"
                  type="text"
                  maxLength={120}
                  autoComplete="off"
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  className="w-full px-2.5 py-1.5 bg-[var(--bg-canvas)] border border-[var(--border-default)] rounded-sm focus:border-[var(--accent)] focus:outline-none"
                />
              </div>
              <div className="flex-[2] basis-[14rem]">
                <FirstPasswordField id="add-password" label="First password" value={newPassword} onChange={setNewPassword} />
              </div>
            </>
          ) : (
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
          )}
          {choosesRoles && (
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
          )}
          <button
            type="submit"
            disabled={inviteLimits && !inviteAccess.complete}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 btn-lit font-medium rounded-sm cursor-pointer disabled:opacity-50"
          >
            {byPassword ? 'Add' : 'Invite'}
          </button>
          {choosesRoles && (role === 'editor' || role === 'viewer') &&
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
          {details ? (
            <div
              role="status"
              className="basis-full space-y-2 rounded-sm border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2.5"
            >
              <p className="text-xs text-[var(--ink-primary)]">
                Send <span className="font-medium">{details.name}</span> these details. The password won’t be shown again.
              </p>
              <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-xs">
                <dt className="text-[var(--ink-muted)]">Address</dt>
                <dd className="font-mono break-all select-all">{link}</dd>
                <dt className="text-[var(--ink-muted)]">Username</dt>
                <dd className="font-mono break-all select-all">{details.username}</dd>
                <dt className="text-[var(--ink-muted)]">Password</dt>
                <dd className="font-mono break-all select-all">{details.password}</dd>
              </dl>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-2xs text-[var(--ink-muted)]">They choose their own password when they sign in.</p>
                <span className="flex gap-1.5">
                  <button
                    type="button"
                    onClick={() => setDetails(null)}
                    className="px-2.5 py-1 rounded-sm text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                  >
                    Done
                  </button>
                  <button
                    type="button"
                    onClick={() => void copyDetails(details)}
                    className="px-2.5 py-1 rounded-sm border border-[var(--border-default)] text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                  >
                    Copy details
                  </button>
                </span>
              </div>
            </div>
          ) : byPassword ? (
            <p className="basis-full text-2xs text-[var(--ink-muted)]">
              You pass the username and password on. They choose their own password when they first sign in.
            </p>
          ) : invited ? (
            <div
              role="status"
              className="basis-full flex flex-wrap items-center justify-between gap-2 rounded-sm border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2"
            >
              <p className="min-w-0 flex-1 basis-[16rem] text-xs text-[var(--ink-primary)]">
                {invited.emailed ? (
                  <>
                    We emailed <span className="font-medium">{invited.email}</span> a link to join. If it doesn’t arrive, send them this one.
                  </>
                ) : (
                  <>
                    Send <span className="font-medium">{invited.email}</span> this link. They join when they sign in with that email.
                  </>
                )}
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
              {sendsEmail ? 'They get an email with a link to join.' : 'You get a link to send them. They join when they sign in with that email.'}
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
                      {u.status === 'invited' && (byPassword ? ', invited by email, can’t sign in here' : ', invited, hasn’t joined yet')}
                      {u.status === 'active' && u.sign_in === 'temporary_password' && (u.last_sign_in_at ? ', has a new password to replace' : ', hasn’t signed in yet')}
                      {u.status === 'active' && u.sign_in === 'none' && ', has no password here'}
                      {u.status === 'deactivated' && ', deactivated'}
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 whitespace-nowrap">
                    {choosesRoles ? (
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
                    ) : (
                      <span className="px-2 py-1 text-[var(--ink-secondary)]">{communityRole(u)}</span>
                    )}
                    {!choosesRoles && isOwner && manageable && u.role !== 'owner' && (u.role !== 'editor' || u.grants.length > 0) && (
                      <button
                        type="button"
                        aria-label={`Make ${u.email ?? u.subject} a member, who can read and edit everything`}
                        onClick={() => void run(() => api.updateUser(u.id, { role: 'editor', grants: [] }), 'Now a member')}
                        className="px-2.5 py-1 rounded-sm border border-[var(--border-subtle)] hover:border-[var(--border-default)] text-[var(--ink-secondary)] cursor-pointer"
                      >
                        {u.role === 'editor' ? 'Open all spaces' : 'Make member'}
                      </button>
                    )}
                    {manageable && u.status === 'active' && u.sign_in !== undefined && u.sign_in !== 'built_in' && (
                      <button
                        type="button"
                        aria-label={`Give ${u.display_name ?? u.subject} a new password`}
                        aria-expanded={resetting?.userId === u.id}
                        onClick={() => setResetting(resetting?.userId === u.id ? null : { userId: u.id, password: '' })}
                        className="px-2.5 py-1 rounded-sm border border-[var(--border-subtle)] hover:border-[var(--border-default)] text-[var(--ink-secondary)] cursor-pointer"
                      >
                        {u.sign_in === 'none' ? 'Set password' : 'Reset password'}
                      </button>
                    )}
                    {manageable && u.status === 'invited' && (
                      <>
                        {!byPassword && (
                          <button
                            type="button"
                            aria-label={`${sendsEmail ? 'Email the invite again to' : 'Copy the link for'} ${u.email}`}
                            onClick={() => {
                              if (sendsEmail) return void sendAgain(u);
                              void copyLink();
                              void run(() => api.repeatInvite(u.id), '');
                            }}
                            className="px-2.5 py-1 rounded-sm border border-[var(--border-subtle)] hover:border-[var(--border-default)] text-[var(--ink-secondary)] cursor-pointer"
                          >
                            {sendsEmail ? 'Send again' : 'Copy link'}
                          </button>
                        )}
                        <button
                          type="button"
                          aria-label={`Cancel the invite for ${u.email}`}
                          onClick={() => {
                            if (invited?.email === u.email) setInvited(null);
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
                {resetting?.userId === u.id && (
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      void resetPassword(u, resetting.password);
                    }}
                    className="flex flex-wrap items-end gap-2 pt-1"
                  >
                    <div className="flex-1 basis-[14rem]">
                      <FirstPasswordField
                        id={`reset-${u.id}`}
                        label="New first password"
                        value={resetting.password}
                        onChange={(password) => setResetting({ userId: u.id, password })}
                      />
                    </div>
                    <button
                      type="button"
                      onClick={() => setResetting(null)}
                      className="px-2.5 py-1.5 rounded-sm text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                    >
                      Cancel
                    </button>
                    <button type="submit" className="px-2.5 py-1.5 rounded-sm btn-lit cursor-pointer">
                      Save
                    </button>
                    <p className="basis-full text-2xs text-[var(--ink-muted)]">
                      This signs them out everywhere and disconnects their AI tools.
                    </p>
                  </form>
                )}
                {restricted && (choosesRoles || u.grants.length > 0) &&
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
                      {choosesRoles && manageable && (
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
          {choosesRoles ? (
            'Admins and owners always see every space.'
          ) : (
            <>
              Members can read and edit every space. To choose each person’s role and spaces, see{' '}
              <a href="https://distral.app/#plans" target="_blank" rel="noreferrer" className="underline hover:text-[var(--ink-primary)]">
                Distral Cloud
              </a>
              .
            </>
          )}
        </p>
      </div>
    </dialog>
  );
}
