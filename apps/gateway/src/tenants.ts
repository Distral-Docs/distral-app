import { isWorkspaceName } from './config.js';

/** Finds the Distral server behind a Cloud workspace name. */
export interface TenantResolver {
  resolve(workspace: string): Promise<string | null>;
}

/**
 * Reads tenants from a fixed map (CLOUD_TENANTS). The Cloud control plane will provide a
 * resolver backed by its tenant registry; the gateway only depends on this interface.
 */
export class StaticTenantResolver implements TenantResolver {
  constructor(private readonly tenants: Record<string, string>) {}

  async resolve(workspace: string): Promise<string | null> {
    const name = workspace.trim().toLowerCase();
    if (!isWorkspaceName(name)) return null;
    return Object.hasOwn(this.tenants, name) ? (this.tenants[name] ?? null) : null;
  }
}
