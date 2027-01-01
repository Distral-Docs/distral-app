import fs from 'node:fs';
import type { DatabaseSync } from 'node:sqlite';
import { COMMUNITY_FEATURES, DistralError, type AuthPrincipal, type FeatureSet } from '@distral/shared';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Hono, type Context } from 'hono';
import {
  AuditStore,
  CommentService,
  EvidenceBlobStore,
  ExtensionCaller,
  ExtensionEventDispatcher,
  extensionImportSources,
  extensionBlockOrigins,
  ExtensionRegistry,
  GitKnowledgeStore,
  IngestionService,
  KnowledgeExplainer,
  KnowledgeProjector,
  KnowledgeService,
  LlmAssistProvider,
  EmailStore,
  WebhookStore,
  NotificationStore,
  PageShareService,
  PublicDocsService,
  ReviewStore,
  type PageAccessHook,
  WatchStore,
  ProposalService,
  ReconciliationGovernanceService,
  ReconciliationPipeline,
  ReconciliationStore,
  SqliteSearchIndex,
  importLegacyStateFromIndex,
  importers,
  openStateDb,
} from '@distral/core';
import type { ServerConfig } from './config.js';
import { featuresFor } from './features.js';
import { DISTRAL_COMMIT, DISTRAL_VERSION } from './version.js';
import { AuthStore } from './auth/store.js';
import { LocalCredentials } from './auth/local-credentials.js';
import { MemberAccounts } from './auth/member-accounts.js';
import { OidcBridge } from './auth/oidc.js';
import { ClientMetadataResolver, type ClientMetadataFetcher } from './auth/client-metadata.js';
import { createOAuthRoutes } from './auth/routes.js';
import { ensureLocalAdminUser } from './auth/users.js';
import { wireCommentNotifications, wirePageWatching, wireProposalReviews } from './collaboration.js';
import { EmailNotifier } from './email/notifier.js';
import { EventSource } from './events/source.js';
import { WebhookDispatcher } from './webhooks/dispatcher.js';
import type { safePost } from './webhooks/safe-post.js';
import { createEmailTransport, type EmailTransport } from './email/transport.js';
import {
  BASELINE_SECURITY_HEADERS,
  ROBOTS_TXT,
  SEARCH_ENGINE_HEADERS,
  buildWebCsp,
  inlineScriptHashes,
  webStaticSecurityHeaders,
} from './web/security-headers.js';
import { createBearerAuthMiddleware } from './auth/middleware.js';
import { ConnectRelayPolicy } from './auth/connect-relay.js';
import { createPat, mintExtensionToken } from './auth/tokens.js';
import { createMcpHandler } from './mcp/handler.js';
import { createWebApiRoutes, createWebSignInCompleter } from './web/api-routes.js';
import {
  GitHubAppClient,
  parseGitHubWebhookPayload,
  verifyGitHubSignature,
} from './github/client.js';
import { GITHUB_SYNC_COMMENT_MARKER, GitHubSyncService } from './github/sync-service.js';
import { GitLabClient, parseGitLabWebhookPayload, verifyGitLabToken } from './sync/gitlab.js';
import { PageEventBus } from './live/events.js';
import { PresenceHub } from './live/presence.js';
import { LiveDocRegistry } from './live/doc-room.js';
import { createShareRoutes } from './web/share-routes.js';
import { createPublicDocsRoutes } from './web/public-docs-routes.js';
import { applyBodyLimits } from './limits.js';
import { createFailedSignInCounter } from './auth/rate-limit.js';
import { DistralMetrics } from './observability/metrics.js';
import { observabilityMiddleware, registerMetricsRoute, registerReadyRoute } from './observability/http.js';
import { withSpan } from './observability/tracing.js';
import { logger } from './observability/logger.js';

export interface DistralAppInstance {
  app: Hono;
  config: ServerConfig;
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
  githubSync: GitHubSyncService;
  events: EventSource;
  shares: PageShareService;
  publicDocs: PublicDocsService;
  reconciliation: ReconciliationStore;
  ingestion: IngestionService;
  reconciliationPipeline: ReconciliationPipeline;
  knowledgeExplainer: KnowledgeExplainer;
  reconciliationGovernance: ReconciliationGovernanceService;
  knowledgeProjector: KnowledgeProjector;
  assist: LlmAssistProvider;
  authStore: AuthStore;
  localCredentials: LocalCredentials;
  searchIndex: SqliteSearchIndex;
  metrics: DistralMetrics;
  features: FeatureSet;
  extensions: ExtensionRegistry;
  extensionEvents: ExtensionEventDispatcher;
  /** Every committed page change (web, MCP, proposals, imports). Subscribe to react to writes. */
  pageEvents: PageEventBus;
  /** Who has each page open right now. */
  presence: PresenceHub;
  /** Pages open for live editing. */
  liveDocs: LiveDocRegistry;
  close(): void;
}

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.woff2': 'font/woff2',
};

/**
 * Points the web app at its base path. The web build uses relative URLs, so the same build works
 * at the root of a host and under a prefix such as /w/acme: `<base href>` decides where its
 * scripts, icons, manifest and service worker load from, and the meta tag tells the app which part
 * of the address is the prefix. The service worker precaches what this returns, so offline pages
 * get the same base. With `baseUrl` (BASE_URL) it also learns the server's public address, which
 * it shows people to pass on: the address bar can hold another one, such as localhost.
 */
export function prepareIndexHtml(html: string, basePath: string, baseUrl?: string): string {
  const tags = `<base href="${basePath}/" />\n    <meta name="distral-base-path" content="${basePath}" />${
    baseUrl ? `\n    <meta name="distral-public-url" content="${new URL(baseUrl).origin}${basePath}" />` : ''
  }`;
  return html.replace(/<head>/i, `<head>\n    ${tags}`);
}

/** A file's bytes, or null when the path is missing or is not a regular file. */
function readStaticFile(filePath: string): Buffer | null {
  let fd: number;
  try {
    fd = fs.openSync(filePath, 'r');
  } catch {
    return null;
  }
  try {
    // Checked on the opened file itself, so it is the same file that gets read.
    return fs.fstatSync(fd).isFile() ? fs.readFileSync(fd) : null;
  } finally {
    fs.closeSync(fd);
  }
}

function resolveWebDistDir(configured?: string): string | null {
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    configured,
    path.resolve(__dirname, '../../web/dist'),
    path.resolve(__dirname, '../../../apps/web/dist'),
    path.resolve(process.cwd(), 'apps/web/dist'),
  ].filter((c): c is string => Boolean(c));

  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, 'index.html'))) {
      return dir;
    }
  }
  return null;
}

export interface DistralAppOptions {
  /** Replaces the HTTPS fetch of client metadata documents (tests). */
  clientMetadataFetcher?: ClientMetadataFetcher;
  /** Replaces the upstream OIDC provider (tests). */
  oidcBridge?: Pick<OidcBridge, 'buildAuthorizationUrl' | 'exchangeCode'> & Partial<Pick<OidcBridge, 'buildLogoutUrl' | 'verifySyncToken' | 'syncMember' | 'emailsInvites'>>;
  /** Replaces the GitHub App API client for self-hosted /webhooks/github (tests). */
  githubAppClient?: GitHubAppClient;
  /** Replaces the GitLab API client for /webhooks/gitlab (tests). */
  gitlabClient?: GitLabClient;
  /**
   * The edition and paid features to run with. Left out, `featuresFor` works
   * them out: a Cloud workspace gets Cloud's, every other server Community's.
   * An Enterprise build passes the set its license allows.
   */
  features?: FeatureSet;
  /** Interval for SSE keepalive comments on listening GET /mcp streams (tests shorten it). */
  mcpSseKeepaliveMs?: number;
  /** Replaces the transport EMAIL_TRANSPORT picks (tests pass a MemoryTransport). */
  emailTransport?: EmailTransport;
  /** Interval for SSE keepalive comments on /api/live streams (tests shorten it). */
  liveKeepaliveMs?: number;
  /** Replaces the HTTP POST outgoing webhooks make (tests). */
  webhookPost?: typeof safePost;
  /** How imports reach Notion and Confluence (tests answer for them). */
  importFetch?: importers.FetchLike;
  /** Optional Apache-2.0 hook for fine-grained per-path page ACLs (used by commercial ee/ packages). */
  pageAccessHook?: PageAccessHook;
  /** Optional commercial SSO enforcement policy flags. */
  ssoEnforcement?: { blockPasswordLogin?: boolean; blockNonAdminPatCreation?: boolean };
  /** Optional routes mounted before the SPA catch-all outside web session auth (e.g. SCIM, SAML ACS). */
  extraPublicRoutes?: (ctx: {
    app: Hono;
    config: ServerConfig;
    authStore: AuthStore;
    knowledge: KnowledgeService;
    proposals: ProposalService;
    auditStore: AuditStore;
    features: FeatureSet;
    stateDb: DatabaseSync;
  }) => void;
  /** Optional routes mounted inside `/api` after session/PAT auth. */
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
}

export async function createDistralApp(
  config: ServerConfig,
  options: DistralAppOptions = {},
): Promise<DistralAppInstance> {
  const features = options.features ?? featuresFor(config);
  const gitStore = new GitKnowledgeStore(config.repoDir);
  const searchIndex = new SqliteSearchIndex(config.indexDbPath);
  // The search index is rebuildable from Git; the audit log, proposals and
  // comments are not, so they live in their own database.
  const stateDb = openStateDb(config.stateDbPath);
  const metrics = new DistralMetrics({
    version: DISTRAL_VERSION,
    commit: DISTRAL_COMMIT,
    indexDb: searchIndex.db,
    indexDbPath: config.indexDbPath,
  });
  gitStore.onWriteLockWait = (seconds) => metrics.writeLockWait.observe(seconds);
  // One trace span per Git commit.
  const commitFilesAtomic = gitStore.commitFilesAtomic.bind(gitStore);
  // Every page write lands here, so this is where live viewers and editors hear about it.
  const pageEvents = new PageEventBus();
  const presence = new PresenceHub();
  gitStore.commitFilesAtomic = async (writes, meta) => {
    const headBefore = meta.pageIds.length > 0 ? await gitStore.getHeadSha().catch(() => null) : null;
    const result = await withSpan('git.commit', { 'distral.operation': meta.operation }, () =>
      commitFilesAtomic(writes, meta),
    );
    // A write that changed nothing returns the old head; nobody needs to hear about it.
    if (meta.pageIds.length > 0 && result.commitSha !== headBefore) {
      pageEvents.emit({
        page_ids: [...meta.pageIds],
        operation: meta.operation,
        actor: meta.actor,
        client: meta.client,
        ...(meta.subject ? { subject: meta.subject } : {}),
        revision: result.commitSha,
        changed_files: result.changedFiles,
        summary: meta.summary,
        at: new Date().toISOString(),
      });
    }
    return result;
  };
  const auditStore = new AuditStore(stateDb);
  const knowledge = new KnowledgeService({
    store: gitStore,
    index: searchIndex,
    audit: auditStore,
    assetStagingDir: path.join(config.dataDir, 'asset-staging'),
    publicBaseUrl: config.baseUrl,
  });
  await knowledge.init();
  if (options.pageAccessHook) {
    knowledge.policy.setPageAccessHook(options.pageAccessHook);
  }

  // Live documents load pages as the server itself: who may open one is checked per request.
  const liveReader: AuthPrincipal = {
    subject: 'distral-live',
    clientId: 'distral-live',
    scopes: ['knowledge:read'],
    workspaces: ['*'],
    authType: 'pat',
    actorType: 'agent',
  };
  const liveDocs = new LiveDocRegistry(path.join(config.dataDir, 'live', 'docs'), {
    load: async (pageId) => {
      try {
        const page = await knowledge.readPage(liveReader, { page_id: pageId });
        return { ...page, workspace: page.frontmatter.workspace };
      } catch (err) {
        if (err instanceof DistralError && err.httpStatus === 404) return null;
        throw err;
      }
    },
  });
  metrics.watchLive({ connections: () => presence.connectionCount, rooms: () => liveDocs.roomCount });
  pageEvents.subscribe((event) => {
    for (const pageId of event.page_ids) {
      void liveDocs
        .onPageCommitted(pageId, event.operation)
        .catch((err) => logger.warn('live document could not follow a commit', { err, page_id: pageId }));
    }
  });

  const assist = new LlmAssistProvider(config.llmAssist);
  const proposals = new ProposalService({
    db: stateDb,
    knowledge,
    assist,
  });
  proposals.init();

  const comments = new CommentService({
    db: stateDb,
    knowledge,
  });
  comments.init();
  comments.onEvent(({ comment }) => {
    // A thread on a proposed change shows with the proposal, not on the page.
    if (comment.proposal_id) return;
    const page = searchIndex.findPage(comment.page_path);
    if (!page) return;
    pageEvents.emitComment({
      page_id: page.page_id,
      thread_id: comment.parent_id ?? comment.id,
      at: new Date().toISOString(),
    });
  });

  const notifications = new NotificationStore(stateDb);
  notifications.init();
  knowledge.onPageMoved(({ from, to, workspace }) => notifications.followMovedPage(from, to, workspace));
  const watches = new WatchStore(stateDb);
  watches.init();
  knowledge.onPageMoved(({ from, to, workspace }) => watches.followMovedPage(from, to, workspace));
  const reviews = new ReviewStore(stateDb);
  reviews.init();
  const emails = new EmailStore(stateDb);
  emails.init();

  const shares = new PageShareService({ db: stateDb, knowledge });
  shares.init();
  const publicDocs = new PublicDocsService(knowledge, config.baseUrl);

  const imports = new importers.ImportSessionService({
    dir: path.join(config.dataDir, 'import-staging'),
    knowledge,
    maxBytes: config.importMaxBytes,
    // Importers from enabled extensions with import:files (registry and caller are set up below).
    extraSources: (workspace, principal) =>
      extensionImportSources(
        { registry: extensions, caller: extensionCaller, distralUrl: config.baseUrl, issueToken: (ext) => mintExtensionToken(config, ext) },
        workspace,
        principal,
      ),
    ...(options.importFetch ? { fetch: options.importFetch } : {}),
  });
  void imports.sweep().catch(() => undefined);

  const reconciliation = new ReconciliationStore({ db: stateDb });
  reconciliation.init();
  knowledge.onPageMoved(({ from, to }) => {
    reconciliation.followMovedPage(from, to);
  });
  const evidenceBlobs = new EvidenceBlobStore(path.join(config.dataDir, 'evidence'));
  const ingestion = new IngestionService({
    store: reconciliation,
    policy: knowledge.policy,
    audit: auditStore,
    blobs: evidenceBlobs,
  });
  const reconciliationPipeline = new ReconciliationPipeline({
    store: reconciliation,
    ingestion,
    policy: knowledge.policy,
    audit: auditStore,
  });
  const knowledgeExplainer = new KnowledgeExplainer({
    store: reconciliation,
    policy: knowledge.policy,
  });
  const reconciliationGovernance = new ReconciliationGovernanceService({
    store: reconciliation,
    policy: knowledge.policy,
    audit: auditStore,
  });
  const knowledgeProjector = new KnowledgeProjector({
    store: reconciliation,
    knowledge,
    audit: auditStore,
  });

  // Extensions never run in this process: the registry only records what an admin
  // enabled and granted. Manifests in EXTENSIONS_DIR are read at startup.
  const extensions = new ExtensionRegistry({
    db: stateDb,
    audit: auditStore,
    distralVersion: DISTRAL_VERSION,
    secretKeyMaterial: config.jwtSecret,
  });
  extensions.init();
  knowledge.setExtensionRegistry(extensions);
  const extensionCaller = new ExtensionCaller({ blockPrivateNetwork: config.extensionsBlockPrivateNetwork });
  // Events reach extensions through a queue in state.db, fed by the audit log.
  const extensionEvents = new ExtensionEventDispatcher({
    db: stateDb,
    registry: extensions,
    caller: extensionCaller,
    distralUrl: config.baseUrl,
    readPage: async (pagePath) => {
      const page = await gitStore.readPageFile(pagePath);
      return { title: page.frontmatter.title, markdown: page.body };
    },
    issueToken: (ext) => mintExtensionToken(config, ext),
  });
  extensionEvents.init();
  if (!config.readOnlyDemo) {
    extensionEvents.attach(auditStore);
    extensionEvents.start();
  }
  const extensionLoad = extensions.loadDirectory(config.extensionsDir);
  if (extensionLoad.loaded.length || extensionLoad.removed.length) {
    logger.info('extensions folder read', { loaded: extensionLoad.loaded, removed: extensionLoad.removed });
  }
  for (const problem of extensionLoad.problems) {
    logger.warn('extension manifest not loaded', { file: problem.file, issues: problem.issues });
  }

  const legacy = importLegacyStateFromIndex(stateDb, config.indexDbPath);
  if (legacy.imported) {
    logger.info("moved audit log, proposals and comments from index.db to state.db", { rows: legacy.rows });
  }

  const authStore = new AuthStore(config.authDbPath);
  authStore.init();
  const localCredentials = new LocalCredentials({ config, authStore });
  const memberAccounts = new MemberAccounts({ config, store: authStore, builtIn: localCredentials });
  wireCommentNotifications({ comments, notifications, authStore, watches, reviews });
  wirePageWatching({ audit: auditStore, watches, notifications, authStore });
  wireProposalReviews({ proposals, reviews, watches, notifications, authStore });
  const emailNotifier = new EmailNotifier({
    notifications,
    emails,
    authStore,
    transport: options.emailTransport ?? createEmailTransport(config.email),
    baseUrl: config.baseUrl,
    secret: config.jwtSecret,
    digestHourUtc: config.email.digestHourUtc,
    // Access was checked by workspace already; this only names the page in the email.
    pageTitle: async (path) => (await knowledge.store.readPageFile(path)).frontmatter.title || null,
  });
  if (!config.readOnlyDemo) emailNotifier.start();
  // One stream of page, comment and proposal events for outgoing webhooks and Slack.
  const webhooks = new WebhookStore(stateDb);
  webhooks.init();
  const githubSync = new GitHubSyncService({
    db: stateDb,
    knowledge,
    proposals,
    comments,
    assist,
    baseUrl: config.baseUrl,
    reconciliationPipeline,
  });
  githubSync.init();
  const githubAppClient =
    options.githubAppClient ??
    (config.githubApp
      ? new GitHubAppClient({
          appId: config.githubApp.appId,
          privateKeyPem: config.githubApp.privateKeyPem,
        })
      : undefined);
  const gitlabClient =
    options.gitlabClient ??
    (config.gitlab
      ? new GitLabClient({
          baseUrl: config.gitlab.baseUrl,
          accessToken: config.gitlab.accessToken,
        })
      : undefined);
  const events = new EventSource({
    audit: auditStore,
    comments,
    proposals,
    pageTitle: async (path) => (await knowledge.store.readPageFile(path)).frontmatter.title || null,
  });
  const webhookDispatcher = new WebhookDispatcher({
    store: webhooks,
    events,
    authStore,
    baseUrl: config.baseUrl,
    secret: config.jwtSecret,
    allowPrivate: config.webhooks.allowPrivateNetworks,
    paused: config.webhooks.paused,
    ...(options.webhookPost ? { post: options.webhookPost } : {}),
  });
  if (!config.readOnlyDemo && !config.webhooks.paused) webhookDispatcher.start();
  // In local mode the built-in admin account is the first owner (once claimed or configured).
  if (config.authMode === 'local' && !localCredentials.isSetupRequired()) {
    ensureLocalAdminUser(authStore, localCredentials.getUsername());
  }

  if (config.bootstrapPat) {
    createPat(authStore, {
      label: 'bootstrap-env',
      subject: localCredentials.getUsername(),
      scopes: ['knowledge:read', 'knowledge:write'],
      workspaces: ['*'],
      actorType: 'agent',
      rawTokenOverride: config.bootstrapPat,
    });
  }

  const oidcBridge = (options.oidcBridge as OidcBridge | undefined) ?? (config.oidc
    ? new OidcBridge({
        issuerUrl: config.oidc.issuerUrl,
        clientId: config.oidc.clientId,
        clientSecret: config.oidc.clientSecret,
        scopes: config.oidc.scopes,
        callbackUrl: `${config.baseUrl}/oauth/callback`,
        groupsClaim: config.oidc.groupsClaim,
        ...(config.oidc.roleClaim ? { roleClaim: config.oidc.roleClaim } : {}),
      })
    : undefined);

  // Every route lives under the base path (e.g. /w/acme on Distral Cloud). `root` answers at the
  // host's root and mounts `app` under the prefix; with no prefix they are the same app.
  const basePath = config.basePath;
  const root = new Hono();
  const app = basePath ? new Hono() : root;
  // First, so the request ID, access log and metrics cover everything below.
  app.use('*', observabilityMiddleware(metrics));
  app.use('*', async (c, next) => {
    await next();
    for (const [name, value] of Object.entries({ ...BASELINE_SECURITY_HEADERS, ...SEARCH_ENGINE_HEADERS })) {
      if (!c.res.headers.has(name)) c.res.headers.set(name, value);
    }
  });
  applyBodyLimits(app);
  const relayPolicy = new ConnectRelayPolicy(config, authStore);
  // One failed sign-in counter for the OAuth sign-in page and the web login.
  const failedSignIns = createFailedSignInCounter();

  app.get('/health', (c) =>
    c.json({
      status: 'ok',
      service: 'distral-docs',
      version: DISTRAL_VERSION,
      commit: DISTRAL_COMMIT,
      edition: features.edition,
      auth_mode: config.authMode,
      ...(config.readOnlyDemo ? { read_only_demo: true } : {}),
      mcp_endpoint: `${config.baseUrl}/mcp`,
      // Read by Distral Connect (mcp.distral.app) before it links to this server.
      connect_relay: relayPolicy.mode,
      llm_assist_enabled: assist.isEnabled(),
      data_dir: path.basename(config.dataDir),
    }),
  );

  app.get('/robots.txt', (c) => {
    c.header('cache-control', 'public, max-age=3600');
    return c.text(ROBOTS_TXT);
  });

  registerReadyRoute(app, {
    store: gitStore,
    databases: { index_db: searchIndex.db, state_db: stateDb, auth_db: authStore.db },
  });
  registerMetricsRoute(app, metrics, config.metrics);

  // ChatGPT app submission: OpenAI fetches this to prove we control the MCP
  // server's domain. It must return the token alone, as plain text.
  app.get('/.well-known/openai-apps-challenge', (c) => {
    if (!config.openaiAppsChallenge) return c.text('Not Found', 404);
    c.header('Cache-Control', 'no-store');
    return c.text(config.openaiAppsChallenge);
  });

  if (config.readOnlyDemo) {
    app.all('/oauth/*', (c) =>
      c.json(
        {
          code: 'READ_ONLY_DEMO',
          message: 'OAuth sign-in is disabled on this read-only demo instance. Connect directly to /mcp with no authentication.',
        },
        403,
      ),
    );
  } else {
    app.route(
      '/',
      createOAuthRoutes({
        config,
        store: authStore,
        localCredentials,
        memberAccounts,
        oidcBridge,
        failedPasswords: failedSignIns,
        clientMetadata: new ClientMetadataResolver(options.clientMetadataFetcher),
        completeWebSignIn: createWebSignInCompleter({ config, authStore, features }),
        features,
        relayPolicy,
        ssoEnforcement: options.ssoEnforcement,
      }),
    );
  }

  const bearerAuth = createBearerAuthMiddleware({
    config,
    store: authStore,
    relayPolicy,
    isExtensionEnabled: (id) => extensions.isEnabled(id),
  });
  app.use('/mcp', bearerAuth);
  app.use('/mcp/*', bearerAuth);
  app.route(
    '/mcp',
    createMcpHandler({
      baseUrl: config.baseUrl,
      knowledge,
      proposals,
      comments,
      notifications,
      reconciliation,
      ingestion,
      reconciliationPipeline,
      knowledgeExplainer,
      imports,
      readOnlyDemo: config.readOnlyDemo,
      metrics,
      extensions: {
        registry: extensions,
        caller: extensionCaller,
        issueToken: (ext) => mintExtensionToken(config, ext),
      },
      ...(options.mcpSseKeepaliveMs ? { sseKeepaliveMs: options.mcpSseKeepaliveMs } : {}),
    }),
  );

  app.route(
    '/api',
    createWebApiRoutes({
      config,
      authStore,
      localCredentials,
      memberAccounts,
      knowledge,
      proposals,
      comments,
      notifications,
      watches,
      reviews,
      emails,
      emailNotifier,
      webhooks,
      webhookDispatcher,
      assist,
      failedSignIns,
      features,
      relayPolicy,
      oidcBridge,
      githubSync,
      shares,
      imports,
      reconciliation,
      ingestion,
      reconciliationPipeline,
      knowledgeExplainer,
      reconciliationGovernance,
      knowledgeProjector,
      extensions,
      extensionEvents,
      extensionCaller,
      live: { presence, events: pageEvents, docs: liveDocs, ...(options.liveKeepaliveMs ? { keepaliveMs: options.liveKeepaliveMs } : {}) },
      ssoEnforcement: options.ssoEnforcement,
      auditStore,
      stateDb,
      extraAuthedRoutes: options.extraAuthedRoutes,
    }),
  );

  // Static Web/PWA reader assets (when apps/web is built)
  const webDistDir = resolveWebDistDir(config.webDistDir);
  const indexScriptHashes = webDistDir ? inlineScriptHashes(fs.readFileSync(path.join(webDistDir, 'index.html'), 'utf8')) : [];
  const staticSecurityHeaders = webDistDir ? webStaticSecurityHeaders(buildWebCsp(indexScriptHashes)) : null;
  const indexHtml = webDistDir
    ? prepareIndexHtml(fs.readFileSync(path.join(webDistDir, 'index.html'), 'utf8'), basePath, config.baseUrl)
    : null;
  const htmlResponse = (status: 200 | 404 = 200) =>
    new Response(indexHtml ?? '', {
      status,
      headers: {
        ...staticSecurityHeaders,
        // The app page may frame the editor blocks of enabled extensions, read per response so
        // enabling or removing one applies at the next page load.
        ...(staticSecurityHeaders
          ? webStaticSecurityHeaders(buildWebCsp(indexScriptHashes, extensionBlockOrigins(extensions)))
          : {}),
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-cache',
      },
    });

  // Public, read-only share links: one page each, no sign-in. Before the web app's catch-all.
  app.route('/s', createShareRoutes({ shares, ...(indexHtml ? { appHtml: htmlResponse } : {}) }));

  // Unauthenticated public documentation portal, /llms.txt, raw Markdown, and read-only /public/mcp.
  app.route('/', createPublicDocsRoutes({ publicDocs, knowledge, ...(indexHtml ? { appHtml: htmlResponse } : {}) }));

  options.extraPublicRoutes?.({
    app,
    config,
    authStore,
    knowledge,
    proposals,
    auditStore,
    features,
    stateDb,
  });

  // Self-hosted GitHub App webhook receiver (disabled in read-only demo or when unconfigured).
  if (!config.readOnlyDemo) {
    app.post('/webhooks/github', async (c) => {
      const webhookSecret = config.githubApp?.webhookSecret;
      if (!webhookSecret || !githubAppClient) {
        return c.json({ code: 'NOT_FOUND', message: 'GitHub App webhook is not configured.' }, 404);
      }
      const rawBody = await c.req.text();
      const signature = c.req.header('x-hub-signature-256');
      if (!verifyGitHubSignature(rawBody, signature, webhookSecret)) {
        return c.json({ code: 'UNAUTHORIZED', message: 'Invalid webhook signature.' }, 401);
      }
      const eventName = c.req.header('x-github-event') ?? '';
      if (eventName === 'ping') {
        return c.json({ ok: true, pong: true });
      }
      let payload: unknown;
      try {
        payload = JSON.parse(rawBody);
      } catch {
        return c.json({ code: 'VALIDATION_ERROR', message: 'Invalid JSON payload.' }, 400);
      }
      const parsed = parseGitHubWebhookPayload(eventName, payload);
      if (!parsed) {
        return c.json({ ok: true, ignored: true });
      }
      const deliveryId = c.req.header('x-github-delivery') || undefined;
      const files =
        parsed.kind === 'pull_request'
          ? await githubAppClient.getPullRequestFiles(
              parsed.installationId,
              parsed.owner,
              parsed.repoName,
              parsed.prNumber,
            )
          : await githubAppClient.getCompareFiles(
              parsed.installationId,
              parsed.owner,
              parsed.repoName,
              parsed.beforeSha,
              parsed.afterSha,
            );

      const syncPrincipal: AuthPrincipal = {
        subject: parsed.actor ? `github:${parsed.actor}` : 'github-app',
        clientId: 'github-app',
        scopes: ['knowledge:read', 'knowledge:write'],
        workspaces: ['*'],
        authType: 'oauth',
        actorType: 'agent',
        proposeOnly: true,
      };
      const result = await githubSync.handleEvent(syncPrincipal, {
        provider: 'github',
        delivery_id: deliveryId,
        event: parsed.kind,
        ...(parsed.kind === 'pull_request'
          ? {
              action: parsed.action,
              merged: parsed.merged,
              pr_number: parsed.prNumber,
              pr_title: parsed.prTitle,
              pr_url: parsed.prUrl || undefined,
              commit_sha: parsed.headSha,
            }
          : {
              commit_sha: parsed.afterSha,
              pr_title: parsed.commitTitle,
              commit_url: parsed.commitUrl,
            }),
        repo: parsed.repo,
        branch: parsed.branch,
        default_branch: parsed.defaultBranch,
        actor: parsed.actor,
        files,
      });

      if (result.mode === 'pr_check' && parsed.kind === 'pull_request') {
        await githubAppClient
          .createCheckRun(parsed.installationId, parsed.owner, parsed.repoName, {
            name: 'Distral Docs Sync',
            headSha: parsed.headSha,
            conclusion: result.affected.length > 0 ? 'neutral' : 'success',
            title: result.check_title ?? 'Distral Docs check complete',
            summary: result.check_summary_markdown ?? 'Checked changed files against canonical documentation.',
          })
          .catch((err) => logger.warn('github check run post failed', { repo: parsed.repo, err }));
        if (result.affected.length > 0 && result.pr_comment_markdown) {
          await githubAppClient
            .upsertPrComment(
              parsed.installationId,
              parsed.owner,
              parsed.repoName,
              parsed.prNumber,
              result.pr_comment_markdown,
              GITHUB_SYNC_COMMENT_MARKER,
            )
            .catch((err) => logger.warn('github pr comment post failed', { repo: parsed.repo, err }));
        }
      } else if (
        result.mode === 'sync' &&
        parsed.kind === 'pull_request' &&
        result.actions.length > 0 &&
        result.pr_comment_markdown
      ) {
        await githubAppClient
          .upsertPrComment(
            parsed.installationId,
            parsed.owner,
            parsed.repoName,
            parsed.prNumber,
            result.pr_comment_markdown,
            GITHUB_SYNC_COMMENT_MARKER,
          )
          .catch((err) => logger.warn('github pr sync comment failed', { repo: parsed.repo, err }));
      }

      return c.json({ ok: true, ...result });
    });

    app.post('/webhooks/gitlab', async (c) => {
      const webhookSecret = config.gitlab?.webhookSecret;
      if (!webhookSecret || !gitlabClient) {
        return c.json({ code: 'NOT_FOUND', message: 'GitLab webhook is not configured.' }, 404);
      }
      if (!verifyGitLabToken(c.req.header('x-gitlab-token'), webhookSecret)) {
        return c.json({ code: 'UNAUTHORIZED', message: 'Invalid GitLab webhook token.' }, 401);
      }
      let payload: unknown;
      try {
        payload = await c.req.json();
      } catch {
        return c.json({ code: 'VALIDATION_ERROR', message: 'Invalid JSON payload.' }, 400);
      }
      const parsed = parseGitLabWebhookPayload(c.req.header('x-gitlab-event') ?? '', payload);
      if (!parsed) {
        return c.json({ ok: true, ignored: true });
      }
      const deliveryId = c.req.header('x-gitlab-event-uuid') || undefined;
      const files =
        parsed.kind === 'merge_request'
          ? await gitlabClient.getMergeRequestFiles(parsed.projectId, parsed.mrIid)
          : await gitlabClient.getCompareFiles(parsed.projectId, parsed.beforeSha, parsed.afterSha);

      const syncPrincipal: AuthPrincipal = {
        subject: parsed.actor ? `gitlab:${parsed.actor}` : 'gitlab-webhook',
        clientId: 'gitlab-webhook',
        scopes: ['knowledge:read', 'knowledge:write'],
        workspaces: ['*'],
        authType: 'oauth',
        actorType: 'agent',
        proposeOnly: true,
      };
      const result = await githubSync.handleEvent(syncPrincipal, {
        provider: 'gitlab',
        delivery_id: deliveryId,
        event: parsed.kind,
        ...(parsed.kind === 'merge_request'
          ? {
              action: parsed.action,
              merged: parsed.merged,
              pr_number: parsed.mrIid,
              pr_title: parsed.mrTitle,
              pr_url: parsed.mrUrl || undefined,
              commit_sha: parsed.headSha,
            }
          : {
              commit_sha: parsed.afterSha,
              pr_title: parsed.commitTitle,
              commit_url: parsed.commitUrl,
            }),
        repo: parsed.repo,
        branch: parsed.branch,
        default_branch: parsed.defaultBranch,
        actor: parsed.actor,
        files,
      });

      if (
        parsed.kind === 'merge_request' &&
        result.pr_comment_markdown &&
        ((result.mode === 'pr_check' && result.affected.length > 0) ||
          (result.mode === 'sync' &&
            (result.actions.length > 0 || (result.reconciliation?.conflict_ids.length ?? 0) > 0)))
      ) {
        await gitlabClient
          .upsertMrNote(parsed.projectId, parsed.mrIid, result.pr_comment_markdown, GITHUB_SYNC_COMMENT_MARKER)
          .catch((err) => logger.warn('gitlab mr note post failed', { repo: parsed.repo, err }));
      }

      return c.json({ ok: true, ...result });
    });
  }

  if (webDistDir && staticSecurityHeaders) {
    app.get('*', (c) => {
      const reqPath = c.req.path.slice(basePath.length) || '/';
      if (
        reqPath.startsWith('/api/') ||
        reqPath === '/api' ||
        reqPath.startsWith('/mcp') ||
        reqPath.startsWith('/oauth/') ||
        reqPath.startsWith('/webhooks/') ||
        reqPath.startsWith('/.well-known/')
      ) {
        return c.notFound();
      }

      // Crawlers and AI clients ask for /favicon.ico by convention; the web build ships a PNG.
      const rel = reqPath === '/' ? 'index.html' : reqPath === '/favicon.ico' ? 'favicon.png' : reqPath.replace(/^\/+/, '');
      if (rel === 'index.html') return htmlResponse();
      const candidate = path.resolve(webDistDir, rel);
      const isInside = candidate === webDistDir || candidate.startsWith(`${webDistDir}${path.sep}`);

      // Read straight away instead of checking first, so the file can't change between the check and the read.
      const data = isInside ? readStaticFile(candidate) : null;
      if (data) {
        const ext = path.extname(candidate).toLowerCase();
        const contentType = MIME_TYPES[ext] ?? 'application/octet-stream';
        return new Response(data, {
          status: 200,
          headers: {
            ...staticSecurityHeaders,
            'content-type': contentType,
            ...(rel.startsWith('assets/')
              ? { 'cache-control': 'public, max-age=31536000, immutable' }
              : rel === 'sw.js' || rel === 'registerSW.js'
                ? { 'cache-control': 'no-cache, no-store, must-revalidate' }
                : { 'cache-control': 'no-cache' }),
          },
        });
      }

      // SPA fallback to index.html for client-side navigation routes
      if (!path.extname(rel)) return htmlResponse();

      return c.notFound();
    });
  }

  if (basePath) {
    root.route(basePath, app);
    // Container health checks probe the host's root.
    root.get('/health', (c) => root.fetch(new Request(new URL(`${basePath}/health`, c.req.url), c.req.raw)));
    // OAuth discovery for an issuer with a path (RFC 8414 §3.1, RFC 9728 §3.1): the well-known
    // segment goes between the host and the path, e.g.
    // /.well-known/oauth-authorization-server/w/acme. These answer with the same documents the
    // server serves under its prefix.
    for (const doc of ['oauth-authorization-server', 'oauth-protected-resource']) {
      const forward = (suffix: string) => (c: Context) =>
        root.fetch(new Request(new URL(`${basePath}/.well-known/${doc}${suffix}`, c.req.url), c.req.raw));
      root.get(`/.well-known/${doc}${basePath}`, forward(''));
      if (doc === 'oauth-protected-resource') root.get(`/.well-known/${doc}${basePath}/mcp`, forward('/mcp'));
    }
  }

  return {
    app: root,
    config,
    knowledge,
    proposals,
    comments,
    notifications,
    watches,
    reviews,
    emails,
    emailNotifier,
    webhooks,
    webhookDispatcher,
    githubSync,
    events,
    shares,
    publicDocs,
    reconciliation,
    ingestion,
    reconciliationPipeline,
    knowledgeExplainer,
    reconciliationGovernance,
    knowledgeProjector,
    assist,
    authStore,
    localCredentials,
    searchIndex,
    metrics,
    features,
    extensions,
    extensionEvents,
    pageEvents,
    presence,
    liveDocs,
    close() {
      extensionEvents.stop();
      emailNotifier.stop();
      webhookDispatcher.stop();
      presence.close();
      liveDocs.closeAll();
      searchIndex.close();
      stateDb.close();
      authStore.close();
    },
  };
}
