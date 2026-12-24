import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { EXTENSION_API_VERSION, ValidationError, type AuthPrincipal } from '@distral/shared';
import {
  MAX_EXTENSION_MANIFEST_BYTES,
  describeExtensionPermissions,
  listExtensionBlocks,
  fetchExtensionManifest,
  readExtensionDirectories,
  type ExtensionEventDispatcher,
  type ExtensionCaller,
  type ExtensionRegistry,
  type KnowledgeService,
} from '@distral/core';

/**
 * Admin routes for extensions, under /api. Everything here needs the admin
 * scope, except validating a manifest, which any signed-in reader may do (it
 * changes nothing and helps extension authors).
 */
export function createExtensionRoutes(deps: {
  registry: ExtensionRegistry;
  /** For reading extension directories and manifests published at a URL. */
  caller?: ExtensionCaller;
  directoryUrls?: string[];
  events?: ExtensionEventDispatcher;
  knowledge: KnowledgeService;
  extensionsDir: string;
  getPrincipal: (c: Context) => AuthPrincipal;
  handleApiError: (c: Context, err: unknown) => Response;
}): Hono {
  const { registry, knowledge, getPrincipal, handleApiError } = deps;
  const app = new Hono();

  const requireAdmin = (c: Context): AuthPrincipal => {
    const principal = getPrincipal(c);
    knowledge.policy.assertScope(principal, 'admin');
    return principal;
  };

  /** Reads a JSON body holding a manifest, refusing oversized ones before parsing. */
  const readManifestBody = async (c: Context): Promise<unknown> => {
    const raw = await c.req.text();
    if (raw.length > MAX_EXTENSION_MANIFEST_BYTES) {
      throw new ValidationError(`The manifest is larger than ${MAX_EXTENSION_MANIFEST_BYTES / 1024} KB`);
    }
    let body: unknown;
    try {
      body = JSON.parse(raw);
    } catch {
      throw new ValidationError('The body is not valid JSON');
    }
    return z.object({ manifest: z.unknown() }).parse(body).manifest;
  };

  const overview = () => ({
    api_version: EXTENSION_API_VERSION,
    extensions_dir: deps.extensionsDir,
    extensions: registry.list(),
    problems: registry.listProblems(),
    permissions: describeExtensionPermissions(),
  });

  app.get('/admin/extensions', (c) => {
    try {
      requireAdmin(c);
      return c.json(overview());
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  /** Extensions listed in the directories this server is set up to read (EXTENSIONS_DIRECTORY_URLS). */
  app.get('/admin/extensions/directory', async (c) => {
    try {
      requireAdmin(c);
      const urls = deps.directoryUrls ?? [];
      if (!deps.caller || urls.length === 0) return c.json({ directories: [] });
      return c.json({ directories: await readExtensionDirectories(deps.caller, registry, urls) });
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  /** Adds an extension from the manifest at a URL. It's added switched off, like a pasted one. */
  app.post('/admin/extensions/from-url', async (c) => {
    try {
      const principal = requireAdmin(c);
      if (!deps.caller) throw new ValidationError('Adding from an address is not available on this server');
      const { manifest_url } = z.object({ manifest_url: z.string().min(1).max(2000) }).parse(await c.req.json());
      let manifest: unknown;
      try {
        manifest = await fetchExtensionManifest(deps.caller, manifest_url);
      } catch (err) {
        throw new ValidationError(`Could not read a manifest there: ${err instanceof Error ? err.message : 'unknown error'}`);
      }
      return c.json({ extension: registry.install(principal, manifest) }, 201);
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  /** Reads the extensions folder again, so new or changed files apply without a restart. */
  app.post('/admin/extensions/reload', (c) => {
    try {
      requireAdmin(c);
      const res = registry.loadDirectory(deps.extensionsDir);
      return c.json({ ...overview(), loaded: res.loaded, removed: res.removed });
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  /** Editor blocks the signed-in person can see, for the reader and the editor. */
  app.get('/extensions/blocks', (c) => {
    try {
      const principal = getPrincipal(c);
      knowledge.policy.assertScope(principal, 'knowledge:read');
      return c.json({ api_version: EXTENSION_API_VERSION, blocks: listExtensionBlocks(registry, principal) });
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  app.post('/extensions/validate', async (c) => {
    try {
      knowledge.policy.assertScope(getPrincipal(c), 'knowledge:read');
      const res = registry.validate(await readManifestBody(c));
      return c.json(res.ok ? { ok: true, warnings: res.warnings } : { ok: false, issues: res.issues });
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  app.post('/admin/extensions', async (c) => {
    try {
      const principal = requireAdmin(c);
      return c.json({ extension: registry.install(principal, await readManifestBody(c)) }, 201);
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  app.post('/admin/extensions/:id/enable', async (c) => {
    try {
      const principal = requireAdmin(c);
      const body = z
        .object({
          permissions: z.array(z.string().max(64)).max(20).default([]),
          workspaces: z.array(z.string().max(64)).min(1).max(100).default(['*']),
        })
        .parse(await c.req.json());
      return c.json(registry.enable(principal, c.req.param('id'), body));
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  app.post('/admin/extensions/:id/disable', (c) => {
    try {
      const principal = requireAdmin(c);
      return c.json({ extension: registry.disable(principal, c.req.param('id')) });
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  app.post('/admin/extensions/:id/rotate-secret', (c) => {
    try {
      const principal = requireAdmin(c);
      // Shown once. Distral keeps it encrypted and uses it to sign calls to the extension.
      return c.json({ signing_secret: registry.rotateSecret(principal, c.req.param('id')) });
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  /** Recent event deliveries to one extension, with counts by status. */
  app.get('/admin/extensions/:id/deliveries', (c) => {
    try {
      requireAdmin(c);
      const id = c.req.param('id');
      registry.get(id);
      if (!deps.events) return c.json({ deliveries: [], counts: { pending: 0, delivered: 0, failed: 0, skipped: 0 } });
      return c.json(deps.events.listDeliveries(id));
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  /** Sends a delivery again now. */
  app.post('/admin/extensions/deliveries/:deliveryId/retry', (c) => {
    try {
      requireAdmin(c);
      if (!deps.events) throw new ValidationError('Event delivery is off on this server');
      return c.json({ delivery: deps.events.retry(c.req.param('deliveryId')) });
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  app.delete('/admin/extensions/:id', (c) => {
    try {
      const principal = requireAdmin(c);
      registry.uninstall(principal, c.req.param('id'));
      return c.json({ deleted: true });
    } catch (err) {
      return handleApiError(c, err);
    }
  });

  return app;
}
