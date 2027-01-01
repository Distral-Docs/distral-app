import type { AuthPrincipal, Scope, UserRole } from '@distral/shared';
import type { AuthStore } from './store.js';
import type { UserRecord, WorkspaceGrant } from './user-store.js';

/**
 * Roles, in order of power. A credential (session, access token or OAuth
 * token) never gets more than its user's role allows, and a user's workspace
 * grants narrow it further.
 *
 * - owner: everything, including managing admins and other owners.
 * - admin: read and write every workspace; manage editors and viewers, access
 *   tokens and the search index.
 * - editor: read and write; workspace grants can narrow this.
 * - viewer: read only; workspace grants can narrow this.
 */
export const ROLE_RANK: Record<UserRole, number> = { viewer: 0, editor: 1, admin: 2, owner: 3 };

export const ROLE_SCOPES: Record<UserRole, readonly Scope[]> = {
  owner: ['knowledge:read', 'knowledge:write', 'raw:write', 'admin', 'evidence:operational'],
  admin: ['knowledge:read', 'knowledge:write', 'raw:write', 'admin', 'evidence:operational'],
  editor: ['knowledge:read', 'knowledge:write', 'raw:write'],
  viewer: ['knowledge:read'],
};

function canWrite(role: UserRole): boolean {
  return ROLE_RANK[role] >= ROLE_RANK.editor;
}

function intersect(credential: string[], allowed: string[]): string[] {
  if (allowed.includes('*')) return credential;
  if (credential.includes('*')) return allowed;
  return credential.filter((w) => allowed.includes(w));
}

/** Workspaces a user may read and write, from their role and grants. Admins and owners ignore grants. */
export function userWorkspaces(user: Pick<UserRecord, 'role' | 'grants'>): { read: string[]; write: string[] } {
  if (ROLE_RANK[user.role] >= ROLE_RANK.admin || user.grants.length === 0) {
    return { read: ['*'], write: canWrite(user.role) ? ['*'] : [] };
  }
  const read = user.grants.map((g: WorkspaceGrant) => g.workspace);
  const write = canWrite(user.role) ? user.grants.filter((g) => g.access === 'write').map((g) => g.workspace) : [];
  return { read, write };
}

/**
 * Narrows a verified credential to what its user may do now. Returns null when
 * the user has been deactivated, so every credential they hold stops working
 * at once. Credentials whose subject is not a user (agent tokens created from
 * the command line, for example) are returned unchanged.
 */
export function applyUserAccess(principal: AuthPrincipal | null, store: AuthStore): AuthPrincipal | null {
  if (!principal) return null;
  const user = store.users.findBySubject(principal.subject);
  if (!user) return principal;
  if (user.status !== 'active') return null;

  const roleScopes = ROLE_SCOPES[user.role];
  const ws = userWorkspaces(user);
  return {
    ...principal,
    scopes: principal.scopes.filter((s) => roleScopes.includes(s)),
    workspaces: intersect(principal.workspaces, ws.read),
    writeWorkspaces: intersect(principal.writeWorkspaces ?? principal.workspaces, ws.write),
    userId: user.id,
    role: user.role,
  };
}

export interface SignInIdentity {
  subject: string;
  email?: string;
  emailVerified?: boolean;
  displayName?: string;
  /**
   * The role the identity provider says this person has here (OIDC_ROLE_CLAIM, e.g. Distral
   * Cloud's `distral_role`). When present it decides the role on every sign-in, so the server's
   * roles follow the provider's instead of drifting from them.
   */
  role?: UserRole;
  /** Optional verified group memberships from OIDC. */
  groups?: string[];
  /** Optional workspace grants derived from OIDC groups (applied when present). */
  workspaceGrants?: WorkspaceGrant[];
}

export class SignInRefusedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SignInRefusedError';
  }
}

/**
 * Finds or creates the user for someone who just signed in. Accepts a pending
 * invite for their email. The first person ever to sign in, and anyone listed
 * in `ownerEmails`, becomes an owner; everyone else gets `defaultRole`. A role from the identity
 * provider (`identity.role`) overrides all of that, for new and existing users alike.
 * Throws SignInRefusedError for a deactivated user.
 */
export function userForSignIn(
  store: AuthStore,
  identity: SignInIdentity,
  options: { defaultRole: UserRole; ownerEmails: string[] },
): UserRecord {
  if (identity.emailVerified === false) {
    throw new SignInRefusedError('Verify your email address with your sign-in provider before signing in to Distral.');
  }
  const email = identity.email?.toLowerCase() ?? (identity.subject.includes('@') ? identity.subject.toLowerCase() : undefined);
  let user = store.users.findBySubject(identity.subject);
  if (!user && email) {
    const invited = store.users.findByEmail(email);
    if (invited && invited.subject === null) {
      user = store.users.update(invited.id, {
        subject: identity.subject,
        status: invited.status === 'invited' ? 'active' : invited.status,
        display_name: invited.display_name ?? identity.displayName ?? null,
      });
    }
  }
  if (!user) {
    const isOwner = store.users.countActiveOwners() === 0 || (email !== undefined && options.ownerEmails.includes(email));
    user = store.users.create({
      subject: identity.subject,
      email: email ?? null,
      display_name: identity.displayName ?? null,
      role: identity.role ?? (isOwner ? 'owner' : options.defaultRole),
      status: 'active',
    });
  }
  if (user.status === 'deactivated') {
    throw new SignInRefusedError('This account has been deactivated. Ask an admin of this Distral server to restore it.');
  }
  if (identity.role && identity.role !== user.role) {
    user = store.users.update(user.id, { role: identity.role });
  }
  if (identity.workspaceGrants && identity.workspaceGrants.length > 0) {
    store.users.setGrants(user.id, identity.workspaceGrants);
    user = store.users.findById(user.id)!;
  }
  store.users.recordSignIn(user.id);
  return user;
}

/**
 * In local mode the built-in admin account is the first owner. Runs at start;
 * does nothing once that user exists, so an owner can later change it.
 */
export function ensureLocalAdminUser(store: AuthStore, username: string): void {
  if (store.users.findBySubject(username)) return;
  store.users.create({ subject: username, display_name: username, role: 'owner', status: 'active' });
}

export class UserAdminError extends Error {
  constructor(
    readonly code: 'FORBIDDEN' | 'LAST_OWNER' | 'NOT_FOUND' | 'CONFLICT',
    message: string,
  ) {
    super(message);
    this.name = 'UserAdminError';
  }
}

/**
 * Checks that `actor` may change `target` to `next`. Admins manage editors and
 * viewers; only owners touch admins and owners. Nobody changes their own role
 * or deactivates themselves, and the last active owner always stays.
 */
export function assertCanManage(
  store: AuthStore,
  actor: { userId?: string; role?: UserRole },
  target: UserRecord | null,
  next: { role?: UserRole; status?: 'active' | 'deactivated' },
): void {
  const actorRole = actor.role;
  if (!actorRole || ROLE_RANK[actorRole] < ROLE_RANK.admin) {
    throw new UserAdminError('FORBIDDEN', 'Only admins and owners can manage users.');
  }
  const touchesPrivileged =
    (target && ROLE_RANK[target.role] >= ROLE_RANK.admin) || (next.role && ROLE_RANK[next.role] >= ROLE_RANK.admin);
  if (touchesPrivileged && actorRole !== 'owner') {
    throw new UserAdminError('FORBIDDEN', 'Only an owner can add, change or remove admins and owners.');
  }
  if (target && actor.userId === target.id && (next.role !== undefined || next.status === 'deactivated')) {
    throw new UserAdminError('FORBIDDEN', 'You cannot change your own role or deactivate yourself.');
  }
  const losesOwner =
    target?.role === 'owner' &&
    target.status === 'active' &&
    ((next.role !== undefined && next.role !== 'owner') || next.status === 'deactivated');
  if (losesOwner && store.users.countActiveOwners() <= 1) {
    throw new UserAdminError('LAST_OWNER', 'This is the last active owner. Make someone else an owner first.');
  }
}
