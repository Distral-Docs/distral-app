import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { crc32, inflateRawSync } from 'node:zlib';
import { simpleGit } from 'simple-git';
import { afterEach, describe, expect, it } from 'vitest';
import { AuthorizationError, NotFoundError, ValidationError, type AuthPrincipal } from '@distral/shared';
import {
  AuditStore,
  GitKnowledgeStore,
  KnowledgeService,
  SqliteSearchIndex,
  absolutizeAssetUrls,
  buildZipArchive,
  extractReferencedAssetPaths,
  rewriteAssetUrlsForExport,
} from '@distral/core';

const tempDirs: string[] = [];
const BASE = 'https://wiki.lantern.test';

async function createService(publicBaseUrl: string | undefined = BASE) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'distral-assets-'));
  tempDirs.push(dir);
  const store = new GitKnowledgeStore(path.join(dir, 'repo'));
  const index = new SqliteSearchIndex(path.join(dir, 'index.db'));
  const audit = new AuditStore(index.db);
  const knowledge = new KnowledgeService({ store, index, audit, publicBaseUrl });
  await knowledge.init();
  return { dir, store, index, knowledge };
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    await fs.rm(tempDirs.pop()!, { recursive: true, force: true });
  }
});

const admin: AuthPrincipal = {
  subject: 'alice@local',
  clientId: 'distral-test',
  scopes: ['knowledge:read', 'knowledge:write'],
  workspaces: ['*'],
  authType: 'pat',
  actorType: 'human',
};

const opsOnly: AuthPrincipal = { ...admin, subject: 'olly@local', workspaces: ['ops'] };

const SAMPLE_PNG = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
  'hex',
);

const basis = { mode: 'user_directed' as const, user_intent_summary: 'test' };

async function upload(knowledge: KnowledgeService, workspace = 'engineering', principal = admin) {
  return knowledge.uploadAsset(principal, {
    workspace,
    filename: 'lantern-diagram.png',
    data: SAMPLE_PNG,
    actor: principal.subject,
    client: 'test',
    authorization_basis: basis,
  });
}

/** Minimal ZIP reader: walks the central directory and inflates each entry, checking its CRC. */
function readZip(buf: Buffer): Map<string, Buffer> {
  const eocd = buf.lastIndexOf(Buffer.from('504b0506', 'hex'));
  expect(eocd).toBeGreaterThan(0);
  const count = buf.readUInt16LE(eocd + 10);
  const cdSize = buf.readUInt32LE(eocd + 12);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  expect(cdOffset + cdSize).toBe(eocd);

  const files = new Map<string, Buffer>();
  let p = cdOffset;
  for (let i = 0; i < count; i++) {
    expect(buf.readUInt32LE(p)).toBe(0x02014b50);
    const method = buf.readUInt16LE(p + 10);
    const crc = buf.readUInt32LE(p + 16);
    const compSize = buf.readUInt32LE(p + 20);
    const rawSize = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const localOffset = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString('utf8');

    expect(buf.readUInt32LE(localOffset)).toBe(0x04034b50);
    const localNameLen = buf.readUInt16LE(localOffset + 26);
    const localExtraLen = buf.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    const payload = buf.subarray(dataStart, dataStart + compSize);
    const data = method === 8 ? inflateRawSync(payload) : Buffer.from(payload);
    expect(data.length).toBe(rawSize);
    expect(crc32(data) >>> 0).toBe(crc);
    files.set(name, data);
    p += 46 + nameLen + extraLen + commentLen;
  }
  return files;
}

describe('uploaded images wait outside Git until a page is saved', () => {
  it('does not commit an upload, but can still show it before the page is saved', async () => {
    const { knowledge, store, index } = await createService();
    const git = simpleGit(store.repoDir);
    const before = await git.log();

    const uploaded = await upload(knowledge);
    expect(uploaded.staged).toBe(true);
    expect((await git.log()).total).toBe(before.total);
    await expect(store.readAssetFile(uploaded.asset_path)).rejects.toBeInstanceOf(NotFoundError);

    const shown = await knowledge.readAsset(admin, uploaded.asset_path);
    expect(shown.buffer.equals(SAMPLE_PNG)).toBe(true);
    expect(shown.mime_type).toBe('image/png');
    await expect(knowledge.readAsset(opsOnly, uploaded.asset_path)).rejects.toBeInstanceOf(
      AuthorizationError,
    );
    index.close();
  });

  it('commits the image together with the page that uses it, then clears it from staging', async () => {
    const { knowledge, store, index } = await createService();
    const created = await knowledge.createPage(admin, {
      page_path: 'wiki/engineering/lantern-overview.md',
      title: 'Lantern overview',
      page_type: 'architecture',
      content_markdown: '## Overview\n\nText only for now.\n',
      actor: 'alice@local',
      client: 'test',
      authorization_basis: basis,
    });

    const uploaded = await upload(knowledge);
    const updated = await knowledge.updatePage(admin, {
      page_path: 'wiki/engineering/lantern-overview.md',
      expected_revision: created.revision,
      content_markdown: `## Overview\n\n![Diagram](${uploaded.url} "Lantern diagram")\n`,
      actor: 'alice@local',
      client: 'test',
      authorization_basis: basis,
    });

    const git = simpleGit(store.repoDir);
    const files = await git.raw(['show', '--name-only', '--format=', updated.revision]);
    expect(files).toContain('wiki/engineering/lantern-overview.md');
    expect(files).toContain(uploaded.asset_path);
    expect((await store.readAssetFile(uploaded.asset_path)).buffer.equals(SAMPLE_PNG)).toBe(true);
    expect(await knowledge.staging.read(uploaded.asset_path)).toBeNull();
    index.close();
  });

  it('never commits an upload whose edit was cancelled, and deletes it after a week', async () => {
    const { knowledge, store, index } = await createService();
    const uploaded = await upload(knowledge);
    const git = simpleGit(store.repoDir);
    const tracked = await git.raw(['ls-files', 'assets']);
    expect(tracked.trim()).toBe('');

    const eightDaysLater = new Date(Date.now() + 8 * 24 * 60 * 60 * 1000);
    expect(await knowledge.staging.sweep(eightDaysLater)).toBe(1);
    await expect(knowledge.readAsset(admin, uploaded.asset_path)).rejects.toBeInstanceOf(
      NotFoundError,
    );
    index.close();
  });

  it('will not commit another space’s staged image into a page', async () => {
    const { knowledge, index } = await createService();
    const uploaded = await upload(knowledge, 'engineering');
    await expect(
      knowledge.createPage(opsOnly, {
        page_path: 'wiki/ops/borrowed.md',
        title: 'Borrowed image',
        page_type: 'note',
        content_markdown: `![x](${uploaded.url})\n`,
        actor: 'olly@local',
        client: 'test',
        authorization_basis: basis,
      }),
    ).rejects.toBeInstanceOf(AuthorizationError);
    index.close();
  });
});

describe('export links and ZIP contents', () => {
  async function seed() {
    const ctx = await createService();
    const uploaded = await upload(ctx.knowledge);
    await ctx.knowledge.createPage(admin, {
      page_path: 'wiki/engineering/ember/topology.md',
      title: 'Ember topology',
      page_type: 'architecture',
      content_markdown: [
        '## Diagram',
        '',
        `![Relative](${uploaded.url})`,
        '',
        `![Absolute](${BASE}${uploaded.url})`,
        '',
        '![Elsewhere](https://other.example/api/assets/engineering/remote-00000000.png)',
        '',
      ].join('\n'),
      actor: 'alice@local',
      client: 'test',
      authorization_basis: basis,
    });
    return { ...ctx, uploaded };
  }

  it('gives single-page and Markdown exports full image addresses', async () => {
    const { knowledge, index, uploaded } = await seed();
    const single = await knowledge.exportPage(admin, 'wiki/engineering/ember/topology.md');
    expect(single.raw_markdown).toContain(`![Relative](${BASE}/api/${uploaded.asset_path})`);
    expect(single.raw_markdown).toContain(`![Absolute](${BASE}/api/${uploaded.asset_path})`);
    expect(single.raw_markdown).not.toMatch(/\]\(\/api\/assets\//);
    expect(single.raw_markdown).toContain('https://other.example/api/assets/');

    const md = await knowledge.exportBundle(admin, { workspace: 'engineering', format: 'markdown' });
    const text = md.data.toString('utf8');
    expect(text).toContain(`![Relative](${BASE}/api/${uploaded.asset_path})`);
    expect(text).not.toMatch(/\]\(\/api\/assets\//);
    index.close();
  });

  it('writes a ZIP that unpacks, with every image it links to inside it', async () => {
    const { knowledge, index, uploaded } = await seed();
    const zip = await knowledge.exportBundle(admin, { workspace: 'engineering', format: 'zip' });
    const files = readZip(zip.data);

    expect([...files.keys()].sort()).toEqual(
      ['INDEX.md', uploaded.asset_path, 'wiki/engineering/ember/topology.md'].sort(),
    );
    expect(files.get(uploaded.asset_path)!.equals(SAMPLE_PNG)).toBe(true);

    const page = files.get('wiki/engineering/ember/topology.md')!.toString('utf8');
    expect(page).toContain(`![Relative](../../../${uploaded.asset_path})`);
    expect(page).toContain(`![Absolute](../../../${uploaded.asset_path})`);
    // Another server's image is not ours to bundle, so it keeps its address.
    expect(page).toContain('https://other.example/api/assets/engineering/remote-00000000.png');
    expect(zip.asset_count).toBe(1);
    index.close();
  });
});

describe('asset reference helpers', () => {
  it('extraction and rewriting agree on what counts as an image', () => {
    const md = [
      '![a](/api/assets/eng/a-1.png)',
      `![b](${BASE}/api/assets/eng/b-1.png "Title")`,
      '![c](assets/eng/c-1.png)',
      '<img src="assets/eng/d-1.png" alt="d">',
      '[not an image path](/api/assets/eng/readme.txt)',
      '![e](https://other.example/api/assets/eng/e-1.png)',
    ].join('\n');
    const opts = { origins: [BASE] };
    expect(extractReferencedAssetPaths(md, opts).sort()).toEqual([
      'assets/eng/a-1.png',
      'assets/eng/b-1.png',
      'assets/eng/c-1.png',
      'assets/eng/d-1.png',
      'assets/eng/readme.txt',
    ]);
    const rewritten = rewriteAssetUrlsForExport(md, 'wiki/eng/page.md', opts);
    expect(rewritten).toContain('![a](../../assets/eng/a-1.png)');
    expect(rewritten).toContain('![b](../../assets/eng/b-1.png "Title")');
    expect(rewritten).toContain('![c](../../assets/eng/c-1.png)');
    expect(rewritten).toContain('<img src="../../assets/eng/d-1.png"');
    expect(rewritten).toContain('(../../assets/eng/readme.txt)');
    expect(rewritten).toContain('https://other.example/api/assets/eng/e-1.png');

    const absolute = absolutizeAssetUrls(md, `${BASE}/`, opts);
    expect(absolute).toContain(`![a](${BASE}/api/assets/eng/a-1.png)`);
    expect(absolute).toContain(`![c](${BASE}/api/assets/eng/c-1.png)`);
  });

  it('recognizes its own images when it runs under a path prefix (a Distral Cloud workspace)', () => {
    const CLOUD = 'https://cloud.example.test/w/acme';
    const md = [
      `![a](${CLOUD}/api/assets/eng/a-1.png)`,
      '![b](/api/assets/eng/b-1.png)',
      '![c](https://cloud.example.test/w/other/api/assets/eng/c-1.png)',
      '![d](https://cloud.example.test/api/assets/eng/d-1.png)',
    ].join('\n');
    const opts = { origins: [CLOUD] };
    // Another workspace on the same host, or the bare host, is not this server.
    expect(extractReferencedAssetPaths(md, opts).sort()).toEqual(['assets/eng/a-1.png', 'assets/eng/b-1.png']);
    const absolute = absolutizeAssetUrls(md, CLOUD, opts);
    expect(absolute).toContain(`![b](${CLOUD}/api/assets/eng/b-1.png)`);
    expect(absolute).toContain('![c](https://cloud.example.test/w/other/api/assets/eng/c-1.png)');
  });

  it('refuses a ZIP with more entries than the format can count', async () => {
    const entries = Array.from({ length: 0x10000 }, (_, i) => ({
      name: `f${i}.txt`,
      data: Buffer.alloc(0),
    }));
    await expect(buildZipArchive(entries)).rejects.toBeInstanceOf(ValidationError);
  });
});
