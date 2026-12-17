/**
 * Settings for the Distral front door (the gateway behind https://mcp.distral.app/mcp).
 * Every value comes from the environment so the same image runs in tests, staging and production.
 */
export interface GatewayConfig {
  port: number;
  host: string;
  /** Public origin of the gateway, such as https://mcp.distral.app. No trailing slash. */
  baseUrl: string;
  /** SQLite file for clients, links and tokens, or ':memory:'. Used when databaseUrl is not set. */
  databasePath: string;
  /** Postgres connection string (Neon's pooled endpoint when hosted). Required to run more than one instance. */
  databaseUrl: string | null;
  /** Signs the gateway's own access tokens (HS256). At least 32 characters. */
  jwtSecret: string;
  /** 32-byte key (base64) that wraps the per-row keys protecting each link's Distral refresh token. */
  encryptionKey: Buffer;
  /**
   * Origin of Distral Cloud (https://cloud.distral.app), or null while Cloud isn't offered. People sign in
   * there once; the control plane tells the gateway their workspace, served at `<cloudUrl>/w/<workspace>`.
   */
  cloudUrl: string | null;
  /** Name the gateway registers under at each Distral server. Admins see it on consent and in logs. */
  clientName: string;
  /** Distral Cloud's host. It and its subdomains are never accepted as a self-hosted server. */
  cloudHost: string;
  /** Self-hosted servers: whether people can connect one by address, and the fences around that. */
  selfHosted: {
    enabled: boolean;
    /** Hosts (and their subdomains) the gateway refuses to link to, such as reported phishing hosts. */
    blockedHosts: string[];
    /** Tests and local development only: allow http, any port and private addresses. */
    allowInsecureTargets: boolean;
  };
  /** Requests per second each link may send through the relay. */
  linkRateLimitPerSecond: number;
  /** ChatGPT app submission domain-verification token, served at /.well-known/openai-apps-challenge. */
  openaiAppsChallenge: string | null;
  /**
   * An extra https copy of the 512px icon, listed first in serverInfo.icons and as logo_uri.
   * Gemini only shows icons from Google-hosted addresses (its page's CSP), e.g. a public
   * storage.googleapis.com object. Unset: only the gateway's own icons are named.
   */
  iconUrl: string | null;
}

const WORKSPACE_NAME = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

function originOf(raw: string, name: string): string {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new Error(`${name} must be a URL`);
  }
  if (u.pathname !== '/' || u.search || u.hash) throw new Error(`${name} must be an origin with no path, such as https://mcp.distral.app`);
  const local = u.hostname === 'localhost' || u.hostname === '127.0.0.1' || u.hostname === '[::1]';
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && local)) {
    throw new Error(`${name} must use https (http is allowed only on localhost)`);
  }
  return u.origin;
}

function databaseUrl(raw: string | undefined): string | null {
  const v = raw?.trim();
  if (!v) return null;
  if (!/^postgres(ql)?:\/\//.test(v)) throw new Error('GATEWAY_DATABASE_URL must be a postgres:// or postgresql:// connection string');
  return v;
}

export function loadGatewayConfig(env: Record<string, string | undefined> = process.env): GatewayConfig {
  const port = Number(env.PORT ?? 8787);
  const baseUrl = originOf(env.GATEWAY_BASE_URL ?? `http://localhost:${port}`, 'GATEWAY_BASE_URL');

  const jwtSecret = env.GATEWAY_JWT_SECRET ?? '';
  if (jwtSecret.length < 32) throw new Error('GATEWAY_JWT_SECRET must be at least 32 characters');

  const encryptionKey = Buffer.from(env.GATEWAY_ENCRYPTION_KEY ?? '', 'base64');
  if (encryptionKey.length !== 32) {
    throw new Error('GATEWAY_ENCRYPTION_KEY must be 32 random bytes, base64-encoded (openssl rand -base64 32)');
  }

  const cloudUrl = env.CLOUD_URL?.trim() ? originOf(env.CLOUD_URL.trim(), 'CLOUD_URL') : null;
  const cloudHost = cloudUrl ? new URL(cloudUrl).hostname : 'cloud.distral.app';

  const allowInsecureTargets = env.RELAY_ALLOW_INSECURE_TARGETS === 'true';
  if (allowInsecureTargets && !/^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:|$)/.test(baseUrl)) {
    throw new Error('RELAY_ALLOW_INSECURE_TARGETS is for local development only (GATEWAY_BASE_URL must be http on localhost)');
  }
  const rate = Number(env.RELAY_RATE_LIMIT_PER_SECOND ?? 10);
  if (!Number.isFinite(rate) || rate <= 0) throw new Error('RELAY_RATE_LIMIT_PER_SECOND must be a positive number');

  const challenge = env.OPENAI_APPS_CHALLENGE?.trim() || null;
  if (challenge && !/^[\x21-\x7e]{1,512}$/.test(challenge)) {
    throw new Error('OPENAI_APPS_CHALLENGE must be the token alone, with no spaces');
  }

  const iconUrl = env.GATEWAY_ICON_URL?.trim() || null;
  if (iconUrl && !/^https:\/\/[^\s"'<>]+\.png$/i.test(iconUrl)) {
    throw new Error('GATEWAY_ICON_URL must be an https address of a .png file');
  }

  return {
    port,
    host: env.HOST ?? '0.0.0.0',
    baseUrl,
    databasePath: env.GATEWAY_DATABASE ?? './data/gateway.db',
    databaseUrl: databaseUrl(env.GATEWAY_DATABASE_URL),
    jwtSecret,
    encryptionKey,
    cloudUrl,
    clientName: env.GATEWAY_CLIENT_NAME ?? 'Distral Connect',
    cloudHost,
    selfHosted: {
      enabled: env.RELAY_SELF_HOSTED !== 'off',
      blockedHosts: (env.RELAY_BLOCKED_HOSTS ?? '')
        .split(',')
        .map((h) => h.trim().toLowerCase().replace(/^\.+/, ''))
        .filter(Boolean),
      allowInsecureTargets,
    },
    linkRateLimitPerSecond: rate,
    openaiAppsChallenge: challenge,
    iconUrl,
  };
}

export function isWorkspaceName(name: string): boolean {
  return WORKSPACE_NAME.test(name);
}
