import type { MiddlewareHandler } from 'hono';
import type { AuthPrincipal } from '@distral/shared';
import type { ServerConfig } from '../config.js';
import type { AuthStore } from './store.js';
import { dropIfClientDeleted, dropIfExtensionOff, verifyAccessToken, verifyPat } from './tokens.js';
import { applyUserAccess } from './users.js';
import type { ConnectRelayPolicy } from './connect-relay.js';

export type AuthVariables = {
  principal: AuthPrincipal;
};

export const DEMO_MCP_PRINCIPAL: AuthPrincipal = {
  subject: 'demo-agent',
  clientId: 'distral-demo-mcp',
  scopes: ['knowledge:read'],
  workspaces: ['*'],
  authType: 'oauth',
  actorType: 'agent',
  role: 'viewer',
};

export function createBearerAuthMiddleware(deps: {
  config: ServerConfig;
  store: AuthStore;
  relayPolicy?: ConnectRelayPolicy;
  /** Extension callback tokens work only while their extension is on. */
  isExtensionEnabled?: (id: string) => boolean;
}): MiddlewareHandler<{ Variables: AuthVariables }> {
  const { config, store } = deps;
  const resourceMetadataUrl = `${config.baseUrl}/.well-known/oauth-protected-resource`;
  const expectedResource = `${config.baseUrl}/mcp`;

  return async (c, next) => {
    if (config.readOnlyDemo) {
      c.set('principal', DEMO_MCP_PRINCIPAL);
      await next();
      return;
    }

    const authHeader = c.req.header('authorization');
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      c.header('WWW-Authenticate', `Bearer resource_metadata="${resourceMetadataUrl}", scope="knowledge:read knowledge:write"`);
      return c.json({ error: 'unauthorized', error_description: 'Missing Bearer token' }, 401);
    }

    const token = authHeader.slice('Bearer '.length).trim();
    if (!token) {
      c.header('WWW-Authenticate', `Bearer resource_metadata="${resourceMetadataUrl}", scope="knowledge:read knowledge:write"`);
      return c.json({ error: 'unauthorized', error_description: 'Empty Bearer token' }, 401);
    }

    let principal: AuthPrincipal | null = null;
    if (token.startsWith('dst_pat_')) {
      principal = verifyPat(store, token);
    } else {
      principal = await verifyAccessToken(config, token, expectedResource);
      principal = dropIfClientDeleted(principal, store);
      principal = dropIfExtensionOff(principal, deps.isExtensionEnabled);
      // Turning Distral Connect off ends relay access at once, not when its tokens expire.
      if (principal && deps.relayPolicy?.refusesClientId(principal.clientId)) principal = null;
    }

    // A deactivated user's tokens stop working; a user's role and grants cap every token they hold.
    principal = applyUserAccess(principal, store);

    if (!principal) {
      c.header(
        'WWW-Authenticate',
        `Bearer resource_metadata="${resourceMetadataUrl}", scope="knowledge:read knowledge:write", error="invalid_token"`,
      );
      return c.json({ error: 'invalid_token', error_description: 'Token is invalid or expired' }, 401);
    }

    const clientName = principal.authType === 'oauth' ? store.getClient(principal.clientId)?.client_name : undefined;
    c.set('principal', clientName ? { ...principal, clientName } : principal);
    await next();
  };
}
