import { ValidationError, blockFenceInfo, type AuthPrincipal } from '@distral/shared';
import type { ExtensionRegistry } from './extension-registry.js';

/**
 * Editor blocks from installed extensions. A block is a page that the extension serves; the web
 * app shows it in a sandboxed iframe wherever a page has a fenced code block whose info string is
 * `ext:<extension id>/<block name>`. The fence's body is the block's source, so a page stays plain
 * Markdown and reads fine anywhere else, with or without the extension.
 */

export interface ExtensionBlockInfo {
  /** The fence info string, `ext:<id>/<name>`. */
  info: string;
  extension_id: string;
  extension_name: string;
  name: string;
  title: string;
  description?: string;
  /** The page the iframe loads: the runtime's base_url plus render_path. */
  url: string;
  default_height: number;
  initial_source: string;
  editable: boolean;
  /** Workspaces the block is shown in; `*` means all. */
  workspaces: string[];
}

function canSee(principal: AuthPrincipal, workspaces: string[]): boolean {
  if (workspaces.includes('*') || principal.workspaces.includes('*')) return true;
  return workspaces.some((w) => principal.workspaces.includes(w));
}

export function blockUrl(baseUrl: string, renderPath: string): string {
  const base = new URL(baseUrl);
  const url = new URL(base.pathname.replace(/\/$/, '') + renderPath, base);
  if (url.origin !== base.origin) {
    throw new ValidationError("The block's render path leaves the extension's service");
  }
  return url.toString();
}

/** Blocks of enabled extensions this person can see. */
export function listExtensionBlocks(registry: ExtensionRegistry, principal: AuthPrincipal): ExtensionBlockInfo[] {
  const out: ExtensionBlockInfo[] = [];
  for (const ext of registry.active()) {
    const runtime = ext.manifest.runtime;
    if (!runtime || !canSee(principal, ext.workspaces)) continue;
    for (const block of ext.manifest.contributes.blocks) {
      out.push({
        info: blockFenceInfo(ext.id, block.name),
        extension_id: ext.id,
        extension_name: ext.manifest.name,
        name: block.name,
        title: block.title,
        ...(block.description ? { description: block.description } : {}),
        url: blockUrl(runtime.base_url, block.render_path),
        default_height: block.default_height,
        initial_source: block.initial_source,
        editable: block.editable,
        workspaces: ext.workspaces,
      });
    }
  }
  return out;
}

/**
 * Origins that the web app may frame: those of enabled extensions with blocks. Used for the
 * page's Content-Security-Policy `frame-src`, so nothing else can be framed.
 */
export function extensionBlockOrigins(registry: ExtensionRegistry): string[] {
  const origins = new Set<string>();
  for (const ext of registry.active()) {
    const runtime = ext.manifest.runtime;
    if (!runtime || ext.manifest.contributes.blocks.length === 0) continue;
    origins.add(new URL(runtime.base_url).origin);
  }
  return [...origins].sort();
}
