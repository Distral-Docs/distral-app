import type { AuthPrincipal, FeatureSet, Scope, UserRole } from '@distral/shared';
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
 * at once, or when their password was reset after the credential was issued. Credentials whose subject is not a user (agent tokens created from
 * the command line, for example) are returned unchanged.
 */
export function applyUserAccess(principal: AuthPrincipal | null, store: AuthStore): AuthPrincipal | null {
  if (!principal) return null;
  const user = store.users.findBySubject(principal.subject);
  if (!user) return principal;
  if (user.status !== 'active') return null;
  if (principal.issuedAt !== undefined) {
    const resetAt = store.users.passwordResetAt(user.id);
    if (resetAt !== null && principal.issuedAt < Math.floor(resetAt / 1000)) return null;
  }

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
  /** The person's groups at the identity provider (OIDC_GROUPS_CLAIM). */
  groups?: readonly string[];
}

/** What being in a group at the identity provider gives someone here. */
export interface GroupMaps {
  roles?: ReadonlyMap<string, UserRole>;
  workspaces?: ReadonlyMap<string, readonly WorkspaceGrant[]>;
}

/**
 * A grant for somebody who may open nothing. An empty list of grants means every workspace, so
 * taking the last one away would open the whole wiki. No workspace can have this name.
 */
export const NO_WORKSPACE: WorkspaceGrant = { workspace: '(none)', access: 'read' };

/** The most powerful role any of the groups gives. */
function roleFromGroups(groups: readonly string[], roles: ReadonlyMap<string, UserRole>): UserRole | undefined {
  return groups
    .map((g) => roles.get(g))
    .filter((r) => r !== undefined)
    .sort((a, b) => ROLE_RANK[b] - ROLE_RANK[a])[0];
}

/** Every workspace the groups give, with write access where any of them gives it. */
function grantsFromGroups(
  groups: readonly string[],
  workspaces: ReadonlyMap<string, readonly WorkspaceGrant[]>,
): WorkspaceGrant[] {
  const access = new Map<string, WorkspaceGrant['access']>();
  for (const grant of groups.flatMap((g) => workspaces.get(g) ?? [])) {
    if (access.get(grant.workspace) !== 'write') access.set(grant.workspace, grant.access);
  }
  return [...access].map(([workspace, a]) => ({ workspace, access: a }));
}

export class SignInRefusedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SignInRefusedError';
  }
}

export interface SignInOptions {
  defaultRole: UserRole;
  ownerEmails: string[];
  /**
   * Set on Community, which has owners and members and no other roles to give: only people the owner
   * invited or named here (OIDC_ALLOWED_EMAILS) get in, as members, and the provider's roles are ignored.
   */
  community?: { namedEmails: string[] };
  /** Set when groups decide roles or workspaces. They are applied at every sign-in, so leaving a group takes effect too. */
  groups?: GroupMaps;
}

/** Sign-in options for this server: Community unless choosing roles is on. */
export function signInOptions(
  config: { defaultRole: UserRole; ownerEmails: string[]; oidc?: { allowedEmails: string[]; groupMaps?: GroupMaps } },
  features: FeatureSet,
): SignInOptions {
  const { defaultRole, ownerEmails } = config;
  if (features.isEnabled('member_roles')) {
    return { defaultRole, ownerEmails, ...(config.oidc?.groupMaps ? { groups: config.oidc.groupMaps } : {}) };
  }
  return { defaultRole, ownerEmails, community: { namedEmails: config.oidc?.allowedEmails ?? [] } };
}

/**
 * Finds or creates the user for someone who just signed in. Accepts a pending
 * invite for their email. The first person ever to sign in, and anyone listed
 * in `ownerEmails`, becomes an owner; everyone else gets `defaultRole`. A role from the identity
 * provider (`identity.role`) overrides all of that, for new and existing users alike. So does a
 * group map: someone whose groups give no role gets `defaultRole`, and someone whose groups give no
 * workspace can open none.
 * Throws SignInRefusedError for a deactivated user.
 */
export function userForSignIn(
  store: AuthStore,
  identity: SignInIdentity,
  options: SignInOptions,
): UserRecord {
  if (identity.emailVerified === false) {
    throw new SignInRefusedError('Verify your email address with your sign-in provider before signing in to Distral.');
  }
  const providerRole = options.community ? undefined : identity.role;
  const maps = options.community ? undefined : options.groups;
  const groupRole = maps?.roles && (roleFromGroups(identity.groups ?? [], maps.roles) ?? options.defaultRole);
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
    } else if (invited?.subject === email) {
      // Added on this server with their email address as the username, before it had a provider.
      user = invited;
    }
  }
  if (!user) {
    const isOwner = store.users.countActiveOwners() === 0 || (email !== undefined && options.ownerEmails.includes(email));
    if (options.community && !isOwner) {
      // DISTRAL_DEFAULT_ROLE=viewer asked for newcomers who can't edit. Members can, so the owner invites them instead.
      const named = email !== undefined && options.community.namedEmails.includes(email) && options.defaultRole !== 'viewer';
      if (!named) throw new SignInRefusedError('Ask the owner of this Distral server to invite you, then sign in again.');
    }
    user = store.users.create({
      subject: identity.subject,
      email: email ?? null,
      display_name: identity.displayName ?? null,
      role: providerRole ?? (isOwner ? 'owner' : options.community ? 'editor' : (groupRole ?? options.defaultRole)),
      status: 'active',
    });
  }
  if (user.status === 'deactivated') {
    throw new SignInRefusedError('This account has been deactivated. Ask an admin of this Distral server to restore it.');
  }
  if (providerRole && providerRole !== user.role) {
    user = store.users.update(user.id, { role: providerRole });
  }
  if (!providerRole && groupRole && groupRole !== user.role) {
    // Groups never leave a server without an owner, or take it from someone named in DISTRAL_OWNER_EMAILS.
    const keepsOwner =
      user.role === 'owner' &&
      (store.users.countActiveOwners() <= 1 || (email !== undefined && options.ownerEmails.includes(email)));
    if (!keepsOwner) user = store.users.update(user.id, { role: groupRole });
  }
  if (maps?.workspaces) {
    const grants = grantsFromGroups(identity.groups ?? [], maps.workspaces);
    store.users.setGrants(user.id, grants.length > 0 ? grants : [NO_WORKSPACE]);
    user = store.users.findById(user.id)!;
    if (grants.length === 0 && ROLE_RANK[user.role] < ROLE_RANK.admin) {
      throw new SignInRefusedError('None of your groups can open a space on this Distral server. Ask an admin to add you to one that can.');
    }
  }
  if (options.community && user.role !== 'owner' && email && options.ownerEmails.includes(email) && !hasNamedOwner(store, options.ownerEmails)) {
    user = store.users.update(user.id, { role: 'owner' });
  }
  store.users.recordSignIn(user.id);
  return user;
}

/**
 * Whether an active owner is listed in DISTRAL_OWNER_EMAILS. When none is, the next listed person to
 * sign in becomes one. That is how Community hands a server over, and how its owner gets back in
 * after switching from the built-in login, whose `admin` account can't use a sign-in provider.
 */
function hasNamedOwner(store: AuthStore, ownerEmails: string[]): boolean {
  return store.users
    .list()
    .some((u) => u.role === 'owner' && u.status === 'active' && ownerEmails.includes((u.email ?? u.subject ?? '').toLowerCase()));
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
    readonly code: 'FORBIDDEN' | 'LAST_OWNER' | 'NOT_FOUND' | 'CONFLICT' | 'INVALID',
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
