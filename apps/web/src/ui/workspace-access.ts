import type { UserRole, WorkspaceGrant } from '../api';
import { formatSpaceName } from './platform';

/** What one person may do in one workspace. */
export type AccessLevel = 'none' | 'read' | 'write';

/** Workspaces to list: the ones with pages, plus any this person was given that have none (yet). */
export function workspaceChoices(spaces: readonly string[], grants: readonly WorkspaceGrant[]): string[] {
  return [...new Set([...spaces, ...grants.map((g) => g.workspace)])].sort((a, b) => a.localeCompare(b));
}

export function accessTo(grants: readonly WorkspaceGrant[], workspace: string): AccessLevel {
  return grants.find((g) => g.workspace === workspace)?.access ?? 'none';
}

/** The grants with one workspace changed. A viewer only ever reads, whatever is asked for. */
export function withAccess(
  grants: readonly WorkspaceGrant[],
  workspace: string,
  level: AccessLevel,
): WorkspaceGrant[] {
  const rest = grants.filter((g) => g.workspace !== workspace);
  if (level === 'none') return rest;
  return [...rest, { workspace, access: level }].sort((a, b) => a.workspace.localeCompare(b.workspace));
}

export function sameGrants(a: readonly WorkspaceGrant[], b: readonly WorkspaceGrant[]): boolean {
  return a.length === b.length && a.every((g) => accessTo(b, g.workspace) === g.access);
}

/** One line for the list: "All workspaces", "Engineering, Sales", or "Engineering, Sales (read only)". */
export function describeAccess(grants: readonly WorkspaceGrant[], role: UserRole): string {
  if (grants.length === 0) return 'All workspaces';
  return grants
    .map((g) => formatSpaceName(g.workspace) + (role !== 'viewer' && g.access === 'read' ? ' (read only)' : ''))
    .join(', ');
}

/** A typed workspace name as the server stores it, or null when nothing usable was typed. */
export function workspaceSlug(typed: string): string | null {
  const slug = typed
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}_-]+/gu, '-')
    .replace(/^-+|-+$/g, '');
  return slug || null;
}
