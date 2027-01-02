import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import { createSnapshot } from '@distral/core';
import type { AuthPrincipal, Scope } from '@distral/shared';
import { createDistralApp, type DistralAppInstance } from '../src/app.js';
import { createPat } from '../src/auth/tokens.js';
import { createBackupArchive, pruneBackups, restoreBackupArchive } from '../src/cli-backup.js';
import { loadServerConfig } from '../src/config.js';

const ORIGIN = 'http://127.0.0.1:4555';
const ADMIN: AuthPrincipal = {
  subject: 'admin',
  clientId: 'test',
  scopes: ['knowledge:read', 'knowledge:write', 'admin'],
  workspaces: ['*'],
  authType: 'pat',
  actorType: 'human',
};

const temps: string[] = [];
const running: DistralAppInstance[] = [];
const tempDir = async (name: string) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), name));
  temps.push(dir);
  return dir;
};
afterEach(async () => {
  for (const inst of running.splice(0)) inst.close();
  for (const dir of temps.splice(0)) await fs.rm(dir, { recursive: true, force: true });
});

async function start(dataDir: string, env: Record<string, string> = {}): Promise<DistralAppInstance> {
  const inst = await createDistralApp(
    loadServerConfig({ DATA_DIR: dataDir, BASE_URL: ORIGIN, AUTH_MODE: 'local', LOCAL_ADMIN_PASSWORD: 'test-password-12345', ...env }),
  );
  running.push(inst);
  return inst;
}

const write = (inst: DistralAppInstance, page_path: string, title: string, text: string) =>
  inst.knowledge.createPage(ADMIN, {
    page_path,
    title,
    content_markdown: `# ${title}\n\n${text}`,
    actor: 'admin',
    client: 'test',
    authorization_basis: { mode: 'user_directed', user_intent_summary: 'seed the test wiki' },
  });

const token = (inst: DistralAppInstance, subject: string, scopes: Scope[], workspaces = ['*'], pinnedSnapshotId?: string) =>
  createPat(inst.authStore, { label: subject, subject, scopes, workspaces, ...(pinnedSnapshotId ? { pinnedSnapshotId } : {}) }).token;

const call = (inst: DistralAppInstance, pat: string, url: string, init: RequestInit = {}) =>
  inst.app.request(`${ORIGIN}${url}`, { ...init, headers: { authorization: `Bearer ${pat}`, 'content-type': 'application/json' } });

async function mcp(inst: DistralAppInstance, pat: string, method: string, params: unknown = {}) {
  const res = await inst.app.request(`${ORIGIN}/mcp`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${pat}`,
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      'mcp-protocol-version': '2025-06-18',
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  return (await res.json()) as { result: { tools?: Array<{ name: string }>; content?: Array<{ text: string }> } };
}

describe('snapshots', () => {
  async function wikiWithSnapshot() {
    const inst = await start(await tempDir('distral-snap-'));
    await write(inst, 'wiki/eng/plan.md', 'Plan', 'The first plan.');
    await write(inst, 'wiki/hr/pay.md', 'Pay', 'PRIVATE_SALARY_VALUE');
    await write(inst, 'wiki/eng/船.md', 'Ship', 'A page with a name Git would quote.');
    const snap = await createSnapshot(inst.knowledge.store, { id: 'v1', actor: 'admin' });
    const plan = await inst.knowledge.readPage(ADMIN, { page_path: 'wiki/eng/plan.md' });
    await inst.knowledge.updatePage(ADMIN, {
      page_path: 'wiki/eng/plan.md',
      expected_revision: plan.revision,
      content_markdown: '# Plan\n\nThe second plan.',
      actor: 'admin',
      client: 'test',
      authorization_basis: { mode: 'user_directed', user_intent_summary: 'change the plan' },
    });
    return { inst, snap };
  }

  it('lets only an admin of the whole wiki make or download one', async () => {
    const { inst } = await wikiWithSnapshot();
    const reader = token(inst, 'reader', ['knowledge:read'], ['eng']);
    const writer = token(inst, 'writer', ['knowledge:read', 'knowledge:write']);
    const spaceAdmin = token(inst, 'space-admin', ['knowledge:read', 'admin'], ['eng']);
    const admin = token(inst, 'root', ['knowledge:read', 'admin']);

    for (const pat of [reader, writer, spaceAdmin]) {
      expect((await call(inst, pat, '/api/snapshots/v1/export')).status).toBe(403);
      expect((await call(inst, pat, '/api/snapshots', { method: 'POST', body: '{"id":"v2"}' })).status).toBe(403);
    }
    const res = await call(inst, admin, '/api/snapshots/v1/export');
    expect(res.status).toBe(200);
    const tar = gunzipSync(Buffer.from(await res.arrayBuffer())).toString('utf8');
    expect(tar).toContain('PRIVATE_SALARY_VALUE');
    expect(tar).toContain('wiki/eng/船.md');
    expect((await call(inst, admin, '/api/snapshots', { method: 'POST', body: '{"id":"v2"}' })).status).toBe(201);
  });

  it('shows pages as they were, and only those the reader may see', async () => {
    const { inst } = await wikiWithSnapshot();
    const reader = token(inst, 'reader', ['knowledge:read'], ['eng']);

    const page = (await (await call(inst, reader, '/api/page?path=wiki/eng/plan.md&snapshot_id=v1')).json()) as { content_markdown: string };
    expect(page.content_markdown).toContain('The first plan.');
    expect((await call(inst, reader, '/api/page?path=wiki/hr/pay.md&snapshot_id=v1')).status).toBe(403);

    const search = await (await call(inst, reader, '/api/search?q=private_salary_value&snapshot_id=v1')).text();
    expect(search).not.toContain('pay.md');
    const tree = await (await call(inst, reader, '/api/tree?snapshot_id=v1')).text();
    expect(tree).toContain('wiki/eng/船.md');
    expect(tree).not.toContain('pay.md');
  });

  it('holds developer docs too, under the same rules', async () => {
    const inst = await start(await tempDir('distral-snap-'));
    await write(inst, 'docs/eng/start.md', 'Start', 'The first start guide.');
    await write(inst, 'docs/hr/pay.md', 'Pay', 'The first pay guide.');
    await write(inst, 'wiki/eng/plan.md', 'Plan', 'The first plan.');
    await createSnapshot(inst.knowledge.store, { id: 'v1', actor: 'admin' });
    const reader = token(inst, 'reader', ['knowledge:read'], ['eng']);

    const page = await call(inst, reader, '/api/page?path=docs/eng/start.md&snapshot_id=v1');
    expect(((await page.json()) as { content_markdown: string }).content_markdown).toContain('The first start guide.');
    expect((await call(inst, reader, '/api/page?path=docs/hr/pay.md&snapshot_id=v1')).status).toBe(403);
    const tree = (await (await call(inst, reader, '/api/tree?snapshot_id=v1')).json()) as { docs: unknown };
    expect(JSON.stringify(tree.docs)).toContain('docs/eng/start.md');
    expect(JSON.stringify(tree)).not.toContain('pay.md');
    const found = async (query: string) =>
      ((await (await call(inst, reader, `/api/search?q=first&snapshot_id=v1${query}`)).json()) as { hits: Array<{ page_path: string }> }).hits.map((h) => h.page_path).sort();
    expect(await found('')).toEqual(['docs/eng/start.md', 'wiki/eng/plan.md']);
    expect(await found('&zone=docs')).toEqual(['docs/eng/start.md']);
    expect(await found('&visibility=public')).toEqual([]);
  });

  it('hides a page from old snapshots once it moves out of reach', async () => {
    const { inst } = await wikiWithSnapshot();
    const reader = token(inst, 'reader', ['knowledge:read'], ['eng']);
    const plan = await inst.knowledge.readPage(ADMIN, { page_path: 'wiki/eng/plan.md' });
    await inst.knowledge.movePage(ADMIN, {
      page_path: 'wiki/eng/plan.md',
      new_path: 'wiki/hr/plan.md',
      expected_revision: plan.revision,
      actor: 'admin',
      client: 'test',
      authorization_basis: { mode: 'user_directed', user_intent_summary: 'move it out of eng' },
    });
    expect((await call(inst, reader, '/api/page?path=wiki/eng/plan.md&snapshot_id=v1')).status).toBe(403);
  });

  it('keeps a pinned token on its snapshot, on every route and tool', async () => {
    const { inst, snap } = await wikiWithSnapshot();
    const pinned = token(inst, 'auditor', ['knowledge:read'], ['*'], snap.id);

    const page = (await (await call(inst, pinned, '/api/page?path=wiki/eng/plan.md')).json()) as { content_markdown: string };
    expect(page.content_markdown).toContain('The first plan.');
    for (const url of ['/api/page?path=wiki/eng/plan.md&snapshot_id=other', '/api/schema', '/api/graph', '/api/proposals', '/api/export']) {
      const res = await call(inst, pinned, url);
      expect([url, res.status]).toEqual([url, 403]);
    }
    const login = await inst.app.request(`${ORIGIN}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ pat: pinned }),
    });
    expect(login.status).toBe(403);

    const tools = (await mcp(inst, pinned, 'tools/list')).result.tools!.map((t) => t.name).sort();
    expect(tools).toEqual(['list_pages', 'read_page', 'search_knowledge']);
    const batch = await mcp(inst, pinned, 'tools/call', { name: 'read_page', arguments: { page_paths: ['wiki/eng/plan.md'] } });
    expect(batch.result.content![0]!.text).toContain('The first plan.');

    expect(() => token(inst, 'writer', ['knowledge:read', 'knowledge:write'], ['*'], snap.id)).toThrow('knowledge:read');
  });
});

describe('backup and restore', () => {
  it('brings back everything a server keeps', async () => {
    const dataDir = await tempDir('distral-data-');
    const inst = await start(dataDir);
    await write(inst, 'wiki/eng/plan.md', 'Plan', 'Kept.');
    await createSnapshot(inst.knowledge.store, { id: 'v1', actor: 'admin' });
    const pat = token(inst, 'agent', ['knowledge:read']);
    for (const [file, text] of [['evidence/ab/blob.json', '{"big":true}'], ['live/docs/draft.bin', 'unsaved draft'], ['extensions/x/manifest.json', '{}']] as const) {
      await fs.mkdir(path.dirname(path.join(dataDir, file)), { recursive: true });
      await fs.writeFile(path.join(dataDir, file), text);
    }
    const secret = await fs.readFile(path.join(dataDir, '.jwt-secret'), 'utf8');

    // While the server is running, as the nightly job does.
    const out = path.join(await tempDir('distral-out-'), 'backup.tar.gz');
    await createBackupArchive({ dataDir, outPath: out });
    expect((await fs.stat(out)).mode & 0o077).toBe(0);

    const target = path.join(await tempDir('distral-new-'), 'data');
    const restored = await restoreBackupArchive({ archivePath: out, targetDataDir: target });
    expect(restored.rebuiltPages).toBeGreaterThan(0);
    expect(await fs.readFile(path.join(target, '.jwt-secret'), 'utf8')).toBe(secret);
    expect(await fs.readFile(path.join(target, 'evidence/ab/blob.json'), 'utf8')).toBe('{"big":true}');
    expect(await fs.readFile(path.join(target, 'live/docs/draft.bin'), 'utf8')).toBe('unsaved draft');
    expect(await fs.readFile(path.join(target, 'extensions/x/manifest.json'), 'utf8')).toBe('{}');
    const git = (...args: string[]) => execFileSync('git', args, { cwd: path.join(target, 'repo') }).toString().trim();
    expect(git('remote')).toBe('');
    expect(git('tag')).toBe('distral-snapshot/v1');

    const again = await start(target);
    const page = await call(again, pat, '/api/page?path=wiki/eng/plan.md');
    expect(page.status).toBe(200);
    expect(((await page.json()) as { content_markdown: string }).content_markdown).toContain('Kept.');
  });

  it('leaves existing data alone unless told to, and never deletes it', async () => {
    const dataDir = await tempDir('distral-data-');
    const inst = await start(dataDir);
    await write(inst, 'wiki/eng/plan.md', 'Plan', 'In the backup.');
    const out = path.join(await tempDir('distral-out-'), 'backup.tar.gz');
    await createBackupArchive({ dataDir, outPath: out });
    await write(inst, 'wiki/eng/later.md', 'Later', 'Written after the backup.');

    // Still running: its databases are open.
    await expect(restoreBackupArchive({ archivePath: out, targetDataDir: dataDir, force: true })).rejects.toThrow('still running');
    inst.close();
    running.splice(0);
    await expect(restoreBackupArchive({ archivePath: out, targetDataDir: dataDir })).rejects.toThrow('--force');

    const broken = path.join(path.dirname(out), 'broken.tar.gz');
    await fs.writeFile(broken, (await fs.readFile(out)).subarray(0, 2000));
    await expect(restoreBackupArchive({ archivePath: broken, targetDataDir: dataDir, force: true })).rejects.toThrow();
    expect(await fs.readFile(path.join(dataDir, 'repo/wiki/eng/later.md'), 'utf8')).toContain('Written after');

    const { replaced } = await restoreBackupArchive({ archivePath: out, targetDataDir: dataDir, force: true });
    await expect(fs.access(path.join(dataDir, 'repo/wiki/eng/later.md'))).rejects.toThrow();
    expect(await fs.readFile(path.join(replaced!, 'repo/wiki/eng/later.md'), 'utf8')).toContain('Written after');
  });

  it('keeps the newest archives and touches nothing else', async () => {
    const dir = await tempDir('distral-keep-');
    const names = ['distral-20270101T030000Z.tar.gz', 'distral-20270102T030000Z.tar.gz', 'distral-20270103T030000Z.tar.gz', 'notes.tar.gz'];
    for (const name of names) await fs.writeFile(path.join(dir, name), '');
    expect(await pruneBackups(dir, 2)).toEqual([names[0]]);
    expect((await fs.readdir(dir)).sort()).toEqual(names.slice(1));
  });
});

const hasHelm = (() => {
  try {
    execFileSync('helm', ['version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

describe.skipIf(!hasHelm)('the Helm chart', () => {
  const chart = path.resolve(import.meta.dirname, '../../../deploy/helm/distral');
  const render = (...set: string[]) =>
    execFileSync('helm', ['template', 'wiki', chart, ...set.flatMap((s) => ['--set', s])], { stdio: 'pipe' }).toString();

  it('writes backups to a volume that outlives the job', () => {
    const out = render('env.BASE_URL=https://docs.example.com', 'backup.enabled=true');
    const job = out.slice(out.indexOf('kind: CronJob'));
    expect(job).not.toContain('emptyDir');
    expect(job.slice(0, job.indexOf('\n---'))).toContain('claimName: wiki-distral-backups');
    expect(out).toContain('helm.sh/resource-policy: keep');
    expect(out).toContain('fsGroup: 1000');
  });

  it('asks for the address, and refuses backups with nothing to back up', () => {
    expect(() => render()).toThrow();
    expect(() => render('env.BASE_URL=https://x.example', 'backup.enabled=true', 'persistence.enabled=false')).toThrow();
    expect(render('env.BASE_URL=https://x.example', 'persistence.enabled=false')).toContain('emptyDir: {}');
  });
});
