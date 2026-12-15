import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  AuthorizationError,
  ValidationError,
  evaluatePageFreshness,
  type AuthPrincipal,
} from '@distral/shared';
import {
  AuditStore,
  GitKnowledgeStore,
  KnowledgeService,
  SqliteSearchIndex,
} from '@distral/core';

const tempDirs: string[] = [];

async function createService() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'distral-phase5-'));
  tempDirs.push(dir);
  const store = new GitKnowledgeStore(path.join(dir, 'repo'));
  const index = new SqliteSearchIndex(path.join(dir, 'index.db'));
  const audit = new AuditStore(index.db);
  const knowledge = new KnowledgeService({ store, index, audit });
  await knowledge.init();
  return { dir, store, index, knowledge };
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    await fs.rm(tempDirs.pop()!, { recursive: true, force: true });
  }
});

const adminPrincipal: AuthPrincipal = {
  subject: 'alice@local',
  clientId: 'distral-test',
  scopes: ['knowledge:read', 'knowledge:write', 'raw:write'],
  workspaces: ['*'],
  authType: 'pat',
  actorType: 'human',
};

const engineeringPrincipal: AuthPrincipal = {
  subject: 'bob@local',
  clientId: 'distral-test',
  scopes: ['knowledge:read', 'knowledge:write'],
  workspaces: ['engineering'],
  authType: 'pat',
  actorType: 'human',
};

// Minimal valid 1x1 transparent PNG
const SAMPLE_PNG = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
  'hex',
);

describe('Phase 5 — Freshness SLAs, Binary Assets & Multi-Page Export', () => {
  it('evaluates Freshness SLA states accurately', () => {
    const now = new Date('2026-12-15T12:00:00Z');
    const daysAgo = (n: number) => new Date(now.getTime() - n * 86_400_000).toISOString();

    const verified = evaluatePageFreshness(
      {
        status: 'active',
        updated_at: daysAgo(120),
        verified_at: daysAgo(10),
        verified_by: 'alice',
        review_interval_days: 60,
      },
      60,
      now,
    );
    expect(verified.state).toBe('verified');
    expect(verified.days_remaining).toBe(50);

    const dueSoon = evaluatePageFreshness(
      {
        status: 'active',
        updated_at: daysAgo(100),
        verified_at: daysAgo(56),
        review_interval_days: 60,
      },
      60,
      now,
    );
    expect(dueSoon.state).toBe('due_soon');
    expect(dueSoon.days_remaining).toBe(4);

    const expired = evaluatePageFreshness(
      {
        status: 'active',
        updated_at: daysAgo(100),
        verified_at: daysAgo(75),
        review_interval_days: 60,
      },
      60,
      now,
    );
    expect(expired.state).toBe('stale');
    expect(expired.days_remaining).toBe(-15);
  });

  it('stamps page verification into Git and computes summary counts in listFreshness', async () => {
    const { knowledge, index } = await createService();

    const created = await knowledge.createPage(adminPrincipal, {
      page_path: 'wiki/engineering/runbook.md',
      title: 'Incident Runbook',
      page_type: 'runbook',
      review_interval_days: 30,
      content_markdown: '## Triage\n\nCheck metrics first.\n',
      actor: 'alice@local',
      client: 'test',
      authorization_basis: { mode: 'user_directed', user_intent_summary: 'Create runbook' },
    });

    const verified = await knowledge.verifyPage(adminPrincipal, {
      page_path: 'wiki/engineering/runbook.md',
      expected_revision: created.revision,
      review_interval_days: 45,
      actor: 'alice@local',
      client: 'test',
      authorization_basis: { mode: 'user_directed', user_intent_summary: 'Verify runbook' },
    });

    expect(verified.review_interval_days).toBe(45);
    expect(verified.freshness.state).toBe('verified');
    expect(verified.freshness.verified_by).toBe('alice@local');

    const pageAfter = await knowledge.readPage(adminPrincipal, {
      page_path: 'wiki/engineering/runbook.md',
    });
    expect(pageAfter.frontmatter.verified_at).toBe(verified.verified_at);
    expect(pageAfter.frontmatter.review_interval_days).toBe(45);
    expect(pageAfter.content_markdown).toContain('Check metrics first.');

    const report = await knowledge.listFreshness(adminPrincipal);
    expect(report.summary.verified).toBeGreaterThanOrEqual(1);
    expect(report.pages.find((p) => p.page_path === 'wiki/engineering/runbook.md')?.freshness.state).toBe(
      'verified',
    );
    index.close();
  });

  it('uploads and reads PNG assets with magic-byte checks and workspace ACLs', async () => {
    const { knowledge, index } = await createService();

    await expect(
      knowledge.uploadAsset(adminPrincipal, {
        workspace: 'engineering',
        filename: 'xss.svg',
        data: Buffer.from('<svg><script>alert(1)</script></svg>', 'utf8'),
        actor: 'alice@local',
        client: 'test',
        authorization_basis: { mode: 'user_directed', user_intent_summary: 'Try SVG' },
      }),
    ).rejects.toBeInstanceOf(ValidationError);

    const uploaded = await knowledge.uploadAsset(engineeringPrincipal, {
      workspace: 'engineering',
      filename: 'Architecture Diagram.png',
      data: SAMPLE_PNG,
      actor: 'bob@local',
      client: 'test',
      authorization_basis: { mode: 'user_directed', user_intent_summary: 'Upload diagram' },
    });

    expect(uploaded.asset_path).toMatch(/^assets\/engineering\/architecture-diagram-[0-9a-f]{8}\.png$/);
    expect(uploaded.mime_type).toBe('image/png');
    expect(uploaded.size_bytes).toBe(SAMPLE_PNG.length);

    const readBack = await knowledge.readAsset(engineeringPrincipal, uploaded.asset_path);
    expect(readBack.buffer.equals(SAMPLE_PNG)).toBe(true);
    expect(readBack.mime_type).toBe('image/png');

    await expect(
      knowledge.uploadAsset(engineeringPrincipal, {
        workspace: 'finance',
        filename: 'secret.png',
        data: SAMPLE_PNG,
        actor: 'bob@local',
        client: 'test',
        authorization_basis: { mode: 'user_directed', user_intent_summary: 'Cross-workspace upload' },
      }),
    ).rejects.toBeInstanceOf(AuthorizationError);

    index.close();
  });

  it('exports single pages, Markdown bundles, and portable ZIP archives with referenced assets', async () => {
    const { knowledge, index } = await createService();

    const uploaded = await knowledge.uploadAsset(adminPrincipal, {
      workspace: 'engineering',
      filename: 'topology.png',
      data: SAMPLE_PNG,
      actor: 'alice@local',
      client: 'test',
      authorization_basis: { mode: 'user_directed', user_intent_summary: 'Upload topology diagram' },
    });

    await knowledge.createPage(adminPrincipal, {
      page_path: 'wiki/engineering/topology.md',
      title: 'System Topology',
      page_type: 'architecture',
      content_markdown: `## Diagram\n\n![Topology](${uploaded.url})\n`,
      actor: 'alice@local',
      client: 'test',
      authorization_basis: { mode: 'user_directed', user_intent_summary: 'Create topology doc' },
    });

    const single = await knowledge.exportPage(adminPrincipal, 'wiki/engineering/topology.md');
    expect(single.filename).toBe('system-topology.md');
    expect(single.raw_markdown).toContain(`![Topology](${uploaded.url})`);

    const mdBundle = await knowledge.exportBundle(adminPrincipal, {
      workspace: 'engineering',
      format: 'markdown',
    });
    expect(mdBundle.content_type).toContain('text/markdown');
    expect(mdBundle.page_count).toBe(1);
    const mdText = mdBundle.data.toString('utf8');
    expect(mdText).toContain('# Distral Knowledge Base — engineering');
    expect(mdText).toContain('## System Topology');

    const zipBundle = await knowledge.exportBundle(adminPrincipal, {
      workspace: 'engineering',
      format: 'zip',
    });
    expect(zipBundle.content_type).toBe('application/zip');
    expect(zipBundle.page_count).toBe(1);
    expect(zipBundle.asset_count).toBe(1);
    // PK\x03\x04 local file header + End of Central Directory signature PK\x05\x06
    expect(zipBundle.data.subarray(0, 4).toString('hex')).toBe('504b0304');
    expect(zipBundle.data.includes(Buffer.from('504b0506', 'hex'))).toBe(true);
    expect(zipBundle.data.includes(Buffer.from('INDEX.md', 'utf8'))).toBe(true);
    expect(zipBundle.data.includes(Buffer.from(uploaded.asset_path, 'utf8'))).toBe(true);

    index.close();
  });
});
