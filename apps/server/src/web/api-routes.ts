import { Hono, type Context } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { SignJWT, jwtVerify } from 'jose';
import { z } from 'zod';
import {
  DistralError,
  PageStatusSchema,
  PageTypeSchema,
  ProposalStatusSchema,
  ScopeSchema,
  SourceRefSchema,
  type AuthPrincipal,
  type Scope,
} from '@distral/shared';
import type { KnowledgeService, LlmAssistProvider, ProposalService } from '@distral/core';
import type { ServerConfig } from '../config.js';
import type { AuthStore } from '../auth/store.js';
import { createPat, safeEqualStrings, verifyAccessToken, verifyPat } from '../auth/tokens.js';

const SESSION_COOKIE_NAME = 'distral_session';
const SESSION_AUDIENCE = 'distral-web-ui';

async function mintSessionCookie(config: ServerConfig, subject: string): Promise<string> {
  const key = new TextEncoder().encode(config.jwtSecret);
  return new SignJWT({
    scopes: ['knowledge:read', 'knowledge:write'],
    workspaces: ['*'],
    actor_type: 'human',
  })
    .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
    .setIssuer(config.baseUrl)
    .setSubject(subject)
    .setAudience(SESSION_AUDIENCE)
    .setIssuedAt()
    .setExpirationTime('7d')
    .sign(key);
}

async function verifySessionCookie(config: ServerConfig, token: string): Promise<AuthPrincipal | null> {
  try {
    const key = new TextEncoder().encode(config.jwtSecret);
    const { payload } = await jwtVerify(token, key, {
      issuer: config.baseUrl,
      audience: SESSION_AUDIENCE,
      algorithms: ['HS256'],
    });
    return {
      subject: String(payload.sub ?? 'admin'),
      clientId: 'distral-web-ui',
      scopes: ['knowledge:read', 'knowledge:write'],
      workspaces: ['*'],
      authType: 'oauth',
      actorType: 'human',
    };
  } catch {
    return null;
  }
}

async function resolveWebPrincipal(
  c: Context,
  config: ServerConfig,
  authStore: AuthStore,
): Promise<AuthPrincipal | null> {
  const cookieToken = getCookie(c, SESSION_COOKIE_NAME);
  if (cookieToken) {
    const p = await verifySessionCookie(config, cookieToken);
    if (p) return p;
  }

  const authHeader = c.req.header('authorization');
  if (authHeader?.startsWith('Bearer ')) {
    const raw = authHeader.slice('Bearer '.length).trim();
    if (raw.startsWith('dst_pat_')) {
      return verifyPat(authStore, raw);
    }
    return verifyAccessToken(config, raw, `${config.baseUrl}/mcp`);
  }

  return null;
}

function handleApiError(c: Context, err: unknown) {
  if (err instanceof DistralError) {
    return c.json(err.toJSON(), err.httpStatus as 400);
  }
  if (err instanceof z.ZodError) {
    return c.json({ code: 'VALIDATION_ERROR', message: 'Invalid request', issues: err.issues }, 400);
  }
  const message = err instanceof Error ? err.message : String(err);
  return c.json({ code: 'INTERNAL_ERROR', message }, 500);
}

export function createWebApiRoutes(deps: {
  config: ServerConfig;
  authStore: AuthStore;
  knowledge: KnowledgeService;
  proposals: ProposalService;
  assist: LlmAssistProvider;
}): Hono {
  const { config, authStore, knowledge, proposals, assist } = deps;
  const app = new Hono();
  const isSecure = config.baseUrl.startsWith('https://');

  // Public auth status
  app.get('/auth/me', async (c) => {
    const principal = await resolveWebPrincipal(c, config, authStore);
    return c.json({
      authenticated: Boolean(principal),
      auth_mode: config.authMode,
      ...(principal ? { principal } : {}),
      llm_assist: {
        enabled: assist.isEnabled(),
        provider: assist.config.provider,
        model: assist.config.model ?? null,
        data_flow_disclosure: assist.getDataFlowDisclosure(),
      },
    });
  });

  app.post('/auth/login', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      username?: string;
      password?: string;
      pat?: string;
    };

    if (body.pat) {
      const patPrincipal = verifyPat(authStore, body.pat.trim());
      if (!patPrincipal) {
        return c.json({ code: 'UNAUTHORIZED', message: 'Invalid or expired PAT' }, 401);
      }
      const token = await mintSessionCookie(config, patPrincipal.subject);
      setCookie(c, SESSION_COOKIE_NAME, token, {
        httpOnly: true,
        sameSite: 'Lax',
        secure: isSecure,
        path: '/',
        maxAge: 7 * 24 * 60 * 60,
      });
      return c.json({ authenticated: true, principal: { ...patPrincipal, actorType: 'human' } });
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

    const username = body.username ?? '';
    const password = body.password ?? '';
    if (
      !safeEqualStrings(username, config.localAdminUsername) ||
      !safeEqualStrings(password, config.localAdminPassword)
    ) {
      return c.json({ code: 'UNAUTHORIZED', message: 'Invalid username or password' }, 401);
    }

    const sessionJwt = await mintSessionCookie(config, username);
    setCookie(c, SESSION_COOKIE_NAME, sessionJwt, {
      httpOnly: true,
      sameSite: 'Lax',
      secure: isSecure,
      path: '/',
      maxAge: 7 * 24 * 60 * 60,
    });

    return c.json({
      authenticated: true,
      principal: {
        subject: username,
        clientId: 'distral-web-ui',
        scopes: ['knowledge:read', 'knowledge:write'],
        workspaces: ['*'],
        authType: 'oauth',
        actorType: 'human',
      },
    });
  });

  app.post('/auth/logout', (c) => {
    deleteCookie(c, SESSION_COOKIE_NAME, { path: '/' });
    return c.json({ ok: true });
  });

  // Require authentication for all remaining /api routes
  app.use('*', async (c, next) => {
    if (c.req.path.endsWith('/auth/me') || c.req.path.endsWith('/auth/login') || c.req.path.endsWith('/auth/logout')) {
      await next();
      return;
    }
    const principal = await resolveWebPrincipal(c, config, authStore);
    if (!principal) {
      return c.json({ code: 'UNAUTHORIZED', message: 'Authentication required' }, 401);
    }
    c.set('webPrincipal' as never, principal as never);
    await next();
  });

  const getPrincipal = (c: Context): AuthPrincipal =>
    c.get('webPrincipal' as never) as unknown as AuthPrincipal;

  app.get('/tree', async (c) => {
    try {
      const workspace = c.req.query('workspace') || undefined;
      const result = await knowledge.listPages(getPrincipal(c), { workspace });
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
      const include_raw = c.req.query('include_raw') === 'true';
      const limit = c.req.query('limit') ? Number.parseInt(c.req.query('limit')!, 10) : 15;
      const result = await knowledge.searchKnowledge(getPrincipal(c), {
        query,
        workspace,
        page_type,
        include_raw,
        limit,
      });
      return c.json(result);
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  app.get('/page', async (c) => {
    try {
      const page_path = c.req.query('path') || undefined;
      const page_id = c.req.query('id') || undefined;
      const result = await knowledge.readPage(getPrincipal(c), {
        page_path,
        page_id,
        include_backlinks: true,
        include_recent_revisions: true,
      });
      return c.json(result);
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
          change_summary: z.string().optional(),
        })
        .parse(await c.req.json());

      const res = await knowledge.createPage(principal, {
        ...body,
        actor: principal.subject,
        client: 'distral-web-ui',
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
          change_summary: z.string().optional(),
        })
        .parse(await c.req.json());

      const res = await knowledge.updatePage(principal, {
        ...body,
        actor: principal.subject,
        client: 'distral-web-ui',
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
        client: 'distral-web-ui',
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

  app.get('/revisions', async (c) => {
    try {
      const page_path = c.req.query('path') || undefined;
      const limit = c.req.query('limit') ? Number.parseInt(c.req.query('limit')!, 10) : 20;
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
      const limit = c.req.query('limit') ? Number.parseInt(c.req.query('limit')!, 10) : 30;
      const entries = knowledge.audit.query({ workspace, limit }).filter((e) => {
        if (principal.workspaces.includes('*')) return true;
        return principal.workspaces.includes(e.workspace);
      });
      return c.json({ entries });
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
          expected_revision: z.string().optional(),
          change_summary: z.string().optional(),
          use_llm_assist: z.boolean().optional(),
          include_mermaid_suggestion: z.boolean().optional(),
        })
        .parse(await c.req.json());

      const proposal = await proposals.proposeChange(principal, {
        ...body,
        actor: principal.subject,
        client: 'distral-web-ui',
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
        })
        .parse(await c.req.json());

      const updated = await proposals.resolveProposal(principal, {
        proposal_id,
        action: body.action,
        resolution_note: body.resolution_note,
        override_markdown: body.override_markdown,
        actor: principal.subject,
        client: 'distral-web-ui',
      });
      return c.json(updated);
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

  app.post('/admin/rebuild-index', async (c) => {
    try {
      knowledge.policy.assertScope(getPrincipal(c), 'knowledge:write');
      const res = await knowledge.rebuildIndex();
      return c.json(res);
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  app.get('/admin/tokens', (c) => {
    try {
      knowledge.policy.assertScope(getPrincipal(c), 'knowledge:write');
      return c.json({ tokens: authStore.listPats() });
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  app.post('/admin/tokens', async (c) => {
    try {
      const principal = getPrincipal(c);
      knowledge.policy.assertScope(principal, 'knowledge:write');
      const body = z
        .object({
          label: z.string().min(1).max(80),
          subject: z.string().min(1).default(principal.subject),
          scopes: z.array(ScopeSchema).min(1).default(['knowledge:read', 'knowledge:write']),
          workspaces: z.array(z.string().min(1)).default(['*']),
          task_policy_id: z.string().min(1).optional(),
          expires_in_days: z.number().int().min(1).max(365).optional(),
        })
        .parse(await c.req.json());

      const created = createPat(authStore, {
        label: body.label,
        subject: body.subject,
        scopes: body.scopes as Scope[],
        workspaces: body.workspaces,
        taskPolicyId: body.task_policy_id,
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
      knowledge.policy.assertScope(getPrincipal(c), 'knowledge:write');
      const revoked = authStore.revokePat(c.req.param('id'));
      return c.json({ revoked });
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  return app;
}
