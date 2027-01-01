import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { gunzipSync, gzipSync } from 'node:zlib';
import { buildDeterministicTar, GitKnowledgeStore, SqliteSearchIndex } from '@distral/core';

const execFileAsync = promisify(execFile);

export interface BackupManifest {
  version: 1;
  created_at: string;
  files: Array<{ path: string; size: number; sha256: string }>;
}

function sha256Hex(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex');
}

function parseTar(tar: Buffer): Array<{ path: string; data: Buffer }> {
  const entries: Array<{ path: string; data: Buffer }> = [];
  let offset = 0;
  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512);
    if (header.every((b) => b === 0)) break;
    const name = header.subarray(0, 100).toString('utf8').replace(/\0.*$/, '');
    const prefix = header.subarray(345, 500).toString('utf8').replace(/\0.*$/, '');
    const sizeOct = header.subarray(124, 136).toString('ascii').replace(/\0.*$/, '').trim();
    const size = Number.parseInt(sizeOct || '0', 8);
    const fullPath = prefix ? `${prefix}/${name}` : name;
    if (!fullPath || fullPath.includes('..') || fullPath.startsWith('/')) {
      throw new Error(`Unsafe backup entry path: ${fullPath}`);
    }
    offset += 512;
    const data = Buffer.from(tar.subarray(offset, offset + size));
    entries.push({ path: fullPath, data });
    offset += Math.ceil(size / 512) * 512;
  }
  return entries;
}

async function vacuumSqlite(srcPath: string, destPath: string): Promise<boolean> {
  const exists = await fs.access(srcPath).then(() => true, () => false);
  if (!exists) return false;
  const db = new DatabaseSync(srcPath);
  try {
    const escaped = destPath.replace(/'/g, "''");
    db.exec(`VACUUM INTO '${escaped}'`);
  } finally {
    db.close();
  }
  return true;
}

/**
 * Creates an atomic `.tar.gz` backup containing:
 * - SQLite `VACUUM INTO` snapshots of `state.db` and `auth.db`
 * - `repo.bundle` (full Git history bundle)
 * - SHA-256 `backup-manifest.json`
 */
export async function createBackupArchive(params: {
  dataDir: string;
  outPath: string;
}): Promise<{ outPath: string; sha256: string; manifest: BackupManifest }> {
  const dataDir = path.resolve(params.dataDir);
  const outPath = path.resolve(params.outPath);
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'distral-backup-'));
  try {
    const files: Array<{ path: string; data: Buffer }> = [];

    for (const dbName of ['state.db', 'auth.db']) {
      const dest = path.join(tmpDir, dbName);
      if (await vacuumSqlite(path.join(dataDir, dbName), dest)) {
        files.push({ path: dbName, data: await fs.readFile(dest) });
      }
    }

    const repoDir = path.join(dataDir, 'repo');
    const bundlePath = path.join(tmpDir, 'repo.bundle');
    await execFileAsync('git', ['bundle', 'create', bundlePath, '--all'], { cwd: repoDir });
    files.push({ path: 'repo.bundle', data: await fs.readFile(bundlePath) });

    const manifest: BackupManifest = {
      version: 1,
      created_at: new Date().toISOString(),
      files: files
        .map((f) => ({ path: f.path, size: f.data.length, sha256: sha256Hex(f.data) }))
        .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)),
    };
    const tar = buildDeterministicTar([
      ...files,
      { path: 'backup-manifest.json', data: Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, 'utf8') },
    ]);
    const gz = gzipSync(tar, { level: 6, mtime: 0 } as Parameters<typeof gzipSync>[1]);
    await fs.mkdir(path.dirname(outPath), { recursive: true });
    await fs.writeFile(outPath, gz);
    return { outPath, sha256: sha256Hex(gz), manifest };
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
}

/**
 * Restores a backup archive created by `createBackupArchive`, verifying every
 * file's SHA-256 against `backup-manifest.json` before restoring `repo/`,
 * `state.db`, `auth.db`, and rebuilding `index.db` from Git.
 */
export async function restoreBackupArchive(params: {
  archivePath: string;
  targetDataDir: string;
}): Promise<{ targetDataDir: string; verifiedFiles: number; rebuiltPages: number }> {
  const targetDir = path.resolve(params.targetDataDir);
  const gz = await fs.readFile(path.resolve(params.archivePath));
  const entries = parseTar(gunzipSync(gz));
  const byPath = new Map(entries.map((e) => [e.path, e.data]));
  const manifestRaw = byPath.get('backup-manifest.json');
  if (!manifestRaw) throw new Error('Backup archive is missing backup-manifest.json');
  const manifest = JSON.parse(manifestRaw.toString('utf8')) as BackupManifest;

  for (const expected of manifest.files) {
    const data = byPath.get(expected.path);
    if (!data) throw new Error(`Backup archive missing declared file: ${expected.path}`);
    const actual = sha256Hex(data);
    if (actual !== expected.sha256) {
      throw new Error(`Checksum mismatch for ${expected.path}: expected ${expected.sha256}, got ${actual}`);
    }
  }

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'distral-restore-'));
  try {
    await fs.mkdir(targetDir, { recursive: true });
    for (const dbName of ['state.db', 'auth.db']) {
      const data = byPath.get(dbName);
      if (data) await fs.writeFile(path.join(targetDir, dbName), data);
    }

    const bundleData = byPath.get('repo.bundle');
    if (!bundleData) throw new Error('Backup archive missing repo.bundle');
    const bundlePath = path.join(tmpDir, 'repo.bundle');
    await fs.writeFile(bundlePath, bundleData);

    const repoDir = path.join(targetDir, 'repo');
    await fs.rm(repoDir, { recursive: true, force: true });
    await execFileAsync('git', ['clone', bundlePath, repoDir]);

    const store = new GitKnowledgeStore(repoDir);
    await store.init();
    const indexDbPath = path.join(targetDir, 'index.db');
    await fs.rm(indexDbPath, { force: true });
    const index = new SqliteSearchIndex(indexDbPath);
    index.init();
    try {
      const rebuilt = await index.rebuildFromStore(store);
      return { targetDataDir: targetDir, verifiedFiles: manifest.files.length, rebuiltPages: rebuilt.indexedPages };
    } finally {
      index.close();
    }
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
}

function flag(args: string[], name: string): string | undefined {
  const idx = args.indexOf(name);
  return idx !== -1 && args[idx + 1] ? args[idx + 1] : undefined;
}

const isMain =
  typeof process.argv[1] === 'string' && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isMain) {
  const [cmd = '', ...rest] = process.argv.slice(2);
  (async () => {
    if (cmd === 'create') {
      const dataDir = flag(rest, '--data-dir') ?? process.env.DATA_DIR ?? './data';
      const outPath = flag(rest, '--out');
      if (!outPath) throw new Error('Usage: backup create --out <file.tar.gz> [--data-dir <dir>]');
      const res = await createBackupArchive({ dataDir, outPath });
      process.stdout.write(`${JSON.stringify(res, null, 2)}\n`);
      return;
    }
    if (cmd === 'restore') {
      const archivePath = flag(rest, '--in');
      const targetDataDir = flag(rest, '--target') ?? process.env.DATA_DIR ?? './data';
      if (!archivePath) throw new Error('Usage: backup restore --in <file.tar.gz> [--target <dir>]');
      const res = await restoreBackupArchive({ archivePath, targetDataDir });
      process.stdout.write(`${JSON.stringify(res, null, 2)}\n`);
      return;
    }
    throw new Error(`Unknown command "${cmd}". Use: create or restore.`);
  })().catch((err) => {
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
    process.exit(1);
  });
}
