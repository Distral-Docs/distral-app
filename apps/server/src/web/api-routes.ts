import { Hono, type Context } from 'hono';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { internalError } from '../internal-error.js';
import { grantsFromGroups, roleFromGroups, MemberSyncError, type OidcBridge } from '../auth/oidc.js';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { createHmac, randomBytes, randomUUID, scrypt } from 'node:crypto';
import { SignJWT, jwtVerify } from 'jose';
import { z } from 'zod';
import {
  AuthorizationError,
  AutoSyncModeSchema,
  CodePathPatternSchema,
  DevDocsMetadataSchema,
  DistralError,
  NotFoundError,
  PageStatusSchema,
  PageTypeSchema,
  PageVisibilitySchema,
  PageZoneSchema,
  PropertyValueSchema,
  ProposalStatusSchema,
  ScopeSchema,
  TypedRelationSchema,
  SourceRefSchema,
  UserRoleSchema,
  ValidationError,
  deriveVerificationStatus,
  isRasterImageExtension,
  normalizeWikiPath,
  type AuthPrincipal,
  type Scope,
} from '@distral/shared';
import {
  analyzeImportDocuments,
  captureBrainstorm,
  createSnapshot,
  exportSnapshotTarball,
  extractPageActions,
  importers,
  listExtensionImporters,
  listSnapshots,
  renderSpecOperation,
  resolveSnapshot,
  runDocHygieneSweep,
  type AuditStore,
  type CommentService,
  type ExtensionEventDispatcher,
  type ExtensionCaller,
  type ExtensionRegistry,
  type Notification,
  type NotificationStore,
  type WatchStore,
  type WebhookDelivery,
  type WebhookStore,
  type ReviewStore,
  type EmailStore,
  EMAIL_CATEGORIES,
  type CommentThread,
  COMMENT_BODY_MAX,
  type IngestionService,
  type KnowledgeExplainer,
  type KnowledgeProjector,
  type KnowledgeService,
  type LlmAssistProvider,
  type PageShareService,
  type ProposalService,
  type ReconciliationGovernanceService,
  type ReconciliationPipeline,
  type ReconciliationStore,
} from '@distral/core';
import { createReconciliationRoutes } from './reconciliation-routes.js';
import { createExtensionRoutes } from './extension-routes.js';
import { createNameResolver, withAuthorNames, type NameResolver } from './people.js';
import { mentionDirectory, recipientFor, requestReviewers } from '../collaboration.js';
import { checkUnsubscribeToken, type EmailNotifier } from '../email/notifier.js';
import { webhookView, type WebhookDispatcher } from '../webhooks/dispatcher.js';
import { WebhookUrlError } from '../webhooks/safe-post.js';
import { createLiveRoutes, type LiveDeps } from '../live/routes.js';
import { ChangeSyncEventSchema, CiSyncEventSchema, type GitHubSyncService } from '../github/sync-service.js';
import { COMMUNITY_FEATURES, describeFeatures, EXTENSION_EVENT_TYPES, ExtensionEventTypeSchema, requireFeature, type FeatureSet, type UserRole } from '@distral/shared';
import type { ServerConfig } from '../config.js';
import type { WorkspaceGrant } from '../auth/user-store.js';
import { ADMIN_CLIENT_PREFIX, type AuthStore } from '../auth/store.js';
import type { LocalCredentials } from '../auth/local-credentials.js';
import type { MemberAccounts } from '../auth/member-accounts.js';
import type { ConnectRelayPolicy } from '../auth/connect-relay.js';
import { clientIp, createFailedSignInCounter, type WindowCounter } from '../auth/rate-limit.js';
import { createPat, dropIfClientDeleted, dropIfExtensionOff, hashToken, isPatActive, safeEqualStrings, verifyAccessToken, verifyPat } from '../auth/tokens.js';
import { applyUserAccess, assertCanManage, ensureLocalAdminUser, ROLE_RANK, ROLE_SCOPES, signInOptions, SignInRefusedError, UserAdminError, userForSignIn } from '../auth/users.js';
import { isAllowedRedirectUri, redirectWithSignInError, type OidcIdentity } from '../auth/routes.js';

const DEMO_WEB_PRINCIPAL: AuthPrincipal = {
  subject: 'demo-visitor',
  clientId: 'distral-demo',
  scopes: ['knowledge:read'],
  workspaces: ['*'],
  authType: 'oauth',
  actorType: 'human',
  role: 'viewer',
};

/** Versions sent with a page for its history panel. */
const PAGE_HISTORY_LIMIT = 50;

const READ_ONLY_DEMO_BODY = {
  code: 'READ_ONLY_DEMO',
  message: 'This is a read-only demo instance. Self-host Distral Docs or start a Distral Cloud workspace to make changes.',
};

const SESSION_COOKIE_NAME = 'distral_session';
const SESSION_AUDIENCE = 'distral-web-ui';

const SESSION_MAX_AGE_SECONDS = 7 * 24 * 60 * 60;
/** Bumped when the session claims change; older cookies are refused and the user signs in again. */
const SESSION_VERSION = 3;

/** The principal a web session acts as, plus what it was opened with. */
interface SessionGrant {
  principal: AuthPrincipal;
  patId?: string;
  /** Set for password sign-ins: changing the password then ends the session. */
  passwordFingerprint?: string;
  /** Epoch ms after which the session must end (the PAT's own expiry). */
  notAfter?: number | null;
}

const fingerprints = new WeakMap<ServerConfig, { password: string; value: Promise<string> }>();

/**
 * A slow, salted hash (scrypt) of the admin password, stored with each password session so the
 * session ends when LOCAL_ADMIN_PASSWORD changes. The value lands in auth.db, so it gets the same
 * treatment as a stored password hash. The password only changes with a restart, so it is worked
 * out once per server and reused.
 */
export function passwordFingerprint(config: ServerConfig, password: string): Promise<string> {
  const cached = fingerprints.get(config);
  if (cached && cached.password === password) return cached.value;
  // A per-server salt, derived from the JWT secret so it needs no storage of its own.
  const salt = createHmac('sha256', config.jwtSecret).update('distral-session-password-salt').digest();
  const value = new Promise<string>((resolve, reject) =>
    scrypt(password, salt, 32, { N: 1 << 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }, (err, key) =>
      err ? reject(err) : resolve(`scrypt:${key.toString('hex')}`),
    ),
  );
  fingerprints.set(config, { password, value });
  return value;
}

/**
 * The session carries exactly the rights of what was used to sign in. A PAT
 * login never becomes broader than the PAT: same scopes, workspaces, actor
 * type and task policy, and it ends when the PAT expires or is revoked.
 */
async function mintSessionCookie(
  config: ServerConfig,
  authStore: AuthStore,
  grant: SessionGrant,
): Promise<{ jwt: string; maxAge: number }> {
  const { principal } = grant;
  const sessionId = `ses_${randomUUID()}`;
  const key = new TextEncoder().encode(config.jwtSecret);
  const nowSec = Math.floor(Date.now() / 1000);
  let maxAge = SESSION_MAX_AGE_SECONDS;
  if (grant.notAfter) {
    maxAge = Math.max(0, Math.min(maxAge, Math.floor(grant.notAfter / 1000) - nowSec));
  }
  // Every session has a server-side record, so logout and "sign out everywhere" can end it.
  authStore.saveWebSession({
    id: sessionId,
    subject: principal.subject,
    pat_id: grant.patId ?? null,
    password_fp: grant.passwordFingerprint ?? null,
    created_at: nowSec * 1000,
    expires_at: (nowSec + maxAge) * 1000,
  });
  const jwt = await new SignJWT({
    sv: SESSION_VERSION,
    sid: sessionId,
    scopes: principal.scopes,
    workspaces: principal.workspaces,
    actor_type: principal.actorType ?? 'agent',
    auth_type: principal.authType,
    client_id: principal.clientId,
    ...(principal.taskPolicyId ? { task_policy_id: principal.taskPolicyId } : {}),
    ...(grant.patId ? { pat_id: grant.patId } : {}),
  })
    .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
    .setIssuer(config.baseUrl)
    .setSubject(principal.subject)
    .setAudience(SESSION_AUDIENCE)
    .setIssuedAt(nowSec)
    .setExpirationTime(nowSec + maxAge)
    .sign(key);
  return { jwt, maxAge };
}

async function verifySessionCookie(
  config: ServerConfig,
  authStore: AuthStore,
  localCredentials: LocalCredentials,
  token: string,
): Promise<AuthPrincipal | null> {
  try {
    const key = new TextEncoder().encode(config.jwtSecret);
    const { payload } = await jwtVerify(token, key, {
      issuer: config.baseUrl,
      audience: SESSION_AUDIENCE,
      algorithms: ['HS256'],
    });
    if (payload.sv !== SESSION_VERSION || typeof payload.sub !== 'string' || typeof payload.sid !== 'string') {
      return null;
    }

    // The server-side record decides: revoked on logout, ended on password change.
    const session = authStore.findWebSession(payload.sid);
    if (!session || session.revoked_at !== null || session.expires_at < Date.now() || session.subject !== payload.sub) {
      return null;
    }
    if (session.password_fp !== null) {
      const material = localCredentials.getPasswordMaterial();
      if (!material || session.password_fp !== (await passwordFingerprint(config, material))) {
        return null;
      }
    }

    // A session opened with a PAT ends as soon as that PAT is revoked or expires.
    if (typeof payload.pat_id === 'string') {
      const rec = authStore.findPatById(payload.pat_id);
      if (!rec || !isPatActive(rec)) return null;
    }

    const scopes = (Array.isArray(payload.scopes) ? payload.scopes : [])
      .map((s) => ScopeSchema.safeParse(s))
      .filter((r): r is { success: true; data: Scope } => r.success)
      .map((r) => r.data);
    const workspaces = Array.isArray(payload.workspaces) ? payload.workspaces.map((w) => String(w)) : [];

    return {
      subject: payload.sub,
      clientId: typeof payload.client_id === 'string' ? payload.client_id : 'distral-web-ui',
      scopes,
      workspaces,
      authType: payload.auth_type === 'pat' ? 'pat' : 'oauth',
      taskPolicyId: typeof payload.task_policy_id === 'string' ? payload.task_policy_id : undefined,
      actorType: payload.actor_type === 'human' ? 'human' : 'agent',
    };
  } catch {
    return null;
  }
}

/** The local admin's password session: the only built-in holder of `admin`. */
function localAdminPrincipal(username: string): AuthPrincipal {
  return {
    subject: username,
    clientId: 'distral-web-ui',
    scopes: ['knowledge:read', 'knowledge:write', 'admin'],
    workspaces: ['*'],
    authType: 'oauth',
    actorType: 'human',
  };
}

/**
 * A person's own session. It may hold every scope: each request cuts it down to the user's role at
 * that moment, so a promotion or demotion applies without signing in again.
 */
function personPrincipal(subject: string): AuthPrincipal {
  return {
    subject,
    clientId: 'distral-web-ui',
    scopes: [...ROLE_SCOPES.owner],
    workspaces: ['*'],
    authType: 'oauth',
    actorType: 'human',
  };
}

async function resolveWebPrincipal(
  c: Context,
  config: ServerConfig,
  authStore: AuthStore,
  localCredentials: LocalCredentials,
  isExtensionEnabled?: (id: string) => boolean,
): Promise<AuthPrincipal | null> {
  return applyUserAccess(await resolveCredential(c, config, authStore, localCredentials, isExtensionEnabled), authStore);
}

async function resolveCredential(
  c: Context,
  config: ServerConfig,
  authStore: AuthStore,
  localCredentials: LocalCredentials,
  isExtensionEnabled?: (id: string) => boolean,
): Promise<AuthPrincipal | null> {
  const cookieToken = getCookie(c, SESSION_COOKIE_NAME);
  if (cookieToken) {
    const p = await verifySessionCookie(config, authStore, localCredentials, cookieToken);
    if (p) return p;
  }

  const authHeader = c.req.header('authorization');
  if (authHeader?.startsWith('Bearer ')) {
    const raw = authHeader.slice('Bearer '.length).trim();
    if (raw.startsWith('dst_pat_')) {
      return verifyPat(authStore, raw);
    }
    return dropIfExtensionOff(
      dropIfClientDeleted(await verifyAccessToken(config, raw, `${config.baseUrl}/mcp`), authStore),
      isExtensionEnabled,
    );
  }

  return null;
}

/** Reachable without being signed in. */
const SIGN_IN_ERRORS = {
  INVALID: ['UNAUTHORIZED', 401],
  LOCKED: ['RATE_LIMITED', 429],
  DEACTIVATED: ['FORBIDDEN', 403],
  CHOOSE_PASSWORD: ['PASSWORD_CHANGE_REQUIRED', 403],
  BAD_NEW_PASSWORD: ['VALIDATION_ERROR', 400],
} as const;

const PUBLIC_AUTH_PATHS = new Set(['/api/auth/me', '/api/auth/setup', '/api/auth/login', '/api/auth/logout', '/api/sync/github-event', '/api/sync/change-event']);

function limitParam(c: Context, fallback: number): number {
  const limit = Number.parseInt(c.req.query('limit') ?? '', 10);
  return Number.isNaN(limit) ? fallback : limit;
}

function handleApiError(c: Context, err: unknown) {
  if (err instanceof DistralError) {
    return c.json(err.toJSON(), err.httpStatus as 400);
  }
  if (err instanceof z.ZodError) {
    return c.json({ code: 'VALIDATION_ERROR', message: 'Invalid request', issues: err.issues }, 400);
  }
  const body = internalError(err, `${c.req.method} ${c.req.path}`);
  c.header('X-Request-Id', body.request_id);
  return c.json(body, 500);
}

/**
 * Finishes a person's OIDC sign-in to the web app: finds or creates their
 * user (accepting an invite), opens a session with their role's rights, and
 * sends them back to the page they started from.
 */
export function createWebSignInCompleter(deps: { config: ServerConfig; authStore: AuthStore; features?: FeatureSet }) {
  const { config, authStore, features = COMMUNITY_FEATURES } = deps;
  return async (c: Context, identity: OidcIdentity, returnTo: string): Promise<Response> => {
    let user;
    try {
      const groups = identity.groups ?? [];
      const resolvedRole = identity.role ?? roleFromGroups(groups, config.oidc?.groupRoleMap);
      const workspaceGrants = grantsFromGroups(groups, config.oidc?.groupWorkspaceMap);
      user = userForSignIn(
        authStore,
        {
          subject: identity.subject,
          email: identity.email,
          emailVerified: identity.emailVerified,
          displayName: identity.name,
          ...(resolvedRole ? { role: resolvedRole } : {}),
          ...(workspaceGrants.length > 0 ? { workspaceGrants } : {}),
        },
        signInOptions(config, features),
      );
    } catch (err) {
      if (err instanceof SignInRefusedError) return redirectWithSignInError(c, err.message, config.basePath);
      throw err;
    }
    const { jwt, maxAge } = await mintSessionCookie(config, authStore, { principal: personPrincipal(user.subject!) });
    setCookie(c, SESSION_COOKIE_NAME, jwt, {
      httpOnly: true,
      sameSite: 'Lax',
      secure: config.baseUrl.startsWith('https://'),
      path: config.basePath || '/',
      maxAge,
    });
    return c.redirect(returnTo, 302);
  };
}

export function createWebApiRoutes(deps: {
  config: ServerConfig;
  authStore: AuthStore;
  localCredentials: LocalCredentials;
  /** People the owner added with a username and password. */
  memberAccounts: MemberAccounts;
  knowledge: KnowledgeService;
  proposals: ProposalService;
  comments: CommentService;
  notifications: NotificationStore;
  watches: WatchStore;
  reviews: ReviewStore;
  emails: EmailStore;
  emailNotifier: EmailNotifier;
  webhooks: WebhookStore;
  webhookDispatcher: WebhookDispatcher;
  assist: LlmAssistProvider;
  /** Shared with the OAuth sign-in page so both count toward the same limit. */
  failedSignIns?: WindowCounter;
  /** The edition and paid features this server runs with. Community by default. */
  features?: FeatureSet;
  /** Whether Distral Connect (mcp.distral.app) may link to this server. */
  relayPolicy?: ConnectRelayPolicy;
  /** With AUTH_MODE=oidc: signing out also ends the provider's session, where it supports that. */
  oidcBridge?: Partial<Pick<OidcBridge, 'buildLogoutUrl' | 'verifySyncToken' | 'syncMember' | 'emailsInvites'>>;
  /** Native GitHub App sync engine (POST /api/sync/github-event). */
  githubSync?: GitHubSyncService;
  /** Read-only share links; the public side is served under /s by share-routes.ts. */
  shares?: PageShareService;
  /** Imports of whole exports from other tools (docs/importing.md). */
  imports?: importers.ImportSessionService;
  reconciliation?: ReconciliationStore;
  ingestion?: IngestionService;
  reconciliationPipeline?: ReconciliationPipeline;
  knowledgeExplainer?: KnowledgeExplainer;
  reconciliationGovernance?: ReconciliationGovernanceService;
  knowledgeProjector?: KnowledgeProjector;
  /** Installed extensions and their grants; admin routes under /admin/extensions. */
  extensions?: ExtensionRegistry;
  /** Reads extension directories and manifests at a URL for the Extensions settings. */
  extensionCaller?: ExtensionCaller;
  /** Event deliveries to extensions, shown and retried from the Extensions settings. */
  extensionEvents?: ExtensionEventDispatcher;
  /** Presence and page-change streams under /api/live. Off when not given. */
  live?: Pick<LiveDeps, 'presence' | 'events' | 'docs' | 'keepaliveMs'>;
  /** Optional commercial SSO enforcement flags. */
  ssoEnforcement?: { blockPasswordLogin?: boolean; blockNonAdminPatCreation?: boolean };
  auditStore?: AuditStore;
  stateDb?: DatabaseSync;
  extraAuthedRoutes?: (ctx: {
    api: Hono;
    getPrincipal: (c: Context) => AuthPrincipal;
    config: ServerConfig;
    authStore: AuthStore;
    knowledge: KnowledgeService;
    proposals: ProposalService;
    auditStore: AuditStore;
    features: FeatureSet;
    stateDb: DatabaseSync;
  }) => void;
}): Hono {
  const isExtensionEnabled = deps.extensions ? (id: string) => deps.extensions!.isEnabled(id) : undefined;
  const { config, authStore, localCredentials, memberAccounts, knowledge, proposals, comments, notifications, watches, reviews, emails, emailNotifier, webhooks, webhookDispatcher, assist } = deps;
  const failedSignIns = deps.failedSignIns ?? createFailedSignInCounter();
  const app = new Hono();
  const isSecure = config.baseUrl.startsWith('https://');
  const expectedOrigin = new URL(config.baseUrl).origin;

  // Guard browser cookie-authenticated mutations and login/setup endpoints against cross-origin
  // and same-site subdomain CSRF (Bearer API calls and RFC 8058 one-click email unsubscribe are exempt).
  app.use('*', async (c, next) => {
    if (c.req.method !== 'GET' && c.req.method !== 'HEAD' && c.req.method !== 'OPTIONS') {
      const relPath = c.req.path.slice(config.basePath.length);
      const isOneClickUnsubscribe = relPath === '/api/notifications/unsubscribe';
      const usesBearerOnly =
        Boolean(c.req.header('authorization')?.startsWith('Bearer ')) && !getCookie(c, SESSION_COOKIE_NAME);
      if (!isOneClickUnsubscribe && !usesBearerOnly) {
        const origin = c.req.header('origin');
        const site = c.req.header('sec-fetch-site');
        const allowed = origin
          ? origin === 'null'
            ? site === 'same-origin'
            : origin === expectedOrigin
          : site
            ? site === 'same-origin' || site === 'none'
            : true;
        if (!allowed) {
          return c.json(
            { code: 'CSRF_REJECTED', message: `Open Distral at ${config.baseUrl} instead. To use this address, set BASE_URL to it and restart the server.` },
            403,
          );
        }
      }
    }
    await next();
  });

  // Public auth status
  app.get('/auth/me', async (c) => {
    if (config.readOnlyDemo) {
      return c.json({
        authenticated: true,
        read_only_demo: true,
        auth_mode: config.authMode,
        principal: DEMO_WEB_PRINCIPAL,
        llm_assist: {
          enabled: false,
          provider: 'none',
          model: null,
          data_flow_disclosure: assist.getDataFlowDisclosure(),
        },
      });
    }
    const principal = await currentPrincipal(c);
    const setupRequired = localCredentials.isSetupRequired();
    return c.json({
      authenticated: Boolean(principal),
      auth_mode: config.authMode,
      setup_required: setupRequired,
      setup_token_required: localCredentials.isSetupTokenRequired(),
      ...passwordOwner(principal),
      ...(config.oidc ? { oidc: { provider_name: config.oidc.providerName, start_url: `${config.basePath}/oauth/web/start` } } : {}),
      ...(principal ? { principal } : {}),
      llm_assist: {
        enabled: assist.isEnabled(),
        provider: assist.config.provider,
        model: assist.config.model ?? null,
        data_flow_disclosure: assist.getDataFlowDisclosure(),
      },
    });
  });

  /** Who keeps the signed-in person's password, so the app knows whether they can change it here. */
  function passwordOwner(principal: AuthPrincipal | null) {
    if (!principal || !memberAccounts.enabled) return {};
    if (principal.scopes.includes('admin') && memberAccounts.isBuiltIn(principal.subject)) {
      return { local_password_managed_by: localCredentials.getManagedBy() };
    }
    const user = principal.userId ? authStore.users.findById(principal.userId) : null;
    return user && memberAccounts.signInMethod(user) === 'password' ? { local_password_managed_by: 'db' as const } : {};
  }

  /** Who the request acts as right now; null once their access has ended. */
  async function currentPrincipal(c: Context): Promise<AuthPrincipal | null> {
    const principal = await resolveWebPrincipal(c, config, authStore, localCredentials, isExtensionEnabled);
    // Same rule as /mcp: tokens issued through Distral Connect stop when it is switched off.
    return principal && deps.relayPolicy?.refusesClientId(principal.clientId) ? null : principal;
  }

  // In READ_ONLY_DEMO mode, reject every mutation and admin/share route server-side.
  if (config.readOnlyDemo) {
    app.use('*', async (c, next) => {
      const relPath = c.req.path.slice(config.basePath.length);
      if (relPath === '/api/auth/me') {
        await next();
        return;
      }
      if (relPath === '/api/sync/affected' && c.req.method === 'POST') {
        c.set('webPrincipal' as never, DEMO_WEB_PRINCIPAL as never);
        await next();
        return;
      }
      if (c.req.method !== 'GET' && c.req.method !== 'HEAD') {
        return c.json(READ_ONLY_DEMO_BODY, 403);
      }
      if (relPath.startsWith('/api/admin/') || relPath === '/api/admin' || relPath.startsWith('/api/shares')) {
        return c.json(READ_ONLY_DEMO_BODY, 403);
      }
      c.set('webPrincipal' as never, DEMO_WEB_PRINCIPAL as never);
      await next();
    });
  }

  app.post('/auth/setup', async (c) => {
    const ip = clientIp(c);
    if (failedSignIns.blocked(ip)) {
      c.header('Retry-After', String(failedSignIns.retryAfterSeconds(ip)));
      return c.json(
        { code: 'RATE_LIMITED', message: 'Too many failed attempts. Try again in a few minutes.' },
        429,
      );
    }

    const body = (await c.req.json().catch(() => ({}))) as {
      username?: string;
      password?: string;
      token?: string;
    };

    const result = localCredentials.completeSetup({
      username: typeof body.username === 'string' ? body.username : '',
      password: typeof body.password === 'string' ? body.password : '',
      token: typeof body.token === 'string' ? body.token : undefined,
    });
    if (!result.ok) {
      if (result.code === 'INVALID_SETUP_TOKEN') failedSignIns.add(ip);
      return c.json({ code: result.code, message: result.message }, result.status);
    }

    ensureLocalAdminUser(authStore, result.username);
    const principal = localAdminPrincipal(result.username);
    const effective = applyUserAccess(principal, authStore);
    if (!effective) {
      return c.json({ code: 'FORBIDDEN', message: 'This account has been deactivated.' }, 403);
    }
    if (effective.userId) authStore.users.recordSignIn(effective.userId);
    const material = localCredentials.getPasswordMaterial()!;
    const { jwt, maxAge } = await mintSessionCookie(config, authStore, {
      principal,
      passwordFingerprint: await passwordFingerprint(config, material),
    });
    setCookie(c, SESSION_COOKIE_NAME, jwt, {
      httpOnly: true,
      sameSite: 'Lax',
      secure: isSecure,
      path: config.basePath || '/',
      maxAge,
    });

    return c.json({ authenticated: true, principal: effective }, 201);
  });

  app.post('/auth/login', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      username?: string;
      password?: string;
      /** Replaces the first password someone was given. */
      new_password?: string;
      pat?: string;
    };

    const ip = clientIp(c);
    if (failedSignIns.blocked(ip)) {
      c.header('Retry-After', String(failedSignIns.retryAfterSeconds(ip)));
      return c.json(
        { code: 'RATE_LIMITED', message: 'Too many failed sign-in attempts. Try again in a few minutes.' },
        429,
      );
    }

    if (body.pat) {
      const rawPat = body.pat.trim();
      const patPrincipal = verifyPat(authStore, rawPat);
      const patRecord = patPrincipal ? authStore.findPatByHash(hashToken(rawPat)) : null;
      if (!patPrincipal || !patRecord) {
        failedSignIns.add(ip);
        return c.json({ code: 'UNAUTHORIZED', message: 'Invalid or expired PAT' }, 401);
      }
      const patEffective = applyUserAccess(patPrincipal, authStore);
      if (!patEffective) {
        return c.json({ code: 'FORBIDDEN', message: 'This account has been deactivated.' }, 403);
      }
      const { jwt, maxAge } = await mintSessionCookie(config, authStore, {
        principal: patPrincipal,
        patId: patRecord.id,
        notAfter: patRecord.expires_at,
      });
      setCookie(c, SESSION_COOKIE_NAME, jwt, {
        httpOnly: true,
        sameSite: 'Lax',
        secure: isSecure,
        path: config.basePath || '/',
        maxAge,
      });
      return c.json({ authenticated: true, principal: patEffective });
    }

    if (config.authMode !== 'local') {
      return c.json(
        {
          code: 'VALIDATION_ERROR',
          message: 'Password login disabled in OIDC mode; sign in with a Personal Access Token.',
        },
        400,
      );
    }

    if (deps.ssoEnforcement?.blockPasswordLogin) {
      return c.json(
        {
          code: 'SSO_REQUIRED',
          message: 'Local password login is disabled by SSO enforcement policy.',
        },
        403,
      );
    }

    if (localCredentials.isSetupRequired()) {
      return c.json(
        { code: 'SETUP_REQUIRED', message: 'Complete initial setup before signing in.' },
        409,
      );
    }

    const username = body.username ?? '';
    const password = body.password ?? '';
    if (!memberAccounts.isBuiltIn(username)) {
      const result = memberAccounts.signIn(username, password, body.new_password);
      if (!result.ok) {
        if (result.code === 'INVALID') failedSignIns.add(ip);
        const [code, status] = SIGN_IN_ERRORS[result.code];
        return c.json({ code, message: result.message }, status);
      }
      authStore.users.recordSignIn(result.user.id);
      const principal = personPrincipal(result.user.subject!);
      const { jwt, maxAge } = await mintSessionCookie(config, authStore, { principal });
      setCookie(c, SESSION_COOKIE_NAME, jwt, {
        httpOnly: true,
        sameSite: 'Lax',
        secure: isSecure,
        path: config.basePath || '/',
        maxAge,
      });
      return c.json({ authenticated: true, principal: applyUserAccess(principal, authStore) });
    }
    if (!localCredentials.verify(username, password)) {
      failedSignIns.add(ip);
      return c.json({ code: 'UNAUTHORIZED', message: 'Invalid username or password' }, 401);
    }

    const adminUsername = localCredentials.getUsername();
    const principal = localAdminPrincipal(adminUsername);
    const effective = applyUserAccess(principal, authStore);
    if (!effective) {
      return c.json({ code: 'FORBIDDEN', message: 'This account has been deactivated.' }, 403);
    }
    if (effective.userId) authStore.users.recordSignIn(effective.userId);
    const material = localCredentials.getPasswordMaterial()!;
    const { jwt, maxAge } = await mintSessionCookie(config, authStore, {
      principal,
      passwordFingerprint: await passwordFingerprint(config, material),
    });
    setCookie(c, SESSION_COOKIE_NAME, jwt, {
      httpOnly: true,
      sameSite: 'Lax',
      secure: isSecure,
      path: config.basePath || '/',
      maxAge,
    });

    return c.json({ authenticated: true, principal: effective });
  });

  app.post('/auth/logout', async (c) => {
    const sid = await sessionIdFromCookie(c);
    if (sid) authStore.revokeWebSession(sid);
    deleteCookie(c, SESSION_COOKIE_NAME, { path: config.basePath || '/' });
    // The browser goes on to the provider, which ends its session and sends it back here. Otherwise
    // "Continue with …" would sign the person straight back in without asking.
    let logoutUrl: string | null = null;
    if (config.authMode === 'oidc' && deps.oidcBridge?.buildLogoutUrl) {
      try {
        logoutUrl = await deps.oidcBridge.buildLogoutUrl(`${config.baseUrl}/`);
      } catch {
        // The local session has ended either way.
      }
    }
    return c.json(logoutUrl ? { ok: true, logout_url: logoutUrl } : { ok: true });
  });

  /** Reads the session id from a validly signed cookie, even if the session has already ended. */
  async function sessionIdFromCookie(c: Context): Promise<string | null> {
    const token = getCookie(c, SESSION_COOKIE_NAME);
    if (!token) return null;
    try {
      const { payload } = await jwtVerify(token, new TextEncoder().encode(config.jwtSecret), {
        issuer: config.baseUrl,
        audience: SESSION_AUDIENCE,
        algorithms: ['HS256'],
      });
      return typeof payload.sid === 'string' ? payload.sid : null;
    } catch {
      return null;
    }
  }

  // The link at the bottom of every notification email. GET asks; POST (the button, or a mail
  // app's one-click List-Unsubscribe) turns every email category off. No sign-in needed: the
  // link carries a token only the server can make.
  const unsubscribePage = (title: string, body: string) =>
    `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title></head>
<body style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;max-width:420px;margin:15vh auto;padding:0 24px;color:#1d1d1f"><h1 style="font-size:20px">${title}</h1>${body}</body></html>`;
  const unsubscribeTarget = (c: Context) => {
    const r = c.req.query('r') ?? '';
    const t = c.req.query('t') ?? '';
    return r.startsWith('user:') && checkUnsubscribeToken(config.jwtSecret, r, t) ? r : null;
  };
  app.get('/notifications/unsubscribe', (c) => {
    const recipient = unsubscribeTarget(c);
    if (!recipient) return c.html(unsubscribePage('Link not valid', '<p>This unsubscribe link is not valid.</p>'), 400);
    const action = `${config.basePath}/api/notifications/unsubscribe?${new URLSearchParams({ r: c.req.query('r')!, t: c.req.query('t')! })}`;
    return c.html(
      unsubscribePage(
        'Stop notification emails?',
        `<p>You'll still see notifications in Distral. You can turn emails back on under Notifications.</p>
<form method="post" action="${action.replace(/&/g, '&amp;').replace(/"/g, '&quot;')}"><button type="submit" style="padding:8px 14px;font-size:14px">Stop all emails</button></form>`,
      ),
    );
  });
  app.post('/notifications/unsubscribe', (c) => {
    const recipient = unsubscribeTarget(c);
    if (!recipient) return c.html(unsubscribePage('Link not valid', '<p>This unsubscribe link is not valid.</p>'), 400);
    emails.setPrefs(recipient, { direct: 'off', reviews: 'off', watching: 'off' });
    return c.html(unsubscribePage('Emails stopped', '<p>You won’t get notification emails from this Distral any more.</p>'));
  });

  // Require authentication for all remaining /api routes
  app.use('*', async (c, next) => {
    if (config.readOnlyDemo) {
      await next();
      return;
    }
    if (PUBLIC_AUTH_PATHS.has(c.req.path.slice(config.basePath.length))) {
      await next();
      return;
    }
    const principal = await currentPrincipal(c);
    if (!principal) {
      return c.json({ code: 'UNAUTHORIZED', message: 'Authentication required' }, 401);
    }
    c.set('webPrincipal' as never, principal as never);
    await next();
  });

  // The web app's own label is kept for people. An agent's token calling this API is recorded under
  // its own client, so its edits are never shown as a person's.
  const clientLabel = (principal: AuthPrincipal): string =>
    principal.actorType === 'human' ? 'distral-web-ui' : principal.clientId;

  const getPrincipal = (c: Context): AuthPrincipal =>
    c.get('webPrincipal' as never) as unknown as AuthPrincipal;

  if (deps.live) {
    app.route(
      '/live',
      createLiveRoutes({
        ...deps.live,
        knowledge,
        getPrincipal,
        currentPrincipal: config.readOnlyDemo ? async () => DEMO_WEB_PRINCIPAL : currentPrincipal,
        displayName: (subject) => authStore.users.findBySubject(subject)?.display_name ?? null,
      }),
    );
  }

  // Sign out everywhere: ends every web session of the signed-in person, this one included.
  app.post('/auth/logout-all', (c) => {
    const ended = authStore.revokeWebSessionsForSubject(getPrincipal(c).subject);
    deleteCookie(c, SESSION_COOKIE_NAME, { path: config.basePath || '/' });
    return c.json({ ok: true, sessions_ended: ended });
  });

  app.post('/auth/password', async (c) => {
    if (config.authMode !== 'local') {
      return c.json(
        { code: 'VALIDATION_ERROR', message: 'Password changes are only available in local sign-in mode.' },
        400,
      );
    }
    const principal = getPrincipal(c);
    const builtIn = memberAccounts.isBuiltIn(principal.subject);
    const member = !builtIn && principal.userId ? authStore.users.findById(principal.userId) : null;
    if (builtIn ? !principal.scopes.includes('admin') : !member || memberAccounts.signInMethod(member) !== 'password') {
      return c.json({ code: 'FORBIDDEN', message: 'You don’t have a password on this server to change.' }, 403);
    }
    const ip = clientIp(c);
    if (failedSignIns.blocked(ip)) {
      c.header('Retry-After', String(failedSignIns.retryAfterSeconds(ip)));
      return c.json(
        { code: 'RATE_LIMITED', message: 'Too many failed attempts. Try again in a few minutes.' },
        429,
      );
    }

    const body = (await c.req.json().catch(() => ({}))) as {
      current_password?: string;
      new_password?: string;
    };
    const currentPassword = typeof body.current_password === 'string' ? body.current_password : '';
    const newPassword = typeof body.new_password === 'string' ? body.new_password : '';
    if (member) {
      const problem = memberAccounts.changeOwnPassword(member, currentPassword, newPassword);
      if (problem) {
        if (problem.code === 'INVALID_PASSWORD') failedSignIns.add(ip);
        return c.json(problem, problem.code === 'INVALID_PASSWORD' ? 401 : 400);
      }
      authStore.revokeWebSessionsForSubject(principal.subject);
      const { jwt, maxAge } = await mintSessionCookie(config, authStore, { principal: personPrincipal(principal.subject) });
      setCookie(c, SESSION_COOKIE_NAME, jwt, {
        httpOnly: true,
        sameSite: 'Lax',
        secure: isSecure,
        path: config.basePath || '/',
        maxAge,
      });
      return c.json({ ok: true });
    }
    const result = localCredentials.changePassword({ currentPassword, newPassword, actor: principal.subject });
    if (!result.ok) {
      if (result.code === 'INVALID_PASSWORD') failedSignIns.add(ip);
      return c.json({ code: result.code, message: result.message }, result.status);
    }

    // Sign out every other session of this user, then issue a fresh cookie for this browser.
    authStore.revokeWebSessionsForSubject(principal.subject);
    const material = localCredentials.getPasswordMaterial()!;
    const { jwt, maxAge } = await mintSessionCookie(config, authStore, {
      principal: localAdminPrincipal(principal.subject),
      passwordFingerprint: await passwordFingerprint(config, material),
    });
    setCookie(c, SESSION_COOKIE_NAME, jwt, {
      httpOnly: true,
      sameSite: 'Lax',
      secure: isSecure,
      path: config.basePath || '/',
      maxAge,
    });
    return c.json({ ok: true });
  });

  // Which edition this is and which paid features are on, so the web app can
  // leave out what isn't licensed.
  app.get('/features', (c) => c.json(describeFeatures(deps.features ?? COMMUNITY_FEATURES)));

  app.get('/schema', async (c) => {
    try {
      return c.json(await knowledge.getSchema(getPrincipal(c)));
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  app.get('/graph', async (c) => {
    try {
      return c.json(await knowledge.getGraph(getPrincipal(c)));
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  app.post('/ontology/query', async (c) => {
    try {
      const body = z
        .object({
          mode: z.enum(['filter', 'traverse']).optional(),
          workspace: z.string().min(1).optional(),
          zone: PageZoneSchema.optional(),
          page_type: z.union([PageTypeSchema, z.array(PageTypeSchema)]).optional(),
          status: z.union([PageStatusSchema, z.array(PageStatusSchema)]).optional(),
          tags: z.array(z.string().min(1)).optional(),
          verification_status: z
            .union([
              z.enum(['verified', 'expired', 'unverified', 'pending_proposal']),
              z.array(z.enum(['verified', 'expired', 'unverified', 'pending_proposal'])),
            ])
            .optional(),
          where: z
            .array(
              z.object({
                property: z.string().min(1),
                op: z.enum(['eq', 'neq', 'in', 'contains', 'gt', 'gte', 'lt', 'lte', 'exists']),
                value: PropertyValueSchema.optional(),
              }),
            )
            .max(25)
            .optional(),
          group_by: z.string().min(1).optional(),
          sort_by: z.string().min(1).optional(),
          sort_dir: z.enum(['asc', 'desc']).optional(),
          limit: z.number().int().min(1).max(200).optional(),
          offset: z.number().int().min(0).optional(),
          from_page: z.string().min(1).optional(),
          rel: z.union([z.string().min(1), z.array(z.string().min(1))]).optional(),
          direction: z.enum(['outgoing', 'incoming', 'both']).optional(),
          max_hops: z.number().int().min(1).max(5).optional(),
        })
        .parse(await c.req.json());
      return c.json(
        await knowledge.queryOntology(getPrincipal(c), {
          ...body,
          sort_by: body.sort_by as
            | 'title'
            | 'updated_at'
            | 'page_type'
            | 'status'
            | `property:${string}`
            | undefined,
        }),
      );
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  // Checks a draft against the ontology without saving; the editor calls it as you type.
  app.post('/page/validate', async (c) => {
    try {
      const body = z
        .object({
          page_path: z.string().max(400).optional(),
          page_type: PageTypeSchema,
          properties: z.record(z.string(), PropertyValueSchema).optional(),
          relations: z.array(TypedRelationSchema).max(200).optional(),
          content_markdown: z.string().optional(),
        })
        .parse(await c.req.json());
      return c.json(await knowledge.validatePage(getPrincipal(c), body));
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  app.get('/openapi/operation', async (c) => {
    try {
      const principal = getPrincipal(c);
      knowledge.policy.assertScope(principal, 'knowledge:read');
      const spec_source = c.req.query('spec_source') ?? '';
      if (!spec_source) throw new ValidationError('Missing spec_source query parameter');
      const ws = c.req.query('workspace') || undefined;
      if (ws) knowledge.policy.assertWorkspaceAccess(principal, ws);
      else if (spec_source.startsWith('docs/')) {
        const parts = spec_source.split('/');
        if (parts.length >= 4 && parts[1] && parts[1] !== 'specs') {
          knowledge.policy.assertWorkspaceAccess(principal, parts[1]);
        }
      }
      const spec = await knowledge.store.readSpecFile(spec_source);
      return c.json(
        renderSpecOperation(spec.content, {
          operation_id: c.req.query('operation_id') || undefined,
          method: c.req.query('method') || undefined,
          path: c.req.query('path') || undefined,
        }),
      );
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  app.get('/hygiene/report', async (c) => {
    try {
      const workspace = c.req.query('workspace') || undefined;
      return c.json(
        await runDocHygieneSweep({
          knowledge,
          reconciliation: deps.reconciliation,
          principal: getPrincipal(c),
          workspace,
        }),
      );
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  app.get('/tree', async (c) => {
    try {
      const workspace = c.req.query('workspace') || undefined;
      const root_path = c.req.query('root_path') || undefined;
      const rawZone = c.req.query('zone');
      const zone = rawZone ? PageZoneSchema.parse(rawZone) : undefined;
      const rawVis = c.req.query('visibility');
      const visibility = rawVis ? PageVisibilitySchema.parse(rawVis) : undefined;
      const api_version = c.req.query('api_version') || undefined;
      const snapshot_id = c.req.query('snapshot_id') || undefined;
      const result = await knowledge.listPages(getPrincipal(c), {
        workspace,
        root_path,
        zone,
        visibility,
        api_version,
        snapshot_id,
      });
      return c.json(result);
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  app.get('/search', async (c) => {
    try {
      const query = c.req.query('q') ?? '';
      if (!query.trim()) {
        return c.json({ hits: [], total: 0 });
      }
      const workspace = c.req.query('workspace') || undefined;
      const rawPt = c.req.query('page_type');
      const page_type = rawPt ? PageTypeSchema.parse(rawPt) : undefined;
      const rawZone = c.req.query('zone');
      const zone = rawZone ? PageZoneSchema.parse(rawZone) : undefined;
      const rawVis = c.req.query('visibility');
      const visibility = rawVis ? PageVisibilitySchema.parse(rawVis) : undefined;
      const api_version = c.req.query('api_version') || undefined;
      const snapshot_id = c.req.query('snapshot_id') || undefined;
      const include_raw = c.req.query('include_raw') === 'true';
      const limit = limitParam(c, 15);
      const result = await knowledge.searchKnowledge(getPrincipal(c), {
        query,
        workspace,
        page_type,
        zone,
        visibility,
        api_version,
        snapshot_id,
        include_raw,
        limit,
      });
      const pendingCounts = proposals.getPendingProposalCountsByPath(result.hits.map((h) => h.page_path));
      const hits = result.hits.map((hit) => {
        const pendingCount = pendingCounts.get(hit.page_path) ?? 0;
        return {
          ...hit,
          verification_status: pendingCount > 0 ? 'pending_proposal' : hit.verification_status,
          ...(pendingCount > 0 ? { pending_proposal_count: pendingCount } : {}),
        };
      });
      return c.json({
        hits,
        total: result.total,
        ...(result.corrected_query ? { corrected_query: result.corrected_query } : {}),
      });
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  app.get('/page', async (c) => {
    try {
      const page_path = c.req.query('path') || undefined;
      const page_id = c.req.query('id') || undefined;
      const snapshot_id = c.req.query('snapshot_id') || undefined;
      const result = await knowledge.readPage(getPrincipal(c), {
        page_path,
        page_id,
        snapshot_id,
        include_backlinks: true,
        include_recent_revisions: true,
        recent_revisions_limit: PAGE_HISTORY_LIMIT,
      });
      const pendingCount = proposals.getPendingProposalCountsByPath([result.page_path]).get(result.page_path) ?? 0;
      return c.json({
        ...result,
        // The list may stop short of the page's first version, so the reader can say so.
        recent_revisions_truncated: (result.recent_revisions?.length ?? 0) >= PAGE_HISTORY_LIMIT,
        verification_status: deriveVerificationStatus(result.freshness, pendingCount > 0),
        ...(pendingCount > 0 ? { pending_proposal_count: pendingCount } : {}),
      });
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  app.post('/page', async (c) => {
    try {
      const principal = getPrincipal(c);
      const body = z
        .object({
          page_path: z.string().min(1),
          title: z.string().min(1).max(200),
          workspace: z.string().min(1).optional(),
          page_type: PageTypeSchema.optional(),
          status: PageStatusSchema.optional(),
          tags: z.array(z.string().min(1)).optional(),
          content_markdown: z.string().min(1),
          sources: z.array(SourceRefSchema).optional(),
          related: z.array(z.string().min(1)).optional(),
          code_paths: z.array(z.string().min(1).max(260)).max(100).optional(),
          properties: z.record(z.string(), PropertyValueSchema).optional(),
          relations: z.array(TypedRelationSchema).max(200).optional(),
          review_interval_days: z.number().int().min(1).max(3650).optional(),
          zone: PageZoneSchema.optional(),
          visibility: PageVisibilitySchema.optional(),
          dev_docs: DevDocsMetadataSchema.optional(),
          change_summary: z.string().optional(),
        })
        .parse(await c.req.json());

      const res = await knowledge.createPage(principal, {
        ...body,
        actor: principal.subject,
        client: clientLabel(getPrincipal(c)),
        authorization_basis: {
          mode: 'user_directed',
          user_intent_summary: body.change_summary || `Created page ${body.page_path} via Web UI`,
        },
      });
      return c.json(res, 201);
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  app.put('/page', async (c) => {
    try {
      const principal = getPrincipal(c);
      const body = z
        .object({
          page_path: z.string().min(1),
          expected_revision: z.string().min(7).optional(),
          expected_content_hash: z.string().min(16).optional(),
          title: z.string().min(1).max(200).optional(),
          page_type: PageTypeSchema.optional(),
          status: PageStatusSchema.optional(),
          tags: z.array(z.string().min(1)).optional(),
          content_markdown: z.string().min(1),
          sources: z.array(SourceRefSchema).optional(),
          related: z.array(z.string().min(1)).optional(),
          code_paths: z.array(z.string().min(1).max(260)).max(100).optional(),
          properties: z.record(z.string(), PropertyValueSchema).optional(),
          relations: z.array(TypedRelationSchema).max(200).optional(),
          review_interval_days: z.number().int().min(1).max(3650).nullable().optional(),
          zone: PageZoneSchema.optional(),
          visibility: PageVisibilitySchema.optional(),
          dev_docs: DevDocsMetadataSchema.nullable().optional(),
          change_summary: z.string().optional(),
        })
        .parse(await c.req.json());

      const res = await knowledge.updatePage(principal, {
        ...body,
        actor: principal.subject,
        client: clientLabel(getPrincipal(c)),
        authorization_basis: {
          mode: 'user_directed',
          user_intent_summary: body.change_summary || `Edited page ${body.page_path} via Web UI`,
        },
      });
      return c.json(res);
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  app.post('/page/verify', async (c) => {
    try {
      const principal = getPrincipal(c);
      const body = z
        .object({
          page_path: z.string().min(1),
          review_interval_days: z.number().int().min(1).max(3650).optional(),
          expected_revision: z.string().min(7).optional(),
          note: z.string().max(400).optional(),
        })
        .parse(await c.req.json());

      const res = await knowledge.verifyPage(principal, {
        ...body,
        actor: principal.subject,
        client: clientLabel(getPrincipal(c)),
        authorization_basis: {
          mode: 'user_directed',
          user_intent_summary: body.note || `Verified freshness of ${body.page_path} via Web UI`,
        },
      });
      return c.json(res);
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  // ---- Share links: make, list and revoke. Opening one is public, under /s/<token>. ----
  app.get('/shares', async (c) => {
    try {
      if (!deps.shares) return c.json({ code: 'NOT_FOUND', message: 'Share links are not available' }, 404);
      const pagePath = c.req.query('path') || '';
      return c.json({ shares: await deps.shares.listShares(getPrincipal(c), pagePath) });
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  app.post('/shares', async (c) => {
    try {
      if (!deps.shares) return c.json({ code: 'NOT_FOUND', message: 'Share links are not available' }, 404);
      const body = z
        .object({
          page_path: z.string().min(1),
          expires_in_days: z.number().int().min(1).max(365).optional(),
        })
        .parse(await c.req.json());
      const { share, token } = await deps.shares.createShare(getPrincipal(c), body);
      c.header('cache-control', 'no-store');
      // The token is shown this once; only its hash is kept.
      return c.json({ share, token, url: `${config.baseUrl}/s/${token}` }, 201);
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  app.post('/shares/:id/revoke', (c) => {
    try {
      if (!deps.shares) return c.json({ code: 'NOT_FOUND', message: 'Share links are not available' }, 404);
      return c.json({ share: deps.shares.revokeShare(getPrincipal(c), c.req.param('id')) });
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  app.get('/freshness', async (c) => {
    try {
      const workspace = c.req.query('workspace') || undefined;
      return c.json(await knowledge.listFreshness(getPrincipal(c), { workspace }));
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  app.post('/assets', async (c) => {
    try {
      const principal = getPrincipal(c);
      const formData = await c.req.formData();
      const fileEntry = formData.get('file');
      const workspaceEntry = formData.get('workspace');

      if (!(fileEntry instanceof File)) {
        return c.json(
          { code: 'VALIDATION_ERROR', message: 'Multipart field "file" (image) is required' },
          400,
        );
      }

      const workspace =
        typeof workspaceEntry === 'string' && workspaceEntry.trim()
          ? workspaceEntry.trim()
          : undefined;
      const buffer = Buffer.from(await fileEntry.arrayBuffer());

      const res = await knowledge.uploadAsset(principal, {
        workspace,
        filename: fileEntry.name || 'image',
        data: buffer,
        actor: principal.subject,
        client: clientLabel(getPrincipal(c)),
        authorization_basis: {
          mode: 'user_directed',
          user_intent_summary: `Uploaded image asset ${fileEntry.name || 'image'} via Web UI`,
        },
      });
      return c.json(res, 201);
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  app.get('/assets/*', async (c) => {
    try {
      // The path carries the base path too, on a server that lives under one (`/w/acme/api/assets/…`).
      const rawRel = decodeURIComponent(c.req.path.slice(`${config.basePath}/api/`.length));
      const res = await knowledge.readAsset(getPrincipal(c), rawRel);
      const isRaster = isRasterImageExtension(res.asset_path);
      return new Response(new Uint8Array(res.buffer), {
        status: 200,
        headers: {
          'content-type': res.mime_type,
          'content-length': String(res.size_bytes),
          'x-content-type-options': 'nosniff',
          'content-security-policy': "default-src 'none'; sandbox",
          'cache-control': 'private, max-age=86400',
          etag: `"${res.content_hash}"`,
          ...(isRaster ? {} : { 'content-disposition': `attachment; filename="${path.posix.basename(res.asset_path)}"` }),
        },
      });
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  app.get('/export/page', async (c) => {
    try {
      const pagePath = c.req.query('path') || '';
      const res = await knowledge.exportPage(getPrincipal(c), pagePath);
      return new Response(res.raw_markdown, {
        status: 200,
        headers: {
          'content-type': 'text/markdown; charset=utf-8',
          'content-disposition': `attachment; filename="${res.filename}"`,
          'cache-control': 'no-store',
        },
      });
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  app.get('/export/bundle', async (c) => {
    try {
      const workspace = c.req.query('workspace') || undefined;
      const formatParam = c.req.query('format');
      const format = formatParam === 'markdown' ? 'markdown' : 'zip';
      const res = await knowledge.exportBundle(getPrincipal(c), { workspace, format });
      return new Response(new Uint8Array(res.data), {
        status: 200,
        headers: {
          'content-type': res.content_type,
          'content-disposition': `attachment; filename="${res.filename}"`,
          'x-distral-page-count': String(res.page_count),
          'x-distral-asset-count': String(res.asset_count),
          'cache-control': 'no-store',
        },
      });
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  app.post('/page/move', async (c) => {
    try {
      const principal = getPrincipal(c);
      const body = z
        .object({
          page_path: z.string().min(1),
          new_path: z.string().min(1).optional(),
          title: z.string().min(1).max(200).optional(),
          expected_revision: z.string().min(7).optional(),
          expected_content_hash: z.string().min(16).optional(),
        })
        .parse(await c.req.json());
      const res = await knowledge.movePage(principal, {
        ...body,
        actor: principal.subject,
        client: clientLabel(getPrincipal(c)),
        authorization_basis: {
          mode: 'user_directed',
          user_intent_summary: `Moved or renamed ${body.page_path} via Web UI`,
        },
      });
      return c.json(res);
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  app.post('/page/delete', async (c) => {
    try {
      const principal = getPrincipal(c);
      const body = z
        .object({
          page_path: z.string().min(1),
          expected_revision: z.string().min(7).optional(),
          expected_content_hash: z.string().min(16).optional(),
        })
        .parse(await c.req.json());
      const res = await knowledge.deletePage(principal, {
        ...body,
        actor: principal.subject,
        client: clientLabel(getPrincipal(c)),
        authorization_basis: {
          mode: 'user_directed',
          user_intent_summary: `Deleted ${body.page_path} via Web UI`,
        },
      });
      return c.json(res);
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  app.get('/trash', async (c) => {
    try {
      return c.json(await knowledge.listTrash(getPrincipal(c), { workspace: c.req.query('workspace') || undefined }));
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  app.post('/trash/restore', async (c) => {
    try {
      const principal = getPrincipal(c);
      const body = z
        .object({ trash_path: z.string().min(1), restore_to: z.string().min(1).optional() })
        .parse(await c.req.json());
      const res = await knowledge.restorePage(principal, {
        ...body,
        actor: principal.subject,
        client: clientLabel(getPrincipal(c)),
        authorization_basis: {
          mode: 'user_directed',
          user_intent_summary: `Restored ${body.trash_path} via Web UI`,
        },
      });
      return c.json(res);
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  app.post('/page/link', async (c) => {
    try {
      const principal = getPrincipal(c);
      const body = z
        .object({
          action: z.enum(['link', 'unlink', 'supersede']),
          source_path: z.string().min(1),
          target_path: z.string().min(1),
          expected_revision: z.string().min(7).optional(),
          target_expected_revision: z.string().min(7).optional(),
          decision_summary: z.string().optional(),
          rationale: z.string().optional(),
        })
        .parse(await c.req.json());

      const res = await knowledge.linkPages(principal, {
        ...body,
        actor: principal.subject,
        client: clientLabel(getPrincipal(c)),
        authorization_basis: {
          mode: 'user_directed',
          user_intent_summary: `Web UI ${body.action}: ${body.source_path} -> ${body.target_path}`,
        },
      });
      return c.json(res);
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  // An old version of a page, and making it the page's newest one.
  app.get('/page/version', async (c) => {
    try {
      const query = z
        .object({ path: z.string().min(1), revision: z.string().min(7) })
        .parse({ path: c.req.query('path'), revision: c.req.query('revision') });
      return c.json(await knowledge.readPageVersion(getPrincipal(c), { page_path: query.path, revision: query.revision }));
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  app.post('/page/restore-version', async (c) => {
    try {
      const principal = getPrincipal(c);
      const body = z
        .object({
          page_path: z.string().min(1),
          revision: z.string().min(7),
          expected_revision: z.string().min(7).optional(),
        })
        .parse(await c.req.json());
      const res = await knowledge.restorePageVersion(principal, {
        ...body,
        actor: principal.subject,
        client: clientLabel(principal),
        authorization_basis: {
          mode: 'user_directed',
          user_intent_summary: `Restored an earlier version of ${body.page_path} via Web UI`,
        },
      });
      return c.json(res);
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  app.get('/revisions', async (c) => {
    try {
      const page_path = c.req.query('path') || undefined;
      const limit = limitParam(c, 20);
      const res = await knowledge.getRevision(getPrincipal(c), { page_path, limit });
      return c.json(res);
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  app.get('/revisions/:sha', async (c) => {
    try {
      const commit_sha = c.req.param('sha');
      const res = await knowledge.getRevision(getPrincipal(c), { commit_sha });
      return c.json(res);
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  app.get('/activity', async (c) => {
    try {
      const principal = getPrincipal(c);
      knowledge.policy.assertScope(principal, 'knowledge:read');
      const workspace = c.req.query('workspace') || undefined;
      if (workspace) {
        knowledge.policy.assertWorkspaceAccess(principal, workspace);
      }
      const limit = Math.min(Math.max(limitParam(c, 30), 1), 99);
      const names = createNameResolver(authStore);
      const userName = (subject: string) => names.userName(subject);
      // ?path= one page's changes; ?watching=1 changes to the pages you watch. Both leave out reads.
      // The general feed hides read receipts by default unless ?include_reads=1 is passed.
      const pagePath = c.req.query('path') ? normalizeWikiPath(c.req.query('path')!) : undefined;
      const watching = c.req.query('watching') === '1' || c.req.query('watching') === 'true';
      const includeReads = c.req.query('include_reads') === '1' || c.req.query('include_reads') === 'true';
      const pagePaths = pagePath
        ? [pagePath]
        : watching
          ? watches.watchedBy(recipientFor(principal)).map((w) => w.page_path)
          : undefined;
      const offset = Number.parseInt(c.req.query('offset') ?? '', 10) || 0;
      const found = knowledge.audit.query({
        workspace,
        workspaces: principal.workspaces.includes('*') ? undefined : principal.workspaces,
        // One more than asked for says whether there is anything older.
        limit: limit + 1,
        offset,
        pagePaths,
        ...(pagePaths
          ? { outcome: 'committed' as const }
          : !includeReads
            ? { excludeOutcome: 'read' as const }
            : {}),
      });
      // Who made the change: the signed-in user behind the credential, by name.
      const entries = found.slice(0, limit).map((e) => ({ ...e, user_name: userName(e.subject) }));
      return c.json({ entries, has_more: found.length > limit });
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  app.get('/audit/verify', (c) => {
    try {
      const principal = getPrincipal(c);
      knowledge.policy.assertScope(principal, 'knowledge:read');
      if (principal.actorType !== 'human' && !principal.scopes.includes('admin')) {
        throw new AuthorizationError(
          'INSUFFICIENT_SCOPE',
          'Verifying the audit chain requires a human user or admin scope.',
        );
      }
      return c.json(knowledge.audit.verifyChain());
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  app.get('/proposals', async (c) => {
    try {
      const rawStatus = c.req.query('status');
      const status = rawStatus ? ProposalStatusSchema.parse(rawStatus) : undefined;
      const workspace = c.req.query('workspace') || undefined;
      const list = proposals.listProposals(getPrincipal(c), { status, workspace });
      return c.json({ proposals: list });
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  app.post('/proposals', async (c) => {
    try {
      const principal = getPrincipal(c);
      const body = z
        .object({
          operation: z.enum(['create', 'update', 'link', 'supersede']),
          page_path: z.string().optional(),
          topic_hint: z.string().optional(),
          title: z.string().optional(),
          workspace: z.string().optional(),
          page_type: PageTypeSchema.optional(),
          tags: z.array(z.string()).optional(),
          content_markdown: z.string().optional(),
          code_paths: z.array(CodePathPatternSchema).optional(),
          properties: z.record(z.string(), PropertyValueSchema).optional(),
          relations: z.array(TypedRelationSchema).optional(),
          zone: PageZoneSchema.optional(),
          visibility: PageVisibilitySchema.optional(),
          dev_docs: DevDocsMetadataSchema.optional(),
          expected_revision: z.string().optional(),
          sources: z.array(SourceRefSchema).optional(),
          change_summary: z.string().optional(),
          use_llm_assist: z.boolean().optional(),
          include_mermaid_suggestion: z.boolean().optional(),
          drafted_with: z.string().trim().min(1).max(200).optional(),
          reviewers: z.array(z.string().min(1).max(200)).max(20).optional(),
        })
        .parse(await c.req.json());

      const proposal = await proposals.proposeChange(principal, {
        ...body,
        actor: principal.subject,
        client: clientLabel(getPrincipal(c)),
        authorization_basis: {
          mode: 'user_directed',
          user_intent_summary: body.change_summary || 'Create change proposal via Web UI',
        },
      });
      return c.json(proposal, 201);
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  app.post('/proposals/:id/resolve', async (c) => {
    try {
      const principal = getPrincipal(c);
      const proposal_id = c.req.param('id');
      const body = z
        .object({
          action: z.enum(['approve', 'reject']),
          resolution_note: z.string().optional(),
          override_markdown: z.string().optional(),
          clash_texts: z.array(z.string()).max(500).optional(),
          clash_revision: z.string().optional(),
        })
        .parse(await c.req.json());

      const updated = await proposals.resolveProposal(principal, {
        proposal_id,
        action: body.action,
        resolution_note: body.resolution_note,
        override_markdown: body.override_markdown,
        clash_texts: body.clash_texts,
        clash_revision: body.clash_revision,
        actor: principal.subject,
        client: clientLabel(getPrincipal(c)),
      });
      return c.json(updated);
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  // Review details for a proposed change: who proposed it, who was asked to review, and its
  // discussion threads.
  const reviewDetails = (proposalId: string, principal: AuthPrincipal) => {
    const proposal = proposals.getProposal(principal, proposalId);
    const names = createNameResolver(authStore);
    const directory = new Map(mentionDirectory(authStore).map((t) => [t.recipient, t]));
    const describe = (recipient: string) => {
      const t = directory.get(recipient);
      if (t) return { recipient, kind: t.kind, handle: t.handle, name: t.name };
      const [type, id] = [recipient.slice(0, recipient.indexOf(':')), recipient.slice(recipient.indexOf(':') + 1)];
      return type === 'client'
        ? { recipient, kind: 'agent' as const, handle: null, name: names.clientName(id) }
        : { recipient, kind: 'person' as const, handle: null, name: names.userName(id) };
    };
    const author = reviews.author(proposal.id);
    return {
      proposal_id: proposal.id,
      author: author
        ? {
            ...describe(author.recipient),
            on_behalf_of: author.actor_type === 'agent' ? names.userName(author.subject) : null,
          }
        : null,
      reviewers: reviews.reviewers(proposal.id).map((r) => ({ ...describe(r.recipient), requested_at: r.requested_at })),
      threads: comments
        .listComments(principal, { page_path: proposal.target_path, proposal_id: proposal.id })
        .map(threadWithNames),
    };
  };

  app.get('/proposals/:id/review', (c) => {
    try {
      return c.json(reviewDetails(c.req.param('id'), getPrincipal(c)));
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  app.post('/proposals/:id/reviewers', async (c) => {
    try {
      const principal = getPrincipal(c);
      knowledge.policy.assertScope(principal, 'knowledge:write');
      const body = z.object({ handles: z.array(z.string().min(1).max(200)).min(1).max(20) }).parse(await c.req.json());
      const proposal = proposals.getProposal(principal, c.req.param('id'));
      knowledge.policy.assertWorkspaceWrite(principal, proposal.workspace, { proposal: true });
      if (proposal.status !== 'pending_review') {
        throw new ValidationError(`This proposal was already ${proposal.status}.`);
      }
      const res = requestReviewers({ reviews, notifications, authStore, principal, proposal, handles: body.handles });
      return c.json({
        added: res.added.map((t) => t.handle),
        unknown: res.unknown,
        cannot_read: res.cannot_read,
        ...reviewDetails(proposal.id, principal),
      });
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  app.delete('/proposals/:id/reviewers', async (c) => {
    try {
      const principal = getPrincipal(c);
      knowledge.policy.assertScope(principal, 'knowledge:write');
      const body = z.object({ recipient: z.string().min(1) }).parse(await c.req.json());
      const proposal = proposals.getProposal(principal, c.req.param('id'));
      knowledge.policy.assertWorkspaceWrite(principal, proposal.workspace, { proposal: true });
      reviews.remove(proposal.id, body.recipient);
      return c.json(reviewDetails(proposal.id, principal));
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  app.post('/route/suggest', async (c) => {
    try {
      const body = z
        .object({
          topic: z.string().min(1),
          summary: z.string().optional(),
          tags: z.array(z.string()).optional(),
          workspace: z.string().optional(),
        })
        .parse(await c.req.json());
      const res = await proposals.suggestRoute(getPrincipal(c), body);
      return c.json(res);
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  app.post('/sync/affected', async (c) => {
    try {
      const body = z
        .object({
          files: z.array(z.string().min(1).max(500)).min(1).max(200),
          repo: z.string().min(1).max(200).optional(),
          workspace: z.string().min(1).max(64).optional(),
          limit: z.number().int().min(1).max(25).optional(),
          include_search_fallback: z.union([z.boolean(), z.literal('auto')]).optional(),
          include_ontology_relations: z.boolean().optional(),
        })
        .parse(await c.req.json());
      const result = await knowledge.findAffectedPages(getPrincipal(c), body);
      return c.json(result);
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  async function handleChangeEventRequest(c: Context) {
    try {
      if (!deps.githubSync) {
        return c.json({ code: 'NOT_FOUND', message: 'Change sync is not enabled on this server.' }, 404);
      }
      let principal: AuthPrincipal | null = await currentPrincipal(c);
      if (principal) {
        knowledge.policy.assertScope(principal, 'knowledge:read');
        knowledge.policy.assertScope(principal, 'knowledge:write');
      } else {
        const authHeader = c.req.header('authorization') ?? '';
        const bearerMatch = /^bearer\s+(\S+)$/i.exec(authHeader.trim());
        const verified =
          bearerMatch && deps.oidcBridge?.verifySyncToken
            ? await deps.oidcBridge.verifySyncToken(bearerMatch[1]!)
            : null;
        if (!verified) {
          return c.json({ code: 'UNAUTHORIZED', message: 'Authentication required' }, 401);
        }
        principal = {
          subject: verified.subject,
          clientId: 'github-app',
          scopes: ['knowledge:read', 'knowledge:write'],
          workspaces: ['*'],
          authType: 'oauth',
          actorType: 'agent',
          proposeOnly: true,
        };
      }
      const body = ChangeSyncEventSchema.parse(await c.req.json());
      const result = await deps.githubSync.handleEvent(principal, body);
      return c.json(result);
    } catch (err) {
      return handleApiError(c, err);
    }
  }

  app.post('/sync/github-event', handleChangeEventRequest);
  app.post('/sync/change-event', handleChangeEventRequest);

  app.post('/sync/ci-event', async (c) => {
    try {
      if (!deps.githubSync) {
        return c.json({ code: 'NOT_FOUND', message: 'CI sync is not enabled on this server.' }, 404);
      }
      const principal = getPrincipal(c);
      knowledge.policy.assertScope(principal, 'knowledge:read');
      knowledge.policy.assertScope(principal, 'knowledge:write');
      const body = CiSyncEventSchema.parse(await c.req.json());
      const result = await deps.githubSync.handleEvent(principal, {
        ...body,
        event: body.event ?? (body.ci.environment ? 'ci_deploy' : 'ci_build'),
      });
      return c.json(result);
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  app.get('/sync/policy', async (c) => {
    try {
      const principal = getPrincipal(c);
      const workspace = c.req.query('workspace') || undefined;
      const status = await knowledge.getSyncStatus(principal, workspace);
      return c.json(status);
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  app.put('/admin/sync-policy', async (c) => {
    try {
      const principal = getPrincipal(c);
      const body = z.object({ auto_sync_mode: AutoSyncModeSchema }).parse(await c.req.json());
      const auto_sync_mode = await knowledge.updateAutoSyncMode(
        principal,
        body.auto_sync_mode,
        principal.subject,
        clientLabel(principal),
      );
      return c.json({ auto_sync_mode });
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  app.post('/admin/rebuild-index', async (c) => {
    try {
      knowledge.policy.assertScope(getPrincipal(c), 'admin');
      const res = await knowledge.rebuildIndex();
      return c.json(res);
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  // ---- Users and roles -------------------------------------------------------------
  const GrantSchema = z.object({ workspace: z.string().min(1), access: z.enum(['read', 'write']) });
  /**
   * Community has owners and members, who read and edit every space. Any other role, and limiting
   * someone to some spaces, needs `member_roles`. Someone who has either already keeps it until
   * an owner makes them a member.
   */
  const assertMayAssign = (role?: UserRole, grants?: WorkspaceGrant[]) => {
    if ((role && role !== 'editor') || grants?.length) requireFeature(deps.features ?? COMMUNITY_FEATURES, 'member_roles');
  };
  const userAdminError = (c: Context, err: unknown) => {
    if (err instanceof UserAdminError) {
      const status = { NOT_FOUND: 404, CONFLICT: 409, INVALID: 400, FORBIDDEN: 403, LAST_OWNER: 403 }[err.code] as 400 | 403 | 404 | 409;
      return c.json({ code: err.code === 'INVALID' ? 'VALIDATION_ERROR' : err.code, message: err.message }, status);
    }
    if (err instanceof MemberSyncError) {
      return c.json({ code: err.unreachable ? 'PROVIDER_UNREACHABLE' : 'PROVIDER_REFUSED', message: err.message }, err.unreachable ? 502 : 409);
    }
    return handleApiError(c, err);
  };
  /**
   * On Distral Cloud the provider decides who may open the workspace and with which role, so it hears
   * of a change first: if it says no, nothing changes here either. A no-op everywhere else.
   */
  const syncMember: OidcBridge['syncMember'] = async (change) => (await deps.oidcBridge?.syncMember?.(change)) ?? null;

  app.get('/admin/users', async (c) => {
    try {
      knowledge.policy.assertScope(getPrincipal(c), 'admin');
      // Without a sign-in provider there is nothing to accept an invite with, so people are added with a password.
      if (!memberAccounts.enabled) {
        const emails = (await deps.oidcBridge?.emailsInvites?.()) ?? false;
        return c.json({ users: authStore.users.list(), added_by: 'email', emails_invites: emails });
      }
      const users = authStore.users.list().map((u) => ({ ...u, sign_in: memberAccounts.signInMethod(u) }));
      return c.json({ users, added_by: 'password' });
    } catch (err) {
      return userAdminError(c, err);
    }
  });

  /**
   * Add someone. With a sign-in provider that is an invite by email: they become active the first time
   * they sign in with it. Without one, the owner picks their username and first password.
   */
  app.post('/admin/users', async (c) => {
    try {
      const actor = getPrincipal(c);
      knowledge.policy.assertScope(actor, 'admin');
      const body = z
        .object({
          email: z.string().email().optional(),
          username: z.string().max(200).optional(),
          password: z.string().max(1000).optional(),
          role: UserRoleSchema.default('editor'),
          display_name: z.string().trim().min(1).max(120).optional(),
          grants: z.array(GrantSchema).max(200).optional(),
        })
        .parse(await c.req.json());
      assertCanManage(authStore, actor, null, { role: body.role });
      assertMayAssign(body.role, body.grants);
      if (memberAccounts.enabled) {
        if (body.username === undefined || body.password === undefined) {
          throw new UserAdminError('INVALID', 'Pick a username and a first password for them. This server has no sign-in provider, so an email invite can’t be accepted.');
        }
        const user = memberAccounts.create({
          username: body.username,
          password: body.password,
          displayName: body.display_name,
          role: body.role,
          addedBy: actor.userId ?? actor.subject,
        });
        if (body.grants) authStore.users.setGrants(user.id, body.grants);
        return c.json({ user: { ...authStore.users.findById(user.id)!, sign_in: memberAccounts.signInMethod(user) } }, 201);
      }
      if (!body.email) {
        throw new UserAdminError('INVALID', `Invite them by email. People sign in to this server with ${config.oidc?.providerName ?? 'its sign-in provider'}.`);
      }
      if (authStore.users.findByEmail(body.email)) {
        throw new UserAdminError('CONFLICT', `A user with the email ${body.email} already exists.`);
      }
      const invitedBy = actor.userId ? authStore.users.findById(actor.userId)?.email : undefined;
      const told = await syncMember({ action: 'set', email: body.email.toLowerCase(), role: body.role, ...(invitedBy ? { invitedBy } : {}) });
      const user = authStore.users.create({
        subject: null,
        email: body.email.toLowerCase(),
        display_name: body.display_name ?? null,
        role: body.role,
        status: 'invited',
        invited_by: actor.userId ?? actor.subject,
      });
      if (body.grants) authStore.users.setGrants(user.id, body.grants);
      // `emailed`: the provider wrote to them. Otherwise the person who invited them passes the link on.
      return c.json({ user: authStore.users.findById(user.id), emailed: told?.emailed ?? false }, 201);
    } catch (err) {
      return userAdminError(c, err);
    }
  });

  /** Give a member a new first password after they forgot theirs. Ends their sessions and disconnects their AI tools. */
  app.post('/admin/users/:id/password', async (c) => {
    try {
      const actor = getPrincipal(c);
      knowledge.policy.assertScope(actor, 'admin');
      const { password } = z.object({ password: z.string().max(1000) }).parse(await c.req.json());
      const target = authStore.users.findById(c.req.param('id'));
      if (!target) throw new UserAdminError('NOT_FOUND', 'No such user.');
      assertCanManage(authStore, actor, target, {});
      if (!memberAccounts.enabled) throw new UserAdminError('CONFLICT', 'People sign in to this server with its sign-in provider, which keeps their passwords.');
      memberAccounts.setTemporaryPassword(target, password);
      return c.json({ user: { ...target, sign_in: memberAccounts.signInMethod(target) } });
    } catch (err) {
      return userAdminError(c, err);
    }
  });

  /** Change a user's role, workspace grants or status (active / deactivated). */
  app.patch('/admin/users/:id', async (c) => {
    try {
      const actor = getPrincipal(c);
      knowledge.policy.assertScope(actor, 'admin');
      const body = z
        .object({
          role: UserRoleSchema.optional(),
          status: z.enum(['active', 'deactivated']).optional(),
          display_name: z.string().min(1).max(120).optional(),
          grants: z.array(GrantSchema).max(200).optional(),
        })
        .parse(await c.req.json());
      const target = authStore.users.findById(c.req.param('id'));
      if (!target) throw new UserAdminError('NOT_FOUND', 'No such user.');
      assertCanManage(authStore, actor, target, { role: body.role, status: body.status });
      assertMayAssign(body.role === target.role ? undefined : body.role, body.grants);
      if (body.status === 'active' && target.status === 'invited') {
        throw new UserAdminError('CONFLICT', 'An invited user becomes active when they first sign in.');
      }
      if (body.role && body.role !== target.role && target.email && target.status !== 'deactivated') {
        await syncMember({ action: 'set', email: target.email, role: body.role });
      }
      let notice: string | undefined;
      if (body.status === 'deactivated' && target.status !== 'deactivated' && target.email) {
        try {
          await syncMember({ action: 'remove', email: target.email });
        } catch (err) {
          if (!(err instanceof MemberSyncError) || err.code === 'last_owner') throw err;
          // Shutting someone out must work even when the provider can't be told. One that doesn't know
          // `remove` yet (`invalid_request`) keeps them as a member, as it did before.
          if (err.code !== 'invalid_request') {
            notice = `They can’t open this server any more, but ${config.oidc?.providerName ?? 'the sign-in provider'} couldn’t be told. Restore and deactivate them again later.`;
          }
        }
      }
      let rejoin = false;
      let emailed = false;
      if (body.status === 'active' && target.status === 'deactivated' && target.email) {
        const invitedBy = actor.userId ? authStore.users.findById(actor.userId)?.email : undefined;
        const told = await syncMember({ action: 'set', email: target.email, role: body.role ?? target.role, ...(invitedBy ? { invitedBy } : {}) });
        rejoin = told !== null;
        emailed = told?.emailed ?? false;
      }
      authStore.users.update(target.id, {
        role: body.role,
        display_name: body.display_name,
        status: body.status,
      });
      if (body.grants) authStore.users.setGrants(target.id, body.grants);
      // Deactivation ends every session and access token the user holds, right away.
      if (body.status === 'deactivated' && target.subject) {
        authStore.revokeWebSessionsForSubject(target.subject);
        authStore.revokePatsForSubject(target.subject);
      }
      // `rejoin`: they were invited again and get in once they accept. `notice`: something the admin should know.
      return c.json({ user: authStore.users.findById(target.id), ...(rejoin ? { rejoin, emailed } : {}), ...(notice ? { notice } : {}) });
    } catch (err) {
      return userAdminError(c, err);
    }
  });

  /** Cancel an invite. Someone who has signed in is deactivated instead, so their work keeps its author. */
  app.delete('/admin/users/:id', async (c) => {
    try {
      const actor = getPrincipal(c);
      knowledge.policy.assertScope(actor, 'admin');
      const target = authStore.users.findById(c.req.param('id'));
      if (!target) throw new UserAdminError('NOT_FOUND', 'No such user.');
      assertCanManage(authStore, actor, target, {});
      if (target.status !== 'invited') throw new UserAdminError('CONFLICT', 'They have already joined. Deactivate them instead.');
      if (target.email) await syncMember({ action: 'cancel', email: target.email });
      return c.json({ deleted: authStore.users.removeInvited(target.id) });
    } catch (err) {
      return userAdminError(c, err);
    }
  });

  /** Tell the sign-in provider about an invite again: `resend` has it email them again. */
  app.post('/admin/users/:id/invite', async (c) => {
    try {
      const actor = getPrincipal(c);
      knowledge.policy.assertScope(actor, 'admin');
      const target = authStore.users.findById(c.req.param('id'));
      if (!target) throw new UserAdminError('NOT_FOUND', 'No such user.');
      assertCanManage(authStore, actor, target, {});
      if (target.status !== 'invited' || !target.email) throw new UserAdminError('CONFLICT', 'They have already joined.');
      const invitedBy = actor.userId ? authStore.users.findById(actor.userId)?.email : undefined;
      const { resend } = z.object({ resend: z.boolean().default(false) }).parse(await c.req.json().catch(() => ({})));
      const told = await syncMember({ action: 'set', email: target.email, role: target.role, ...(invitedBy ? { invitedBy } : {}), ...(resend ? { resend } : {}) });
      return c.json({ user: target, emailed: told?.emailed ?? false });
    } catch (err) {
      return userAdminError(c, err);
    }
  });

  app.get('/admin/tokens', (c) => {
    try {
      knowledge.policy.assertScope(getPrincipal(c), 'admin');
      return c.json({ tokens: authStore.listPats() });
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  app.get('/snapshots', async (c) => {
    try {
      knowledge.policy.assertScope(getPrincipal(c), 'knowledge:read');
      return c.json({ snapshots: await listSnapshots(knowledge.store) });
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  app.post('/snapshots', async (c) => {
    try {
      const principal = getPrincipal(c);
      knowledge.policy.assertScope(principal, 'knowledge:write');
      const body = z
        .object({
          id: z.string().min(1).max(80),
          label: z.string().min(1).max(200).optional(),
          description: z.string().max(1000).optional(),
          commit_sha: z.string().min(7).max(64).optional(),
        })
        .parse(await c.req.json());
      const snapshot = await createSnapshot(knowledge.store, {
        ...body,
        actor: principal.subject,
      });
      return c.json(snapshot, 201);
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  app.get('/snapshots/:id/export', async (c) => {
    try {
      knowledge.policy.assertScope(getPrincipal(c), 'knowledge:read');
      const snap = await resolveSnapshot(knowledge.store, c.req.param('id'));
      const exported = await exportSnapshotTarball(knowledge.store, snap);
      return new Response(new Uint8Array(exported.buffer), {
        status: 200,
        headers: {
          'content-type': 'application/gzip',
          'content-disposition': `attachment; filename="${exported.filename}"`,
          'x-distral-snapshot-id': snap.id,
          'x-distral-snapshot-commit': snap.commit_sha,
          'x-distral-snapshot-sha256': exported.sha256,
          'cache-control': 'no-store',
        },
      });
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  app.post('/admin/tokens', async (c) => {
    try {
      const principal = getPrincipal(c);
      if (deps.ssoEnforcement?.blockNonAdminPatCreation && !principal.scopes.includes('admin')) {
        return c.json({ code: 'SSO_PAT_RESTRICTED', message: 'Token creation is restricted to admins by SSO policy.' }, 403);
      }
      knowledge.policy.assertScope(principal, 'admin');
      const body = z
        .object({
          label: z.string().min(1).max(80),
          subject: z.string().min(1).default(principal.subject),
          scopes: z.array(ScopeSchema).min(1).default(['knowledge:read', 'knowledge:write']),
          workspaces: z.array(z.string().min(1)).min(1).optional(),
          task_policy_id: z.string().min(1).optional(),
          pinned_snapshot_id: z.string().min(1).max(80).optional(),
          expires_in_days: z.number().int().min(1).max(365).optional(),
        })
        .parse(await c.req.json());

      // A new token can never hold more than the caller does.
      // `evidence:operational` is an admin's to give out: it exists only on tokens made here.
      const isAdmin = principal.scopes.includes('admin');
      const extraScopes = body.scopes.filter(
        (s) => !principal.scopes.includes(s) && !(isAdmin && s === 'evidence:operational'),
      );
      if (extraScopes.length > 0) {
        throw new AuthorizationError('INSUFFICIENT_SCOPE', 'A new token cannot have scopes you do not hold', {
          requested_scopes: body.scopes,
          granted_scopes: principal.scopes,
          not_held: extraScopes,
        });
      }
      // A token acts as its subject, so making one for another admin or owner would borrow their role.
      const owner = authStore.users.findBySubject(body.subject);
      if (
        owner &&
        body.subject !== principal.subject &&
        ROLE_RANK[owner.role] >= ROLE_RANK.admin &&
        principal.role !== 'owner'
      ) {
        throw new AuthorizationError('INSUFFICIENT_SCOPE', 'Only an owner can create a token for another admin or owner', {
          subject: body.subject,
        });
      }
      const workspaces = body.workspaces ?? principal.workspaces;
      if (!principal.workspaces.includes('*')) {
        const outside = workspaces.filter((w) => w === '*' || !principal.workspaces.includes(w));
        if (outside.length > 0) {
          throw new AuthorizationError('WORKSPACE_FORBIDDEN', 'A new token cannot reach workspaces you cannot', {
            requested_workspaces: workspaces,
            allowed_workspaces: principal.workspaces,
          });
        }
      }

      const created = createPat(authStore, {
        label: body.label,
        subject: body.subject,
        scopes: body.scopes as Scope[],
        workspaces,
        taskPolicyId: body.task_policy_id,
        pinnedSnapshotId: body.pinned_snapshot_id,
        expiresInDays: body.expires_in_days,
        actorType: 'agent',
      });
      return c.json(created, 201);
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  app.delete('/admin/tokens/:id', (c) => {
    try {
      knowledge.policy.assertScope(getPrincipal(c), 'admin');
      const revoked = authStore.revokePat(c.req.param('id'));
      return c.json({ revoked });
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  // Outgoing webhooks and Slack channels (admins only). See docs/webhooks.md.
  const webhookBody = z.object({
    name: z.string().trim().min(1).max(80),
    kind: z.enum(['webhook', 'slack']),
    url: z.string().min(1).max(2048),
    events: z.array(ExtensionEventTypeSchema).min(1),
    workspaces: z.array(z.string().min(1).max(64)).min(1).default(['*']),
  });
  const asWebhookError = (err: unknown) => (err instanceof WebhookUrlError ? new ValidationError(err.message) : err);
  const deliveryView = (d: WebhookDelivery) => {
    const { payload, ...rest } = d;
    return { ...rest, event: JSON.parse(payload) as unknown };
  };

  app.get('/admin/webhooks', (c) => {
    try {
      knowledge.policy.assertScope(getPrincipal(c), 'admin');
      return c.json({
        webhooks: webhooks.list().map(webhookView),
        event_types: EXTENSION_EVENT_TYPES,
        allow_private_networks: config.webhooks.allowPrivateNetworks,
      });
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  app.post('/admin/webhooks', async (c) => {
    try {
      const principal = getPrincipal(c);
      knowledge.policy.assertScope(principal, 'admin');
      const body = webhookBody.parse(await c.req.json());
      const { webhook, signingSecret } = webhookDispatcher.create({ ...body, createdBy: principal.subject });
      return c.json({ webhook: webhookView(webhook), ...(signingSecret ? { signing_secret: signingSecret } : {}) }, 201);
    } catch (err) {
      return handleApiError(c, asWebhookError(err));
    }
  });

  app.patch('/admin/webhooks/:id', async (c) => {
    try {
      knowledge.policy.assertScope(getPrincipal(c), 'admin');
      const body = webhookBody.omit({ kind: true }).partial().extend({ enabled: z.boolean().optional() }).strict().parse(await c.req.json());
      const updated = webhookDispatcher.update(c.req.param('id'), body);
      if (!updated) throw new NotFoundError('No such webhook');
      return c.json({ webhook: webhookView(updated) });
    } catch (err) {
      return handleApiError(c, asWebhookError(err));
    }
  });

  app.delete('/admin/webhooks/:id', (c) => {
    try {
      knowledge.policy.assertScope(getPrincipal(c), 'admin');
      if (!webhooks.remove(c.req.param('id'))) throw new NotFoundError('No such webhook');
      return c.json({ deleted: true });
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  app.post('/admin/webhooks/:id/rotate-secret', (c) => {
    try {
      knowledge.policy.assertScope(getPrincipal(c), 'admin');
      const secret = webhookDispatcher.rotateSecret(c.req.param('id'));
      if (!secret) throw new NotFoundError('No such webhook, or it is a Slack channel (Slack links have no signing secret)');
      return c.json({ signing_secret: secret });
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  app.post('/admin/webhooks/:id/test', async (c) => {
    try {
      const principal = getPrincipal(c);
      knowledge.policy.assertScope(principal, 'admin');
      const delivery = await webhookDispatcher.sendTest(c.req.param('id'), principal);
      if (!delivery) throw new NotFoundError('No such webhook');
      return c.json({ delivery: deliveryView(delivery) });
    } catch (err) {
      return handleApiError(c, asWebhookError(err));
    }
  });

  app.get('/admin/webhooks/:id/deliveries', (c) => {
    try {
      knowledge.policy.assertScope(getPrincipal(c), 'admin');
      if (!webhooks.get(c.req.param('id'))) throw new NotFoundError('No such webhook');
      return c.json({ deliveries: webhooks.deliveries(c.req.param('id')).map(deliveryView) });
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  app.post('/admin/webhooks/:id/deliveries/:deliveryId/redeliver', async (c) => {
    try {
      knowledge.policy.assertScope(getPrincipal(c), 'admin');
      const d = webhooks.getDelivery(c.req.param('deliveryId'));
      if (!d || d.webhook_id !== c.req.param('id')) throw new NotFoundError('No such delivery');
      webhooks.redeliver(d.id);
      await webhookDispatcher.tick();
      return c.json({ delivery: deliveryView(webhooks.getDelivery(d.id)!) });
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  // OAuth clients created by an admin, for connectors that need a pre-registered confidential
  // client (client id + secret) instead of dynamic registration, such as Gemini Enterprise.
  const oauthEndpoints = () => ({
    mcp_url: `${config.baseUrl}/mcp`,
    authorization_url: `${config.baseUrl}/oauth/authorize`,
    token_url: `${config.baseUrl}/oauth/token`,
    // offline_access is ignored by Distral (refresh tokens are always issued) but some clients expect it.
    scopes: 'knowledge:read knowledge:write offline_access',
  });

  app.get('/admin/oauth-clients', (c) => {
    try {
      knowledge.policy.assertScope(getPrincipal(c), 'admin');
      return c.json({ clients: authStore.listClients(ADMIN_CLIENT_PREFIX), endpoints: oauthEndpoints() });
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  app.post('/admin/oauth-clients', async (c) => {
    try {
      knowledge.policy.assertScope(getPrincipal(c), 'admin');
      const body = z
        .object({
          client_name: z.string().trim().min(1).max(80),
          redirect_uris: z
            .array(
              z
                .string()
                .url()
                .refine(
                  (uri) => isAllowedRedirectUri(uri) && /^(https:|http:\/\/(localhost|127\.0\.0\.1|\[::1\])[:/])/.test(uri),
                  'Redirect URIs must use https (or http on localhost)',
                ),
            )
            .min(1)
            .max(10),
        })
        .parse(await c.req.json());

      const clientId = `${ADMIN_CLIENT_PREFIX}${randomUUID().replace(/-/g, '')}`;
      const clientSecret = randomBytes(32).toString('hex');
      const createdAt = new Date().toISOString();
      authStore.saveClient({
        client_id: clientId,
        client_secret_hash: hashToken(clientSecret),
        client_name: body.client_name,
        redirect_uris: body.redirect_uris,
        grant_types: ['authorization_code', 'refresh_token'],
        token_endpoint_auth_method: 'client_secret_post',
        created_at: createdAt,
      });
      return c.json(
        {
          client: {
            client_id: clientId,
            client_name: body.client_name,
            redirect_uris: body.redirect_uris,
            grant_types: ['authorization_code', 'refresh_token'],
            token_endpoint_auth_method: 'client_secret_post',
            created_at: createdAt,
          },
          // Shown once. Only its hash is stored.
          client_secret: clientSecret,
          endpoints: oauthEndpoints(),
        },
        201,
      );
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  app.delete('/admin/oauth-clients/:id', (c) => {
    try {
      knowledge.policy.assertScope(getPrincipal(c), 'admin');
      const id = c.req.param('id');
      // Only admin-created clients can be removed here; dynamic and metadata clients are not managed.
      const deleted = id.startsWith(ADMIN_CLIENT_PREFIX) ? authStore.deleteClient(id) : false;
      return c.json({ deleted });
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  // Distral Connect: the admin switch for the relay behind mcp.distral.app.
  app.get('/admin/connect-relay', (c) => {
    try {
      knowledge.policy.assertScope(getPrincipal(c), 'admin');
      if (!deps.relayPolicy) return c.json({ error: 'NOT_AVAILABLE' }, 404);
      return c.json(deps.relayPolicy.describe());
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  app.put('/admin/connect-relay', async (c) => {
    try {
      const principal = getPrincipal(c);
      knowledge.policy.assertScope(principal, 'admin');
      if (!deps.relayPolicy) return c.json({ error: 'NOT_AVAILABLE' }, 404);
      const body = z.object({ mode: z.enum(['allow', 'deny']) }).parse(await c.req.json());
      const result = deps.relayPolicy.set(body.mode, principal.subject);
      return c.json({ ...deps.relayPolicy.describe(), ...result });
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  // Raw capture inspection for [S01] provenance drawer
  app.get('/raw/list', async (c) => {
    try {
      const files = await knowledge.listRawCaptures(getPrincipal(c));
      return c.json({ files });
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  app.get('/raw', async (c) => {
    try {
      const stored = await knowledge.readRawCapture(getPrincipal(c), c.req.query('path') ?? '');
      return c.json({
        raw_path: stored.rawPath,
        title: stored.title,
        raw: stored.raw,
        content_hash: stored.contentHash,
        revision: stored.revision,
        updated_at: stored.updatedAt,
      });
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  // Page comment threads: replies, edits, resolve, and 1-click Merge into Doc
  const threadWithNames = (thread: CommentThread) => {
    const names = createNameResolver(authStore);
    return {
      ...withAuthorNames(thread, names),
      replies: thread.replies.map((r) => withAuthorNames(r, names)),
    };
  };

  /** Where a thread on a proposed change lives: the proposal's target page and workspace. */
  const proposalThreadTarget = (principal: AuthPrincipal, proposalId: string) => {
    const proposal = proposals.getProposal(principal, proposalId);
    return { proposal_id: proposal.id, page_path: proposal.target_path, workspace: proposal.workspace };
  };

  app.get('/comments', (c) => {
    try {
      const page_path = c.req.query('path') ?? '';
      const rawStatus = c.req.query('status');
      const status = rawStatus
        ? z.enum(['open', 'resolved', 'merged']).parse(rawStatus)
        : undefined;
      const proposal_id = c.req.query('proposal') || undefined;
      const list = comments.listComments(getPrincipal(c), { page_path, status, proposal_id });
      return c.json({ comments: list.map(threadWithNames) });
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  app.get('/comments/:id', (c) => {
    try {
      return c.json({ thread: threadWithNames(comments.getThread(getPrincipal(c), c.req.param('id'))) });
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  app.post('/comments', async (c) => {
    try {
      const body = z
        .object({
          page_path: z.string().min(1).optional(),
          parent_id: z.string().min(1).optional(),
          proposal_id: z.string().min(1).optional(),
          section_heading: z.string().optional(),
          quote_text: z.string().max(2000).optional(),
          body: z.string().min(1).max(COMMENT_BODY_MAX),
          suggested_markdown: z.string().max(15000).optional(),
        })
        .refine((b) => b.page_path || b.parent_id || b.proposal_id, {
          message: 'page_path, parent_id or proposal_id is required',
        })
        .parse(await c.req.json());

      const principal = getPrincipal(c);
      const comment = await comments.createComment(principal, {
        ...body,
        ...(body.proposal_id && !body.parent_id ? proposalThreadTarget(principal, body.proposal_id) : {}),
      });
      return c.json({ comment: withAuthorNames(comment, createNameResolver(authStore)) }, 201);
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  app.patch('/comments/:id', async (c) => {
    try {
      const body = z
        .object({
          body: z.string().min(1).max(COMMENT_BODY_MAX).optional(),
          suggested_markdown: z.string().max(15000).optional(),
        })
        .parse(await c.req.json());
      const comment = comments.editComment(getPrincipal(c), { comment_id: c.req.param('id'), ...body });
      return c.json({ comment: withAuthorNames(comment, createNameResolver(authStore)) });
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  app.post('/comments/:id/resolve', async (c) => {
    try {
      const principal = getPrincipal(c);
      const comment_id = c.req.param('id');
      const body = z
        .object({
          action: z.enum(['resolve', 'reopen', 'merge']),
          expected_revision: z.string().optional(),
        })
        .parse(await c.req.json());

      const res = await comments.resolveComment(principal, {
        comment_id,
        action: body.action,
        expected_revision: body.expected_revision,
        actor: principal.subject,
        client: clientLabel(getPrincipal(c)),
      });
      return c.json({ ...res, comment: withAuthorNames(res.comment, createNameResolver(authStore)) });
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  app.delete('/comments/:id', (c) => {
    try {
      const deleted = comments.deleteComment(getPrincipal(c), c.req.param('id'));
      return c.json({ deleted });
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  // People and agents who can be @mentioned, for the comment box's suggestions.
  app.get('/people', (c) => {
    try {
      const principal = getPrincipal(c);
      knowledge.policy.assertScope(principal, 'knowledge:read');
      const workspace = c.req.query('workspace') || undefined;
      const people = mentionDirectory(authStore)
        // Only those who could read a page in this workspace: mentioning anyone else tells nobody.
        .filter((t) => !workspace || t.workspaces.includes('*') || t.workspaces.includes(workspace))
        .map(({ kind, handle, name }) => ({ kind, handle, name }));
      return c.json({ people });
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  // Names for the sign-ins that pages and history record. Only answers for the ones asked about,
  // so it can't be used to list who has an account.
  app.get('/people/names', (c) => {
    try {
      knowledge.policy.assertScope(getPrincipal(c), 'knowledge:read');
      const names: Record<string, string> = {};
      for (const id of (c.req.queries('id') ?? []).slice(0, 50)) {
        const name = authStore.users.findBySubject(id)?.display_name;
        if (name) names[id] = name;
      }
      return c.json({ names });
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  // Page watching: whether you watch a page, and turning it on or off.
  app.get('/watch', async (c) => {
    try {
      const principal = getPrincipal(c);
      const page = await knowledge.readPage(principal, { page_path: c.req.query('path') ?? '' });
      const watch = watches.get(recipientFor(principal), page.page_path);
      return c.json({
        page_path: page.page_path,
        watching: Boolean(watch && !watch.muted),
        reason: watch && !watch.muted ? watch.reason : null,
        watchers: watches.watchers(page.page_path).length,
      });
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  app.put('/watch', async (c) => {
    try {
      const principal = getPrincipal(c);
      const body = z.object({ page_path: z.string().min(1), watching: z.boolean() }).parse(await c.req.json());
      const page = await knowledge.readPage(principal, { page_path: body.page_path });
      const me = recipientFor(principal);
      if (body.watching) watches.watch(me, page.page_path, page.frontmatter.workspace);
      else watches.unwatch(me, page.page_path, page.frontmatter.workspace);
      return c.json({
        page_path: page.page_path,
        watching: body.watching,
        reason: body.watching ? 'manual' : null,
        watchers: watches.watchers(page.page_path).length,
      });
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  app.get('/watches', (c) => {
    try {
      const principal = getPrincipal(c);
      knowledge.policy.assertScope(principal, 'knowledge:read');
      const canRead = (ws: string) => principal.workspaces.includes('*') || principal.workspaces.includes(ws);
      return c.json({ watches: watches.watchedBy(recipientFor(principal)).filter((w) => canRead(w.workspace)) });
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  // In-app notifications for whoever is signed in.
  const notificationReader = (principal: AuthPrincipal) => ({
    recipients: [recipientFor(principal)],
    canRead: (ws: string) => principal.workspaces.includes('*') || principal.workspaces.includes(ws),
  });
  const notificationWithNames = (n: Notification, names: NameResolver) => ({
    ...n,
    actor_name: names.userName(n.actor),
    actor_client_name: n.actor_client ? names.clientName(n.actor_client) : null,
  });

  app.get('/notifications', (c) => {
    try {
      const principal = getPrincipal(c);
      knowledge.policy.assertScope(principal, 'knowledge:read');
      const { recipients, canRead } = notificationReader(principal);
      const limit = limitParam(c, 30);
      const list = notifications.list(recipients, {
        unreadOnly: c.req.query('unread') === '1' || c.req.query('unread') === 'true',
        limit: Number.isFinite(limit) ? limit : 30,
        before: c.req.query('before') || undefined,
        canRead,
      });
      const names = createNameResolver(authStore);
      return c.json({
        notifications: list.map((n) => notificationWithNames(n, names)),
        unread_count: notifications.unreadCount(recipients, canRead),
      });
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  // Email settings for whoever is signed in. Agents have no email.
  const emailSettings = (principal: AuthPrincipal) => {
    const user = principal.actorType === 'agent' ? null : authStore.users.findBySubject(principal.subject);
    return {
      email_enabled: emailNotifier.transport.enabled,
      transport: emailNotifier.transport.kind,
      email: user?.email ?? null,
      prefs: emails.prefs(recipientFor(principal)),
      digest_hour_utc: config.email.digestHourUtc,
    };
  };

  app.get('/notifications/preferences', (c) => {
    try {
      const principal = getPrincipal(c);
      knowledge.policy.assertScope(principal, 'knowledge:read');
      return c.json(emailSettings(principal));
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  app.put('/notifications/preferences', async (c) => {
    try {
      const principal = getPrincipal(c);
      knowledge.policy.assertScope(principal, 'knowledge:read');
      const mode = z.enum(['instant', 'digest', 'off']);
      const body = z
        .object(Object.fromEntries(EMAIL_CATEGORIES.map((k) => [k, mode.optional()])) as Record<
          (typeof EMAIL_CATEGORIES)[number],
          z.ZodOptional<typeof mode>
        >)
        .strict()
        .parse(await c.req.json());
      emails.setPrefs(recipientFor(principal), body);
      return c.json(emailSettings(principal));
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  // Sends your own unread notifications now (or says there are none), to check email works.
  app.post('/notifications/test-email', async (c) => {
    try {
      const principal = getPrincipal(c);
      knowledge.policy.assertScope(principal, 'knowledge:read');
      const settings = emailSettings(principal);
      if (!settings.email_enabled) throw new ValidationError('Email is off on this server (EMAIL_TRANSPORT=none).');
      if (!settings.email) throw new ValidationError('Your account has no email address.');
      const sent = await emailNotifier.sendTest(recipientFor(principal));
      return c.json({ sent, to: settings.email, transport: settings.transport });
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  app.get('/notifications/unread-count', (c) => {
    try {
      const principal = getPrincipal(c);
      knowledge.policy.assertScope(principal, 'knowledge:read');
      const { recipients, canRead } = notificationReader(principal);
      return c.json({ unread_count: notifications.unreadCount(recipients, canRead) });
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  app.post('/notifications/read', async (c) => {
    try {
      const principal = getPrincipal(c);
      knowledge.policy.assertScope(principal, 'knowledge:read');
      const body = z
        .object({ ids: z.array(z.string().min(1)).max(500).optional(), all: z.boolean().optional() })
        .refine((b) => b.all || (b.ids && b.ids.length > 0), { message: 'Send ids or all: true' })
        .parse(await c.req.json());
      const { recipients, canRead } = notificationReader(principal);
      const marked = notifications.markRead(recipients, body.all ? 'all' : body.ids!);
      return c.json({ marked, unread_count: notifications.unreadCount(recipients, canRead) });
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  // Whole-export imports from other tools: create, upload in parts, dry run, run. See docs/importing.md.
  const importSessions = () => {
    if (!deps.imports) throw new NotFoundError('Imports are not available on this server');
    return deps.imports;
  };

  app.get('/import/sources', (c) => {
    const principal = getPrincipal(c);
    // Importers from extensions, for the workspaces this person can reach. `workspaces` says where
    // each one may be used; `*` means everywhere.
    const fromExtensions = deps.extensions
      ? listExtensionImporters(deps.extensions)
          .filter(
            (s) =>
              s.workspaces.includes('*') ||
              principal.workspaces.includes('*') ||
              s.workspaces.some((w) => principal.workspaces.includes(w)),
          )
          .map((s) => ({ id: s.id, label: s.label, hint: s.hint, extension_id: s.extension_id, workspaces: s.workspaces }))
      : [];
    return c.json({
      sources: [...importers.IMPORT_SOURCES.map((s) => ({ id: s.id, label: s.label, hint: s.hint })), ...fromExtensions],
      max_bytes: deps.imports?.maxBytes ?? 0,
      chunk_bytes: importers.IMPORT_CHUNK_BYTES,
    });
  });

  app.post('/import/sessions', async (c) => {
    try {
      const body = z
        .object({
          workspace: z.string().min(1).max(64),
          source: z.string().min(1).max(200).default('auto'),
          folder: z.string().max(120).optional(),
          filename: z.string().min(1).max(300),
          size: z.number().int().positive(),
        })
        .parse(await c.req.json());
      if (
        body.source !== 'auto' &&
        !importers.findImportSource(body.source, importSessions().extraSources(body.workspace, getPrincipal(c)))
      ) {
        throw new ValidationError(`Unknown import source "${body.source}"`);
      }
      return c.json(await importSessions().create(getPrincipal(c), body), 201);
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  // Fetches pages from Notion or Confluence with the person's token. The token is used for this fetch only.
  app.post('/import/fetch', async (c) => {
    try {
      const target = { workspace: z.string().min(1).max(64), folder: z.string().max(120).optional(), token: z.string().min(1).max(500) };
      const body = z
        .discriminatedUnion('provider', [
          z.object({ provider: z.literal('notion'), ...target }),
          z.object({
            provider: z.literal('confluence'),
            ...target,
            site_url: z.string().min(1).max(300),
            email: z.string().min(3).max(320),
            space_key: z.string().min(1).max(255),
          }),
        ])
        .parse(await c.req.json());
      const input: importers.ApiImportInput =
        body.provider === 'notion'
          ? { provider: 'notion', workspace: body.workspace, token: body.token, ...(body.folder ? { folder: body.folder } : {}) }
          : {
              provider: 'confluence',
              workspace: body.workspace,
              token: body.token,
              siteUrl: body.site_url,
              email: body.email,
              spaceKey: body.space_key,
              ...(body.folder ? { folder: body.folder } : {}),
            };
      return c.json(await importSessions().fetchFromApi(getPrincipal(c), input), 202);
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  app.get('/import/sessions/:id', async (c) => {
    try {
      return c.json(await importSessions().get(getPrincipal(c), c.req.param('id')));
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  app.put('/import/sessions/:id/upload', async (c) => {
    try {
      const offset = Number.parseInt(c.req.query('offset') ?? '', 10);
      if (!Number.isInteger(offset) || offset < 0) throw new ValidationError('offset must be the byte the part starts at');
      const data = Buffer.from(await c.req.arrayBuffer());
      return c.json(await importSessions().appendUpload(getPrincipal(c), c.req.param('id'), offset, data));
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  app.post('/import/sessions/:id/plan', async (c) => {
    try {
      return c.json(await importSessions().plan(getPrincipal(c), c.req.param('id')));
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  app.post('/import/sessions/:id/run', async (c) => {
    try {
      return c.json(await importSessions().start(getPrincipal(c), c.req.param('id')), 202);
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  app.delete('/import/sessions/:id', async (c) => {
    try {
      await importSessions().cancel(getPrincipal(c), c.req.param('id'));
      return c.json({ deleted: true });
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  // Confluence / Notion / Markdown Import & 60-Second Triage
  app.post('/import/analyze', async (c) => {
    try {
      const principal = getPrincipal(c);
      const body = z
        .object({
          workspace: z.string().min(1).default('default'),
          documents: z
            .array(
              z.object({
                filename: z.string().min(1),
                content: z.string().min(1),
                format: z.enum(['auto', 'markdown', 'html']).optional(),
              }),
            )
            .min(1)
            .max(50),
        })
        .parse(await c.req.json());

      knowledge.policy.assertScope(principal, 'knowledge:read');
      knowledge.policy.assertWorkspaceAccess(principal, body.workspace);

      const items = await analyzeImportDocuments({
        proposals,
        principal,
        workspace: body.workspace,
        documents: body.documents,
      });
      return c.json({ items });
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  app.post('/import/execute', async (c) => {
    try {
      const principal = getPrincipal(c);
      knowledge.policy.assertScope(principal, 'knowledge:write');

      const body = z
        .object({
          workspace: z.string().min(1).default('default'),
          items: z
            .array(
              z.object({
                title: z.string().min(1).max(200),
                markdown: z.string().min(1),
                action: z.enum(['active_canon', 'synthesize', 'archive', 'skip']),
                target_path: z.string().min(1),
                page_type: PageTypeSchema.optional(),
                tags: z.array(z.string().min(1)).optional(),
              }),
            )
            .min(1)
            .max(50),
        })
        .parse(await c.req.json());

      knowledge.policy.assertWorkspaceWrite(principal, body.workspace);

      const created: string[] = [];
      const proposalsCreated: string[] = [];
      const archived: string[] = [];
      let skipped = 0;

      for (const item of body.items) {
        if (item.action === 'skip') {
          skipped += 1;
          continue;
        }

        const normalizedTarget = normalizeWikiPath(item.target_path);

        if (item.action === 'synthesize') {
          const proposal = await proposals.proposeChange(principal, {
            operation: 'update',
            page_path: normalizedTarget,
            title: item.title,
            workspace: body.workspace,
            page_type: item.page_type,
            tags: item.tags,
            content_markdown: item.markdown,
            change_summary: `Synthesize imported "${item.title}" into canonical page`,
            actor: principal.subject,
            client: clientLabel(getPrincipal(c)),
            authorization_basis: {
              mode: 'user_directed',
              user_intent_summary: `Queued import synthesis for ${item.title}`,
            },
          });
          proposalsCreated.push(proposal.id);
          continue;
        }

        let exists = false;
        try {
          await knowledge.store.readPageFile(normalizedTarget);
          exists = true;
        } catch {
          exists = false;
        }

        if (exists) {
          const proposal = await proposals.proposeChange(principal, {
            operation: 'update',
            page_path: normalizedTarget,
            title: item.title,
            workspace: body.workspace,
            page_type: item.page_type,
            tags: item.tags,
            content_markdown: item.markdown,
            change_summary: `Import collision queued for review (${item.title})`,
            actor: principal.subject,
            client: clientLabel(getPrincipal(c)),
            authorization_basis: {
              mode: 'user_directed',
              user_intent_summary: `Queued import update for existing path ${normalizedTarget}`,
            },
          });
          proposalsCreated.push(proposal.id);
          continue;
        }

        const res = await knowledge.createPage(principal, {
          page_path: normalizedTarget,
          title: item.title,
          workspace: body.workspace,
          page_type: item.page_type ?? 'note',
          status: item.action === 'archive' ? 'archived' : 'active',
          tags: item.tags ?? ['imported'],
          content_markdown: item.markdown,
          actor: principal.subject,
          client: clientLabel(getPrincipal(c)),
          change_summary:
            item.action === 'archive'
              ? `Archived legacy import "${item.title}"`
              : `Imported "${item.title}" into Active Canon`,
          authorization_basis: {
            mode: 'user_directed',
            user_intent_summary: `Triage import (${item.action}) for ${normalizedTarget}`,
          },
        });

        if (item.action === 'archive') {
          archived.push(res.page_path);
        } else {
          created.push(res.page_path);
        }
      }

      return c.json({
        created,
        proposals_created: proposalsCreated,
        archived,
        skipped,
      });
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  app.post('/brainstorm/capture', async (c) => {
    try {
      const principal = getPrincipal(c);
      const rawBody = (await c.req.json()) as Record<string, unknown>;
      if (!rawBody || typeof rawBody !== 'object' || Array.isArray(rawBody)) {
        return c.json({ code: 'VALIDATION_ERROR', message: 'Request body must be a JSON object.' }, 400);
      }
      const payload = {
        source_client: 'web',
        authorization_basis: {
          mode: 'user_directed',
          user_intent_summary: 'Web/PWA voice brainstorm capture',
        },
        ...rawBody,
      };
      const result = await captureBrainstorm(
        {
          knowledge,
          proposals,
          router: { suggest: (p, i) => proposals.suggestRoute(p, i) },
        },
        principal,
        payload,
      );
      return c.json(result, result.action_taken === 'proposed' ? 202 : 201);
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  app.get('/page/actions', async (c) => {
    try {
      const principal = getPrincipal(c);
      const pagePath = c.req.query('path')?.trim() || undefined;
      const pageId = c.req.query('page_id')?.trim() || undefined;
      const includeOpenQuestions = c.req.query('include_open_questions') === 'true';
      const result = await extractPageActions({ knowledge }, principal, {
        page_path: pagePath,
        page_id: pageId,
        include_open_questions: includeOpenQuestions,
      });
      return c.json(result);
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  if (deps.extensions) {
    app.route(
      '/',
      createExtensionRoutes({
        registry: deps.extensions,
        ...(deps.extensionEvents ? { events: deps.extensionEvents } : {}),
        knowledge,
        extensionsDir: config.extensionsDir,
        ...(deps.extensionCaller ? { caller: deps.extensionCaller } : {}),
        directoryUrls: config.extensionDirectoryUrls,
        getPrincipal,
        handleApiError,
      }),
    );
  }

  if (
    deps.reconciliation &&
    deps.ingestion &&
    deps.reconciliationPipeline &&
    deps.knowledgeExplainer &&
    deps.reconciliationGovernance &&
    deps.knowledgeProjector
  ) {
    app.route(
      '/reconciliation',
      createReconciliationRoutes({
        knowledge,
        reconciliation: deps.reconciliation,
        ingestion: deps.ingestion,
        reconciliationPipeline: deps.reconciliationPipeline,
        knowledgeExplainer: deps.knowledgeExplainer,
        reconciliationGovernance: deps.reconciliationGovernance,
        knowledgeProjector: deps.knowledgeProjector,
        getPrincipal,
        handleApiError,
      }),
    );
  }

  if (deps.extraAuthedRoutes && deps.auditStore && deps.stateDb) {
    deps.extraAuthedRoutes({
      api: app,
      getPrincipal,
      config,
      authStore,
      knowledge,
      proposals,
      auditStore: deps.auditStore,
      features: deps.features ?? COMMUNITY_FEATURES,
      stateDb: deps.stateDb,
    });
  }

  return app;
}
