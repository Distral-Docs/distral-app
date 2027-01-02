import fs from 'node:fs/promises';
import path from 'node:path';
import { exportSnapshotTarball, GitKnowledgeStore, listSnapshots, resolveSnapshot } from '@distral/core';
import { loadServerConfig } from './config.js';

// Lists and exports snapshots from the data folder, also while the server runs: it only reads.
// Making one is a commit, which is the running server's to do: POST /api/snapshots.

function flag(args: string[], name: string): string | undefined {
  const idx = args.indexOf(name);
  return idx !== -1 && args[idx + 1] ? args[idx + 1] : undefined;
}

async function main(): Promise<void> {
  const [cmd = 'list', ...rest] = process.argv.slice(2);
  const store = new GitKnowledgeStore(loadServerConfig().repoDir);

  if (cmd === 'list') {
    process.stdout.write(`${JSON.stringify({ snapshots: await listSnapshots(store) }, null, 2)}\n`);
    return;
  }
  if (cmd === 'export') {
    const id = flag(rest, '--id');
    if (!id) throw new Error('Usage: snapshot export --id <id> [--out <file.tar.gz>]');
    const snap = await resolveSnapshot(store, id);
    const exported = await exportSnapshotTarball(store, snap);
    const target = path.resolve(flag(rest, '--out') ?? exported.filename);
    // The whole wiki, every space included.
    await fs.writeFile(target, exported.buffer, { mode: 0o600 });
    process.stdout.write(
      `${JSON.stringify({ snapshot_id: snap.id, commit_sha: snap.commit_sha, out: target, sha256: exported.sha256, file_count: exported.file_count }, null, 2)}\n`,
    );
    return;
  }
  throw new Error(`Unknown command "${cmd}". Use list or export.`);
}

main().catch((err) => {
  process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
