import type {
  ExtensionContributionInfo,
  ExtensionDeliveries,
  ExtensionPermissionKey,
  InstalledExtension,
} from '../api';

/** What each contribution kind is called on screen, singular and plural. */
export const CONTRIBUTION_LABELS: Record<ExtensionContributionInfo['kind'], [string, string]> = {
  templates: ['Page template', 'Page templates'],
  ontology: ['Ontology addition', 'Ontology additions'],
  prompts: ['Assistant prompt', 'Assistant prompts'],
  mcp_tools: ['MCP tool', 'MCP tools'],
  importers: ['Importer', 'Importers'],
  event_handlers: ['Event handler', 'Event handlers'],
  blocks: ['Editor block', 'Editor blocks'],
};

/** Permissions that change pages: shown with a warning so admins grant them on purpose. */
export const WRITE_PERMISSION_KEYS: readonly ExtensionPermissionKey[] = ['pages:propose', 'pages:write'];

export function isWritePermission(key: ExtensionPermissionKey): boolean {
  return WRITE_PERMISSION_KEYS.includes(key);
}

/**
 * What the grant form starts with: what it has now when it is on, otherwise
 * everything it asks for except direct writes, which an admin ticks on purpose.
 */
export function defaultGrant(ext: InstalledExtension): ExtensionPermissionKey[] {
  if (ext.enabled) return [...ext.granted_permissions];
  return ext.requested_permissions.filter((p) => p !== 'pages:write');
}

/** Grant checkboxes keep events:content and events:metadata together. */
export function toggleGrant(
  current: readonly ExtensionPermissionKey[],
  key: ExtensionPermissionKey,
  on: boolean,
): ExtensionPermissionKey[] {
  const next = new Set(current);
  if (on) {
    next.add(key);
    if (key === 'events:content') next.add('events:metadata');
  } else {
    next.delete(key);
    if (key === 'events:metadata') next.delete('events:content');
  }
  const order: ExtensionPermissionKey[] = [
    'pages:read',
    'pages:propose',
    'pages:write',
    'events:metadata',
    'events:content',
    'import:files',
  ];
  return order.filter((p) => next.has(p));
}

/** "eng, handbook" ⇄ ["eng", "handbook"]. Blank or * means every workspace. */
export function parseWorkspaces(text: string): string[] {
  const parts = text
    .split(',')
    .map((p) => p.trim().toLowerCase())
    .filter(Boolean);
  if (parts.length === 0 || parts.includes('*')) return ['*'];
  return [...new Set(parts)];
}

export function formatWorkspaces(workspaces: readonly string[]): string {
  return workspaces.includes('*') ? '' : workspaces.join(', ');
}

/** "2 MCP tools, 1 page template" for the card's summary line. */
export function summarizeContributions(contributions: readonly ExtensionContributionInfo[]): string {
  const counts = new Map<ExtensionContributionInfo['kind'], number>();
  for (const c of contributions) counts.set(c.kind, (counts.get(c.kind) ?? 0) + 1);
  const parts: string[] = [];
  for (const [kind, n] of counts) {
    const [one, many] = CONTRIBUTION_LABELS[kind];
    const label = n === 1 ? one : many;
    // Lower-case the first word unless it is an acronym such as MCP.
    const shown = /^[A-Z]{2}/.test(label) ? label : label.charAt(0).toLowerCase() + label.slice(1);
    parts.push(`${n} ${shown}`);
  }
  return parts.join(', ') || 'Nothing to add yet';
}

/** Reads pasted manifest text, with a message a person can act on when it isn't JSON. */
export function parseManifestText(text: string): { ok: true; value: unknown } | { ok: false; message: string } {
  const trimmed = text.trim();
  if (!trimmed) return { ok: false, message: 'Paste the contents of a distral-extension.json file.' };
  try {
    return { ok: true, value: JSON.parse(trimmed) };
  } catch (err) {
    return { ok: false, message: `That isn't valid JSON: ${(err as Error).message}` };
  }
}

/** Issues from a refused manifest, as lines for the form. */
export function manifestIssueLines(details: Record<string, unknown> | undefined): string[] {
  const issues = details?.issues;
  if (!Array.isArray(issues)) return [];
  return issues
    .filter((i): i is { path: string; message: string } => typeof i === 'object' && i !== null && 'message' in i)
    .map((i) => (i.path && i.path !== '(manifest)' ? `${i.path}: ${i.message}` : i.message));
}

/** "12 delivered, 1 failed, 2 waiting" for the deliveries line; empty when there are none. */
export function summarizeDeliveries(counts: ExtensionDeliveries['counts']): string {
  const parts: string[] = [];
  if (counts.delivered) parts.push(`${counts.delivered} delivered`);
  if (counts.failed) parts.push(`${counts.failed} failed`);
  if (counts.pending) parts.push(`${counts.pending} waiting to retry`);
  if (counts.skipped) parts.push(`${counts.skipped} skipped`);
  return parts.join(', ');
}

/** True when the extension has anything that receives events. */
export function hasEventHandlers(ext: InstalledExtension): boolean {
  return ext.contributions.some((c) => c.kind === 'event_handlers');
}

/**
 * Splits import sources into the built-in ones and those extensions add, keeping only extension
 * importers allowed in `workspace`.
 */
export function groupImportSources<T extends { id: string; extension_id?: string; workspaces?: string[] }>(
  sources: T[],
  workspace: string,
): { builtIn: T[]; fromExtensions: T[] } {
  const builtIn: T[] = [];
  const fromExtensions: T[] = [];
  for (const s of sources) {
    if (!s.extension_id) builtIn.push(s);
    else if (!s.workspaces || s.workspaces.includes('*') || s.workspaces.includes(workspace)) fromExtensions.push(s);
  }
  return { builtIn, fromExtensions };
}

/** What a directory entry adds, in words: "MCP tools · Importers". */
export function describeKinds(kinds: readonly string[]): string {
  return kinds
    .map((k) => CONTRIBUTION_LABELS[k as ExtensionContributionInfo['kind']]?.[1])
    .filter(Boolean)
    .join(' · ');
}

/** The Add button's state for a directory entry. */
export function directoryEntryState(entry: { version: string; installed_version: string | null }):
  | { kind: 'add' }
  | { kind: 'added' }
  | { kind: 'newer'; from: string } {
  if (!entry.installed_version) return { kind: 'add' };
  if (entry.installed_version === entry.version) return { kind: 'added' };
  return { kind: 'newer', from: entry.installed_version };
}
