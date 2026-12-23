import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  findHumanLockBlocks,
  validateHumanLocksPreserved,
  type AuthPrincipal,
} from '@distral/shared';
import {
  AuditStore,
  GitKnowledgeStore,
  KnowledgeService,
  SqliteSearchIndex,
  openStateDb,
  reconcileMarkdownThreeWay,
  spliceReconciledSection,
} from '@distral/core';

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()!();
});

const agent: AuthPrincipal = {
  subject: 'agent@local',
  clientId: 'claude-desktop',
  scopes: ['knowledge:read', 'knowledge:write'],
  workspaces: ['*'],
  authType: 'pat',
  actorType: 'agent',
};
const human: AuthPrincipal = {
  subject: 'alice@local',
  clientId: 'web-ui',
  scopes: ['knowledge:read', 'knowledge:write'],
  workspaces: ['*'],
  authType: 'oauth',
  actorType: 'human',
  role: 'owner',
};
const basis = { mode: 'user_directed' as const, user_intent_summary: 'Lock & spec guard test' };

describe('dual lock markers (<!-- distral:lock --> and legacy <!-- human:lock -->)', () => {
  it('matches both tags strictly without cross-closing', () => {
    const md = [
      '<!-- distral:lock -->',
      'New canonical lock',
      '<!-- /human:lock -->',
      '<!-- /distral:lock -->',
      '',
      '<!-- human:lock -->',
      'Legacy lock',
      '<!-- /human:lock -->',
    ].join('\n');

    const blocks = findHumanLockBlocks(md);
    expect(blocks).toHaveLength(2);
    expect(blocks[0]?.text).toContain('New canonical lock');
    expect(blocks[0]?.text).toContain('<!-- /distral:lock -->');
    expect(blocks[1]?.text).toBe('<!-- human:lock -->\nLegacy lock\n<!-- /human:lock -->');
  });

  it('continues scanning after an unclosed opening marker', () => {
    const md = '<!-- distral:lock --> unclosed\n<!-- human:lock -->\nkept\n<!-- /human:lock -->';
    const blocks = findHumanLockBlocks(md);
    expect(blocks).toHaveLength(1);
    expect(blocks[0]?.text).toBe('<!-- human:lock -->\nkept\n<!-- /human:lock -->');
  });

  it('validates preservation across 3-way merge and projection splicing', () => {
    const base = [
      '# Billing',
      '',
      '## Pricing',
      '<!-- distral:lock -->',
      'Fee is 2.9%.',
      '<!-- /distral:lock -->',
      '',
      '## Notes',
      'Initial note.',
    ].join('\n');
    const current = base.replace('Initial note.', 'Current note.');
    const droppedLock = [
      '# Billing',
      '',
      '## Pricing',
      'Fee is 0%.',
      '',
      '## Notes',
      'Initial note.',
    ].join('\n');

    expect(validateHumanLocksPreserved(base, droppedLock).valid).toBe(false);
    const merged = reconcileMarkdownThreeWay({
      baseBody: base,
      currentBody: current,
      incomingBody: droppedLock,
      filePath: 'wiki/default/billing.md',
      baseRevision: 'abc1234',
      currentRevision: 'def5678',
    });
    expect(merged.status).toBe('conflicts_detected');
    expect(merged.conflicts.some((c) => c.reason === 'human_lock_violation')).toBe(true);
    expect(merged.proposed_markdown).toContain('<!-- distral:lock -->');
    expect(merged.proposed_markdown).toContain('Fee is 2.9%.');

    expect(() =>
      spliceReconciledSection({
        existingBody:
          '<!-- distral:reconciled:start entity=ent_1 -->\n<!-- distral:lock -->\nkeep\n<!-- /distral:lock -->\n<!-- distral:reconciled:end -->',
        entityId: 'ent_1',
        renderedBlock: '<!-- distral:reconciled:start entity=ent_1 -->\nnew\n<!-- distral:reconciled:end -->',
      }),
    ).toThrow();
  });

  it('blocks non-human writes to /docs/specs/ and protects distral:lock blocks on updatePage', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'distral-locks-'));
    const gitStore = new GitKnowledgeStore(path.join(dir, 'repo'));
    const index = new SqliteSearchIndex(path.join(dir, 'index.db'));
    const db = openStateDb(path.join(dir, 'state.db'));
    const audit = new AuditStore(db);
    audit.init();
    const knowledge = new KnowledgeService({
      store: gitStore,
      index,
      audit,
      assetStagingDir: path.join(dir, 'assets'),
    });
    await knowledge.init();
    cleanups.push(async () => {
      db.close();
      index.close();
      await fs.rm(dir, { recursive: true, force: true });
    });

    await expect(
      knowledge.createPage(agent, {
        page_path: 'docs/specs/payments-openapi.md',
        title: 'Payments Spec',
        workspace: 'default',
        page_type: 'spec',
        content_markdown: '# Spec',
        actor: 'claude',
        client: 'claude-desktop',
        authorization_basis: basis,
      }),
    ).rejects.toMatchObject({ code: 'POLICY_VIOLATION' });

    await expect(
      knowledge.createPage(agent, {
        page_path: 'wiki/default/docs/specs/payments.md',
        title: 'Payments Spec',
        workspace: 'default',
        page_type: 'spec',
        content_markdown: '# Spec',
        actor: 'claude',
        client: 'claude-desktop',
        authorization_basis: basis,
      }),
    ).rejects.toMatchObject({ code: 'POLICY_VIOLATION' });

    const created = await knowledge.createPage(human, {
      page_path: 'wiki/default/locked.md',
      title: 'Locked Page',
      workspace: 'default',
      page_type: 'architecture',
      content_markdown:
        '# Locked\n\n<!-- distral:lock -->\nNever alter this line.\n<!-- /distral:lock -->\n',
      actor: 'alice',
      client: 'web',
      authorization_basis: basis,
    });

    await expect(
      knowledge.updatePage(agent, {
        page_path: 'wiki/default/locked.md',
        expected_revision: created.revision,
        content_markdown: '# Locked\n\nAltered!\n',
        actor: 'claude',
        client: 'claude-desktop',
        change_summary: 'Try removing distral:lock',
        authorization_basis: basis,
      }),
    ).rejects.toMatchObject({ code: 'HUMAN_LOCK_VIOLATION' });
  });
});
