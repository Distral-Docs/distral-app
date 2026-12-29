import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AuthPrincipal } from '@distral/shared';
import { GitKnowledgeStore } from '../src/git-store.js';
import { SqliteSearchIndex } from '../src/search-index.js';
import { AuditStore } from '../src/audit-store.js';
import { PolicyEngine } from '../src/policy.js';
import { KnowledgeService } from '../src/knowledge-service.js';

const tempDirs: string[] = [];

async function makeFixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'distral-code-paths-'));
  tempDirs.push(root);
  const store = new GitKnowledgeStore(path.join(root, 'repo'));
  const index = new SqliteSearchIndex(path.join(root, 'index.db'));
  const audit = new AuditStore(index.db);
  const policy = new PolicyEngine(store);
  const knowledge = new KnowledgeService({ store, index, audit, policy });
  await knowledge.init();
  const admin: AuthPrincipal = {
    subject: 'admin@test',
    clientId: 'test',
    scopes: ['knowledge:read', 'knowledge:write', 'admin'],
    workspaces: ['*'],
    authType: 'pat',
    actorType: 'human',
    role: 'owner',
  };
  return {
    knowledge,
    admin,
    close: () => {
      index.close();
    },
  };
}

const closers: Array<() => void> = [];
afterEach(() => {
  while (closers.length > 0) closers.pop()!();
  while (tempDirs.length > 0) fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

describe('code_paths and findAffectedPages', () => {
  it('persists code_paths on create/update and preserves them when omitted', async () => {
    const f = await makeFixture();
    closers.push(f.close);

    const created = await f.knowledge.createPage(f.admin, {
      page_path: 'wiki/default/cloud-infra.md',
      title: 'Cloud Infrastructure',
      page_type: 'architecture',
      content_markdown: '# Cloud Infrastructure\n\nDetails.',
      code_paths: ['distral-cloud:./infra/tenant-host/**', 'distral-cloud:infra/tenant-host/**'],
      actor: 'admin@test',
      client: 'test',
      authorization_basis: { mode: 'user_directed', user_intent_summary: 'Create doc' },
    });

    const page1 = await f.knowledge.readPage(f.admin, { page_path: created.page_path });
    expect(page1.frontmatter.code_paths).toEqual(['distral-cloud:infra/tenant-host/**']);

    const updated = await f.knowledge.updatePage(f.admin, {
      page_path: created.page_path,
      expected_revision: created.revision,
      content_markdown: '# Cloud Infrastructure\n\nUpdated details.',
      actor: 'admin@test',
      client: 'test',
      authorization_basis: { mode: 'user_directed', user_intent_summary: 'Update doc' },
    });

    const page2 = await f.knowledge.readPage(f.admin, { page_path: updated.page_path });
    expect(page2.frontmatter.code_paths).toEqual(['distral-cloud:infra/tenant-host/**']);

    await f.knowledge.updatePage(f.admin, {
      page_path: created.page_path,
      expected_revision: updated.revision,
      content_markdown: '# Cloud Infrastructure\n\nUpdated paths.',
      code_paths: ['distral-cloud:apps/control-plane/**'],
      actor: 'admin@test',
      client: 'test',
      authorization_basis: { mode: 'user_directed', user_intent_summary: 'Replace code paths' },
    });
    const page3 = await f.knowledge.readPage(f.admin, { page_path: created.page_path });
    expect(page3.frontmatter.code_paths).toEqual(['distral-cloud:apps/control-plane/**']);
  });

  it('matches exact code_paths globs first, falls back to search, skips inactive pages, and respects workspaces', async () => {
    const f = await makeFixture();
    closers.push(f.close);

    await f.knowledge.createPage(f.admin, {
      page_path: 'wiki/default/cloud-infra.md',
      title: 'Cloud Infrastructure',
      page_type: 'architecture',
      content_markdown: '# Cloud Infrastructure\n\nTenant host operations.',
      code_paths: ['distral-cloud:infra/tenant-host/**'],
      actor: 'admin@test',
      client: 'test',
      authorization_basis: { mode: 'user_directed', user_intent_summary: 'Seed' },
    });
    await f.knowledge.createPage(f.admin, {
      page_path: 'wiki/default/old-cloud.md',
      title: 'Old Cloud Notes',
      page_type: 'architecture',
      status: 'archived',
      content_markdown: '# Old Cloud Notes\n\nDeprecated.',
      code_paths: ['distral-cloud:infra/tenant-host/**'],
      actor: 'admin@test',
      client: 'test',
      authorization_basis: { mode: 'user_directed', user_intent_summary: 'Seed archived' },
    });
    await f.knowledge.createPage(f.admin, {
      page_path: 'wiki/other/billing-guide.md',
      title: 'Billing Guide',
      page_type: 'guide',
      content_markdown: '# Billing Guide\n\nStripe webhooks and checkout invoices.',
      actor: 'admin@test',
      client: 'test',
      authorization_basis: { mode: 'user_directed', user_intent_summary: 'Seed billing' },
    });

    const exact = await f.knowledge.findAffectedPages(f.admin, {
      repo: 'Distral-Docs/distral-cloud',
      files: ['infra/tenant-host/tenantctl'],
      include_search_fallback: false,
    });
    expect(exact.auto_sync_mode).toBe('direct_when_in_scope');
    expect(exact.affected).toHaveLength(1);
    expect(exact.affected[0]).toMatchObject({
      page_path: 'wiki/default/cloud-infra.md',
      matched_by: 'code_path',
      matched_patterns: ['distral-cloud:infra/tenant-host/**'],
      matched_files: ['infra/tenant-host/tenantctl'],
    });

    const fallback = await f.knowledge.findAffectedPages(f.admin, {
      files: ['apps/api/billing/invoices.ts'],
      include_search_fallback: true,
    });
    expect(fallback.affected.some((a) => a.page_path === 'wiki/other/billing-guide.md' && a.matched_by === 'search')).toBe(
      true,
    );

    const restricted: AuthPrincipal = {
      ...f.admin,
      scopes: ['knowledge:read'],
      workspaces: ['default'],
    };
    const scoped = await f.knowledge.findAffectedPages(restricted, {
      files: ['apps/api/billing/invoices.ts'],
      include_search_fallback: true,
    });
    expect(scoped.affected.some((a) => a.workspace === 'other')).toBe(false);
  });

  it('persists auto_sync_mode updates in workspace policy', async () => {
    const f = await makeFixture();
    closers.push(f.close);

    expect(await f.knowledge.getAutoSyncMode()).toBe('direct_when_in_scope');
    expect(await f.knowledge.updateAutoSyncMode(f.admin, 'propose', 'admin@test', 'test')).toBe('propose');
    expect(await f.knowledge.getAutoSyncMode()).toBe('propose');
    expect(await f.knowledge.updateAutoSyncMode(f.admin, 'off', 'admin@test', 'test')).toBe('off');
    expect(await f.knowledge.getAutoSyncMode()).toBe('off');
  });

  it('supports include_search_fallback="auto" and reports getSyncStatus coverage', async () => {
    const f = await makeFixture();
    closers.push(f.close);

    const billing = await f.knowledge.createPage(f.admin, {
      page_path: 'wiki/default/billing-guide.md',
      title: 'Billing Guide',
      page_type: 'guide',
      content_markdown: '# Billing Guide\n\nStripe webhooks and checkout invoices.',
      actor: 'admin@test',
      client: 'test',
      authorization_basis: { mode: 'user_directed', user_intent_summary: 'Seed unmapped page' },
    });

    // Zero pages have code_paths -> auto falls back to hybrid search
    expect(await f.knowledge.getSyncStatus(f.admin)).toEqual({
      auto_sync_mode: 'direct_when_in_scope',
      mapped_pages: 0,
      total_pages: 2, // includes seeded wiki/index.md
    });
    const dayOne = await f.knowledge.findAffectedPages(f.admin, {
      files: ['apps/api/billing/invoices.ts'],
      include_search_fallback: 'auto',
    });
    expect(dayOne.mapped_pages_count).toBe(0);
    expect(dayOne.affected.some((a) => a.page_path === billing.page_path && a.matched_by === 'search')).toBe(true);

    // Once at least 1 page has code_paths -> auto uses deterministic matching only
    await f.knowledge.createPage(f.admin, {
      page_path: 'wiki/default/cloud-infra.md',
      title: 'Cloud Infrastructure',
      page_type: 'architecture',
      content_markdown: '# Cloud Infrastructure\n\nTenant host operations.',
      code_paths: ['distral-cloud:infra/tenant-host/**'],
      actor: 'admin@test',
      client: 'test',
      authorization_basis: { mode: 'user_directed', user_intent_summary: 'Seed mapped page' },
    });

    expect(await f.knowledge.getSyncStatus(f.admin)).toEqual({
      auto_sync_mode: 'direct_when_in_scope',
      mapped_pages: 1,
      total_pages: 3, // includes seeded wiki/index.md
    });
    const deterministic = await f.knowledge.findAffectedPages(f.admin, {
      files: ['apps/api/billing/invoices.ts'],
      include_search_fallback: 'auto',
    });
    expect(deterministic.mapped_pages_count).toBe(1);
    expect(deterministic.affected).toEqual([]);
  });

  it('expands 1-hop typed ontology relation backlinks and respects flags/status/workspace', async () => {
    const f = await makeFixture();
    closers.push(f.close);

    await f.knowledge.createPage(f.admin, {
      page_path: 'wiki/default/auth.md',
      title: 'Auth Service',
      page_type: 'architecture',
      content_markdown: '# Auth Service\n\nCore JWT authentication.',
      code_paths: ['acme/api:src/auth/**'],
      actor: 'admin@test',
      client: 'test',
      authorization_basis: { mode: 'user_directed', user_intent_summary: 'Seed auth' },
    });
    await f.knowledge.createPage(f.admin, {
      page_path: 'wiki/default/runbook.md',
      title: 'Auth Runbook',
      page_type: 'runbook',
      content_markdown: '# Auth Runbook\n\nOperational steps for auth.',
      relations: [{ rel: 'depends_on', to: 'wiki/default/auth.md' }],
      actor: 'admin@test',
      client: 'test',
      authorization_basis: { mode: 'user_directed', user_intent_summary: 'Seed runbook' },
    });
    await f.knowledge.createPage(f.admin, {
      page_path: 'wiki/default/archived-runbook.md',
      title: 'Old Auth Runbook',
      page_type: 'runbook',
      status: 'archived',
      content_markdown: '# Old Auth Runbook\n\nDeprecated.',
      relations: [{ rel: 'depends_on', to: 'wiki/default/auth.md' }],
      actor: 'admin@test',
      client: 'test',
      authorization_basis: { mode: 'user_directed', user_intent_summary: 'Seed archived runbook' },
    });

    const expanded = await f.knowledge.findAffectedPages(f.admin, {
      repo: 'acme/api',
      files: ['src/auth/jwt.ts'],
      include_search_fallback: false,
    });
    expect(expanded.affected).toHaveLength(2);
    expect(expanded.affected[0]).toMatchObject({
      page_path: 'wiki/default/auth.md',
      matched_by: 'code_path',
    });
    expect(expanded.affected[1]).toMatchObject({
      page_path: 'wiki/default/runbook.md',
      matched_by: 'ontology_relation',
      relation: 'depends_on',
      via_page: 'wiki/default/auth.md',
      matched_files: ['src/auth/jwt.ts'],
    });

    const disabled = await f.knowledge.findAffectedPages(f.admin, {
      repo: 'acme/api',
      files: ['src/auth/jwt.ts'],
      include_search_fallback: false,
      include_ontology_relations: false,
    });
    expect(disabled.affected.map((p) => p.page_path)).toEqual(['wiki/default/auth.md']);
  });
});
