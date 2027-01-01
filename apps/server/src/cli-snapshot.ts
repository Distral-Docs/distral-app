import fs from 'node:fs/promises';
import path from 'node:path';
import { createSnapshot, exportSnapshotTarball, GitKnowledgeStore, listSnapshots, resolveSnapshot } from '@distral/core';
import { loadServerConfig } from './config.js';

function flag(args: string[], name: string): string | undefined {
  const idx = args.indexOf(name);
  return idx !== -1 && args[idx + 1] ? args[idx + 1] : undefined;
}

async function main() {
  const [cmd = 'list', ...rest] = process.argv.slice(2);
  const config = loadServerConfig();
  const store = new GitKnowledgeStore(config.repoDir);
  await store.init();

  if (cmd === 'list') {
    const snapshots = await listSnapshots(store);
    process.stdout.write(`${JSON.stringify({ snapshots }, null, 2)}\n`);
    return;
  }

  if (cmd === 'create') {
    const id = flag(rest, '--id');
    if (!id) throw new Error('Usage: snapshot create --id <id> [--label <label>] [--description <desc>] [--commit <sha>]');
    const snap = await createSnapshot(store, {
      id,
      label: flag(rest, '--label'),
      description: flag(rest, '--description'),
      commit_sha: flag(rest, '--commit'),
      actor: process.env.USER ?? 'cli',
    });
    process.stdout.write(`${JSON.stringify(snap, null, 2)}\n`);
    return;
  }

  if (cmd === 'export') {
    const id = flag(rest, '--id');
    const out = flag(rest, '--out');
    if (!id) throw new Error('Usage: snapshot export --id <id> [--out <file.tar.gz>]');
    const snap = await resolveSnapshot(store, id);
    const exported = await exportSnapshotTarball(store, snap);
    const target = path.resolve(out ?? exported.filename);
    await fs.writeFile(target, exported.buffer);
    process.stdout.write(
      `${JSON.stringify({ snapshot_id: snap.id, commit_sha: snap.commit_sha, out: target, sha256: exported.sha256, file_count: exported.file_count }, null, 2)}\n`,
    );
    return;
  }

  throw new Error(`Unknown command "${cmd}". Use: list, create, or export.`);
}

main().catch((err) => {
  process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
