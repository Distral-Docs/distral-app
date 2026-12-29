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
  PolicyError,
  RemoteSyncConflictError,
  type AuthPrincipal,
} from '@distral/shared';
import {
  AuditStore,
  GitKnowledgeStore,
  KnowledgeService,
  SqliteSearchIndex,
  type EmbeddingProvider,
} from '@distral/core';

const execFileAsync = promisify(execFile);

const tempDirs: string[] = [];

async function makeTempDir(prefix = 'distral-core-test-'): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true });
  }
});

const adminPrincipal: AuthPrincipal = {
  subject: 'alice@local',
  clientId: 'antigravity',
  scopes: ['knowledge:read', 'knowledge:write', 'raw:write'],
  workspaces: ['*'],
  authType: 'pat',
  actorType: 'agent',
};

const readOnlyPrincipal: AuthPrincipal = {
  subject: 'reader@local',
  clientId: 'reader-cli',
  scopes: ['knowledge:read'],
  workspaces: ['*'],
  authType: 'pat',
  actorType: 'agent',
};

const heimdallOnlyPrincipal: AuthPrincipal = {
  subject: 'heimdall-agent@local',
  clientId: 'claude-code',
  scopes: ['knowledge:read', 'knowledge:write'],
  workspaces: ['heimdall'],
  authType: 'pat',
  taskPolicyId: 'coding-agent-docs',
  actorType: 'agent',
};

async function setupService(embedder?: EmbeddingProvider) {
  const dir = await makeTempDir();
  const repoDir = path.join(dir, 'repo');
  const dbPath = path.join(dir, 'index.db');
  const store = new GitKnowledgeStore(repoDir);
  const index = new SqliteSearchIndex(dbPath, embedder);
  const audit = new AuditStore(index.db);
  const service = new KnowledgeService({ store, index, audit });
  await service.init();
  return { dir, repoDir, dbPath, store, index, audit, service };
}

describe('KnowledgeService & Git/SQLite Storage Engine (ATR-57)', () => {
  it('initializes a versioned /_schema/ and no pages or /raw/ by default', async () => {
    const { repoDir, index } = await setupService();
    try {
      await fs.access(path.join(repoDir, '_schema/workspace-policy.yaml'));
      await fs.access(path.join(repoDir, '_schema/taxonomy.yaml'));
      await fs.access(path.join(repoDir, '_schema/page-schema.json'));
      // No page of its own: the web app shows its start screen while the wiki is empty.
      await expect(fs.access(path.join(repoDir, 'wiki/index.md'))).rejects.toThrow();
      await expect(fs.access(path.join(repoDir, 'raw'))).rejects.toThrow();
    } finally {
      index.close();
    }
  });

  it('provides immediate read-after-commit search consistency and rebuilds index cleanly', async () => {
    const { index, service } = await setupService();
    try {
      await service.createPage(adminPrincipal, {
        page_path: 'wiki/index.md',
        title: 'Home',
        page_type: 'index',
        content_markdown: 'Start here.',
        actor: 'antigravity',
        client: 'antigravity',
        authorization_basis: { mode: 'user_directed', user_intent_summary: 'Make a home page' },
      });
      const created = await service.createPage(adminPrincipal, {
        page_path: 'wiki/heimdall/oauth-ingress.md',
        title: 'OAuth 2.1 Ingress Architecture',
        page_type: 'architecture',
        tags: ['oauth', 'mcp'],
        content_markdown: [
          '# OAuth 2.1 Ingress',
          '',
          'Supports PKCE S256, C++ native helpers, /mcp endpoint, and foo-bar tokens.',
          '',
          'See [[wiki/index]].',
        ].join('\n'),
        sources: [{ type: 'linear_issue', ref: 'ATR-56' }],
        actor: 'antigravity',
        client: 'antigravity',
        authorization_basis: {
          mode: 'user_directed',
          user_intent_summary: 'Document OAuth 2.1 ingress design',
        },
      });

      // Immediate search with punctuation characters (FTS5 safety check)
      const hits1 = await service.searchKnowledge(adminPrincipal, {
        query: 'OAuth 2.1 /mcp C++ foo-bar',
      });
      expect(hits1.total).toBeGreaterThanOrEqual(1);
      expect(hits1.hits[0]?.page_path).toBe('wiki/heimdall/oauth-ingress.md');
      expect(hits1.hits[0]?.revision).toBe(created.revision);

      // Backlinks visible on wiki/index.md
      const indexPage = await service.readPage(adminPrincipal, {
        page_path: 'wiki/index.md',
        include_backlinks: true,
      });
      expect(indexPage.backlinks.some((b) => b.source_path === 'wiki/heimdall/oauth-ingress.md')).toBe(
        true,
      );

      // Wipe index tables completely and rebuild from Git
      index.db.exec('DELETE FROM links; DELETE FROM chunks; DELETE FROM pages;');
      const emptyHits = await service.searchKnowledge(adminPrincipal, { query: 'OAuth 2.1' });
      expect(emptyHits.total).toBe(0);

      const rebuilt = await service.rebuildIndex();
      expect(rebuilt.indexedPages).toBe(2);
      expect(rebuilt.indexedRaw).toBe(0);

      const hitsAfterRebuild = await service.searchKnowledge(adminPrincipal, { query: 'PKCE S256' });
      expect(hitsAfterRebuild.total).toBe(1);
      expect(hitsAfterRebuild.hits[0]?.page_id).toBe(created.page_id);
    } finally {
      index.close();
    }
  });

  it('prevents silent overwrites across concurrent coding agents via optimistic concurrency', async () => {
    const { index, service } = await setupService();
    try {
      const created = await service.createPage(adminPrincipal, {
        page_path: 'wiki/heimdall/pipeline.md',
        title: 'Ingestion Pipeline',
        page_type: 'architecture',
        content_markdown: '# Pipeline\n\nInitial version.\n',
        actor: 'antigravity',
        client: 'antigravity',
        authorization_basis: {
          mode: 'scoped_task_policy',
          policy_id: 'coding-agent-docs',
          task_ref: 'ATR-57',
        },
      });

      // Both Agent A and Agent B read the same base revision
      const readA = await service.readPage(heimdallOnlyPrincipal, {
        page_path: 'wiki/heimdall/pipeline.md',
      });
      const readB = await service.readPage(heimdallOnlyPrincipal, {
        page_path: 'wiki/heimdall/pipeline.md',
      });
      expect(readA.revision).toBe(created.revision);
      expect(readB.revision).toBe(created.revision);

      // Agent A commits first
      const updateA = await service.updatePage(heimdallOnlyPrincipal, {
        page_path: 'wiki/heimdall/pipeline.md',
        expected_revision: readA.revision,
        content_markdown: '# Pipeline\n\nInitial version.\n\n## Stage 1 (Agent A)\nAdded parser.\n',
        sources: [{ type: 'linear_issue', ref: 'ATR-50' }],
        actor: 'claude-code',
        client: 'claude-code',
        authorization_basis: {
          mode: 'scoped_task_policy',
          policy_id: 'coding-agent-docs',
          task_ref: 'ATR-50',
        },
      });

      // Agent B tries to write with stale revision -> must reject with REVISION_CONFLICT
      let caughtError: unknown;
      try {
        await service.updatePage(heimdallOnlyPrincipal, {
          page_path: 'wiki/heimdall/pipeline.md',
          expected_revision: readB.revision,
          content_markdown: '# Pipeline\n\nInitial version.\n\n## Stage 2 (Agent B)\nAdded validator.\n',
          sources: [{ type: 'linear_issue', ref: 'ATR-51' }],
          actor: 'antigravity',
          client: 'antigravity',
          authorization_basis: {
            mode: 'scoped_task_policy',
            policy_id: 'coding-agent-docs',
            task_ref: 'ATR-51',
          },
        });
      } catch (err) {
        caughtError = err;
      }

      expect(caughtError).toBeInstanceOf(ConflictError);
      const conflict = caughtError as ConflictError;
      expect(conflict.details?.current_revision).toBe(updateA.revision);

      // Agent B re-reads, reconciles both contributions, and retries with current revision
      const refreshed = await service.readPage(heimdallOnlyPrincipal, {
        page_path: 'wiki/heimdall/pipeline.md',
      });
      expect(refreshed.content_markdown).toContain('Stage 1 (Agent A)');

      const updateB = await service.updatePage(heimdallOnlyPrincipal, {
        page_path: 'wiki/heimdall/pipeline.md',
        expected_revision: refreshed.revision,
        content_markdown: `${refreshed.content_markdown.trimEnd()}\n\n## Stage 2 (Agent B)\nAdded validator.\n`,
        sources: [{ type: 'linear_issue', ref: 'ATR-51' }],
        actor: 'antigravity',
        client: 'antigravity',
        authorization_basis: {
          mode: 'scoped_task_policy',
          policy_id: 'coding-agent-docs',
          task_ref: 'ATR-51',
        },
      });

      const finalRead = await service.readPage(adminPrincipal, {
        page_path: 'wiki/heimdall/pipeline.md',
        include_recent_revisions: true,
      });
      expect(finalRead.content_markdown).toContain('Stage 1 (Agent A)');
      expect(finalRead.content_markdown).toContain('Stage 2 (Agent B)');
      expect(finalRead.frontmatter.sources.map((s) => s.ref)).toEqual(['ATR-50', 'ATR-51']);
      expect(finalRead.revision).toBe(updateB.revision);
      expect(finalRead.recent_revisions?.length).toBe(3);

      const revDetail = await service.getRevision(adminPrincipal, { commit_sha: updateB.revision });
      expect(revDetail.mode).toBe('detail');
      if (revDetail.mode === 'detail') {
        expect(revDetail.revision.diff).toContain('Stage 2 (Agent B)');
        expect(revDetail.audit_records.length).toBe(1);
      }
    } finally {
      index.close();
    }
  });

  it('enforces human:lock blocks, scopes, workspace boundaries, and opt-in raw capture policy', async () => {
    const { index, store, service } = await setupService();
    try {
      const page = await service.createPage(adminPrincipal, {
        page_path: 'wiki/heimdall/locked.md',
        title: 'Locked Spec',
        content_markdown:
          '# Spec\n\n<!-- human:lock -->\nCritical invariant.\n<!-- /human:lock -->\n\nNotes.\n',
        actor: 'alice',
        client: 'web',
        authorization_basis: { mode: 'user_directed', user_intent_summary: 'Create locked spec' },
      });

      await service.createPage(adminPrincipal, {
        page_path: 'wiki/secret/private.md',
        title: 'Secret Workspace Page',
        content_markdown: '# Private\n\nSecret data.\n',
        actor: 'alice',
        client: 'web',
        authorization_basis: { mode: 'user_directed', user_intent_summary: 'Create secret page' },
      });

      // Agent modifying <!-- human:lock --> block is rejected
      await expect(
        service.updatePage(heimdallOnlyPrincipal, {
          page_path: 'wiki/heimdall/locked.md',
          expected_revision: page.revision,
          content_markdown: '# Spec\n\nOverwrote invariant.\n',
          actor: 'claude-code',
          client: 'claude-code',
          authorization_basis: {
            mode: 'scoped_task_policy',
            policy_id: 'coding-agent-docs',
            task_ref: 'ATR-57',
          },
        }),
      ).rejects.toBeInstanceOf(HumanLockViolationError);

      // Read-only principal cannot create or update
      await expect(
        service.createPage(readOnlyPrincipal, {
          page_path: 'wiki/heimdall/denied.md',
          title: 'Denied',
          content_markdown: '# Denied\n',
          actor: 'reader',
          client: 'cli',
          authorization_basis: { mode: 'user_directed', user_intent_summary: 'Try create' },
        }),
      ).rejects.toBeInstanceOf(AuthorizationError);

      // Workspace boundary blocks reading or searching outside allowed workspace
      await expect(
        service.readPage(heimdallOnlyPrincipal, { page_path: 'wiki/secret/private.md' }),
      ).rejects.toBeInstanceOf(AuthorizationError);

      const scopedSearch = await service.searchKnowledge(heimdallOnlyPrincipal, {
        query: 'Secret data',
      });
      expect(scopedSearch.total).toBe(0);

      // Raw capture disabled by default
      await expect(
        service.captureRawSource(adminPrincipal, {
          topic: 'Voice note',
          raw_content: 'Transcript...',
          source_client: 'gemini_mobile',
          actor: 'alice',
          authorization_basis: { mode: 'user_directed', user_intent_summary: 'Save raw note' },
        }),
      ).rejects.toBeInstanceOf(PolicyError);

      // Enable allow_raw_capture in _schema/workspace-policy.yaml and verify raw capture works & stays hidden unless include_raw=true
      const currentPolicy = await store.readRawRepoFile('_schema/workspace-policy.yaml');
      await store.withWriteLock(() =>
        store.commitFilesAtomic(
          [
            {
              relPath: '_schema/workspace-policy.yaml',
              content: currentPolicy.replace('allow_raw_capture: false', 'allow_raw_capture: true'),
            },
          ],
          {
            operation: 'update',
            summary: 'Enable opt-in raw capture',
            actor: 'alice',
            client: 'admin',
            pageIds: ['_schema/workspace-policy.yaml'],
          },
        ),
      );

      const rawCaptured = await service.captureRawSource(adminPrincipal, {
        topic: 'Voice note on surcharge',
        workspace: 'heimdall',
        raw_content: 'UniqueRawToken991 discussion.',
        source_client: 'gemini_mobile',
        actor: 'alice',
        authorization_basis: { mode: 'user_directed', user_intent_summary: 'Opt-in raw save' },
      });
      expect(rawCaptured.raw_path.startsWith('raw/')).toBe(true);

      const withoutRaw = await service.searchKnowledge(adminPrincipal, {
        query: 'UniqueRawToken991',
      });
      expect(withoutRaw.total).toBe(0);

      const withRaw = await service.searchKnowledge(adminPrincipal, {
        query: 'UniqueRawToken991',
        include_raw: true,
      });
      expect(withRaw.total).toBe(1);
      expect(withRaw.hits[0]?.is_raw).toBe(true);
    } finally {
      index.close();
    }
  });

  it('links and supersedes pages atomically while preserving history', async () => {
    const { index, service } = await setupService();
    try {
      const oldPage = await service.createPage(adminPrincipal, {
        page_path: 'wiki/heimdall/auth-v1.md',
        title: 'Auth v1',
        page_type: 'decision',
        content_markdown: '# Auth v1\n\nStatic API keys only.\n',
        actor: 'alice',
        client: 'antigravity',
        authorization_basis: { mode: 'user_directed', user_intent_summary: 'Create Auth v1' },
      });

      const newPage = await service.createPage(adminPrincipal, {
        page_path: 'wiki/heimdall/auth-v2.md',
        title: 'Auth v2 (OAuth 2.1)',
        page_type: 'decision',
        content_markdown: '# Auth v2\n\nOAuth 2.1 + PKCE + scoped PATs.\n',
        actor: 'alice',
        client: 'antigravity',
        authorization_basis: { mode: 'user_directed', user_intent_summary: 'Create Auth v2' },
      });

      const superseded = await service.linkPages(adminPrincipal, {
        action: 'supersede',
        source_path: newPage.page_path,
        target_path: oldPage.page_path,
        expected_revision: newPage.revision,
        target_expected_revision: oldPage.revision,
        decision_summary: 'Adopt OAuth 2.1 + PKCE + scoped PATs over static keys alone',
        rationale: 'Required for remote MCP clients and least-privilege automation',
        sources: [{ type: 'linear_issue', ref: 'ATR-56' }],
        actor: 'antigravity',
        client: 'antigravity',
        authorization_basis: { mode: 'user_directed', user_intent_summary: 'Supersede Auth v1' },
      });

      expect(superseded.changed_page_ids).toEqual([newPage.page_id, oldPage.page_id]);

      const readOld = await service.readPage(adminPrincipal, { page_path: oldPage.page_path });
      const readNew = await service.readPage(adminPrincipal, { page_path: newPage.page_path });
      expect(readOld.frontmatter.status).toBe('superseded');
      expect(readOld.frontmatter.superseded_by).toBe(newPage.page_path);
      expect(readNew.frontmatter.supersedes).toContain(oldPage.page_path);
      expect(readNew.frontmatter.superseded_decisions.length).toBe(1);
    } finally {
      index.close();
    }
  });

  it('supports optional vector embeddings with RRF ranking', async () => {
    const fakeEmbedder: EmbeddingProvider = {
      modelName: 'test-embed-2d',
      async embed(texts: string[]): Promise<number[][]> {
        return texts.map((t) => {
          const lower = t.toLowerCase();
          if (lower.includes('semantic') || lower.includes('vector')) return [1, 0];
          return [0, 1];
        });
      },
    };

    const { index, service } = await setupService(fakeEmbedder);
    try {
      await service.createPage(adminPrincipal, {
        page_path: 'wiki/default/embeddings.md',
        title: 'Vector Retrieval',
        content_markdown: '# Retrieval\n\nCosine ranking over dense semantic vectors.\n',
        actor: 'antigravity',
        client: 'antigravity',
        authorization_basis: { mode: 'user_directed', user_intent_summary: 'Add vector doc' },
      });

      const hits = await service.searchKnowledge(adminPrincipal, { query: 'semantic' });
      expect(hits.total).toBe(1);
      expect(hits.hits[0]?.score).toBeGreaterThan(0.03); // both BM25 and vector matched!
    } finally {
      index.close();
    }
  });

  it('handles optional Git remote sync cleanly and surfaces REMOTE_DIVERGED without force-pushing', async () => {
    const { index, service } = await setupService();
    const remoteDir = await makeTempDir('distral-bare-remote-');
    const cloneDir = await makeTempDir('distral-clone-');

    try {
      await execFileAsync('git', ['init', '--bare', '--initial-branch=main', remoteDir]);
      const push1 = await service.syncRemote({
        remoteName: 'origin',
        remoteUrl: remoteDir,
        branch: 'main',
      });
      expect(push1.status).toBe('pushed');

      // Independent clone commits to remote
      await execFileAsync('git', ['clone', remoteDir, cloneDir]);
      await execFileAsync('git', ['-C', cloneDir, 'config', 'user.name', 'Other']);
      await execFileAsync('git', ['-C', cloneDir, 'config', 'user.email', 'other@local']);
      await fs.writeFile(path.join(cloneDir, 'README.tmp'), 'remote commit\n');
      await execFileAsync('git', ['-C', cloneDir, 'add', '.']);
      await execFileAsync('git', ['-C', cloneDir, 'commit', '-m', 'remote change']);
      await execFileAsync('git', ['-C', cloneDir, 'push', 'origin', 'main']);

      // Local store creates a divergent commit
      await service.createPage(adminPrincipal, {
        page_path: 'wiki/default/local-change.md',
        title: 'Local Change',
        content_markdown: '# Local\n\nCreated while offline.\n',
        actor: 'antigravity',
        client: 'antigravity',
        authorization_basis: { mode: 'user_directed', user_intent_summary: 'Offline note' },
      });

      await expect(service.syncRemote({ remoteName: 'origin', branch: 'main' })).rejects.toBeInstanceOf(
        RemoteSyncConflictError,
      );
    } finally {
      index.close();
    }
  });

  it('emits non-blocking warnings when inline citations are present while sources is empty', async () => {
    const { index, service } = await setupService();
    try {
      const bareCreate = await service.createPage(adminPrincipal, {
        page_path: 'wiki/default/inline-bare.md',
        title: 'Inline Citations Bare',
        content_markdown: '# Decision\n\nAdopted per DST-99 and PR #214.\n',
        actor: 'antigravity',
        client: 'antigravity',
        authorization_basis: { mode: 'user_directed', user_intent_summary: 'Save decision' },
      });
      expect(bareCreate.warnings).toHaveLength(1);
      expect(bareCreate.warnings?.[0]).toContain('DST-99');
      expect(bareCreate.warnings?.[0]).toContain('#214');

      const withSources = await service.createPage(adminPrincipal, {
        page_path: 'wiki/default/inline-sourced.md',
        title: 'Inline Citations Sourced',
        content_markdown: '# Decision\n\nAdopted per DST-99 and PR #214.\n',
        sources: [{ type: 'linear_issue', ref: 'DST-99' }],
        actor: 'antigravity',
        client: 'antigravity',
        authorization_basis: { mode: 'user_directed', user_intent_summary: 'Save decision' },
      });
      expect(withSources.warnings).toBeUndefined();

      const updateBare = await service.updatePage(adminPrincipal, {
        page_path: 'wiki/default/inline-bare.md',
        expected_revision: bareCreate.revision,
        content_markdown: '# Decision\n\nUpdated with DST-99.\n',
        actor: 'antigravity',
        client: 'antigravity',
        authorization_basis: { mode: 'user_directed', user_intent_summary: 'Update decision' },
      });
      expect(updateBare.warnings).toHaveLength(1);
      expect(updateBare.warnings?.[0]).toContain('DST-99');

      const updateSourced = await service.updatePage(adminPrincipal, {
        page_path: 'wiki/default/inline-sourced.md',
        expected_revision: withSources.revision,
        content_markdown: '# Decision\n\nUpdated with DST-99 and #214.\n',
        actor: 'antigravity',
        client: 'antigravity',
        authorization_basis: { mode: 'user_directed', user_intent_summary: 'Update decision' },
      });
      expect(updateSourced.warnings).toBeUndefined();
    } finally {
      index.close();
    }
  });
});
