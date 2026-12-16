import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * The release version lives in one place: the root package.json, which
 * release-please bumps. Workspace package.json files follow it in the same
 * release PR. The server reads it here, for /health and the MCP server info.
 */
function readRootVersion(): string {
  if (process.env.DISTRAL_VERSION) return process.env.DISTRAL_VERSION;
  // apps/server/{src,dist}/version.{ts,js} → ../../../package.json
  const here = path.dirname(fileURLToPath(import.meta.url));
  for (const candidate of [path.resolve(here, '../../../package.json'), path.resolve(process.cwd(), 'package.json')]) {
    try {
      const pkg = JSON.parse(fs.readFileSync(candidate, 'utf8')) as { name?: string; version?: string };
      if (pkg.name === 'distral-docs' && pkg.version) return pkg.version;
    } catch {
      // try the next place
    }
  }
  return '0.0.0-unknown';
}

export const DISTRAL_VERSION = readRootVersion();
/** The Git commit the image was built from, when the build passed it in. */
export const DISTRAL_COMMIT = process.env.DISTRAL_COMMIT || null;
