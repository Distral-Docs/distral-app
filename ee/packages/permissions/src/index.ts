// Copyright (c) Distral. Commercial license — see ee/LICENSE.
import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import {
  AuthorizationError,
  FeatureNotLicensedError,
  requireFeature,
  type AuthPrincipal,
  type FeatureSet,
} from '@distral/shared';
import type { PageAccessHook } from '@distral/core';

export interface PathPermissionRule {
  id: string;
  workspace: string;
  path_pattern: string;
  subject_kind: 'subject' | 'role';
  subject_value: string;
  effect: 'allow' | 'deny';
  access: 'read' | 'write' | 'both';
  created_at: string;
}

function globMatches(pattern: string, target: string): boolean {
  const escaped = pattern
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*\*/g, '::DOUBLE_STAR::')
    .replace(/\*/g, '[^/]*')
    .replace(/::DOUBLE_STAR::/g, '.*');
  return new RegExp(`^${escaped}$`).test(target);
}

/**
 * Commercial page-level ACL store implementing Apache-2.0 `PageAccessHook`.
 * Gated behind `advanced_permissions` (402 FEATURE_NOT_LICENSED under Community).
 */
export class EnterprisePermissionsService implements PageAccessHook {
  constructor(
    private readonly db: DatabaseSync,
    private readonly features: FeatureSet,
  ) {}

  init(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS ee_path_permissions (
        id TEXT PRIMARY KEY,
        workspace TEXT NOT NULL,
        path_pattern TEXT NOT NULL,
        subject_kind TEXT NOT NULL CHECK (subject_kind IN ('subject', 'role')),
        subject_value TEXT NOT NULL,
        effect TEXT NOT NULL CHECK (effect IN ('allow', 'deny')),
        access TEXT NOT NULL CHECK (access IN ('read', 'write', 'both')),
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_ee_path_perm_ws ON ee_path_permissions(workspace);
    `);
  }

  listRules(): PathPermissionRule[] {
    requireFeature(this.features, 'advanced_permissions');
    return this.db
      .prepare('SELECT * FROM ee_path_permissions ORDER BY created_at DESC')
      .all() as unknown as PathPermissionRule[];
  }

  addRule(input: Omit<PathPermissionRule, 'id' | 'created_at'>): PathPermissionRule {
    requireFeature(this.features, 'advanced_permissions');
    const id = `acl_${randomUUID().replace(/-/g, '').slice(0, 16)}`;
    const created_at = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO ee_path_permissions (id, workspace, path_pattern, subject_kind, subject_value, effect, access, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(id, input.workspace, input.path_pattern, input.subject_kind, input.subject_value, input.effect, input.access, created_at);
    return { id, ...input, created_at };
  }

  deleteRule(id: string): boolean {
    requireFeature(this.features, 'advanced_permissions');
    const res = this.db.prepare('DELETE FROM ee_path_permissions WHERE id = ?').run(id);
    return Number(res.changes) > 0;
  }

  private evaluate(principal: AuthPrincipal, workspace: string, pagePath: string, need: 'read' | 'write'): boolean {
    if (!this.features.isEnabled('advanced_permissions')) return true;
    const rows = this.db
      .prepare('SELECT * FROM ee_path_permissions WHERE workspace = ? OR workspace = ?')
      .all(workspace, '*') as unknown as PathPermissionRule[];

    const matched = rows.filter((r) => {
      if (r.access !== 'both' && r.access !== need) return false;
      if (!globMatches(r.path_pattern, pagePath)) return false;
      if (r.subject_kind === 'subject') return r.subject_value === principal.subject || r.subject_value === '*';
      return Boolean(principal.role && r.subject_value === principal.role);
    });
    if (matched.length === 0) return true;
    if (matched.some((r) => r.effect === 'deny')) return false;
    return matched.some((r) => r.effect === 'allow');
  }

  canReadPath(principal: AuthPrincipal, workspace: string, pagePath: string): boolean {
    return this.evaluate(principal, workspace, pagePath, 'read');
  }

  assertCanReadPath(principal: AuthPrincipal, workspace: string, pagePath: string): void {
    if (!this.canReadPath(principal, workspace, pagePath)) {
      throw new AuthorizationError('WORKSPACE_FORBIDDEN', `Access denied to "${pagePath}" by page-level ACL rule.`, {
        workspace,
        page_path: pagePath,
      });
    }
  }

  assertCanWritePath(principal: AuthPrincipal, workspace: string, pagePath: string): void {
    if (!this.evaluate(principal, workspace, pagePath, 'write')) {
      throw new AuthorizationError('WORKSPACE_FORBIDDEN', `Write access denied to "${pagePath}" by page-level ACL rule.`, {
        workspace,
        page_path: pagePath,
      });
    }
  }
}

export function registerPermissionRoutes(
  api: Hono,
  service: EnterprisePermissionsService,
  getPrincipal: (c: Context) => AuthPrincipal,
): void {
  const RuleBody = z.object({
    workspace: z.string().min(1).default('*'),
    path_pattern: z.string().min(1).max(400),
    subject_kind: z.enum(['subject', 'role']),
    subject_value: z.string().min(1).max(200),
    effect: z.enum(['allow', 'deny']).default('deny'),
    access: z.enum(['read', 'write', 'both']).default('both'),
  });

  api.get('/admin/permissions/rules', (c) => {
    try {
      const p = getPrincipal(c);
      if (!p.scopes.includes('admin')) return c.json({ code: 'INSUFFICIENT_SCOPE', message: 'Admin required' }, 403);
      return c.json({ rules: service.listRules() });
    } catch (err) {
      if (err instanceof FeatureNotLicensedError) return c.json(err.toJSON(), 402);
      throw err;
    }
  });

  api.post('/admin/permissions/rules', async (c) => {
    try {
      const p = getPrincipal(c);
      if (!p.scopes.includes('admin')) return c.json({ code: 'INSUFFICIENT_SCOPE', message: 'Admin required' }, 403);
      const body = RuleBody.parse(await c.req.json());
      return c.json(service.addRule(body), 201);
    } catch (err) {
      if (err instanceof FeatureNotLicensedError) return c.json(err.toJSON(), 402);
      throw err;
    }
  });

  api.delete('/admin/permissions/rules/:id', (c) => {
    try {
      const p = getPrincipal(c);
      if (!p.scopes.includes('admin')) return c.json({ code: 'INSUFFICIENT_SCOPE', message: 'Admin required' }, 403);
      return c.json({ deleted: service.deleteRule(c.req.param('id')) });
    } catch (err) {
      if (err instanceof FeatureNotLicensedError) return c.json(err.toJSON(), 402);
      throw err;
    }
  });
}
