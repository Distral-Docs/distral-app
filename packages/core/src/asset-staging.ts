import fs from 'node:fs/promises';
import path from 'node:path';
import { normalizeAssetPath } from '@distral/shared';

/** How long an uploaded image waits for a page save before it is thrown away. */
export const STAGED_ASSET_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Holds uploaded images outside Git until a page that uses them is saved.
 *
 * Git history is permanent, so committing an image the moment it is uploaded
 * leaves every cancelled edit and replaced picture in the repository forever.
 * Staged files keep their final `assets/<workspace>/<file>` path, so the URL the
 * editor inserts keeps working before and after the page save that commits them.
 */
export class AssetStaging {
  readonly dir: string;
  private readonly ttlMs: number;

  constructor(dir: string, ttlMs = STAGED_ASSET_TTL_MS) {
    this.dir = path.resolve(dir);
    this.ttlMs = ttlMs;
  }

  private absPath(assetPath: string): { rel: string; abs: string } {
    const rel = normalizeAssetPath(assetPath);
    const abs = path.resolve(this.dir, rel);
    if (!abs.startsWith(`${this.dir}${path.sep}`)) {
      throw new Error(`Staged asset path escapes the staging directory: ${assetPath}`);
    }
    return { rel, abs };
  }

  async write(assetPath: string, data: Buffer): Promise<string> {
    const { rel, abs } = this.absPath(assetPath);
    await fs.mkdir(path.dirname(abs), { recursive: true });
    await fs.writeFile(abs, data, { flag: 'wx' });
    return rel;
  }

  async read(assetPath: string): Promise<Buffer | null> {
    const { abs } = this.absPath(assetPath);
    try {
      return await fs.readFile(abs);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw err;
    }
  }

  async remove(assetPath: string): Promise<void> {
    const { abs } = this.absPath(assetPath);
    await fs.rm(abs, { force: true });
  }

  /** Deletes staged files older than the time-to-live. Returns how many went. */
  async sweep(now: Date = new Date()): Promise<number> {
    const root = path.join(this.dir, 'assets');
    let removed = 0;
    const walk = async (dir: string): Promise<void> => {
      let entries;
      try {
        entries = await fs.readdir(dir, { withFileTypes: true });
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') return;
        throw err;
      }
      for (const entry of entries) {
        const abs = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          await walk(abs);
        } else if (entry.isFile()) {
          const stat = await fs.stat(abs);
          if (now.getTime() - stat.mtimeMs > this.ttlMs) {
            await fs.rm(abs, { force: true });
            removed += 1;
          }
        }
      }
    };
    await walk(root);
    return removed;
  }
}
