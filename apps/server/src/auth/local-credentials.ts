import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { ServerConfig } from '../config.js';
import type { AuthStore } from './store.js';
import { safeEqualStrings } from './tokens.js';

const SETTING_USERNAME = 'local_admin_username';
const SETTING_PASSWORD_HASH = 'local_admin_password_hash';
const LEGACY_PASSWORD_FILE = '.local-admin-password';

const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_KEYLEN = 64;
const SCRYPT_MAXMEM = 64 * 1024 * 1024;

export type LocalPasswordSource = 'env' | 'db' | 'legacy_file' | 'unclaimed';

export function hashLocalPassword(password: string): string {
  const salt = randomBytes(16);
  const derived = scryptSync(password, salt, SCRYPT_KEYLEN, {
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P,
    maxmem: SCRYPT_MAXMEM,
  });
  return `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${salt.toString('hex')}$${derived.toString('hex')}`;
}

export function verifyLocalPasswordHash(password: string, stored: string): boolean {
  const parts = stored.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const n = Number(parts[1]);
  const r = Number(parts[2]);
  const p = Number(parts[3]);
  const saltHex = parts[4] ?? '';
  const hashHex = parts[5] ?? '';
  if (!Number.isInteger(n) || n <= 0 || !Number.isInteger(r) || r <= 0 || !Number.isInteger(p) || p <= 0) {
    return false;
  }
  if (!/^[0-9a-f]+$/i.test(saltHex) || !/^[0-9a-f]+$/i.test(hashHex)) return false;
  const salt = Buffer.from(saltHex, 'hex');
  const expected = Buffer.from(hashHex, 'hex');
  if (salt.length === 0 || expected.length === 0) return false;
  try {
    const actual = scryptSync(password, salt, expected.length, { N: n, r, p, maxmem: SCRYPT_MAXMEM });
    return actual.length === expected.length && timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

export function isLocalhostUrl(rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl);
    const host = u.hostname.toLowerCase();
    return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
  } catch {
    return false;
  }
}

function validateUsername(raw: string): { ok: true; value: string } | { ok: false; message: string } {
  const trimmed = raw.trim();
  if (trimmed.length < 1 || trimmed.length > 64) {
    return { ok: false, message: 'Username must be between 1 and 64 characters.' };
  }
  if (/[\s\u0000-\u001f\u007f]/.test(trimmed)) {
    return { ok: false, message: 'Username cannot contain spaces or control characters.' };
  }
  return { ok: true, value: trimmed };
}

function validatePassword(raw: string): { ok: true } | { ok: false; message: string } {
  if (raw.length < 8) {
    return { ok: false, message: 'Password must be at least 8 characters.' };
  }
  if (raw.length > 256) {
    return { ok: false, message: 'Password must be at most 256 characters.' };
  }
  return { ok: true };
}

function readLegacyPasswordFile(filePath: string): string | null {
  try {
    const raw = fs.readFileSync(filePath, 'utf8').trim();
    return raw.length > 0 ? raw : null;
  } catch {
    return null;
  }
}

export type SetupResult =
  | { ok: true; username: string }
  | {
      ok: false;
      code: 'SETUP_ALREADY_COMPLETE' | 'INVALID_SETUP_TOKEN' | 'VALIDATION_ERROR';
      message: string;
      status: 400 | 403 | 409;
    };

export type ChangePasswordResult =
  | { ok: true }
  | {
      ok: false;
      code: 'PASSWORD_MANAGED_BY_ENV' | 'INVALID_PASSWORD' | 'VALIDATION_ERROR';
      message: string;
      status: 400 | 401 | 409;
    };

/**
 * Manages the built-in local admin credentials.
 *
 * Precedence in AUTH_MODE=local:
 *   1. LOCAL_ADMIN_PASSWORD env var (managedBy: 'env')
 *   2. auth.db server_settings scrypt hash (managedBy: 'db')
 *   3. Existing <dataDir>/.local-admin-password file (managedBy: 'legacy_file'; never newly created)
 *   4. Otherwise unclaimed -> first-run browser /setup flow (managedBy: 'unclaimed')
 */
export class LocalCredentials {
  private readonly config: ServerConfig;
  private readonly authStore: AuthStore;
  private readonly legacyFilePath: string;
  private setupToken: string | null = null;

  constructor(deps: { config: ServerConfig; authStore: AuthStore }) {
    this.config = deps.config;
    this.authStore = deps.authStore;
    this.legacyFilePath = path.join(deps.config.dataDir, LEGACY_PASSWORD_FILE);
    if (this.isSetupRequired() && !isLocalhostUrl(this.config.baseUrl)) {
      this.setupToken = randomBytes(24).toString('base64url');
    }
  }

  getManagedBy(): LocalPasswordSource {
    if (this.config.localAdminPasswordFromEnv) return 'env';
    if (this.authStore.getSetting(SETTING_PASSWORD_HASH)?.value) return 'db';
    if (readLegacyPasswordFile(this.legacyFilePath)) return 'legacy_file';
    return 'unclaimed';
  }

  isSetupRequired(): boolean {
    if (this.config.authMode !== 'local' || this.config.readOnlyDemo) return false;
    return this.getManagedBy() === 'unclaimed';
  }

  isSetupTokenRequired(): boolean {
    return this.isSetupRequired() && !isLocalhostUrl(this.config.baseUrl);
  }

  getSetupToken(): string | null {
    return this.isSetupTokenRequired() ? this.setupToken : null;
  }

  getUsername(): string {
    if (this.config.localAdminPasswordFromEnv) return this.config.localAdminUsername;
    return this.authStore.getSetting(SETTING_USERNAME)?.value || this.config.localAdminUsername;
  }

  /**
   * Returns the active secret material used to derive session `password_fp`.
   * Rotating env password, DB scrypt hash, or legacy file password changes this value
   * and immediately invalidates older password sessions.
   */
  getPasswordMaterial(): string | null {
    const source = this.getManagedBy();
    if (source === 'env') return this.config.localAdminPasswordFromEnv ?? null;
    if (source === 'db') return this.authStore.getSetting(SETTING_PASSWORD_HASH)?.value ?? null;
    if (source === 'legacy_file') return readLegacyPasswordFile(this.legacyFilePath);
    return null;
  }

  verify(username: string, password: string): boolean {
    if (this.isSetupRequired()) return false;
    const expectedUsername = this.getUsername();
    if (!safeEqualStrings(username, expectedUsername)) return false;

    const source = this.getManagedBy();
    if (source === 'env') {
      const envPassword = this.config.localAdminPasswordFromEnv;
      return envPassword ? safeEqualStrings(password, envPassword) : false;
    }
    if (source === 'db') {
      const stored = this.authStore.getSetting(SETTING_PASSWORD_HASH)?.value;
      return stored ? verifyLocalPasswordHash(password, stored) : false;
    }
    if (source === 'legacy_file') {
      const legacy = readLegacyPasswordFile(this.legacyFilePath);
      return legacy ? safeEqualStrings(password, legacy) : false;
    }
    return false;
  }

  completeSetup(params: { username: string; password: string; token?: string }): SetupResult {
    if (!this.isSetupRequired()) {
      return {
        ok: false,
        code: 'SETUP_ALREADY_COMPLETE',
        message: 'Initial setup has already been completed.',
        status: 409,
      };
    }

    if (this.isSetupTokenRequired()) {
      const expected = this.setupToken;
      if (!expected || !params.token || !safeEqualStrings(params.token.trim(), expected)) {
        return {
          ok: false,
          code: 'INVALID_SETUP_TOKEN',
          message: 'Invalid or missing setup token. Copy the one-time setup URL from your server logs.',
          status: 403,
        };
      }
    }

    const userCheck = validateUsername(params.username);
    if (!userCheck.ok) {
      return { ok: false, code: 'VALIDATION_ERROR', message: userCheck.message, status: 400 };
    }
    const passCheck = validatePassword(params.password);
    if (!passCheck.ok) {
      return { ok: false, code: 'VALIDATION_ERROR', message: passCheck.message, status: 400 };
    }

    const hash = hashLocalPassword(params.password);
    this.authStore.setSetting(SETTING_USERNAME, userCheck.value, userCheck.value);
    this.authStore.setSetting(SETTING_PASSWORD_HASH, hash, userCheck.value);
    this.setupToken = null;
    return { ok: true, username: userCheck.value };
  }

  changePassword(params: { currentPassword: string; newPassword: string; actor: string }): ChangePasswordResult {
    const source = this.getManagedBy();
    if (source === 'env') {
      return {
        ok: false,
        code: 'PASSWORD_MANAGED_BY_ENV',
        message: 'Password is managed by LOCAL_ADMIN_PASSWORD in your environment (.env). Remove it there to manage it in the app.',
        status: 409,
      };
    }
    if (source === 'unclaimed') {
      return {
        ok: false,
        code: 'INVALID_PASSWORD',
        message: 'No local admin password has been set yet.',
        status: 401,
      };
    }

    const passCheck = validatePassword(params.newPassword);
    if (!passCheck.ok) {
      return { ok: false, code: 'VALIDATION_ERROR', message: passCheck.message, status: 400 };
    }

    const currentValid =
      source === 'db'
        ? (() => {
            const stored = this.authStore.getSetting(SETTING_PASSWORD_HASH)?.value;
            return stored ? verifyLocalPasswordHash(params.currentPassword, stored) : false;
          })()
        : (() => {
            const legacy = readLegacyPasswordFile(this.legacyFilePath);
            return legacy ? safeEqualStrings(params.currentPassword, legacy) : false;
          })();

    if (!currentValid) {
      return {
        ok: false,
        code: 'INVALID_PASSWORD',
        message: 'Current password is incorrect.',
        status: 401,
      };
    }

    const username = this.getUsername();
    if (!this.authStore.getSetting(SETTING_USERNAME)?.value) {
      this.authStore.setSetting(SETTING_USERNAME, username, params.actor);
    }
    this.authStore.setSetting(SETTING_PASSWORD_HASH, hashLocalPassword(params.newPassword), params.actor);
    if (source === 'legacy_file') {
      try {
        fs.rmSync(this.legacyFilePath, { force: true });
      } catch {
        // DB hash now takes precedence over the legacy file.
      }
    }
    return { ok: true };
  }
}
