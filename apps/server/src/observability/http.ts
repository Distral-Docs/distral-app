import { randomUUID, timingSafeEqual } from 'node:crypto';
import type { Context, Hono, MiddlewareHandler } from 'hono';
import { routePath } from 'hono/route';
import type { DatabaseSync } from 'node:sqlite';
import type { GitKnowledgeStore } from '@distral/core';
import { logger, requestContext } from './logger.js';
import type { DistralMetrics } from './metrics.js';
import { withRequestSpan } from './tracing.js';

const REQUEST_ID_PATTERN = /^[A-Za-z0-9._:-]{8,128}$/;

/** Keeps a caller's X-Request-Id when it looks sane, otherwise makes one. */
export function pickRequestId(incoming: string | undefined): string {
  return incoming && REQUEST_ID_PATTERN.test(incoming) ? incoming : randomUUID();
}

/** Probes and scrapes, logged at debug so they don't drown real traffic. */
const QUIET_PATHS = new Set(['/health', '/ready', '/metrics']);

/**
 * Gives every request an ID (echoed as X-Request-Id and on every log line),
 * one access log line, request metrics by route pattern, and a trace span.
 */
export function observabilityMiddleware(metrics: DistralMetrics): MiddlewareHandler {
  return async (c, next) => {
    const requestId = pickRequestId(c.req.header('x-request-id'));
    const start = process.hrtime.bigint();
    await requestContext.run({ requestId }, () =>
      withRequestSpan(c.req.raw.headers, `${c.req.method}`, async (span) => {
        try {
          await next();
        } finally {
          const route = routeOf(c);
          const status = c.res?.status ?? 500;
          const seconds = Number(process.hrtime.bigint() - start) / 1e9;
          span.updateName(`${c.req.method} ${route}`);
          span.setAttribute('http.request.method', c.req.method);
          span.setAttribute('http.route', route);
          span.setAttribute('http.response.status_code', status);
          span.setAttribute('distral.request_id', requestId);
          metrics.httpRequests.inc({ method: c.req.method, route, status: String(status) });
          metrics.httpDuration.observe({ method: c.req.method, route }, seconds);
          c.res?.headers.set('x-request-id', requestId);
          const fields = {
            method: c.req.method,
            path: c.req.path,
            route,
            status,
            duration_ms: Math.round(seconds * 1000 * 10) / 10,
            request_id: requestId,
          };
          if (QUIET_PATHS.has(c.req.path)) logger.debug('request', fields);
          else if (status >= 500) logger.error('request', fields);
          else logger.info('request', fields);
        }
      }),
    );
  };
}

function routeOf(c: Context): string {
  try {
    // After next(), the route index points at the handler that answered.
    return routePath(c) || 'unmatched';
  } catch {
    return 'unmatched';
  }
}

function tokenMatches(given: string, expected: string): boolean {
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** GET /metrics in Prometheus text format, optionally behind a bearer token. */
export function registerMetricsRoute(
  app: Hono,
  metrics: DistralMetrics,
  options: { enabled: boolean; token?: string },
): void {
  app.get('/metrics', async (c) => {
    if (!options.enabled) return c.notFound();
    if (options.token) {
      const auth = c.req.header('authorization') ?? '';
      const given = auth.startsWith('Bearer ') ? auth.slice(7) : '';
      if (!tokenMatches(given, options.token)) {
        return c.json({ code: 'UNAUTHORIZED', message: 'Metrics need the METRICS_TOKEN bearer token.' }, 401);
      }
    }
    return c.body(await metrics.registry.metrics(), 200, {
      'content-type': metrics.registry.contentType,
      'cache-control': 'no-store',
    });
  });
}

/**
 * GET /ready: 200 only when the server can serve traffic. /health stays a
 * cheap liveness check; /ready opens the Git repository and queries each
 * SQLite database, so an orchestrator can hold traffic until both work.
 */
export function registerReadyRoute(
  app: Hono,
  deps: { store: GitKnowledgeStore; databases: Record<string, DatabaseSync> },
): void {
  app.get('/ready', async (c) => {
    const checks: Record<string, { ok: boolean; error?: string; ms: number }> = {};
    const run = async (name: string, fn: () => unknown | Promise<unknown>) => {
      const t = Date.now();
      try {
        await fn();
        checks[name] = { ok: true, ms: Date.now() - t };
      } catch (err) {
        logger.warn('readiness check failed', { check: name, err });
        // Say which check failed, not why: error text can carry paths.
        checks[name] = { ok: false, error: 'failed', ms: Date.now() - t };
      }
    };
    await run('git', () => deps.store.getHeadSha());
    for (const [name, db] of Object.entries(deps.databases)) {
      await run(name, () => db.prepare('SELECT 1').get());
    }
    const ready = Object.values(checks).every((x) => x.ok);
    return c.json({ status: ready ? 'ready' : 'not_ready', checks }, ready ? 200 : 503, { 'cache-control': 'no-store' });
  });
}
