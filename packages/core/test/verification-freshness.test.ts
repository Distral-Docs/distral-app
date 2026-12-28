import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { PolicyError, deriveVerificationStatus, type AuthPrincipal } from '@distral/shared';
import {
  AuditStore,
  GitKnowledgeStore,
  KnowledgeService,
  SqliteSearchIndex,
  upgradePageSchemaJson,
} from '@distral/core';

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()!();
});

const human: AuthPrincipal = {
  subject: 'alice@local',
  clientId: 'distral-web-ui',
  scopes: ['knowledge:read', 'knowledge:write'],
  workspaces: ['*'],
  authType: 'oauth',
  actorType: 'human',
};

const basis = { mode: 'user_directed' as const, user_intent_summary: 'test' };

async function setup() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'distral-verify-'));
  const repoDir = path.join(dir, 'repo');
  const store = new GitKnowledgeStore(repoDir);
  const index = new SqliteSearchIndex(path.join(dir, 'index.db'));
  const knowledge = new KnowledgeService({ store, index, audit: new AuditStore(index.db) });
  await knowledge.init();
  cleanups.push(async () => {
    index.close();
    await fs.rm(dir, { recursive: true, force: true });
  });
  const created = await knowledge.createPage(human, {
    page_path: 'wiki/lantern/runbook.md',
    title: 'Lantern runbook',
    content_markdown: '# Lantern runbook\n\nRestart the beacon first.\n',
    actor: 'alice@local',
    client: 'test',
    authorization_basis: basis,
  });
  const verified = await knowledge.verifyPage(human, {
    page_path: 'wiki/lantern/runbook.md',
    expected_revision: created.revision,
    actor: 'alice@local',
    client: 'test',
    authorization_basis: basis,
  });
  return { dir, repoDir, store, index, knowledge, verified };
}

const update = (knowledge: KnowledgeService, revision: string, changes: { content_markdown: string; title?: string; tags?: string[] }) =>
  knowledge.updatePage(human, {
    page_path: 'wiki/lantern/runbook.md',
    expected_revision: revision,
    actor: 'bob@local',
    client: 'test',
    authorization_basis: basis,
    ...changes,
  });

describe('who may verify', () => {
  it('refuses agents, so a page is never verified by the agent that wrote it', async () => {
    const { knowledge, verified } = await setup();
    for (const agent of [
      { ...human, subject: 'coding-agent', authType: 'pat' as const, actorType: 'agent' as const },
      { ...human, subject: 'claude-connector', authType: 'oauth' as const, actorType: 'agent' as const },
      { ...human, subject: 'no-actor-type', actorType: undefined },
    ]) {
      const attempt = knowledge.verifyPage(agent, {
        page_path: 'wiki/lantern/runbook.md',
        expected_revision: verified.revision,
        actor: agent.subject,
        client: 'test',
        authorization_basis: basis,
      });
      await expect(attempt).rejects.toBeInstanceOf(PolicyError);
      await expect(attempt).rejects.toMatchObject({ code: 'POLICY_VIOLATION' });
    }
    // Agents can still read how fresh the page is.
    const agent: AuthPrincipal = { ...human, actorType: 'agent' };
    const listed = await knowledge.listFreshness(agent, {});
    expect(listed.pages.some((p) => p.page_path === 'wiki/lantern/runbook.md')).toBe(true);
  });
});

describe('verification and edits', () => {
  it('keeps the name of whoever wrote the page when someone else checks it', async () => {
    const { knowledge, verified } = await setup();
    const edited = await update(knowledge, verified.revision, { content_markdown: '# Lantern runbook\n\nBob rewrote this.\n' });
    await knowledge.verifyPage(human, {
      page_path: 'wiki/lantern/runbook.md',
      expected_revision: edited.revision,
      actor: 'alice@local',
      client: 'test',
      authorization_basis: basis,
    });
    const { frontmatter } = await knowledge.readPage(human, { page_path: 'wiki/lantern/runbook.md' });
    expect(frontmatter.last_modified_by?.actor).toBe('bob@local');
    expect(frontmatter.verified_by).toBe('alice@local');
  });

  it('clears the verified stamp when the text changes', async () => {
    const { knowledge, verified } = await setup();
    await update(knowledge, verified.revision, {
      content_markdown: '# Lantern runbook\n\nRestart the relay first.\n',
    });
    const page = await knowledge.readPage(human, { page_path: 'wiki/lantern/runbook.md' });
    expect(page.frontmatter.verified_at).toBeUndefined();
    expect(page.frontmatter.verified_by).toBeUndefined();
    expect(page.freshness.verified).toBe(false);
    expect(page.freshness.state).toBe('active');
  });

  it('clears the stamp when only the title changes', async () => {
    const { knowledge, verified } = await setup();
    await update(knowledge, verified.revision, {
      title: 'Lantern relay runbook',
      content_markdown: '# Lantern runbook\n\nRestart the beacon first.\n',
    });
    const page = await knowledge.readPage(human, { page_path: 'wiki/lantern/runbook.md' });
    expect(page.frontmatter.verified_at).toBeUndefined();
  });

  it('keeps the stamp when only tags change', async () => {
    const { knowledge, verified } = await setup();
    await update(knowledge, verified.revision, {
      tags: ['ops'],
      content_markdown: '# Lantern runbook\n\nRestart the beacon first.\n',
    });
    const page = await knowledge.readPage(human, { page_path: 'wiki/lantern/runbook.md' });
    expect(page.frontmatter.verified_at).toBe(verified.verified_at);
    expect(page.freshness.state).toBe('verified');
  });

  it('lists each page with the revision its freshness was computed from', async () => {
    const { knowledge, verified } = await setup();
    const report = await knowledge.listFreshness(human);
    const row = report.pages.find((p) => p.page_path === 'wiki/lantern/runbook.md');
    expect(row?.revision).toBe(verified.revision);
  });
});

describe('read_page freshness', () => {
  it('uses the workspace policy default interval', async () => {
    const { knowledge, repoDir, index, store } = await setup();
    const policyPath = path.join(repoDir, '_schema/workspace-policy.yaml');
    const policy = await fs.readFile(policyPath, 'utf8');
    expect(policy).toMatch(/default_review_interval_days:\s*\d+/);
    await fs.writeFile(policyPath, policy.replace(/default_review_interval_days:\s*\d+/, 'default_review_interval_days: 30'));
    // A fresh service picks the edited policy up.
    const fresh = new KnowledgeService({ store, index, audit: new AuditStore(index.db) });
    const page = await fresh.readPage(human, { page_path: 'wiki/lantern/runbook.md' });
    expect(page.freshness.review_interval_days).toBe(30);
    const report = await fresh.listFreshness(human);
    expect(report.pages.find((p) => p.page_path === 'wiki/lantern/runbook.md')?.freshness.review_interval_days).toBe(30);
    void knowledge;
  });
});

describe('page-schema.json upgrade', () => {
  const old = JSON.stringify({
    title: 'Distral Canonical Page Frontmatter',
    type: 'object',
    properties: { id: { type: 'string' }, owner_note: { type: 'string', description: 'mine' } },
  });

  it('adds newer fields and keeps what the owner wrote', () => {
    const upgraded = JSON.parse(upgradePageSchemaJson(old)!);
    expect(upgraded.properties.verified_at).toBeDefined();
    expect(upgraded.properties.review_interval_days).toBeDefined();
    expect(upgraded.properties.owner_note).toEqual({ type: 'string', description: 'mine' });
  });

  it('leaves files that are current, foreign or broken alone', () => {
    const current = upgradePageSchemaJson(old)!;
    expect(upgradePageSchemaJson(current)).toBeNull();
    expect(upgradePageSchemaJson(JSON.stringify({ title: 'Something else', properties: {} }))).toBeNull();
    expect(upgradePageSchemaJson('{not json')).toBeNull();
  });

  it('upgrades an older wiki on start-up', async () => {
    const { repoDir, store } = await setup();
    const schemaPath = path.join(repoDir, '_schema/page-schema.json');
    await fs.writeFile(schemaPath, `${old}\n`);
    await store.init();
    const onDisk = JSON.parse(await fs.readFile(schemaPath, 'utf8'));
    expect(onDisk.properties.verified_by).toBeDefined();
    expect(onDisk.properties.owner_note).toBeDefined();
  });
});

describe('deriveVerificationStatus and search/read surfacing', () => {
  it('maps freshness and pending proposals to all four verification statuses', () => {
    expect(deriveVerificationStatus({ verified: true, state: 'verified', days_remaining: 30 }, false)).toBe('verified');
    expect(deriveVerificationStatus({ verified: true, state: 'due_soon', days_remaining: 3 }, false)).toBe('verified');
    expect(deriveVerificationStatus({ verified: true, state: 'stale', days_remaining: -1 }, false)).toBe('expired');
    expect(deriveVerificationStatus({ verified: true, state: 'verified', days_remaining: -2 }, false)).toBe('expired');
    expect(deriveVerificationStatus({ verified: false, state: 'active', days_remaining: 60 }, false)).toBe('unverified');
    expect(deriveVerificationStatus({ verified: false, state: 'stale', days_remaining: -10 }, false)).toBe('unverified');
    // pending_proposal takes precedence over every other state
    expect(deriveVerificationStatus({ verified: true, state: 'verified', days_remaining: 30 }, true)).toBe('pending_proposal');
    expect(deriveVerificationStatus({ verified: true, state: 'stale', days_remaining: -5 }, true)).toBe('pending_proposal');
    expect(deriveVerificationStatus({ verified: false, state: 'active', days_remaining: 60 }, true)).toBe('pending_proposal');
  });

  it('surfaces verification_status, verified_at, verified_by, and superseded_by on searchKnowledge and readPage', async () => {
    const { knowledge, verified } = await setup();

    const verifiedRead = await knowledge.readPage(human, { page_path: 'wiki/lantern/runbook.md' });
    expect(verifiedRead.verification_status).toBe('verified');
    expect(verifiedRead.verified_at).toBe(verified.verified_at);
    expect(verifiedRead.verified_by).toBe('alice@local');
    expect(verifiedRead.superseded_by).toBeNull();

    const verifiedSearch = await knowledge.searchKnowledge(human, { query: 'beacon' });
    const verifiedHit = verifiedSearch.hits.find((h) => h.page_path === 'wiki/lantern/runbook.md');
    expect(verifiedHit?.verification_status).toBe('verified');
    expect(verifiedHit?.verified_at).toBe(verified.verified_at);
    expect(verifiedHit?.verified_by).toBe('alice@local');
    expect(verifiedHit?.superseded_by).toBeNull();

    const replacement = await knowledge.createPage(human, {
      page_path: 'wiki/lantern/runbook-v2.md',
      title: 'Lantern runbook v2',
      content_markdown: '# Lantern runbook v2\n\nRestart the relay cluster.\n',
      actor: 'alice@local',
      client: 'test',
      authorization_basis: basis,
    });
    await knowledge.linkPages(human, {
      action: 'supersede',
      source_path: replacement.page_path,
      target_path: 'wiki/lantern/runbook.md',
      expected_revision: replacement.revision,
      target_expected_revision: verified.revision,
      decision_summary: 'Replaced by v2 runbook',
      actor: 'alice@local',
      client: 'test',
      authorization_basis: basis,
    });

    const supersededRead = await knowledge.readPage(human, { page_path: 'wiki/lantern/runbook.md' });
    expect(supersededRead.superseded_by).toBe('wiki/lantern/runbook-v2.md');

    const supersededSearch = await knowledge.searchKnowledge(human, { query: 'beacon' });
    const supersededHit = supersededSearch.hits.find((h) => h.page_path === 'wiki/lantern/runbook.md');
    expect(supersededHit?.superseded_by).toBe('wiki/lantern/runbook-v2.md');
    expect(supersededHit?.status).toBe('superseded');
  });
});
