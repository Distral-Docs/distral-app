import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { serve } from '@hono/node-server';
import { Hono } from 'hono';
import { afterEach, describe, expect, it } from 'vitest';
import { ConflictError, type AuthPrincipal } from '@distral/shared';
import {
  AuditStore,
  GitKnowledgeStore,
  KnowledgeService,
  LlmAssistProvider,
  ProposalService,
  SqliteSearchIndex,
} from '@distral/core';

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop()!;
    await fn();
  }
});

const principal: AuthPrincipal = {
  subject: 'atreya@local',
  clientId: 'antigravity',
  scopes: ['knowledge:read', 'knowledge:write'],
  workspaces: ['*'],
  authType: 'pat',
  actorType: 'agent',
};

async function setupPhase2(assist?: LlmAssistProvider) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'distral-p2-test-'));
  cleanups.push(() => fs.rm(dir, { recursive: true, force: true }));

  const store = new GitKnowledgeStore(path.join(dir, 'repo'));
  const index = new SqliteSearchIndex(path.join(dir, 'index.db'));
  const audit = new AuditStore(index.db);
  const knowledge = new KnowledgeService({ store, index, audit });
  await knowledge.init();

  const proposals = new ProposalService({ db: index.db, knowledge, assist });
  proposals.init();
  cleanups.push(() => index.close());

  return { dir, store, index, knowledge, proposals };
}

describe('Phase 2: Deterministic Routing, 3-Way Reconciliation & Proposals (ATR-58)', () => {
  it('routes topics deterministically without LLM calls and preserves canonical history via proposals', async () => {
    const { knowledge, proposals } = await setupPhase2();

    const created = await knowledge.createPage(principal, {
      page_path: 'wiki/heimdall/oauth-ingress.md',
      title: 'OAuth 2.1 Ingress Architecture',
      page_type: 'architecture',
      tags: ['oauth', 'mcp'],
      content_markdown: '# OAuth 2.1 Ingress\n\n## Discovery\nServes RFC 9728 metadata.\n\n## Tokens\nUses PKCE S256.\n',
      actor: 'antigravity',
      client: 'antigravity',
      authorization_basis: { mode: 'user_directed', user_intent_summary: 'Create OAuth doc' },
    });

    // Deterministic route suggestion finds the existing page
    const hitRoute = await proposals.suggestRoute(principal, {
      topic: 'OAuth 2.1 Ingress',
      tags: ['oauth'],
      workspace: 'heimdall',
    });
    expect(hitRoute.recommended_action).toBe('update_existing');
    expect(hitRoute.candidates[0]?.page_path).toBe('wiki/heimdall/oauth-ingress.md');

    // Unrelated topic suggests creating a new page
    const missRoute = await proposals.suggestRoute(principal, {
      topic: 'Billing Invoice Export',
      workspace: 'heimdall',
    });
    expect(missRoute.recommended_action).toBe('create_new');
    expect(missRoute.suggested_new_path).toBe('wiki/heimdall/billing-invoice-export.md');

    // propose_change with omitted page_path stages a pending_review proposal WITHOUT mutating Git
    const headBefore = await knowledge.store.getHeadSha();
    const staged = await proposals.proposeChange(principal, {
      operation: 'update',
      topic_hint: 'OAuth 2.1 Ingress',
      workspace: 'heimdall',
      content_markdown:
        '# OAuth 2.1 Ingress\n\n## Discovery\nServes RFC 9728 and RFC 8414 metadata.\n\n## Tokens\nUses PKCE S256.\n',
      actor: 'claude-code',
      client: 'claude-code',
      authorization_basis: {
        mode: 'scoped_task_policy',
        policy_id: 'coding-agent-docs',
        task_ref: 'ATR-58',
      },
    });
    expect(staged.status).toBe('pending_review');
    expect(staged.target_path).toBe('wiki/heimdall/oauth-ingress.md');
    expect(staged.unified_diff).toContain('+Serves RFC 9728 and RFC 8414 metadata.');
    expect(staged.provider_metadata.mode).toBe('deterministic');
    expect(await knowledge.store.getHeadSha()).toBe(headBefore);

    // Approve commits atomically
    const approved = await proposals.resolveProposal(principal, {
      proposal_id: staged.id,
      action: 'approve',
      actor: 'atreya',
      client: 'distral-web-ui',
    });
    expect(approved.status).toBe('approved');
    expect(approved.committed_revision).toBeTruthy();
    expect(approved.committed_revision).not.toBe(created.revision);

    const readAfter = await knowledge.readPage(principal, {
      page_path: 'wiki/heimdall/oauth-ingress.md',
    });
    expect(readAfter.content_markdown).toContain('RFC 8414');
  });

  it('performs 3-way Markdown reconciliation for clean non-overlapping merges and overlapping conflict hunks', async () => {
    const { knowledge, proposals } = await setupPhase2();

    const base = await knowledge.createPage(principal, {
      page_path: 'wiki/heimdall/sync.md',
      title: 'Sync Design',
      content_markdown: [
        '# Sync Design',
        '',
        '## Transport',
        'Uses Streamable HTTP.',
        '',
        '<!-- human:lock -->',
        'Invariant: never force-push.',
        '<!-- /human:lock -->',
        '',
        '## Storage',
        'Uses SQLite WAL.',
      ].join('\n'),
      actor: 'atreya',
      client: 'antigravity',
      authorization_basis: { mode: 'user_directed', user_intent_summary: 'Base page' },
    });

    // Commit an update only to Transport section
    await knowledge.updatePage(principal, {
      page_path: 'wiki/heimdall/sync.md',
      expected_revision: base.revision,
      content_markdown: [
        '# Sync Design',
        '',
        '## Transport',
        'Uses Streamable HTTP + OAuth 2.1.',
        '',
        '<!-- human:lock -->',
        'Invariant: never force-push.',
        '<!-- /human:lock -->',
        '',
        '## Storage',
        'Uses SQLite WAL.',
      ].join('\n'),
      actor: 'claude-code',
      client: 'claude-code',
      authorization_basis: { mode: 'user_directed', user_intent_summary: 'Update transport' },
    });

    // Incoming edit from base_revision updates Storage only -> clean 3-way merge!
    const clean = await proposals.reconcileConflict(principal, {
      page_path: 'wiki/heimdall/sync.md',
      base_revision: base.revision,
      incoming_markdown: [
        '# Sync Design',
        '',
        '## Transport',
        'Uses Streamable HTTP.',
        '',
        '<!-- human:lock -->',
        'Invariant: never force-push.',
        '<!-- /human:lock -->',
        '',
        '## Storage',
        'Uses SQLite WAL + FTS5.',
      ].join('\n'),
    });
    expect(clean.status).toBe('clean_merge');
    expect(clean.conflicts).toHaveLength(0);
    expect(clean.proposed_markdown).toContain('Uses Streamable HTTP + OAuth 2.1.');
    expect(clean.proposed_markdown).toContain('Uses SQLite WAL + FTS5.');

    // Overlapping edit to Transport + tampered human:lock -> detects both conflicts
    const conflicted = await proposals.reconcileConflict(principal, {
      page_path: 'wiki/heimdall/sync.md',
      base_revision: base.revision,
      incoming_markdown: [
        '# Sync Design',
        '',
        '## Transport',
        'Uses gRPC.',
        '',
        '## Storage',
        'Uses SQLite WAL.',
      ].join('\n'),
    });
    expect(conflicted.status).toBe('conflicts_detected');
    expect(conflicted.conflicts.some((c) => c.reason === 'overlapping_section_edit')).toBe(true);
    expect(conflicted.conflicts.some((c) => c.reason === 'human_lock_violation')).toBe(true);
    expect(conflicted.proposed_markdown).toContain('<<<<<<< current');
  });

  it('supports optional opt-in LLM assistance without silent commits and surfaces stale proposal approval conflicts', async () => {
    // Mock OpenAI-compatible assist endpoint
    const mockApp = new Hono();
    mockApp.post('/chat/completions', async (c) => {
      return c.json({
        choices: [
          {
            message: {
              content: JSON.stringify({
                proposed_markdown: '# Guide\n\nReconciled guide content.\n',
                summary: 'Merged incoming update cleanly',
                derived_mermaid_diagram: 'flowchart LR\n  A[Client] --> B[Distral]',
              }),
            },
          },
        ],
      });
    });

    const mockServer = serve({ fetch: mockApp.fetch, hostname: '127.0.0.1', port: 0 }) as unknown as http.Server;
    await new Promise<void>((resolve) => {
      if (mockServer.listening) resolve();
      else mockServer.once('listening', () => resolve());
    });
    cleanups.push(
      () =>
        new Promise<void>((resolve) => {
          mockServer.close(() => resolve());
        }),
    );
    const port = (mockServer.address() as { port: number }).port;

    const assist = new LlmAssistProvider({
      enabled: true,
      provider: 'openai_compatible',
      model: 'mock-model',
      baseUrl: `http://127.0.0.1:${port}`,
      apiKey: 'test-key',
      maxInputChars: 12000,
    });

    const { knowledge, proposals } = await setupPhase2(assist);

    const p = await knowledge.createPage(principal, {
      page_path: 'wiki/default/guide.md',
      title: 'Guide',
      content_markdown: '# Guide\n\nInitial content.\n',
      actor: 'atreya',
      client: 'antigravity',
      authorization_basis: { mode: 'user_directed', user_intent_summary: 'Create guide' },
    });

    const prop = await proposals.proposeChange(principal, {
      operation: 'update',
      page_path: 'wiki/default/guide.md',
      expected_revision: p.revision,
      content_markdown: '# Guide\n\nUpdated content.\n',
      actor: 'antigravity',
      client: 'antigravity',
      authorization_basis: { mode: 'user_directed', user_intent_summary: 'Propose update' },
      use_llm_assist: true,
      include_mermaid_suggestion: true,
    });

    expect(prop.provider_metadata.mode).toBe('llm_assisted');
    expect(prop.provider_metadata.data_flow_disclosure).toBe('external:openai_compatible:mock-model');
    expect(prop.derived_mermaid_diagram).toContain('flowchart LR');
    expect(prop.status).toBe('pending_review');

    // Direct update races ahead of the pending proposal -> approving the stale proposal returns REVISION_CONFLICT
    await knowledge.updatePage(principal, {
      page_path: 'wiki/default/guide.md',
      expected_revision: p.revision,
      content_markdown: '# Guide\n\nConcurrent direct edit.\n',
      actor: 'atreya',
      client: 'web',
      authorization_basis: { mode: 'user_directed', user_intent_summary: 'Direct edit' },
    });

    await expect(
      proposals.resolveProposal(principal, {
        proposal_id: prop.id,
        action: 'approve',
        actor: 'atreya',
        client: 'web',
      }),
    ).rejects.toBeInstanceOf(ConflictError);

    // Reject works cleanly
    const rejected = await proposals.resolveProposal(principal, {
      proposal_id: prop.id,
      action: 'reject',
      resolution_note: 'Superseded by direct edit',
      actor: 'atreya',
      client: 'web',
    });
    expect(rejected.status).toBe('rejected');
  });
});
