/**
 * @distral/extension-sdk: build Distral extensions.
 *
 * - `defineExtension` types your manifest; `parseExtensionManifest` checks it.
 * - `createExtensionHandler` serves your tools, event handlers, importers and
 *   blocks, checking Distral's signature on every request.
 * - `DistralClient` calls Distral back with the token each request carries.
 * - `verifySignature` / `signPayload` if you'd rather handle requests yourself.
 *
 * Docs: https://github.com/Distral-Docs/distral-app/blob/main/docs/extensions/README.md
 */
import type { ExtensionManifestInput } from './contract.js';

export * from './contract.js';
export * from './signature.js';
export * from './client.js';
export * from './handler.js';
export * from './node.js';
export * from './block-bridge.js';

/** Types a manifest as you write it, with editor completion. Returns it unchanged. */
export function defineExtension<const M extends ExtensionManifestInput>(manifest: M): M {
  return manifest;
}
