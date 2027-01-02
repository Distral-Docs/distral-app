/**
 * Headers for an image or file a page carries. Images may be shown; anything else is a
 * download, so a document somebody attached never opens as a page of this server.
 */
export function assetHeaders(asset: { asset_path: string; mime_type: string; size_bytes: number }): Record<string, string> {
  const name = asset.asset_path.split('/').at(-1)!;
  return {
    'content-type': asset.mime_type,
    'content-length': String(asset.size_bytes),
    'x-content-type-options': 'nosniff',
    'content-security-policy': "default-src 'none'; sandbox",
    ...(asset.mime_type.startsWith('image/')
      ? {}
      : { 'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(name)}` }),
  };
}
