// Copyright (c) Distral. Commercial license — see ee/LICENSE.
import { createHash, timingSafeEqual } from 'node:crypto';
import { Hono, type Context } from 'hono';
import { FeatureNotLicensedError, requireFeature, type FeatureSet, type UserRole } from '@distral/shared';
import type { AuthStore } from '@distral/server/auth/store';

export interface ScimOptions {
  features: FeatureSet;
  authStore: AuthStore;
  /** SHA-256 hex hash of the SCIM bearer token (or plain token hashed on init). */
  bearerTokenHash?: string;
  bearerToken?: string;
  defaultRole?: UserRole;
  groupRoleMap?: Record<string, UserRole>;
}

function sha256Hex(raw: string): string {
  return createHash('sha256').update(raw, 'utf8').digest('hex');
}

function constantEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a, 'utf8');
  const bb = Buffer.from(b, 'utf8');
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

function toScimUser(u: {
  id: string;
  subject: string | null;
  email: string | null;
  display_name: string | null;
  status: string;
  role: string;
}) {
  return {
    schemas: ['urn:ietf:params:scim:schemas:core:2.0:User'],
    id: u.id,
    userName: u.email ?? u.subject ?? u.id,
    displayName: u.display_name ?? u.email ?? u.subject ?? u.id,
    active: u.status !== 'deactivated',
    emails: u.email ? [{ value: u.email, primary: true }] : [],
    roles: [{ value: u.role }],
  };
}

/**
 * SCIM 2.0 provisioning endpoints (`/scim/v2/*`).
 * Gated behind `scim_provisioning` (402 FEATURE_NOT_LICENSED under Community).
 */
export function createScimRoutes(opts: ScimOptions): Hono {
  const { authStore, features } = opts;
  const expectedHash = opts.bearerTokenHash ?? (opts.bearerToken ? sha256Hex(opts.bearerToken) : null);
  const app = new Hono();

  const authCheck = (c: Context): Response | null => {
    try {
      requireFeature(features, 'scim_provisioning');
    } catch (err) {
      if (err instanceof FeatureNotLicensedError) return c.json(err.toJSON(), 402);
      throw err;
    }
    if (!expectedHash) {
      return c.json({ schemas: ['urn:ietf:params:scim:api:messages:2.0:Error'], detail: 'SCIM bearer token not configured.', status: '401' }, 401);
    }
    const header = c.req.header('authorization') ?? '';
    const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
    if (!token || !constantEqual(sha256Hex(token), expectedHash)) {
      return c.json({ schemas: ['urn:ietf:params:scim:api:messages:2.0:Error'], detail: 'Invalid SCIM bearer token.', status: '401' }, 401);
    }
    return null;
  };

  app.get('/ServiceProviderConfig', (c) => {
    const err = authCheck(c);
    if (err) return err;
    return c.json({
      schemas: ['urn:ietf:params:scim:schemas:core:2.0:ServiceProviderConfig'],
      patch: { supported: true },
      bulk: { supported: false, maxOperations: 0, maxPayloadSize: 0 },
      filter: { supported: true, maxResults: 200 },
      changePassword: { supported: false },
      sort: { supported: false },
      etag: { supported: false },
      authenticationSchemes: [{ type: 'oauthbearertoken', name: 'Bearer Token', description: 'SCIM bearer token' }],
    });
  });

  app.get('/Users', (c) => {
    const err = authCheck(c);
    if (err) return err;
    const filter = c.req.query('filter') ?? '';
    let users = authStore.users.list();
    const match = filter.match(/^userName\s+eq\s+"([^"]+)"$/i);
    if (match) {
      const needle = match[1]!.toLowerCase();
      users = users.filter((u) => (u.email ?? u.subject ?? '').toLowerCase() === needle);
    }
    return c.json({
      schemas: ['urn:ietf:params:scim:api:messages:2.0:ListResponse'],
      totalResults: users.length,
      startIndex: 1,
      itemsPerPage: users.length,
      Resources: users.map(toScimUser),
    });
  });

  app.post('/Users', async (c) => {
    const err = authCheck(c);
    if (err) return err;
    const body = (await c.req.json()) as {
      userName?: string;
      displayName?: string;
      active?: boolean;
      emails?: Array<{ value?: string }>;
    };
    const email = (body.emails?.[0]?.value ?? body.userName ?? '').trim().toLowerCase();
    if (!email) return c.json({ detail: 'userName is required', status: '400' }, 400);
    const existing = authStore.users.findByEmail(email) ?? authStore.users.findBySubject(email);
    if (existing) return c.json(toScimUser(existing), 200);
    const user = authStore.users.create({
      subject: email,
      email,
      display_name: body.displayName ?? email,
      role: opts.defaultRole ?? 'editor',
      status: body.active === false ? 'deactivated' : 'active',
    });
    return c.json(toScimUser(user), 201);
  });

  app.patch('/Users/:id', async (c) => {
    const err = authCheck(c);
    if (err) return err;
    const user = authStore.users.findById(c.req.param('id'));
    if (!user) return c.json({ detail: 'User not found', status: '404' }, 404);
    const body = (await c.req.json()) as {
      Operations?: Array<{ op?: string; path?: string; value?: unknown }>;
    };
    let nextStatus = user.status;
    let nextName = user.display_name;
    for (const op of body.Operations ?? []) {
      const pathLower = (op.path ?? '').toLowerCase();
      if (pathLower === 'active' || (typeof op.value === 'object' && op.value !== null && 'active' in op.value)) {
        const active = pathLower === 'active' ? Boolean(op.value) : Boolean((op.value as { active?: unknown }).active);
        nextStatus = active ? 'active' : 'deactivated';
      }
      if (pathLower === 'displayname' && typeof op.value === 'string') {
        nextName = op.value;
      }
    }
    const updated = authStore.users.update(user.id, { status: nextStatus, display_name: nextName });
    if (nextStatus === 'deactivated' && updated.subject) {
      authStore.revokeWebSessionsForSubject(updated.subject);
      authStore.revokePatsForSubject(updated.subject);
    }
    return c.json(toScimUser(updated));
  });

  app.delete('/Users/:id', (c) => {
    const err = authCheck(c);
    if (err) return err;
    const user = authStore.users.findById(c.req.param('id'));
    if (!user) return c.json({ detail: 'User not found', status: '404' }, 404);
    const updated = authStore.users.update(user.id, { status: 'deactivated' });
    if (updated.subject) {
      authStore.revokeWebSessionsForSubject(updated.subject);
      authStore.revokePatsForSubject(updated.subject);
    }
    return c.body(null, 204);
  });

  app.get('/Groups', (c) => {
    const err = authCheck(c);
    if (err) return err;
    const groups = Object.entries(opts.groupRoleMap ?? {}).map(([displayName, role]) => ({
      schemas: ['urn:ietf:params:scim:schemas:core:2.0:Group'],
      id: displayName,
      displayName,
      role,
    }));
    return c.json({
      schemas: ['urn:ietf:params:scim:api:messages:2.0:ListResponse'],
      totalResults: groups.length,
      startIndex: 1,
      itemsPerPage: groups.length,
      Resources: groups,
    });
  });

  return app;
}
