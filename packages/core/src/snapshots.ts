import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { gzipSync } from 'node:zlib';
import { z } from 'zod';
import { NotFoundError, ValidationError } from '@distral/shared';
import type { GitKnowledgeStore } from './git-store.js';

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

function sanitizeSnapshotId(raw: string): string {
  const id = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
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
  const commitSha = input.commit_sha?.trim() || (await store.getHeadSha());
  const tag = `${TAG_PREFIX}${id}`;
  await store.createTag(tag, commitSha, input.label ?? `Snapshot ${id}`);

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

async function readBlobAtCommit(repoDir: string, commitSha: string, filePath: string): Promise<Buffer> {
  const { stdout } = await execFileAsync('git', ['show', `${commitSha}:${filePath}`], {
    cwd: repoDir,
    encoding: 'buffer',
    maxBuffer: 50 * 1024 * 1024,
  });
  return stdout;
}

/**
 * Exports a pinned snapshot as a reproducible `.tar.gz` archive containing
 * sorted repository files at `snapshot.commit_sha` plus a SHA-256 `snapshot-manifest.json`.
 */
export async function exportSnapshotTarball(
  store: GitKnowledgeStore,
  snapshot: SnapshotRecord,
): Promise<{ filename: string; buffer: Buffer; sha256: string; file_count: number }> {
  const files = (await store.listFilesAtCommit(snapshot.commit_sha)).sort((a, b) =>
    a < b ? -1 : a > b ? 1 : 0,
  );
  const entries: Array<{ path: string; data: Buffer }> = [];
  const manifestFiles: Array<{ path: string; size: number; sha256: string }> = [];

  for (const rel of files) {
    const data = await readBlobAtCommit(store.repoDir, snapshot.commit_sha, rel);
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
