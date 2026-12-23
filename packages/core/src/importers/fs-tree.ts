import { promises as fs } from 'node:fs';
import path from 'node:path';
import { ValidationError } from '@distral/shared';
import { normalizeSourcePath, SourceTree, type SourceFile } from './source-tree.js';
import { DEFAULT_ZIP_LIMITS, type ZipLimits } from './zip-reader.js';

/**
 * Reads a folder on disk into a source tree, for the import command. Symlinks
 * are skipped, never followed, and the same limits as for a ZIP apply.
 */
export async function sourceTreeFromDirectory(
  root: string,
  limits: ZipLimits = DEFAULT_ZIP_LIMITS,
): Promise<{ tree: SourceTree; skipped: Array<{ path: string; reason: string }> }> {
  const files: SourceFile[] = [];
  const skipped: Array<{ path: string; reason: string }> = [];
  let total = 0;

  const walk = async (dir: string): Promise<void> => {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const abs = path.join(dir, entry.name);
      const rel = normalizeSourcePath(path.relative(root, abs).split(path.sep).join('/'));
      if (!rel) continue;
      if (entry.isSymbolicLink()) {
        skipped.push({ path: rel, reason: 'Symbolic link, left out.' });
        continue;
      }
      if (entry.isDirectory()) {
        if (entry.name === '.git' || entry.name === 'node_modules') continue;
        await walk(abs);
        continue;
      }
      if (!entry.isFile()) continue;
      // Size and contents come from the same open file, so a file swapped in between can't slip past the limits.
      const handle = await fs.open(abs, 'r');
      try {
        const stat = await handle.stat();
        if (!stat.isFile()) continue;
        if (stat.size > limits.maxEntryBytes) {
          skipped.push({ path: rel, reason: `Larger than ${Math.round(limits.maxEntryBytes / 1024 / 1024)} MB, left out.` });
          continue;
        }
        if (files.length >= limits.maxEntries) {
          throw new ValidationError(`This folder has more than ${limits.maxEntries} files; import a smaller part.`);
        }
        const data = await handle.readFile();
        total += data.length;
        if (data.length > limits.maxEntryBytes || total > limits.maxTotalBytes) {
          throw new ValidationError(`This folder holds more than ${Math.round(limits.maxTotalBytes / 1024 / 1024)} MB; import a smaller part.`);
        }
        files.push({ path: rel, data, modifiedAt: stat.mtime.toISOString() });
      } finally {
        await handle.close();
      }
    }
  };

  await walk(root);
  return { tree: new SourceTree(files), skipped };
}
