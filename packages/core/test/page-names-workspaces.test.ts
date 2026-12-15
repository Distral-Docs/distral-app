import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import { serializeCanonicalMarkdown, type AuthPrincipal } from '@distral/shared';
import {
  AuditStore,
  GitKnowledgeStore,
  KnowledgeService,
  ProposalService,
  SqliteSearchIndex,
} from '@distral/core';

const execFileAsync = promisify(execFile);
const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()!();
});

const admin: AuthPrincipal = {
  subject: 'alice@local',
  clientId: 'test',
  scopes: ['knowledge:read', 'knowledge:write'],
  workspaces: ['*'],
  authType: 'pat',
  actorType: 'agent',
};

const lanternOnly: AuthPrincipal = { ...admin, subject: 'lantern@local', workspaces: ['lantern'] };

const basis = { mode: 'user_directed' as const, user_intent_summary: 'test' };

async function setup() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'distral-names-'));
  const repoDir = path.join(dir, 'repo');
  const store = new GitKnowledgeStore(repoDir);
  const index = new SqliteSearchIndex(path.join(dir, 'index.db'));
  const audit = new AuditStore(index.db);
  const knowledge = new KnowledgeService({ store, index, audit });
  await knowledge.init();
  const proposals = new ProposalService({ db: index.db, knowledge });
  proposals.init();
  cleanups.push(async () => {
    index.close();
    await fs.rm(dir, { recursive: true, force: true });
  });
  const create = (page_path: string, title = 'Page') =>
    knowledge.createPage(admin, {
      page_path,
      title,
      content_markdown: `# ${title}\n\nBody.\n`,
      actor: 'test',
      client: 'test',
      authorization_basis: basis,
    });
  return { repoDir, knowledge, proposals, create };
}

describe('new page file names', () => {
  it.each(['lantern/', 'wiki/lantern/.md', 'wiki/lantern/..md', 'wiki/lantern/-.md', 'wiki/.hidden/notes.md', 'wiki/lantern/.notes.md'])(
    'rejects %s on create',
    async (pagePath) => {
      const { create, knowledge } = await setup();
      await expect(create(pagePath)).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
      expect(await knowledge.store.pageExists('wiki/lantern/.md')).toBe(false);
    },
  );

  it('still creates ordinary and non-Latin names', async () => {
    const { create } = await setup();
    await expect(create('wiki/lantern/release-plan.md')).resolves.toMatchObject({
      page_path: 'wiki/lantern/release-plan.md',
    });
    await expect(create('wiki/lantern/設計.md')).resolves.toMatchObject({ page_path: 'wiki/lantern/設計.md' });
  });

  it('rejects a nameless file in a create proposal before it is staged', async () => {
    const { proposals } = await setup();
    await expect(
      proposals.proposeChange(admin, {
        operation: 'create',
        page_path: 'lantern/',
        title: 'Nameless',
        content_markdown: '# Nameless\n',
        actor: 'test',
        client: 'test',
        authorization_basis: basis,
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
  });

  it('keeps an existing nameless page readable and editable so it can be fixed', async () => {
    const { repoDir, knowledge } = await setup();
    const now = '2026-12-15T06:00:00.000Z';
    await fs.mkdir(path.join(repoDir, 'wiki/lantern'), { recursive: true });
    await fs.writeFile(
      path.join(repoDir, 'wiki/lantern/.md'),
      serializeCanonicalMarkdown(
        {
          id: 'dst_lantern',
          title: 'Legacy',
          workspace: 'lantern',
          page_type: 'note',
          status: 'active',
          tags: [],
          created_at: now,
          updated_at: now,
          sources: [],
          related: [],
          supersedes: [],
          superseded_by: null,
          superseded_decisions: [],
        },
        '# Legacy\n',
      ),
    );
    await execFileAsync('git', ['-C', repoDir, 'add', '-A']);
    await execFileAsync('git', ['-C', repoDir, '-c', 'user.name=t', '-c', 'user.email=t@local', 'commit', '-m', 'legacy']);
    await knowledge.rebuildIndex();

    const read = await knowledge.readPage(admin, { page_path: 'wiki/lantern/.md' });
    expect(read.page_id).toBe('dst_lantern');
    const updated = await knowledge.updatePage(admin, {
      page_path: 'wiki/lantern/.md',
      expected_revision: read.revision,
      content_markdown: '# Legacy\n\nEdited.\n',
      actor: 'test',
      client: 'test',
      authorization_basis: basis,
    });
    expect(updated.page_path).toBe('wiki/lantern/.md');
  });
});

describe('get_schema workspaces', () => {
  it('lists workspaces that hold pages even when the taxonomy does not declare them', async () => {
    const { knowledge, create } = await setup();
    await create('wiki/lantern/release-plan.md');
    await create('wiki/lantern/auth.md');
    await create('wiki/ember/notes.md');

    const schema = await knowledge.getSchema(admin);
    const bySlug = Object.fromEntries(schema.workspaces.map((w) => [w.slug, w]));
    expect(bySlug.default).toMatchObject({ declared: true });
    expect(bySlug.lantern).toMatchObject({ declared: false, page_count: 2 });
    expect(bySlug.ember).toMatchObject({ declared: false, page_count: 1 });
    expect(schema.how_to_use).toContain('folder under wiki/');
  });

  it('only shows workspaces the caller may read', async () => {
    const { knowledge, create } = await setup();
    await create('wiki/lantern/release-plan.md');
    await create('wiki/ember/notes.md');
    const schema = await knowledge.getSchema(lanternOnly);
    expect(schema.workspaces.map((w) => w.slug)).toEqual(['lantern']);
  });
});
