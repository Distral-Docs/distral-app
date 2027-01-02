import { useEffect, useState } from 'react';
import { api, type ExtensionBlockInfo } from '../api';

/**
 * Editor blocks from extensions. A fenced code block whose info string is
 * `ext:<extension id>/<block name>` is shown as the extension's page in a sandboxed iframe; the
 * fence's body is the block's source. Without the extension, the fence is shown as code.
 */

export const BLOCK_API_VERSION = 'distral.extension/v1';

/** `ext:acme.chart/bar` back to its parts, or null for any other info string. */
export function parseBlockInfo(info: string): { extensionId: string; blockName: string } | null {
  const m = /^ext:([a-z0-9][a-z0-9-]*\.[a-z0-9][a-z0-9-]*)\/([a-z][a-z0-9_-]*)$/.exec(info.trim().split(/\s+/)[0] ?? '');
  return m ? { extensionId: m[1]!, blockName: m[2]! } : null;
}

/** The block for a fence in a page of `workspace`, when the extension is on and allowed there. */
export function findBlock(
  blocks: readonly ExtensionBlockInfo[] | null,
  info: string,
  workspace: string | undefined,
): ExtensionBlockInfo | null {
  if (!blocks || !parseBlockInfo(info)) return null;
  const key = info.trim().split(/\s+/)[0];
  const block = blocks.find((b) => b.info === key);
  if (!block) return null;
  if (workspace && !block.workspaces.includes('*') && !block.workspaces.includes(workspace)) return null;
  return block;
}

export type BlockFrameMessage =
  | { type: 'distral:block:ready' }
  | { type: 'distral:block:resize'; height: number }
  | { type: 'distral:block:update'; source: string };

/** Checks a message from a block's frame; anything else is ignored. Mirrors BlockFrameMessageSchema. */
export function parseFrameMessage(data: unknown): BlockFrameMessage | null {
  if (!data || typeof data !== 'object') return null;
  const m = data as Record<string, unknown>;
  if (m.type === 'distral:block:ready') return { type: m.type };
  if (m.type === 'distral:block:resize' && typeof m.height === 'number' && Number.isInteger(m.height)) {
    return { type: m.type, height: Math.min(4000, Math.max(40, m.height)) };
  }
  if (m.type === 'distral:block:update' && typeof m.source === 'string' && m.source.length <= 64 * 1024) {
    return { type: m.type, source: m.source };
  }
  return null;
}

/** The workspace of a page path, `wiki/<workspace>/...` or `docs/<workspace>/...`. */
export function workspaceOfPath(path: string | undefined): string | undefined {
  const m = /^(?:wiki|docs)\/([^/]+)\//.exec(path ?? '');
  return m?.[1];
}

let cache: Promise<ExtensionBlockInfo[]> | null = null;

/** Blocks the signed-in person can see, fetched once per page load. Empty when signed out. */
export function useExtensionBlocks(): ExtensionBlockInfo[] | null {
  const [blocks, setBlocks] = useState<ExtensionBlockInfo[] | null>(null);
  useEffect(() => {
    let alive = true;
    cache ??= api
      .extensionBlocks()
      .then((res) => res.blocks)
      .catch(() => []);
    void cache.then((b) => {
      if (alive) setBlocks(b);
    });
    return () => {
      alive = false;
    };
  }, []);
  return blocks;
}
