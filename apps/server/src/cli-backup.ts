import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { GitKnowledgeStore, SqliteSearchIndex } from '@distral/core';

const run = promisify(execFile);

/** SQLite files, copied with VACUUM INTO so the copy is whole even while the server writes. */
const DATABASES = ['state.db', 'auth.db'] as const;
/** Secrets the server made for itself because no environment variable set them. */
const SECRET_FILES = ['.jwt-secret', '.local-admin-password'] as const;
/**
 * Folders kept as they are: evidence too large for state.db, unsaved shared drafts, the uploads
 * those drafts point at, and extensions added as files. What is left out can be made again
 * (`index.db`) or clears itself (`import-staging`).
 */
const FOLDERS = ['evidence', 'live', 'asset-staging', 'extensions'] as const;

const MANIFEST = 'backup-manifest.json';
const BUNDLE = 'repo.bundle';
const BACKUP_NAME = /^distral-\d{8}T\d{6}Z\.tar\.gz$/;

export interface BackupManifest {
  version: 1;
  created_at: string;
  /** The branch the repository had checked out, and its hash format: a bundle carries neither. */
  branch: string;
  object_format: string;
  files: Array<{ path: string; size: number; sha256: string }>;
}

const exists = (p: string): Promise<boolean> => fs.access(p).then(() => true, () => false);

async function sha256File(file: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer);
  return hash.digest('hex');
}

/** Every file under `root`, as sorted relative paths. Anything but files and folders is refused. */
async function listFiles(root: string, rel = ''): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await fs.readdir(path.join(root, rel), { withFileTypes: true })) {
    const next = rel ? `${rel}/${entry.name}` : entry.name;
    if (entry.isDirectory()) out.push(...(await listFiles(root, next)));
    else if (entry.isFile()) out.push(next);
    else throw new Error(`Unexpected entry in the archive: ${next}`);
  }
  return out.sort();
}

/** Copies a folder the server may be writing to: files it drops meanwhile, and links, are left out. */
async function copyTree(from: string, to: string): Promise<void> {
  await fs.mkdir(to, { recursive: true });
  for (const entry of await fs.readdir(from, { withFileTypes: true })) {
    const source = path.join(from, entry.name);
    const target = path.join(to, entry.name);
    if (entry.isDirectory()) await copyTree(source, target);
    else if (entry.isFile() && !entry.name.endsWith('.tmp')) {
      await fs.copyFile(source, target).catch((err: NodeJS.ErrnoException) => {
        if (err.code !== 'ENOENT') throw err;
      });
    }
  }
}

function vacuumInto(source: string, target: string): void {
  const db = new DatabaseSync(source);
  try {
    db.exec('PRAGMA busy_timeout = 10000');
    db.prepare('VACUUM INTO ?').run(target);
  } finally {
    db.close();
  }
}

/**
 * Writes one `.tar.gz` with everything a server needs to come back: both databases, the Git
 * repository with its history, generated secrets, evidence, drafts and file extensions, plus a
 * manifest with a SHA-256 for each. Safe to run while the server is up. The archive holds password
 * hashes and the signing key, so only its owner can read it.
 */
export async function createBackupArchive(params: {
  dataDir: string;
  outPath: string;
}): Promise<{ outPath: string; sha256: string; manifest: BackupManifest }> {
  const dataDir = path.resolve(params.dataDir);
  const outPath = path.resolve(params.outPath);
  const repoDir = path.join(dataDir, 'repo');
  if (!(await exists(path.join(repoDir, '.git')))) throw new Error(`No Distral data found in ${dataDir}`);

  await fs.mkdir(path.dirname(outPath), { recursive: true });
  // Beside the archive, where there is room for it: a container's /tmp can be small.
  const stage = await fs.mkdtemp(path.join(path.dirname(outPath), '.distral-backup-'));
  const partial = `${stage}.tar.gz`;
  try {
    for (const name of DATABASES) {
      if (await exists(path.join(dataDir, name))) vacuumInto(path.join(dataDir, name), path.join(stage, name));
    }
    for (const name of SECRET_FILES) {
      if (await exists(path.join(dataDir, name))) await fs.copyFile(path.join(dataDir, name), path.join(stage, name));
    }
    for (const name of FOLDERS) {
      if (await exists(path.join(dataDir, name))) {
        await copyTree(path.join(dataDir, name), path.join(stage, name));
      }
    }
    // Last, so every page the databases mention is in it.
    await run('git', ['bundle', 'create', path.join(stage, BUNDLE), '--all'], { cwd: repoDir });

    const branch = (await run('git', ['symbolic-ref', '--short', 'HEAD'], { cwd: repoDir })).stdout.trim();
    const objectFormat = (await run('git', ['rev-parse', '--show-object-format'], { cwd: repoDir })).stdout.trim();
    const files: BackupManifest['files'] = [];
    for (const rel of await listFiles(stage)) {
      const abs = path.join(stage, rel);
      files.push({ path: rel, size: (await fs.stat(abs)).size, sha256: await sha256File(abs) });
    }
    const manifest: BackupManifest = {
      version: 1,
      created_at: new Date().toISOString(),
      branch,
      object_format: objectFormat,
      files,
    };
    await fs.writeFile(path.join(stage, MANIFEST), `${JSON.stringify(manifest, null, 2)}\n`);

    await fs.writeFile(partial, '', { mode: 0o600 });
    await run('tar', ['-czf', partial, '-C', stage, '.']);
    await fs.rename(partial, outPath);
    return { outPath, sha256: await sha256File(outPath), manifest };
  } finally {
    await fs.rm(stage, { recursive: true, force: true });
    await fs.rm(partial, { force: true });
  }
}

/** Deletes the oldest `distral-<time>.tar.gz` files in a folder until `keep` are left. */
export async function pruneBackups(dir: string, keep: number): Promise<string[]> {
  const names = (await fs.readdir(dir)).filter((n) => BACKUP_NAME.test(n)).sort();
  const old = names.slice(0, Math.max(0, names.length - Math.max(1, keep)));
  for (const name of old) await fs.rm(path.join(dir, name));
  return old;
}

/** Checks a folder unpacked from an archive against its manifest: nothing missing, changed or extra. */
async function verifyStage(stage: string): Promise<BackupManifest> {
  if (!(await exists(path.join(stage, MANIFEST)))) throw new Error(`The archive has no ${MANIFEST}`);
  const manifest = JSON.parse(await fs.readFile(path.join(stage, MANIFEST), 'utf8')) as BackupManifest;
  if (manifest.version !== 1) throw new Error(`Unknown backup version ${String(manifest.version)}`);
  const declared = new Map(manifest.files.map((f) => [f.path, f]));
  for (const rel of await listFiles(stage)) {
    if (rel === MANIFEST) continue;
    const entry = declared.get(rel);
    if (!entry) throw new Error(`The archive holds a file its manifest doesn't list: ${rel}`);
    if ((await sha256File(path.join(stage, rel))) !== entry.sha256) throw new Error(`Checksum mismatch for ${rel}`);
    declared.delete(rel);
  }
  if (declared.size > 0) throw new Error(`The archive is missing ${[...declared.keys()].join(', ')}`);
  return manifest;
}

/**
 * Brings a server's data back from an archive. Everything is unpacked, checked and rebuilt in a
 * folder beside the target first; the target only changes once all of it is ready. Data already
 * there is refused without `force`, and with it moved into `replaced-<time>/`, never deleted.
 */
export async function restoreBackupArchive(params: {
  archivePath: string;
  targetDataDir: string;
  force?: boolean;
}): Promise<{ targetDataDir: string; verifiedFiles: number; rebuiltPages: number; replaced: string | null }> {
  const target = path.resolve(params.targetDataDir);
  await fs.mkdir(target, { recursive: true });
  // Inside the target, which may be a mounted volume: moving the result into place is then a rename.
  const work = await fs.mkdtemp(path.join(target, '.distral-restore-'));
  const stage = path.join(work, 'stage');
  try {
    // Earlier replaced data and archives kept in the same volume stay where they are.
    const present = (await fs.readdir(target)).filter((n) => !/^(\.distral-restore-|replaced-|backups$|lost\+found$)/.test(n));
    if (present.length > 0 && !params.force) {
      throw new Error(`${target} already holds data. Stop the server and run again with --force to replace it.`);
    }
    // A clean stop removes these. Replacing the files under a running server would corrupt both copies.
    const open = present.filter((n) => n.endsWith('.db-wal'));
    if (open.length > 0) {
      throw new Error(`The server using ${target} is still running, or stopped badly (${open.join(', ')}). Start and stop it once, or move its files away, then restore.`);
    }

    await fs.mkdir(stage);
    await run('tar', ['-xzf', path.resolve(params.archivePath), '-C', stage]);
    const manifest = await verifyStage(stage);

    const repoDir = path.join(stage, 'repo');
    await run('git', ['init', '--quiet', `--object-format=${manifest.object_format}`, `--initial-branch=${manifest.branch}`, repoDir]);
    // Every ref, snapshots' tags included. A clone would keep other branches only as a remote's.
    await run('git', ['fetch', '--quiet', '--update-head-ok', path.join(stage, BUNDLE), '+refs/*:refs/*'], { cwd: repoDir });
    await run('git', ['reset', '--quiet', '--hard', manifest.branch], { cwd: repoDir });
    await fs.rm(path.join(stage, BUNDLE));
    await fs.rm(path.join(stage, MANIFEST));

    const store = new GitKnowledgeStore(repoDir);
    await store.init();
    const index = new SqliteSearchIndex(path.join(stage, 'index.db'));
    let rebuiltPages: number;
    try {
      index.init();
      rebuiltPages = (await index.rebuildFromStore(store)).indexedPages;
    } finally {
      index.close();
    }

    let replaced: string | null = null;
    const moved: Array<[from: string, to: string]> = [];
    const move = async (from: string, to: string) => {
      await fs.rename(from, to);
      moved.push([from, to]);
    };
    try {
      if (present.length > 0) {
        replaced = path.join(target, `replaced-${new Date().toISOString().replace(/[:.]/g, '-')}`);
        await fs.mkdir(replaced, { mode: 0o700 });
        for (const name of present) await move(path.join(target, name), path.join(replaced, name));
      }
      for (const name of await fs.readdir(stage)) await move(path.join(stage, name), path.join(target, name));
    } catch (err) {
      for (const [from, to] of moved.reverse()) await fs.rename(to, from).catch(() => {});
      throw err;
    }
    return { targetDataDir: target, verifiedFiles: manifest.files.length, rebuiltPages, replaced };
  } finally {
    await fs.rm(work, { recursive: true, force: true });
  }
}

function flag(args: string[], name: string): string | undefined {
  const idx = args.indexOf(name);
  return idx !== -1 && args[idx + 1] && !args[idx + 1]!.startsWith('--') ? args[idx + 1] : undefined;
}

const USAGE = `Usage:
  backup create (--out <file.tar.gz> | --out-dir <folder> [--keep <n>]) [--data-dir <folder>]
  backup restore --in <file.tar.gz> [--target <folder>] [--force]`;

async function main(argv: string[]): Promise<unknown> {
  const [cmd, ...rest] = argv;
  const dataDir = process.env.DATA_DIR ?? './data';
  if (cmd === 'create') {
    const outDir = flag(rest, '--out-dir');
    const stamp = new Date().toISOString().replace(/\.\d+Z$/, 'Z').replace(/[-:]/g, '');
    const outPath = flag(rest, '--out') ?? (outDir ? path.join(outDir, `distral-${stamp}.tar.gz`) : undefined);
    const keep = flag(rest, '--keep');
    if (!outPath || (keep && !outDir) || (keep && !/^[1-9]\d*$/.test(keep))) throw new Error(USAGE);
    const res = await createBackupArchive({ dataDir: flag(rest, '--data-dir') ?? dataDir, outPath });
    const pruned = outDir && keep ? await pruneBackups(outDir, Number(keep)) : [];
    return { out: res.outPath, sha256: res.sha256, files: res.manifest.files.length, pruned };
  }
  if (cmd === 'restore') {
    const archivePath = flag(rest, '--in');
    if (!archivePath) throw new Error(USAGE);
    return restoreBackupArchive({
      archivePath,
      targetDataDir: flag(rest, '--target') ?? dataDir,
      force: rest.includes('--force'),
    });
  }
  throw new Error(USAGE);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).then(
    (res) => process.stdout.write(`${JSON.stringify(res, null, 2)}\n`),
    (err) => {
      process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
      process.exit(1);
    },
  );
}
