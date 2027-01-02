// Copyright Distral. Licensed under the Distral Commercial License (ee/LICENSE).
// Not covered by the Apache-2.0 license of the rest of the repository.

import { createHash, timingSafeEqual } from 'node:crypto';
import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod';
import { requireFeature, FeatureNotLicensedError, type FeatureSet, type UserRole } from '@distral/shared';
import type { AuthStore } from '@distral/server/auth/store';
import type { UserRecord } from '@distral/server/auth/user-store';

const USER_SCHEMA = 'urn:ietf:params:scim:schemas:core:2.0:User';
const MAX_RESULTS = 200;

export interface ScimOptions {
  features: FeatureSet;
  authStore: AuthStore;
  /** What the identity provider sends as `Authorization: Bearer <token>`. At least 32 characters. */
  bearerToken: string;
  /** The role of people it adds. Owners are only ever chosen in Distral. */
  defaultRole?: Exclude<UserRole, 'owner'>;
  /** Where the routes are, for the addresses in answers, e.g. https://wiki.example.com/scim/v2. */
  baseUrl: string;
}

class ScimError extends Error {
  constructor(
    readonly status: 400 | 401 | 404 | 409,
    message: string,
    readonly scimType?: string,
  ) {
    super(message);
  }
}

const sha256 = (text: string): Buffer => createHash('sha256').update(text, 'utf8').digest();

/** Microsoft Entra sends booleans as the strings "True" and "False". Anything else is refused, never guessed. */
const ActiveSchema = z.union([
  z.boolean(),
  z
    .string()
    .regex(/^(true|false)$/i)
    .transform((v) => v.toLowerCase() === 'true'),
]);

const UserSchema = z.object({
  userName: z.string().trim().min(1).max(320),
  displayName: z.string().max(200).nullish(),
  name: z.object({ formatted: z.string().nullish(), givenName: z.string().nullish(), familyName: z.string().nullish() }).nullish(),
  active: ActiveSchema.nullish(),
  emails: z.array(z.object({ value: z.string(), primary: ActiveSchema.nullish() })).nullish(),
});
type ScimUser = z.infer<typeof UserSchema>;

const PatchSchema = z.object({
  Operations: z
    .array(z.object({ op: z.string().regex(/^(add|replace|remove)$/i), path: z.string().nullish(), value: z.unknown() }))
    .min(1)
    .max(100),
});

/** What a request asks to change, in Distral's own terms. Not given means leave it. */
interface Change {
  email?: string;
  displayName?: string | null;
  active?: boolean;
}

function emailOf(value: string): string {
  const email = value.trim().toLowerCase();
  if (!z.email().safeParse(email).success) throw new ScimError(400, `"${value}" is not an email address.`, 'invalidValue');
  return email;
}

/** Distral knows people by email address: the primary one, or a userName that is one. */
function changeOf(body: ScimUser): Change & { email: string } {
  const primary = body.emails?.find((e) => e.primary) ?? body.emails?.[0];
  const fullName = [body.name?.givenName, body.name?.familyName].filter(Boolean).join(' ');
  const displayName = body.displayName || body.name?.formatted || fullName || undefined;
  return {
    email: emailOf(body.userName.includes('@') ? body.userName : (primary?.value ?? body.userName)),
    ...(displayName ? { displayName } : {}),
    ...(typeof body.active === 'boolean' ? { active: body.active } : {}),
  };
}

function patchOf(body: z.infer<typeof PatchSchema>): Change {
  const change: Change = {};
  const set = (path: string, value: unknown, remove: boolean) => {
    const attribute = path.toLowerCase().replace(`${USER_SCHEMA.toLowerCase()}:`, '');
    if (attribute === 'active') {
      const active = remove ? undefined : ActiveSchema.safeParse(value);
      if (!active?.success) throw new ScimError(400, 'active must be true or false.', 'invalidValue');
      change.active = active.data;
    } else if (attribute === 'displayname') {
      change.displayName = remove || typeof value !== 'string' ? null : value.slice(0, 200);
    } else if (attribute === 'username' || /^emails\[type eq "work"\]\.value$/.test(attribute)) {
      if (remove || typeof value !== 'string') throw new ScimError(400, `${path} needs a value.`, 'invalidValue');
      if (attribute !== 'username' || value.includes('@')) change.email = emailOf(value);
    }
    // Distral keeps no other attribute, so a change to one is accepted and has no effect.
  };
  for (const op of body.Operations) {
    const remove = op.op.toLowerCase() === 'remove';
    if (op.path) set(op.path, op.value, remove);
    else if (typeof op.value === 'object' && op.value !== null && !Array.isArray(op.value)) {
      for (const [path, value] of Object.entries(op.value)) set(path, value, remove);
    } else throw new ScimError(400, 'An operation without a path needs an object of values.', 'invalidValue');
  }
  return change;
}

/**
 * SCIM 2.0 users, at /scim/v2: an identity provider adds people before they first sign in and
 * removes their access when they leave. Distral has no SCIM groups.
 */
export function createScimRoutes(options: ScimOptions): Hono {
  const { authStore, features } = options;
  if (options.bearerToken.length < 32) throw new Error('The SCIM bearer token must be at least 32 characters.');
  const expected = sha256(options.bearerToken);
  const { users } = authStore;
  const app = new Hono();

  const answer = (body: object, status = 200, headers: Record<string, string> = {}) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/scim+json; charset=utf-8', ...headers } });
  const problem = (status: number, detail: string, scimType?: string) =>
    answer({ schemas: ['urn:ietf:params:scim:api:messages:2.0:Error'], status: String(status), detail, ...(scimType ? { scimType } : {}) }, status);

  const resource = (user: UserRecord) => ({
    schemas: [USER_SCHEMA],
    id: user.id,
    userName: user.email ?? user.subject ?? user.id,
    ...(user.display_name ? { displayName: user.display_name } : {}),
    active: user.status !== 'deactivated',
    ...(user.email ? { emails: [{ value: user.email, type: 'work', primary: true }] } : {}),
    meta: { resourceType: 'User', created: user.created_at, location: `${options.baseUrl}/Users/${user.id}` },
  });

  const list = (resources: object[], totalResults: number, startIndex: number) =>
    answer({
      schemas: ['urn:ietf:params:scim:api:messages:2.0:ListResponse'],
      totalResults,
      startIndex,
      itemsPerPage: resources.length,
      Resources: resources,
    });

  const find = (c: Context): UserRecord => {
    const user = users.findById(c.req.param('id') ?? '');
    if (!user) throw new ScimError(404, 'There is no such user.');
    return user;
  };

  const read = async <T extends z.ZodType>(c: Context, schema: T): Promise<z.infer<T>> => {
    const parsed = schema.safeParse(await c.req.json().catch(() => null));
    if (parsed.success) return parsed.data;
    const issue = parsed.error.issues[0];
    throw new ScimError(400, `${issue?.path.join('.') || 'The request body'}: ${issue?.message ?? 'not valid'}`, 'invalidValue');
  };

  const apply = (user: UserRecord, change: Change): UserRecord => {
    if (change.email && change.email !== user.email?.toLowerCase()) {
      const taken = users.findByEmail(change.email) ?? users.findBySubject(change.email);
      if (taken && taken.id !== user.id) throw new ScimError(409, 'Someone else has this email address.', 'uniqueness');
    }
    if (change.active === false && user.role === 'owner' && user.status === 'active' && users.countActiveOwners() <= 1) {
      throw new ScimError(409, 'This is the last active owner of this Distral server. Make someone else an owner first.', 'mutability');
    }
    // Someone who has never signed in goes back to being invited, so their first sign-in still links up.
    const back = user.subject === null ? 'invited' : 'active';
    const updated = users.update(user.id, {
      ...(change.email ? { email: change.email } : {}),
      ...(change.displayName !== undefined ? { display_name: change.displayName } : {}),
      ...(change.active === false ? { status: 'deactivated' } : change.active && user.status === 'deactivated' ? { status: back } : {}),
    });
    if (change.active === false && updated.subject) {
      authStore.revokeWebSessionsForSubject(updated.subject);
      authStore.revokePatsForSubject(updated.subject);
    }
    return updated;
  };

  app.onError((err) => {
    if (err instanceof ScimError) return problem(err.status, err.message, err.scimType);
    if (err instanceof FeatureNotLicensedError) return problem(402, err.message);
    throw err;
  });

  app.use('*', async (c, next) => {
    const given = /^Bearer (.+)$/i.exec(c.req.header('authorization') ?? '')?.[1]?.trim();
    if (!given || !timingSafeEqual(sha256(given), expected)) throw new ScimError(401, 'The bearer token is missing or wrong.');
    requireFeature(features, 'scim_provisioning');
    await next();
  });
  app.use('*', bodyLimit({ maxSize: 256 * 1024, onError: () => problem(413, 'The request is too large.') }));

  app.get('/ServiceProviderConfig', () =>
    answer({
      schemas: ['urn:ietf:params:scim:schemas:core:2.0:ServiceProviderConfig'],
      patch: { supported: true },
      bulk: { supported: false, maxOperations: 0, maxPayloadSize: 0 },
      filter: { supported: true, maxResults: MAX_RESULTS },
      changePassword: { supported: false },
      sort: { supported: false },
      etag: { supported: false },
      authenticationSchemes: [{ type: 'oauthbearertoken', name: 'Bearer token', description: 'A token set on the Distral server' }],
    }),
  );
  app.get('/ResourceTypes', () => {
    const user = {
      schemas: ['urn:ietf:params:scim:schemas:core:2.0:ResourceType'],
      id: 'User',
      name: 'User',
      endpoint: '/Users',
      schema: USER_SCHEMA,
    };
    return list([user], 1, 1);
  });

  app.get('/Users', (c) => {
    const filter = c.req.query('filter')?.trim();
    let found = users.list();
    if (filter) {
      const match = /^(userName|emails\.value|emails\[type eq "work"\]\.value|id)\s+eq\s+"([^"]*)"$/i.exec(filter);
      if (!match) throw new ScimError(400, 'Users can be filtered by userName, emails.value or id, with eq.', 'invalidFilter');
      const wanted = match[2]!.toLowerCase();
      found = found.filter((u) => (match[1]!.toLowerCase() === 'id' ? u.id : (u.email ?? u.subject ?? '')).toLowerCase() === wanted);
    }
    const whole = (name: string, fallback: number) => Number.parseInt(c.req.query(name) ?? '', 10) || fallback;
    const startIndex = Math.max(1, whole('startIndex', 1));
    const count = c.req.query('count') === '0' ? 0 : Math.min(MAX_RESULTS, Math.max(0, whole('count', MAX_RESULTS)));
    return list(found.slice(startIndex - 1, startIndex - 1 + count).map(resource), found.length, startIndex);
  });

  app.get('/Users/:id', (c) => answer(resource(find(c))));

  app.post('/Users', async (c) => {
    const change = changeOf(await read(c, UserSchema));
    if (users.findByEmail(change.email) ?? users.findBySubject(change.email)) {
      throw new ScimError(409, 'Someone with this email address is already here.', 'uniqueness');
    }
    const user = users.create({
      // Invited, not active: who they are at the provider is only known once they sign in.
      subject: null,
      email: change.email,
      display_name: change.displayName ?? null,
      role: options.defaultRole ?? 'editor',
      status: change.active === false ? 'deactivated' : 'invited',
      invited_by: 'scim',
    });
    const body = resource(user);
    return answer(body, 201, { location: body.meta.location });
  });

  app.put('/Users/:id', async (c) => answer(resource(apply(find(c), changeOf(await read(c, UserSchema))))));
  app.patch('/Users/:id', async (c) => answer(resource(apply(find(c), patchOf(await read(c, PatchSchema))))));
  app.delete('/Users/:id', (c) => {
    // Their pages and history keep their name, so the account stays and can't be used.
    apply(find(c), { active: false });
    return new Response(null, { status: 204 });
  });

  return app;
}
