import { randomBytes } from 'node:crypto';
import type { UserRole } from '@distral/shared';
import type { ServerConfig } from '../config.js';
import { hashLocalPassword, validatePassword, verifyLocalPasswordHash, type LocalCredentials } from './local-credentials.js';
import { WindowCounter } from './rate-limit.js';
import type { AuthStore } from './store.js';
import type { UserRecord } from './user-store.js';
import { UserAdminError } from './users.js';

/** How a person signs in here, for the Members screen. Never says anything about the password itself. */
export type SignInMethod = 'built_in' | 'password' | 'temporary_password' | 'none';

export type MemberSignIn =
  | { ok: true; user: UserRecord }
  | { ok: false; code: 'INVALID' | 'LOCKED' | 'DEACTIVATED' | 'CHOOSE_PASSWORD' | 'BAD_NEW_PASSWORD'; message: string };

const USERNAME = /^[a-z0-9][a-z0-9._@+-]{0,63}$/;

/** Usernames are the same in any case, so "Ana" and "ana" are one person. */
const normalize = (username: string): string => username.trim().toLowerCase();

/**
 * Accounts the owner makes for other people when there is no sign-in provider (AUTH_MODE=local).
 *
 * The owner picks a username and a first password and passes them on. That password works once: the
 * person has to replace it before they get in. Passwords are stored as scrypt hashes and are never
 * sent back. The built-in admin account is separate (LocalCredentials), so nothing done here can
 * lock the owner out.
 */
export class MemberAccounts {
  private readonly config: ServerConfig;
  private readonly store: AuthStore;
  private readonly builtIn: LocalCredentials;
  /** Wrong passwords per username, on top of the limit per address: 10 in 15 minutes. */
  private readonly failures = new WindowCounter(10, 15 * 60 * 1000);
  /** Checked when a username doesn't exist, so the answer takes as long as for one that does. */
  private readonly decoyHash = hashLocalPassword(randomBytes(16).toString('hex'));

  constructor(deps: { config: ServerConfig; store: AuthStore; builtIn: LocalCredentials }) {
    this.config = deps.config;
    this.store = deps.store;
    this.builtIn = deps.builtIn;
  }

  /** Whether people are added with a username and password here, rather than through a sign-in provider. */
  get enabled(): boolean {
    return this.config.authMode === 'local';
  }

  isBuiltIn(subject: string | null): boolean {
    return subject !== null && subject === this.builtIn.getUsername();
  }

  signInMethod(user: UserRecord): SignInMethod {
    if (this.isBuiltIn(user.subject)) return 'built_in';
    const password = this.store.users.getPassword(user.id);
    if (!password) return 'none';
    return password.mustChange ? 'temporary_password' : 'password';
  }

  /** Adds someone with a username and a first password. */
  create(input: { username: string; password: string; displayName?: string; role: UserRole; addedBy: string }): UserRecord {
    const username = this.checkNewUsername(input.username);
    const check = validatePassword(input.password);
    if (!check.ok) throw new UserAdminError('INVALID', check.message);
    // An email address as the username keeps working if the server moves to a sign-in provider later.
    const email = username.includes('@') && !this.store.users.findByEmail(username) ? username : null;
    const user = this.store.users.create({
      subject: username,
      email,
      display_name: input.displayName ?? null,
      role: input.role,
      status: 'active',
      invited_by: input.addedBy,
    });
    this.store.users.setPassword(user.id, hashLocalPassword(input.password), true);
    return user;
  }

  /** Checks a username the owner picked and returns it as it will be stored. */
  private checkNewUsername(raw: string): string {
    const username = normalize(raw);
    if (!USERNAME.test(username)) {
      throw new UserAdminError('INVALID', 'Use up to 64 letters, numbers, dots, dashes or underscores for the username, with no spaces.');
    }
    const reserved = [this.builtIn.getUsername(), this.config.localAdminUsername].map(normalize);
    const taken =
      reserved.includes(username) ||
      this.store.users.findBySubject(username) !== null ||
      // An access token acts as its subject, so it would start acting as this person.
      this.store.listPats().some((p) => normalize(p.subject) === username);
    if (taken) throw new UserAdminError('CONFLICT', `The username ${username} is already taken.`);
    return username;
  }

  /** Sets the first password, or a new one after they forgot theirs. They replace it when they sign in. */
  setTemporaryPassword(user: UserRecord, password: string): void {
    if (this.isBuiltIn(user.subject)) {
      throw new UserAdminError('CONFLICT', 'This is the server’s own admin account. Whoever uses it changes the password from their menu.');
    }
    if (!user.subject || user.status === 'invited') {
      throw new UserAdminError('CONFLICT', 'They were invited by email and never joined. Cancel the invite and add them with a username.');
    }
    const check = validatePassword(password);
    if (!check.ok) throw new UserAdminError('INVALID', check.message);
    this.store.users.setPassword(user.id, hashLocalPassword(password), true);
    this.failures.clear(normalize(user.subject));
    this.store.revokeWebSessionsForSubject(user.subject);
    this.store.revokePatsForSubject(user.subject);
    this.store.revokeRefreshTokensForSubject(user.subject);
  }

  /** Checks a member's username and password. With a first password, `newPassword` replaces it. */
  signIn(rawUsername: string, password: string, newPassword?: string): MemberSignIn {
    const username = normalize(rawUsername);
    if (this.failures.blocked(username)) {
      return { ok: false, code: 'LOCKED', message: 'Too many failed sign-in attempts. Try again in a few minutes.' };
    }
    const user = this.store.users.findBySubject(username);
    const stored = user && !this.isBuiltIn(user.subject) ? this.store.users.getPassword(user.id) : null;
    const matches = verifyLocalPasswordHash(password, stored?.hash ?? this.decoyHash);
    if (!user || !stored || !matches) {
      this.failures.add(username);
      return { ok: false, code: 'INVALID', message: 'Invalid username or password' };
    }
    if (user.status !== 'active') {
      return { ok: false, code: 'DEACTIVATED', message: 'This account has been deactivated.' };
    }
    if (stored.mustChange) {
      if (newPassword === undefined) {
        return { ok: false, code: 'CHOOSE_PASSWORD', message: 'Choose your own password to finish signing in.' };
      }
      const problem = this.newPasswordProblem(password, newPassword);
      if (problem) return { ok: false, code: 'BAD_NEW_PASSWORD', message: problem };
      this.store.users.setPassword(user.id, hashLocalPassword(newPassword), false);
    }
    return { ok: true, user };
  }

  /** Lets a signed-in member change their own password. Null when it worked. */
  changeOwnPassword(user: UserRecord, current: string, next: string): { code: 'INVALID_PASSWORD' | 'VALIDATION_ERROR'; message: string } | null {
    const stored = this.store.users.getPassword(user.id);
    if (!stored || !verifyLocalPasswordHash(current, stored.hash)) {
      return { code: 'INVALID_PASSWORD', message: 'Current password is incorrect.' };
    }
    const problem = this.newPasswordProblem(current, next);
    if (problem) return { code: 'VALIDATION_ERROR', message: problem };
    this.store.users.setPassword(user.id, hashLocalPassword(next), false);
    return null;
  }

  private newPasswordProblem(current: string, next: string): string | null {
    const check = validatePassword(next);
    if (!check.ok) return check.message;
    return next === current ? 'Choose a password that’s different from the one you have now.' : null;
  }
}
