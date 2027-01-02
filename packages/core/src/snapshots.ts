import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { gzipSync } from 'node:zlib';
import { z } from 'zod';
import { NotFoundError, ValidationError, parseCanonicalMarkdown, sha256, trimChar } from '@distral/shared';
import type { GitKnowledgeStore, StoredPage } from './git-store.js';

const execFileAsync = promisify(execFile);

export const SnapshotRecordSchema = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9._-]{0,79}$/),
  label: z.string().min(1).max(200),
  commit_sha: z.string().min(7).max(64),
  tag: z.string().min(1).max(160),
  created_at: z.string().min(1),
  created_by: z.string().min(1),
  description: z.string().max(1000).optional(),
});

export type SnapshotRecord = z.infer<typeof SnapshotRecordSchema>;

const SNAPSHOT_INDEX_PATH = '_schema/snapshots.json';
const TAG_PREFIX = 'distral-snapshot/';
const COMMIT_SHA = /^[a-f0-9]{7,64}$/i;

function sanitizeSnapshotId(raw: string): string {
  const id = trimChar(raw.trim().toLowerCase().replace(/[^a-z0-9._-]+/g, '-'), '-').slice(0, 80);
  if (!id || !/^[a-z0-9]/.test(id)) {
    throw new ValidationError(`Invalid snapshot id "${raw}"`);
  }
  return id;
}

export async function listSnapshots(store: GitKnowledgeStore): Promise<SnapshotRecord[]> {
  try {
    const raw = await store.readRawRepoFile(SNAPSHOT_INDEX_PATH);
    const parsed = z.array(SnapshotRecordSchema).safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : [];
  } catch (err) {
    if (err instanceof NotFoundError) return [];
    throw err;
  }
}

export async function resolveSnapshot(store: GitKnowledgeStore, snapshotId: string): Promise<SnapshotRecord> {
  const list = await listSnapshots(store);
  const hit = list.find((s) => s.id === snapshotId || s.commit_sha === snapshotId || s.tag === snapshotId);
  if (!hit) {
    throw new NotFoundError(`Snapshot "${snapshotId}" not found`);
  }
  return hit;
}

/** The full SHA of an existing commit, so a snapshot can't name a tag, a branch or nothing at all. */
async function resolveCommit(repoDir: string, commitSha: string): Promise<string> {
  if (!COMMIT_SHA.test(commitSha)) throw new ValidationError(`Invalid commit SHA "${commitSha}"`);
  try {
    const { stdout } = await execFileAsync('git', ['rev-parse', '--verify', '--quiet', `${commitSha}^{commit}`], {
      cwd: repoDir,
    });
    return stdout.trim();
  } catch {
    throw new NotFoundError(`Commit ${commitSha} not found`);
  }
}

/**
 * Pins the current Git HEAD (or a specified commit SHA) as an immutable snapshot tag
 * recorded in `_schema/snapshots.json`.
 */
export async function createSnapshot(
  store: GitKnowledgeStore,
  input: {
    id: string;
    label?: string;
    description?: string;
    commit_sha?: string;
    actor: string;
  },
): Promise<SnapshotRecord> {
  const id = sanitizeSnapshotId(input.id);
  const existing = await listSnapshots(store);
  if (existing.some((s) => s.id === id)) {
    throw new ValidationError(`Snapshot "${id}" already exists`);
  }
  const commitSha = await resolveCommit(store.repoDir, input.commit_sha?.trim() || (await store.getHeadSha()));
  const tag = `${TAG_PREFIX}${id}`;
  const label = input.label?.trim() || `Snapshot ${id}`;
  await execFileAsync('git', ['tag', '-a', tag, commitSha, '-m', label], { cwd: store.repoDir }).catch(() => {
    throw new ValidationError(`Git tag "${tag}" could not be created; it may already exist`);
  });

  const record: SnapshotRecord = {
    id,
    label: input.label?.trim() || id,
    commit_sha: commitSha,
    tag,
    created_at: new Date().toISOString(),
    created_by: input.actor,
    ...(input.description?.trim() ? { description: input.description.trim() } : {}),
  };
  const next = [...existing, record];
  try {
    await store.commitFilesAtomic(
      [
        {
          relPath: SNAPSHOT_INDEX_PATH,
          content: `${JSON.stringify(next, null, 2)}\n`,
        },
      ],
      {
        operation: 'snapshot_create',
        actor: input.actor,
        client: 'distral-snapshot',
        pageIds: [],
        summary: `Create snapshot ${id} at ${commitSha.slice(0, 12)}`,
      },
    );
  } catch (err) {
    // Without its record the tag would block the name and never be listed.
    await execFileAsync('git', ['tag', '-d', tag], { cwd: store.repoDir }).catch(() => {});
    throw err;
  }
  return record;
}

/**
 * Builds a deterministic POSIX USTAR tar header (512 bytes) with zeroed mtime/uid/gid/uname/gname
 * so exporting the same Git commit twice always produces the exact same bytes and SHA-256.
 */
function ustarHeader(entryPath: string, size: number, mode = 0o644): Buffer {
  const buf = Buffer.alloc(512, 0);
  const normalized = entryPath.replace(/\\/g, '/').replace(/^\/+/, '');
  let name = normalized;
  let prefix = '';
  if (Buffer.byteLength(normalized, 'utf8') > 100) {
    const slash = normalized.lastIndexOf('/', 155);
    if (slash > 0 && Buffer.byteLength(normalized.slice(slash + 1), 'utf8') <= 100) {
      prefix = normalized.slice(0, slash);
      name = normalized.slice(slash + 1);
    } else {
      throw new ValidationError(`Archive entry path too long for USTAR: ${normalized}`);
    }
  }
  buf.write(name, 0, 100, 'utf8');
  buf.write(mode.toString(8).padStart(7, '0') + '\0', 100, 8, 'ascii');
  buf.write('0000000\0', 108, 8, 'ascii'); // uid = 0
  buf.write('0000000\0', 116, 8, 'ascii'); // gid = 0
  buf.write(size.toString(8).padStart(11, '0') + '\0', 124, 12, 'ascii');
  buf.write('00000000000\0', 136, 12, 'ascii'); // mtime = 0 (deterministic)
  buf.write('        ', 148, 8, 'ascii'); // checksum placeholder
  buf.write('0', 156, 1, 'ascii'); // regular file
  buf.write('ustar\0', 257, 6, 'ascii');
  buf.write('00', 263, 2, 'ascii');
  if (prefix) buf.write(prefix, 345, 155, 'utf8');

  let sum = 0;
  for (let i = 0; i < 512; i += 1) sum += buf[i]!;
  buf.write(sum.toString(8).padStart(6, '0') + '\0 ', 148, 8, 'ascii');
  return buf;
}

export function buildDeterministicTar(entries: Array<{ path: string; data: Buffer }>): Buffer {
  const sorted = [...entries].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const chunks: Buffer[] = [];
  for (const entry of sorted) {
    chunks.push(ustarHeader(entry.path, entry.data.length));
    chunks.push(entry.data);
    const rem = entry.data.length % 512;
    if (rem !== 0) chunks.push(Buffer.alloc(512 - rem, 0));
  }
  chunks.push(Buffer.alloc(1024, 0)); // two 512-byte EOF blocks
  return Buffer.concat(chunks);
}

/** Every file in a commit. `-z` keeps names Git would otherwise quote, such as `船.md`. */
export async function listFilesAtCommit(repoDir: string, commitSha: string, prefix = ''): Promise<string[]> {
  if (!COMMIT_SHA.test(commitSha)) throw new ValidationError(`Invalid commit SHA "${commitSha}"`);
  const args = ['ls-tree', '-r', '-z', '--name-only', commitSha, ...(prefix ? ['--', prefix] : [])];
  const { stdout } = await execFileAsync('git', args, { cwd: repoDir, maxBuffer: 256 * 1024 * 1024 });
  return stdout.split('\0').filter(Boolean).sort();
}

/** Reads many files of one commit through a single `git cat-file`, instead of one process per file. */
async function readBlobsAtCommit(repoDir: string, commitSha: string, files: string[]): Promise<Map<string, Buffer>> {
  // One name per line is all cat-file reads, so a name with a line break in it can't be asked for.
  const names = files.filter((f) => !f.includes('\n'));
  const out = new Map<string, Buffer>();
  if (names.length === 0) return out;
  const raw = await new Promise<Buffer>((resolve, reject) => {
    const child = spawn('git', ['cat-file', '--batch'], { cwd: repoDir, stdio: ['pipe', 'pipe', 'pipe'] });
    const chunks: Buffer[] = [];
    let stderr = '';
    child.stdout.on('data', (d: Buffer) => chunks.push(d));
    child.stderr.on('data', (d: Buffer) => (stderr += d.toString()));
    child.on('error', reject);
    child.on('close', (code) =>
      code === 0 ? resolve(Buffer.concat(chunks)) : reject(new Error(stderr.trim() || `git cat-file exited with ${code}`)),
    );
    child.stdin.on('error', () => {});
    child.stdin.end(names.map((f) => `${commitSha}:${f}\n`).join(''));
  });
  let at = 0;
  for (const name of names) {
    const eol = raw.indexOf(10, at);
    const header = raw.subarray(at, eol).toString('utf8');
    const size = /^[a-f0-9]+ \w+ (\d+)$/.exec(header)?.[1];
    at = eol + 1;
    if (size === undefined) continue; // "<name> missing"
    out.set(name, raw.subarray(at, at + Number(size)));
    at += Number(size) + 1;
  }
  return out;
}

/**
 * The pages of a snapshot. A commit never changes, so its pages are read from Git once and kept:
 * otherwise every search of a snapshot would read the whole wiki again.
 */
export class SnapshotPages {
  private readonly cache = new Map<string, Promise<Map<string, StoredPage>>>();

  constructor(
    private readonly store: GitKnowledgeStore,
    private readonly keep = 2,
  ) {}

  get(commitSha: string): Promise<Map<string, StoredPage>> {
    const hit = this.cache.get(commitSha);
    if (hit) {
      this.cache.delete(commitSha);
      this.cache.set(commitSha, hit);
      return hit;
    }
    const loading = this.load(commitSha);
    this.cache.set(commitSha, loading);
    loading.catch(() => this.cache.delete(commitSha));
    while (this.cache.size > this.keep) this.cache.delete(this.cache.keys().next().value!);
    return loading;
  }

  private async load(commitSha: string): Promise<Map<string, StoredPage>> {
    const found = await Promise.all(['wiki', 'docs'].map((zone) => listFilesAtCommit(this.store.repoDir, commitSha, zone)));
    const files = found.flat().filter((f) => f.endsWith('.md'));
    const blobs = await readBlobsAtCommit(this.store.repoDir, commitSha, files);
    const pages = new Map<string, StoredPage>();
    for (const [pagePath, blob] of blobs) {
      const raw = blob.toString('utf8');
      try {
        const { frontmatter, body } = parseCanonicalMarkdown(raw);
        pages.set(pagePath, { pagePath, raw, frontmatter, body, contentHash: sha256(raw), revision: commitSha });
      } catch {
        // A file that isn't a page (yet) at that commit.
      }
    }
    return pages;
  }
}

/**
 * Exports a pinned snapshot as a reproducible `.tar.gz` archive containing
 * sorted repository files at `snapshot.commit_sha` plus a SHA-256 `snapshot-manifest.json`.
 *
 * The archive holds the whole repository: every space, raw captures and `_schema/`. Callers must
 * only hand it to someone who may read all of it.
 */
export async function exportSnapshotTarball(
  store: GitKnowledgeStore,
  snapshot: SnapshotRecord,
): Promise<{ filename: string; buffer: Buffer; sha256: string; file_count: number }> {
  const files = await listFilesAtCommit(store.repoDir, snapshot.commit_sha);
  const blobs = await readBlobsAtCommit(store.repoDir, snapshot.commit_sha, files);
  const entries: Array<{ path: string; data: Buffer }> = [];
  const manifestFiles: Array<{ path: string; size: number; sha256: string }> = [];

  for (const rel of files) {
    const data = blobs.get(rel);
    if (!data) throw new ValidationError(`Could not read "${rel}" from snapshot "${snapshot.id}"`);
    const hash = createHash('sha256').update(data).digest('hex');
    entries.push({ path: rel, data });
    manifestFiles.push({ path: rel, size: data.length, sha256: hash });
  }

  const manifest = {
    snapshot_id: snapshot.id,
    label: snapshot.label,
    commit_sha: snapshot.commit_sha,
    tag: snapshot.tag,
    created_at: snapshot.created_at,
    files: manifestFiles,
  };
  entries.push({
    path: 'snapshot-manifest.json',
    data: Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, 'utf8'),
  });

  const tar = buildDeterministicTar(entries);
  const gz = gzipSync(tar, { level: 6, mtime: 0 } as Parameters<typeof gzipSync>[1]);
  return {
    filename: `distral-snapshot-${snapshot.id}-${snapshot.commit_sha.slice(0, 7)}.tar.gz`,
    buffer: gz,
    sha256: createHash('sha256').update(gz).digest('hex'),
    file_count: files.length,
  };
}
