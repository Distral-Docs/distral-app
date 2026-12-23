import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AuthPrincipal } from '@distral/shared';
import {
  AuditStore,
  GitKnowledgeStore,
  KnowledgeService,
  ProposalService,
  SqliteSearchIndex,
  captureBrainstorm,
  extractActionsFromMarkdown,
  extractPageActions,
  openStateDb,
  renderBrainstormMarkdown,
} from '@distral/core';

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()!();
});

const agent: AuthPrincipal = {
  subject: 'voice@local',
  clientId: 'claude-mobile',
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
const basis = { mode: 'user_directed' as const, user_intent_summary: 'Capture voice brainstorm' };

async function setup() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'distral-voice-'));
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
  const proposals = new ProposalService({ db, knowledge });
  proposals.init();
  cleanups.push(async () => {
    db.close();
    index.close();
    await fs.rm(dir, { recursive: true, force: true });
  });
  return {
    knowledge,
    proposals,
    router: { suggest: (p: AuthPrincipal, i: Parameters<ProposalService['suggestRoute']>[1]) => proposals.suggestRoute(p, i) },
  };
}

describe('renderBrainstormMarkdown & extractActionsFromMarkdown', () => {
  it('renders structured Markdown safely and extracts deduplicated tickets from tables, checkboxes, and open questions', () => {
    const md = renderBrainstormMarkdown({
      summary: 'Offline-first cache strategy agreed during mobile voice brainstorm.',
      decisions: [{ decision: 'Use SQLite WAL cache', rationale: 'Zero external dependencies' }],
      rejected_alternatives: [{ option: 'IndexedDB only', reason_rejected: 'Evicted under iOS storage pressure' }],
      specifics_and_numbers: ['Max cache size 50 MB', 'Sync interval 30 s'],
      open_questions: ['How should conflict banners behave on cellular drop?'],
      follow_up_tickets: [
        {
          title: 'Add offline sync queue | retry logic',
          priority: 'high',
          owner: 'alice',
          tracker: 'linear',
          acceptance_criteria: 'Replays queued writes on reconnect',
        },
        {
          title: 'Document iOS storage limit',
          priority: 'low',
          tracker: 'github',
        },
      ],
      verbatim_excerpts: ['Keep mobile payloads under 4 KB.'],
    });

    expect(md).toContain('## Key Decisions');
    expect(md).toContain('## Rejected Alternatives');
    expect(md).toContain('Add offline sync queue \\| retry logic');

    const withExtra = `${md}\n- [ ] Document iOS storage limit\n- [ ] Add retry telemetry\n`;
    const actions = extractActionsFromMarkdown(withExtra, { includeOpenQuestions: true });
    expect(actions.map((a) => a.title)).toEqual([
      'How should conflict banners behave on cellular drop?',
      'Add offline sync queue | retry logic',
      'Document iOS storage limit',
      'Add retry telemetry',
    ]);
    expect(actions[0]?.source).toBe('open_question');
    expect(actions[1]?.priority).toBe('high');
    expect(actions[1]?.owner).toBe('alice');
    expect(actions[2]?.tracker).toBe('github');
    expect(actions[3]?.source).toBe('checkbox');
  });
});

describe('captureBrainstorm guardrails, routing, and extraction', () => {
  it('rejects overly brief captures (thinness gate) and blocks /docs/specs/ mutations for agents', async () => {
    const deps = await setup();

    await expect(
      captureBrainstorm(deps, agent, {
        topic: 'Quick note',
        summary: 'Too short.',
        authorization_basis: basis,
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });

    await expect(
      captureBrainstorm(deps, agent, {
        topic: 'OpenAPI change',
        summary: 'Brainstormed adding pagination cursors to the public list endpoints.',
        page_path: 'docs/specs/public-api.md',
        authorization_basis: basis,
      }),
    ).rejects.toMatchObject({ code: 'POLICY_VIOLATION' });
  });

  it('creates new pages, skips raw transcript gracefully when disabled, disambiguates duplicate slugs, and extracts actions', async () => {
    const deps = await setup();

    const first = await captureBrainstorm(deps, agent, {
      topic: 'Mobile Voice Sync Protocol',
      summary: 'Agreed to keep mobile voice payloads compact and push follow-up tickets to Linear after review.',
      workspace: 'default',
      decisions: [{ decision: 'Use compact: true on voice reads', rationale: 'Saves voice context window' }],
      follow_up_tickets: [
        { title: 'Run live Claude iOS voice test', priority: 'high', tracker: 'linear', owner: 'atreya' },
      ],
      raw_transcript: 'um yeah let us keep payloads compact...',
      authorization_basis: basis,
    });
    expect(first.action_taken).toBe('created');
    expect(first.raw_capture_skipped).toBe(true);
    expect(first.decision_count).toBe(1);
    expect(first.ticket_count).toBe(1);
    expect(first.voice_confirmation).toContain(first.page_path);

    const extracted = await extractPageActions({ knowledge: deps.knowledge }, agent, {
      page_path: first.page_path,
    });
    expect(extracted.total).toBe(1);
    expect(extracted.actions[0]?.title).toBe('Run live Claude iOS voice test');

    // Explicit create mode with same topic disambiguates path cleanly instead of failing.
    const second = await captureBrainstorm(deps, human, {
      topic: 'Mobile Voice Sync Protocol',
      summary: 'Second follow-up brainstorm revisiting retry limits and notification timing on Android.',
      workspace: 'default',
      mode: 'create',
      decisions: [{ decision: 'Cap retries at 3', rationale: 'Avoid battery drain' }],
      authorization_basis: basis,
    });
    expect(second.action_taken).toBe('created');
    expect(second.page_path).not.toBe(first.page_path);
  });

  it('proposes an update on an existing locked page without clobbering human:lock blocks', async () => {
    const deps = await setup();
    await deps.knowledge.createPage(human, {
      page_path: 'wiki/default/billing-voice-notes.md',
      title: 'Billing Voice Notes',
      workspace: 'default',
      page_type: 'decision',
      content_markdown:
        '# Billing Voice Notes\n\n<!-- human:lock -->\nNever remove VAT handling.\n<!-- /human:lock -->\n',
      actor: 'alice',
      client: 'web',
      authorization_basis: basis,
    });

    const res = await captureBrainstorm(deps, agent, {
      topic: 'Billing Voice Notes',
      summary: 'Discussed adding retry webhooks for failed invoice payments during standup.',
      page_path: 'wiki/default/billing-voice-notes.md',
      follow_up_tickets: [{ title: 'Add invoice retry webhook', priority: 'medium' }],
      authorization_basis: basis,
    });
    expect(res.action_taken).toBe('proposed');
    expect(res.proposal_id).toBeTruthy();

    const prop = deps.proposals.getProposal(human, res.proposal_id!);
    expect(prop?.payload.operation).toBe('update');
    expect(prop?.payload.content_markdown).toContain('<!-- human:lock -->\nNever remove VAT handling.\n<!-- /human:lock -->');
    expect(prop?.payload.content_markdown).toContain('Add invoice retry webhook');
  });
});
