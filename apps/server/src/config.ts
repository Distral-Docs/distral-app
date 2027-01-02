import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import type { WorkspaceGrant } from './auth/user-store.js';
import type { GroupMaps } from './auth/users.js';
import {
  LlmAssistProviderNameSchema,
  ScopeSchema,
  UserRoleSchema,
  trimCharEnd,
  type LlmAssistProviderName,
  type Scope,
  type UserRole,
} from '@distral/shared';

/** "https://accounts.google.com" → "Google", "https://auth.example.com/application/o/distral/" → "auth.example.com". */
function providerNameFromIssuer(issuer: string): string {
  const host = new URL(issuer).hostname;
  const known: Record<string, string> = {
    'accounts.google.com': 'Google',
    'login.microsoftonline.com': 'Microsoft',
    'gitlab.com': 'GitLab',
  };
  if (known[host]) return known[host];
  if (host.endsWith('.okta.com')) return 'Okta';
  if (host.endsWith('.auth0.com')) return 'Auth0';
  return host;
}

/** The official, public directory of Distral extensions (github.com/Distral-Docs/extensions). */
export const OFFICIAL_EXTENSION_DIRECTORY_URL = 'https://raw.githubusercontent.com/Distral-Docs/extensions/main/directory.json';

/** Values earlier copies of .env.example shipped with. They are public, so anyone can sign in with them. */
const PUBLISHED_EXAMPLE_VALUES: Record<'JWT_SECRET' | 'LOCAL_ADMIN_PASSWORD', string> = {
  JWT_SECRET: 'change-me-jwt-secret-at-least-32-chars',
  LOCAL_ADMIN_PASSWORD: 'change-me-local-password',
};

/** Names of the secrets still set to the example values from .env.example. */
export function publishedSecretsInUse(env: NodeJS.ProcessEnv = process.env): string[] {
  return Object.entries(PUBLISHED_EXAMPLE_VALUES)
    .filter(([name, value]) => env[name] === value)
    .map(([name]) => name);
}

const EnvSchema = z.object({
  PORT: z.coerce.number().int().min(0).max(65535).default(3333),
  HOST: z.string().min(1).default('127.0.0.1'),
  BASE_URL: z.string().url().optional(),
  DATA_DIR: z.string().min(1).default('./data'),
  JWT_SECRET: z.string().min(16).optional(),
  AUTH_MODE: z.enum(['local', 'oidc']).default('local'),
  LOCAL_ADMIN_USERNAME: z.string().min(1).default('admin'),
  LOCAL_ADMIN_PASSWORD: z.string().min(1).optional(),
  OIDC_ISSUER_URL: z.string().url().optional(),
  OIDC_CLIENT_ID: z.string().min(1).optional(),
  OIDC_CLIENT_SECRET: z.string().min(1).optional(),
  OIDC_SCOPES: z.string().default('openid profile email'),
  OIDC_PROVIDER_NAME: z.string().min(1).max(60).optional(),
  OIDC_ALLOWED_EMAILS: z.string().optional(),
  OIDC_ALLOWED_DOMAINS: z.string().optional(),
  OIDC_ALLOW_ANY_USER: z.enum(['true', 'false']).default('false'),
  /** ID token claim holding the person's Distral role; Distral Cloud sends `distral_role`. Unset: off. */
  OIDC_ROLE_CLAIM: z
    .string()
    .regex(/^[A-Za-z_][A-Za-z0-9_.:\/-]{0,127}$/, 'OIDC_ROLE_CLAIM must be a claim name')
    .optional(),
  /** Claim holding the person's groups. Read only when one of the two maps below is set. */
  OIDC_GROUPS_CLAIM: z
    .string()
    .regex(/^[A-Za-z_][A-Za-z0-9_.:\/-]{0,127}$/, 'OIDC_GROUPS_CLAIM must be a claim name')
    .default('groups'),
  /** JSON: group name to role, e.g. {"Docs admins":"admin"}. */
  OIDC_GROUP_ROLE_MAP: z.string().optional(),
  /** JSON: group name to spaces, e.g. {"Engineering":["eng:write","handbook"]}. */
  OIDC_GROUP_WORKSPACE_MAP: z.string().optional(),
  DISTRAL_BOOTSTRAP_PAT: z.string().min(16).optional(),
  DISTRAL_DEFAULT_ROLE: UserRoleSchema.exclude(['owner']).default('editor'),
  DISTRAL_OWNER_EMAILS: z.string().optional(),
  GIT_REMOTE_URL: z.string().min(1).optional(),
  GIT_REMOTE_BRANCH: z.string().min(1).default('main'),
  LLM_ASSIST_ENABLED: z.enum(['true', 'false']).default('false'),
  LLM_ASSIST_PROVIDER: LlmAssistProviderNameSchema.default('none'),
  LLM_ASSIST_MODEL: z.string().optional(),
  LLM_ASSIST_BASE_URL: z.string().url().optional(),
  LLM_ASSIST_API_KEY: z.string().optional(),
  LLM_ASSIST_MAX_INPUT_CHARS: z.coerce.number().int().min(2000).max(200000).default(24000),
  WEB_DIST_DIR: z.string().optional(),
  /** Folder of extension manifests, read at startup. Defaults to DATA_DIR/extensions. */
  EXTENSIONS_DIR: z.string().min(1).optional(),
  /** true: extension calls may not reach loopback or private addresses (shared hosting). */
  EXTENSIONS_BLOCK_PRIVATE_NETWORK: z.enum(['true', 'false']).default('false'),
  /**
   * Extension directories (JSON) admins can browse in Extensions, comma-separated. Defaults to the
   * official Distral directory; set it to `none` to list none.
   */
  EXTENSIONS_DIRECTORY_URLS: z.string().optional(),
  /** Largest export (ZIP) an import accepts, in MB. */
  IMPORT_MAX_MB: z.coerce.number().int().min(1).max(4096).default(512),
  READ_ONLY_DEMO: z.enum(['true', 'false']).default('false'),
  /** true: pages an admin made public are served without sign-in at /public. */
  DISTRAL_PUBLIC_DOCS: z.enum(['true', 'false']).default('false'),
  METRICS_ENABLED: z.enum(['true', 'false']).optional(),
  METRICS_TOKEN: z.string().min(16, 'METRICS_TOKEN must be at least 16 characters').optional(),
  CONNECT_RELAY: z.enum(['allow', 'deny']).default('allow'),
  /** How notification emails leave the server. none: no email. log: written to the log. file: .eml files. smtp: sent. */
  EMAIL_TRANSPORT: z.enum(['none', 'log', 'file', 'smtp']).default('none'),
  EMAIL_FROM: z.string().min(3).max(320).optional(),
  /** Where the file transport writes .eml files. Default: DATA_DIR/outbox. */
  EMAIL_FILE_DIR: z.string().min(1).optional(),
  /** smtps://user:pass@host:465 (TLS from the start) or smtp://user:pass@host:587 (STARTTLS). */
  SMTP_URL: z.string().url().optional(),
  /** Allow smtp:// without STARTTLS (a mail relay on the same machine or network only). */
  SMTP_ALLOW_INSECURE: z.enum(['true', 'false']).default('false'),
  /** Hour (0-23, UTC) when daily digest emails go out. */
  EMAIL_DIGEST_HOUR_UTC: z.coerce.number().int().min(0).max(23).default(8),
  WEBHOOKS_ALLOW_PRIVATE_NETWORKS: z.enum(['true', 'false']).default('false'),
  WEBHOOKS_PAUSED: z.enum(['true', 'false']).default('false'),
  GITHUB_APP_ID: z.string().regex(/^\d+$/, 'GITHUB_APP_ID must be a numeric GitHub App ID').optional(),
  GITHUB_APP_PRIVATE_KEY: z.string().min(1).optional(),
  GITHUB_APP_PRIVATE_KEY_FILE: z.string().min(1).optional(),
  GITHUB_APP_WEBHOOK_SECRET: z.string().min(16, 'GITHUB_APP_WEBHOOK_SECRET must be at least 16 characters').optional(),
  GITLAB_BASE_URL: z.string().url().default('https://gitlab.com'),
  GITLAB_ACCESS_TOKEN: z.string().min(1).optional(),
  GITLAB_WEBHOOK_SECRET: z.string().min(16, 'GITLAB_WEBHOOK_SECRET must be at least 16 characters').optional(),
  CONNECT_RELAY_ORIGINS: z.string().default('https://mcp.distral.app'),
  OPENAI_APPS_CHALLENGE: z
    .string()
    .trim()
    .regex(/^[\x21-\x7e]{1,512}$/, 'OPENAI_APPS_CHALLENGE must be the token alone, with no spaces')
    .optional(),
});

export interface ServerConfig {
  port: number;
  host: string;
  baseUrl: string;
  /**
   * The path part of BASE_URL without a trailing slash: "" for a server at the root of its host,
   * "/w/acme" for a Distral Cloud workspace at https://cloud.distral.app/w/acme. Every route,
   * cookie and link lives under it.
   */
  basePath: string;
  dataDir: string;
  repoDir: string;
  indexDbPath: string;
  /** Audit log, proposals and comments. Not rebuildable: back it up. */
  stateDbPath: string;
  authDbPath: string;
  jwtSecret: string;
  authMode: 'local' | 'oidc';
  localAdminUsername: string;
  /** Set only when LOCAL_ADMIN_PASSWORD is supplied via environment variables. */
  localAdminPasswordFromEnv?: string;
  oidc?: {
    issuerUrl: string;
    clientId: string;
    clientSecret?: string;
    scopes: string;
    /** Shown on the sign-in button: "Continue with <providerName>". */
    providerName: string;
    /** Exact email addresses allowed to sign in (lowercased). */
    allowedEmails: string[];
    /** Email domains allowed to sign in, without "@" (lowercased). */
    allowedDomains: string[];
    /** Let anyone the upstream provider authenticates in. Only for providers that already restrict users. */
    allowAnyUser: boolean;
    /** ID token claim whose value (owner, admin, editor, viewer) sets the person's role at each sign-in. */
    roleClaim?: string;
    /** Claim holding the person's groups; set when there is a map to use them with. */
    groupsClaim?: string;
    /** What each group gives (OIDC_GROUP_ROLE_MAP, OIDC_GROUP_WORKSPACE_MAP). */
    groupMaps?: GroupMaps;
  };
  bootstrapPat?: string;
  /** Role given to people the first time they sign in, unless an invite says otherwise. */
  defaultRole: UserRole;
  /** Emails that become owners on first sign-in (lowercased). */
  ownerEmails: string[];
  gitRemoteUrl?: string;
  gitRemoteBranch: string;
  defaultOidcScopes: Scope[];
  llmAssist: {
    enabled: boolean;
    provider: LlmAssistProviderName;
    model?: string;
    baseUrl?: string;
    apiKey?: string;
    maxInputChars: number;
  };
  webDistDir?: string;
  /** Folder of extension manifests (`<name>/distral-extension.json` or `<name>.distral-extension.json`). */
  extensionsDir: string;
  /** Refuse extension calls to loopback and private addresses. Cloud metadata addresses are always refused. */
  extensionsBlockPrivateNetwork: boolean;
  /** From EXTENSIONS_DIRECTORY_URLS: directories listed under Browse in the Extensions settings. */
  extensionDirectoryUrls: string[];
  /** Largest export (ZIP) an import accepts, in bytes. From IMPORT_MAX_MB. */
  importMaxBytes: number;
  /** Public read-only live preview: no auth needed for reads, all mutations and OAuth disabled. */
  readOnlyDemo: boolean;
  /** Serve public pages without sign-in. See docs/public-docs.md. */
  publicDocs: boolean;
  metrics: {
    /** Serve /metrics. On when METRICS_ENABLED=true or METRICS_TOKEN is set. */
    enabled: boolean;
    /** When set, /metrics needs "Authorization: Bearer <token>". */
    token?: string;
  };
  /**
   * Token from the ChatGPT app submission's "Connect MCP server" step. When set,
   * GET /.well-known/openai-apps-challenge returns it as plain text.
   */
  openaiAppsChallenge?: string;
  /**
   * Distral Connect, the relay behind https://mcp.distral.app. `mode` is the default until an
   * admin changes it in the web app. `origins` are where relay clients send people back to.
   */
  connectRelay: { mode: 'allow' | 'deny'; origins: string[] };
  /** Notification email. See docs/comments.md#email. */
  email: {
    transport: 'none' | 'log' | 'file' | 'smtp';
    /** From header, e.g. "Distral <notifications@example.com>". */
    from: string;
    fileDir: string;
    smtp?: { url: string; allowInsecure: boolean };
    digestHourUtc: number;
  };
  /** Outgoing webhooks. See docs/webhooks.md. */
  webhooks: {
    /** Let webhooks reach private, loopback and link-local addresses and plain http. Off by default. */
    allowPrivateNetworks: boolean;
    /** Send and queue nothing (restore drills, staging copies of a live server). */
    paused: boolean;
  };
  /** Optional self-hosted GitHub App webhook integration (see docs/github-app.md). */
  githubApp?: {
    appId: string;
    privateKeyPem: string;
    webhookSecret: string;
  };
  /** Optional GitLab Cloud or self-hosted webhook integration (see docs/scm-ci-sync.md). */
  gitlab?: {
    baseUrl: string;
    accessToken: string;
    webhookSecret: string;
  };
}

/**
 * "https://cloud.distral.app/w/acme" → "/w/acme"; "https://wiki.example.com" → "". Only plain
 * segments are allowed, so the prefix can be put into paths, cookies and HTML without escaping.
 */
export function basePathFromBaseUrl(baseUrl: string): string {
  const url = new URL(baseUrl);
  if (url.search || url.hash) throw new Error('BASE_URL must not have a query string or fragment');
  const basePath = trimCharEnd(url.pathname, '/');
  if (basePath && !/^(\/[A-Za-z0-9_-][A-Za-z0-9._~-]*)+$/.test(basePath)) {
    throw new Error(`BASE_URL path "${url.pathname}" may only hold letters, digits and . _ ~ - between slashes`);
  }
  return basePath;
}

function loadOrCreateSecret(filePath: string, bytes = 32): { value: string; generated: boolean } {
  const secret = randomBytes(bytes).toString('hex');
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  try {
    // 'wx' creates the file only if nothing is there (not even a symlink), so two
    // servers starting at once can't both write a secret and end up with different ones.
    fs.writeFileSync(filePath, `${secret}\n`, { mode: 0o600, flag: 'wx' });
    return { value: secret, generated: true };
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
    return { value: fs.readFileSync(filePath, 'utf8').trim(), generated: false };
  }
}

function jsonMap<T>(name: string, value: string | undefined, entry: z.ZodType<T>, example: string): Map<string, T> | undefined {
  if (!value) return undefined;
  let raw: unknown;
  try {
    raw = JSON.parse(value);
  } catch {
    throw new Error(`${name} must be JSON, e.g. ${example}`);
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error(`${name} must be a JSON object, e.g. ${example}`);
  const map = new Map<string, T>();
  for (const [group, given] of Object.entries(raw)) {
    const parsed = entry.safeParse(given);
    if (!group.trim() || !parsed.success) {
      throw new Error(`${name}: "${group}" ${parsed.success ? 'is not a group name' : parsed.error.issues[0]!.message}. Example: ${example}`);
    }
    map.set(group.trim(), parsed.data);
  }
  if (map.size === 0) throw new Error(`${name} is empty. Leave it out to not use groups.`);
  return map;
}

/** Group maps, checked at start: a typo would otherwise give somebody the wrong access without a word. */
function groupMapsFrom(roleMap: string | undefined, workspaceMap: string | undefined): GroupMaps | undefined {
  const roles = jsonMap('OIDC_GROUP_ROLE_MAP', roleMap, UserRoleSchema, '{"Docs admins":"admin","Staff":"viewer"}');
  const workspace = z
    .string()
    .regex(/^[a-z0-9][a-z0-9_-]{0,63}(:(read|write))?$/, 'needs spaces like "eng" (read only) or "eng:write"')
    .transform((s): WorkspaceGrant => {
      const [name, access] = s.split(':');
      return { workspace: name!, access: access === 'write' ? 'write' : 'read' };
    });
  const workspaces = jsonMap(
    'OIDC_GROUP_WORKSPACE_MAP',
    workspaceMap,
    z.array(workspace).min(1, 'needs at least one space'),
    '{"Engineering":["eng:write","handbook"]}',
  );
  return roles || workspaces ? { ...(roles ? { roles } : {}), ...(workspaces ? { workspaces } : {}) } : undefined;
}

export function loadServerConfig(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  const cleanEnv: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(env)) {
    cleanEnv[k] = v === '' ? undefined : v;
  }
  const parsed = EnvSchema.parse(cleanEnv);
  const dataDir = path.resolve(parsed.DATA_DIR);
  fs.mkdirSync(dataDir, { recursive: true });

  const baseUrl = trimCharEnd(parsed.BASE_URL ?? `http://${parsed.HOST}:${parsed.PORT}`, '/');
  const basePath = basePathFromBaseUrl(baseUrl);
  const jwtSecret =
    parsed.JWT_SECRET ?? loadOrCreateSecret(path.join(dataDir, '.jwt-secret'), 32).value;

  let oidc: ServerConfig['oidc'];
  if (parsed.AUTH_MODE === 'oidc') {
    if (!parsed.OIDC_ISSUER_URL || !parsed.OIDC_CLIENT_ID) {
      throw new Error('AUTH_MODE=oidc requires OIDC_ISSUER_URL and OIDC_CLIENT_ID');
    }
    const list = (v?: string) =>
      (v ?? '')
        .split(',')
        .map((x) => x.trim().toLowerCase().replace(/^@/, ''))
        .filter(Boolean);
    const allowedEmails = list(parsed.OIDC_ALLOWED_EMAILS);
    const allowedDomains = list(parsed.OIDC_ALLOWED_DOMAINS);
    const allowAnyUser = parsed.OIDC_ALLOW_ANY_USER === 'true';
    if (!allowAnyUser && allowedEmails.length === 0 && allowedDomains.length === 0) {
      throw new Error(
        'AUTH_MODE=oidc requires OIDC_ALLOWED_EMAILS or OIDC_ALLOWED_DOMAINS, so that not every account at the ' +
          'identity provider can open your wiki. Set OIDC_ALLOW_ANY_USER=true only if your provider already limits who can sign in.',
      );
    }
    const groupMaps = groupMapsFrom(parsed.OIDC_GROUP_ROLE_MAP, parsed.OIDC_GROUP_WORKSPACE_MAP);
    oidc = {
      issuerUrl: parsed.OIDC_ISSUER_URL.replace(/\/+$/, ''),
      clientId: parsed.OIDC_CLIENT_ID,
      clientSecret: parsed.OIDC_CLIENT_SECRET,
      scopes: parsed.OIDC_SCOPES,
      providerName: parsed.OIDC_PROVIDER_NAME ?? providerNameFromIssuer(parsed.OIDC_ISSUER_URL),
      allowedEmails,
      allowedDomains,
      allowAnyUser,
      ...(parsed.OIDC_ROLE_CLAIM ? { roleClaim: parsed.OIDC_ROLE_CLAIM } : {}),
      ...(groupMaps ? { groupMaps, groupsClaim: parsed.OIDC_GROUPS_CLAIM } : {}),
    };
  }

  if (parsed.EMAIL_TRANSPORT === 'smtp') {
    if (!parsed.SMTP_URL) throw new Error('EMAIL_TRANSPORT=smtp requires SMTP_URL (smtps://user:pass@host:465 or smtp://…:587).');
    if (!parsed.EMAIL_FROM) throw new Error('EMAIL_TRANSPORT=smtp requires EMAIL_FROM, e.g. "Distral <notifications@example.com>".');
    const scheme = new URL(parsed.SMTP_URL).protocol;
    if (scheme !== 'smtp:' && scheme !== 'smtps:') throw new Error('SMTP_URL must start with smtp:// or smtps://.');
  }
  const emailFrom = parsed.EMAIL_FROM ?? `Distral <notifications@${new URL(baseUrl).hostname}>`;

  let githubApp: ServerConfig['githubApp'];
  const hasAnyGitHubApp = Boolean(
    parsed.GITHUB_APP_ID ||
      parsed.GITHUB_APP_PRIVATE_KEY ||
      parsed.GITHUB_APP_PRIVATE_KEY_FILE ||
      parsed.GITHUB_APP_WEBHOOK_SECRET,
  );
  if (hasAnyGitHubApp) {
    if (!parsed.GITHUB_APP_ID || !parsed.GITHUB_APP_WEBHOOK_SECRET) {
      throw new Error(
        'Self-hosted GitHub App requires GITHUB_APP_ID, GITHUB_APP_WEBHOOK_SECRET, and GITHUB_APP_PRIVATE_KEY (or GITHUB_APP_PRIVATE_KEY_FILE).',
      );
    }
    const privateKeyPem = parsed.GITHUB_APP_PRIVATE_KEY
      ? parsed.GITHUB_APP_PRIVATE_KEY.replace(/\\n/g, '\n')
      : parsed.GITHUB_APP_PRIVATE_KEY_FILE
        ? fs.readFileSync(path.resolve(parsed.GITHUB_APP_PRIVATE_KEY_FILE), 'utf8')
        : '';
    if (!privateKeyPem.trim()) {
      throw new Error(
        'Self-hosted GitHub App requires GITHUB_APP_PRIVATE_KEY or GITHUB_APP_PRIVATE_KEY_FILE.',
      );
    }
    githubApp = {
      appId: parsed.GITHUB_APP_ID,
      privateKeyPem,
      webhookSecret: parsed.GITHUB_APP_WEBHOOK_SECRET,
    };
  }

  let gitlab: ServerConfig['gitlab'];
  if (Boolean(parsed.GITLAB_ACCESS_TOKEN) !== Boolean(parsed.GITLAB_WEBHOOK_SECRET)) {
    throw new Error('GitLab sync requires both GITLAB_ACCESS_TOKEN and GITLAB_WEBHOOK_SECRET.');
  }
  if (parsed.GITLAB_ACCESS_TOKEN && parsed.GITLAB_WEBHOOK_SECRET) {
    gitlab = {
      baseUrl: trimCharEnd(parsed.GITLAB_BASE_URL, '/'),
      accessToken: parsed.GITLAB_ACCESS_TOKEN,
      webhookSecret: parsed.GITLAB_WEBHOOK_SECRET,
    };
  }

  return {
    port: parsed.PORT,
    host: parsed.HOST,
    baseUrl,
    basePath,
    dataDir,
    repoDir: path.join(dataDir, 'repo'),
    indexDbPath: path.join(dataDir, 'index.db'),
    stateDbPath: path.join(dataDir, 'state.db'),
    authDbPath: path.join(dataDir, 'auth.db'),
    jwtSecret,
    authMode: parsed.AUTH_MODE,
    localAdminUsername: parsed.LOCAL_ADMIN_USERNAME,
    ...(parsed.LOCAL_ADMIN_PASSWORD ? { localAdminPasswordFromEnv: parsed.LOCAL_ADMIN_PASSWORD } : {}),
    oidc,
    bootstrapPat: parsed.DISTRAL_BOOTSTRAP_PAT,
    defaultRole: parsed.DISTRAL_DEFAULT_ROLE,
    ownerEmails: (parsed.DISTRAL_OWNER_EMAILS ?? '')
      .split(',')
      .map((x) => x.trim().toLowerCase())
      .filter(Boolean),
    gitRemoteUrl: parsed.GIT_REMOTE_URL,
    gitRemoteBranch: parsed.GIT_REMOTE_BRANCH,
    defaultOidcScopes: [ScopeSchema.enum['knowledge:read'], ScopeSchema.enum['knowledge:write']],
    llmAssist: {
      enabled: parsed.LLM_ASSIST_ENABLED === 'true',
      provider: parsed.LLM_ASSIST_PROVIDER,
      model: parsed.LLM_ASSIST_MODEL,
      baseUrl: parsed.LLM_ASSIST_BASE_URL,
      apiKey: parsed.LLM_ASSIST_API_KEY,
      maxInputChars: parsed.LLM_ASSIST_MAX_INPUT_CHARS,
    },
    webDistDir: parsed.WEB_DIST_DIR ? path.resolve(parsed.WEB_DIST_DIR) : undefined,
    extensionsDir: parsed.EXTENSIONS_DIR ? path.resolve(parsed.EXTENSIONS_DIR) : path.join(dataDir, 'extensions'),
    extensionsBlockPrivateNetwork: parsed.EXTENSIONS_BLOCK_PRIVATE_NETWORK === 'true',
    extensionDirectoryUrls: (parsed.EXTENSIONS_DIRECTORY_URLS?.trim().toLowerCase() === 'none'
      ? ''
      : (parsed.EXTENSIONS_DIRECTORY_URLS ?? OFFICIAL_EXTENSION_DIRECTORY_URL))
      .split(',')
      .map((u) => u.trim())
      .filter(Boolean),
    importMaxBytes: parsed.IMPORT_MAX_MB * 1024 * 1024,
    readOnlyDemo: parsed.READ_ONLY_DEMO === 'true',
    publicDocs: parsed.DISTRAL_PUBLIC_DOCS === 'true',
    metrics: {
      enabled: parsed.METRICS_ENABLED === 'true' || Boolean(parsed.METRICS_TOKEN),
      token: parsed.METRICS_TOKEN || undefined,
    },
    openaiAppsChallenge: parsed.OPENAI_APPS_CHALLENGE,
    email: {
      transport: parsed.EMAIL_TRANSPORT,
      from: emailFrom,
      fileDir: path.resolve(parsed.EMAIL_FILE_DIR ?? path.join(dataDir, 'outbox')),
      ...(parsed.SMTP_URL ? { smtp: { url: parsed.SMTP_URL, allowInsecure: parsed.SMTP_ALLOW_INSECURE === 'true' } } : {}),
      digestHourUtc: parsed.EMAIL_DIGEST_HOUR_UTC,
    },
    webhooks: { allowPrivateNetworks: parsed.WEBHOOKS_ALLOW_PRIVATE_NETWORKS === 'true', paused: parsed.WEBHOOKS_PAUSED === 'true' },
    ...(githubApp ? { githubApp } : {}),
    ...(gitlab ? { gitlab } : {}),
    connectRelay: {
      mode: parsed.CONNECT_RELAY,
      origins: parsed.CONNECT_RELAY_ORIGINS.split(',')
        .map((o) => o.trim())
        .filter(Boolean)
        .map((o) => {
          try {
            return new URL(o).origin;
          } catch {
            throw new Error(`CONNECT_RELAY_ORIGINS has an invalid URL: ${o}`);
          }
        }),
    },
  };
}
