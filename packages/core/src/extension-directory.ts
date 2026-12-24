import { ExtensionDirectorySchema, type ExtensionDirectoryEntry } from '@distral/shared';
import { ExtensionCallError, type ExtensionCaller } from './extension-caller.js';
import type { ExtensionRegistry } from './extension-registry.js';
import { MAX_EXTENSION_MANIFEST_BYTES } from './extension-registry.js';

/** Largest directory file read: 500 entries fit well within it. */
export const MAX_EXTENSION_DIRECTORY_BYTES = 1024 * 1024;

export interface DirectoryListing {
  url: string;
  /** The directory's own name, when it could be read. */
  name: string | null;
  entries: Array<
    ExtensionDirectoryEntry & {
      /** Installed here already, and at which version. */
      installed_version: string | null;
    }
  >;
  /** Why the directory couldn't be read, in words for an admin. */
  error: string | null;
}

/** Reads each directory; one that fails is reported with its error and the others still list. */
export async function readExtensionDirectories(
  caller: ExtensionCaller,
  registry: ExtensionRegistry,
  urls: readonly string[],
): Promise<DirectoryListing[]> {
  const installed = new Map(registry.list().map((e) => [e.id, e.version]));
  return Promise.all(
    urls.map(async (url): Promise<DirectoryListing> => {
      try {
        const res = await caller.getJson(url, { maxResponseBytes: MAX_EXTENSION_DIRECTORY_BYTES });
        const parsed = ExtensionDirectorySchema.safeParse(res.body);
        if (!parsed.success) {
          return { url, name: null, entries: [], error: 'This address answered, but not with an extension directory.' };
        }
        return {
          url,
          name: parsed.data.name,
          entries: parsed.data.extensions.map((e) => ({ ...e, installed_version: installed.get(e.id) ?? null })),
          error: null,
        };
      } catch (err) {
        const reason = err instanceof ExtensionCallError ? err.message : 'it could not be read';
        return { url, name: null, entries: [], error: `Could not read this directory: ${reason}.` };
      }
    }),
  );
}

/** Fetches a manifest published at a URL, for adding it like a pasted one. */
export async function fetchExtensionManifest(caller: ExtensionCaller, url: string): Promise<unknown> {
  const res = await caller.getJson(url, { maxResponseBytes: MAX_EXTENSION_MANIFEST_BYTES });
  return res.body;
}
