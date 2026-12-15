import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import {
  AuthorizationError,
  ConflictError,
  HumanLockViolationError,
  NotFoundError,
  rewriteWikilinks,
  type AuthPrincipal,
} from '@distral/shared';
import {
  AuditStore,
  CommentService,
  GitKnowledgeStore,
  KnowledgeService,
  SqliteSearchIndex,
} from '@distral/core';

const execFileAsync = promisify(execFile);
const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    await fs.rm(tempDirs.pop()!, { recursive: true, force: true });
  }
});

const human: AuthPrincipal = {
  subject: 'ed@example.com',
  clientId: 'distral-web-ui',
  scopes: ['knowledge:read', 'knowledge:write'],
  workspaces: ['*'],
  authType: 'session',
  actorType: 'human',
};
const agent: AuthPrincipal = { ...human, subject: 'bot', clientId: 'claude-code', actorType: 'agent' };
const basis = { mode: 'user_directed' as const, user_intent_summary: 'User asked to reorganise pages' };

async function setup() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'distral-lifecycle-'));
  tempDirs.push(dir);
  const store = new GitKnowledgeStore(path.join(dir, 'repo'));
  const index = new SqliteSearchIndex(path.join(dir, 'index.db'));
  const audit = new AuditStore(index.db);
  const service = new KnowledgeService({ store, index, audit });
  await service.init();
  const comments = new CommentService({ db: index.db, knowledge: service });
  comments.init();
  const create = (page_path: string, title: string, content_markdown: string, extra: object = {}) =>
    service.createPage(human, {
      page_path,
      title,
      content_markdown,
      actor: 'ed@example.com',
      client: 'test',
      authorization_basis: basis,
      ...extra,
    });
  return { dir, store, index, service, comments, create };
}

async function gitLog(repo: string): Promise<string[]> {
  const { stdout } = await execFileAsync('git', ['log', '--format=%s', '-n', '5'], { cwd: repo });
  return stdout.trim().split('\n');
}

describe('rewriteWikilinks', () => {
  it('keeps each link style and follows a renamed label', () => {
    const md = 'A [[eng/auth]] B [[wiki/eng/auth.md|Auth]] C [[eng/auth|custom]] D [[eng/other]]';
    const out = rewriteWikilinks(md, 'wiki/eng/auth.md', 'wiki/platform/login.md', {
      from: 'Auth',
      to: 'Login',
    });
    expect(out.count).toBe(3);
    expect(out.markdown).toBe(
      'A [[platform/login]] B [[wiki/platform/login.md|Login]] C [[platform/login|custom]] D [[eng/other]]',
    );
  });
});

describe('Move, rename, delete and restore pages (ATR-73)', () => {
  it('moves a page and rewrites wikilinks, related links and typed relations in one commit', async () => {
    const { store, index, service, comments, create } = await setup();
    try {
      const auth = await create('wiki/eng/auth.md', 'Auth', 'Tokens. See [[eng/auth|Auth]] itself.');
      await create('wiki/eng/api.md', 'API', 'Uses [[eng/auth|Auth]] and [[wiki/eng/auth.md]].', {
        related: ['wiki/eng/auth.md'],
        relations: [{ rel: 'depends_on', to: 'wiki/eng/auth.md' }],
      });
      await create('wiki/handbook/onboarding.md', 'Onboarding', 'Read [[eng/auth]].');
      await comments.createComment(human, { page_path: 'wiki/eng/auth.md', body: 'Needs a diagram' });

      const moved = await service.movePage(human, {
        page_path: 'wiki/eng/auth.md',
        new_path: 'wiki/platform/login.md',
        title: 'Login',
        expected_revision: auth.revision,
        actor: 'ed@example.com',
        client: 'test',
        authorization_basis: basis,
      });

      expect(moved.page_path).toBe('wiki/platform/login.md');
      expect(moved.page_id).toBe(auth.page_id);
      expect(moved.updated_references.map((u) => u.page_path).sort()).toEqual([
        'wiki/eng/api.md',
        'wiki/handbook/onboarding.md',
      ]);
      // One commit for everything
      expect((await gitLog(store.repoDir))[0]).toBe(
        'move: Move wiki/eng/auth.md to wiki/platform/login.md and rename to "Login"',
      );
      const { stdout } = await execFileAsync('git', ['show', '--stat', '--format=', 'HEAD'], { cwd: store.repoDir });
      // Git sees the page itself as a rename, so its history follows it.
      expect(stdout).toContain('wiki/{eng/auth.md => platform/login.md}');
      expect(stdout).toMatch(/3 files changed/);

      await expect(store.readPageFile('wiki/eng/auth.md')).rejects.toBeInstanceOf(NotFoundError);
      const login = await store.readPageFile('wiki/platform/login.md');
      expect(login.frontmatter.title).toBe('Login');
      expect(login.frontmatter.workspace).toBe('platform');
      expect(login.body).toContain('[[platform/login|Login]] itself');

      const api = await store.readPageFile('wiki/eng/api.md');
      expect(api.body).toBe('Uses [[platform/login|Login]] and [[wiki/platform/login.md]].\n');
      expect(api.frontmatter.related).toEqual(['wiki/platform/login.md']);
      expect(api.frontmatter.relations).toEqual([{ rel: 'depends_on', to: 'wiki/platform/login.md' }]);
      expect((await store.readPageFile('wiki/handbook/onboarding.md')).body).toContain('[[platform/login]]');

      // Index and backlinks follow
      const read = await service.readPage(human, { page_path: 'wiki/platform/login.md', include_backlinks: true });
      expect(read.backlinks?.map((b: { source_path: string }) => b.source_path)).toEqual(
        expect.arrayContaining(['wiki/eng/api.md', 'wiki/handbook/onboarding.md']),
      );
      expect(index.findPage('wiki/eng/auth.md')).toBeNull();

      // Comments follow the page
      const list = comments.listComments(human, { page_path: 'wiki/platform/login.md' });
      expect(JSON.stringify(list)).toContain('Needs a diagram');
    } finally {
      index.close();
    }
  });

  it('renames only the title and updates matching link labels', async () => {
    const { store, index, service, create } = await setup();
    try {
      const auth = await create('wiki/eng/auth.md', 'Auth', 'Body');
      await create('wiki/eng/api.md', 'API', 'See [[eng/auth|Auth]] and [[eng/auth|the token page]].');
      await service.movePage(human, {
        page_path: 'wiki/eng/auth.md',
        title: 'Authentication',
        expected_revision: auth.revision,
        actor: 'ed',
        client: 'test',
        authorization_basis: basis,
      });
      expect((await store.readPageFile('wiki/eng/auth.md')).frontmatter.title).toBe('Authentication');
      expect((await store.readPageFile('wiki/eng/api.md')).body).toContain(
        'See [[eng/auth|Authentication]] and [[eng/auth|the token page]].',
      );
    } finally {
      index.close();
    }
  });

  it('refuses stale moves, taken paths, and moves that would break pages the caller cannot edit', async () => {
    const { index, service, create } = await setup();
    try {
      const auth = await create('wiki/eng/auth.md', 'Auth', 'Body');
      await create('wiki/eng/taken.md', 'Taken', 'Body');
      await create('wiki/handbook/h.md', 'H', 'Links [[eng/auth]]');
      const base = { page_path: 'wiki/eng/auth.md', actor: 'ed', client: 'test', authorization_basis: basis };

      await expect(
        service.movePage(human, { ...base, new_path: 'wiki/eng/x.md', expected_revision: 'deadbeefdeadbeef' }),
      ).rejects.toBeInstanceOf(ConflictError);
      await expect(
        service.movePage(human, { ...base, new_path: 'wiki/eng/taken.md', expected_revision: auth.revision }),
      ).rejects.toBeInstanceOf(ConflictError);

      const engOnly: AuthPrincipal = { ...human, workspaces: ['eng', 'handbook'], writeWorkspaces: ['eng'] };
      await expect(
        service.movePage(engOnly, { ...base, new_path: 'wiki/eng/x.md', expected_revision: auth.revision }),
      ).rejects.toBeInstanceOf(AuthorizationError);
    } finally {
      index.close();
    }
  });

  it('will not let an agent rewrite a link inside a human:lock block', async () => {
    const { index, service, create } = await setup();
    try {
      const auth = await create('wiki/eng/auth.md', 'Auth', 'Body');
      await create('wiki/eng/api.md', 'API', '<!-- human:lock -->\nSee [[eng/auth]]\n<!-- /human:lock -->');
      await expect(
        service.movePage(agent, {
          page_path: 'wiki/eng/auth.md',
          new_path: 'wiki/eng/login.md',
          expected_revision: auth.revision,
          actor: 'bot',
          client: 'test',
          authorization_basis: basis,
        }),
      ).rejects.toBeInstanceOf(HumanLockViolationError);
    } finally {
      index.close();
    }
  });

  it('deletes to the trash and restores, with links working again', async () => {
    const { store, index, service, create } = await setup();
    try {
      const auth = await create('wiki/eng/auth.md', 'Auth', 'Body text about tokens');
      await create('wiki/eng/api.md', 'API', 'See [[eng/auth]]');

      const deleted = await service.deletePage(human, {
        page_path: 'wiki/eng/auth.md',
        expected_revision: auth.revision,
        actor: 'ed@example.com',
        client: 'test',
        authorization_basis: basis,
      });
      expect(deleted.trash_path).toMatch(/^trash\/\d{8}T\d{6}Z-[0-9a-f]{6}\/wiki\/eng\/auth\.md$/);
      expect(deleted.linked_from).toEqual(['wiki/eng/api.md']);
      await expect(service.readPage(human, { page_path: 'wiki/eng/auth.md' })).rejects.toBeInstanceOf(NotFoundError);
      const hits = await service.searchKnowledge(human, { query: 'tokens' });
      expect(hits.hits.map((h) => h.page_path)).not.toContain('wiki/eng/auth.md');

      const trash = await service.listTrash(human);
      expect(trash.items).toHaveLength(1);
      expect(trash.items[0]).toMatchObject({
        original_path: 'wiki/eng/auth.md',
        title: 'Auth',
        workspace: 'eng',
        deleted_by: 'ed@example.com',
      });
      // Someone without access to the workspace does not see it.
      expect((await service.listTrash({ ...human, workspaces: ['handbook'] })).items).toHaveLength(0);

      const restored = await service.restorePage(human, {
        trash_path: deleted.trash_path,
        actor: 'ed@example.com',
        client: 'test',
        authorization_basis: basis,
      });
      expect(restored.page_path).toBe('wiki/eng/auth.md');
      const page = await store.readPageFile('wiki/eng/auth.md');
      expect(page.frontmatter.deleted_at).toBeUndefined();
      expect(page.frontmatter.id).toBe(auth.page_id);
      expect((await service.listTrash(human)).items).toHaveLength(0);
      const read = await service.readPage(human, { page_path: 'wiki/eng/auth.md', include_backlinks: true });
      expect(read.backlinks?.map((b: { source_path: string }) => b.source_path)).toContain('wiki/eng/api.md');
      expect((await gitLog(store.repoDir)).slice(0, 2)).toEqual([
        'restore: Restore wiki/eng/auth.md from the trash',
        'delete: Delete wiki/eng/auth.md (moved to trash)',
      ]);
    } finally {
      index.close();
    }
  });

  it('asks for restore_to when the old path has a new page', async () => {
    const { index, service, create } = await setup();
    try {
      const auth = await create('wiki/eng/auth.md', 'Auth', 'Old');
      const deleted = await service.deletePage(human, {
        page_path: 'wiki/eng/auth.md',
        expected_revision: auth.revision,
        actor: 'ed',
        client: 'test',
        authorization_basis: basis,
      });
      await create('wiki/eng/auth.md', 'New auth', 'New', { page_id: 'dst_eng_auth_v2' });
      const restore = { trash_path: deleted.trash_path, actor: 'ed', client: 'test', authorization_basis: basis };
      await expect(service.restorePage(human, restore)).rejects.toBeInstanceOf(ConflictError);
      const ok = await service.restorePage(human, { ...restore, restore_to: 'wiki/eng/auth-old.md' });
      expect(ok.page_path).toBe('wiki/eng/auth-old.md');
    } finally {
      index.close();
    }
  });

  it('will not let an agent delete a page with human:lock sections', async () => {
    const { index, service, create } = await setup();
    try {
      const p = await create('wiki/eng/locked.md', 'Locked', '<!-- human:lock -->\nKeep\n<!-- /human:lock -->');
      await expect(
        service.deletePage(agent, {
          page_path: 'wiki/eng/locked.md',
          expected_revision: p.revision,
          actor: 'bot',
          client: 'test',
          authorization_basis: basis,
        }),
      ).rejects.toBeInstanceOf(HumanLockViolationError);
    } finally {
      index.close();
    }
  });
});
