import { Assistant } from '../lib/assistant.js';
import { takeStock, type Chapter } from './company.js';
import { Sessions } from './session.js';

const RUNBOOK = 'wiki/engineering/runbooks/stuck-queue.md';
const POSTMORTEM = 'wiki/engineering/incidents/stuck-queue.md';

export const firstOutage: Chapter = {
  id: 'outage',
  title: 'Month 5: the first outage',
  async run(world, check) {
    const { claudeCode, codex, gemini, cursor, server, addPerson, nadia } = world;
    const sessions = new Sessions(world, check);

    // Sofia is new. All she knows is what the docs say.
    const sofia = await addPerson('sofia', 'Sofia Marques');
    const sofias = await Assistant.withSignIn(server.url, 'OpenCode', sofia.email, 'http://127.0.0.1:19876/mcp/oauth/callback');
    world.joined.push(sofias);
    await sessions.ask(sofias, 'where are jobs stored', 'Postgres', 'stored in Redis');
    await sessions.ask(sofias, 'how do I create a job over the API', 'POST /v1/jobs');

    await sessions.write(sofias, {
      talk: `Sofia: nothing has been delivered for 40 minutes, dispatcher is up, no errors
OpenCode: 11,000 rows are in status running with a lease that ended long ago. Nothing takes them back.
Sofia: so a worker died holding them. free them by hand, then we fix it properly
OpenCode: Done. Deliveries resumed at 14:52.
Sofia: ok write the postmortem. what happened, why, what we do about it. no names`,
      asked: 'Write the postmortem of the stuck queue',
      page_path: POSTMORTEM,
      title: 'Postmortem: the stuck queue',
      page_type: 'note',
      content_markdown: `# Postmortem: the stuck queue

**Impact:** no job was delivered for 47 minutes. None were lost.

## What happened

A worker stopped while it held 11,000 jobs. Their lease ended, but nothing took them back.

## Timeline

- 14:05 Deliveries stop
- 14:45 A customer writes in
- 14:52 The jobs are freed by hand

## Action items

- [ ] Take jobs back when their lease ends
- [ ] Alert when nothing was delivered for 5 minutes
- [x] Write a runbook`,
      relations: [{ rel: 'depends_on', to: 'wiki/engineering/architecture.md' }],
      sources: [{ type: 'other', ref: 'incident-1' }],
    });
    await sessions.write(sofias, {
      talk: 'Sofia: and a runbook so the next person does not need me at 3am',
      asked: 'Write a runbook for a stuck queue',
      page_path: RUNBOOK,
      title: 'Runbook: the queue is stuck',
      page_type: 'runbook',
      content_markdown: `# The queue is stuck

Use this when jobs are waiting and nothing is delivered.

1. See how many jobs have an old lease:

   \`\`\`sql
   SELECT count(*) FROM jobs
   WHERE status = 'running' AND lease_until < now();
   \`\`\`

2. Free them:

   \`\`\`bash
   queuebird jobs release --expired
   \`\`\`

3. Watch deliveries start again. If they don't, restart the dispatcher.

What caused it the first time is in [[wiki/engineering/incidents/stuck-queue]].`,
      properties: { service: 'dispatcher', severity: 'high' },
      relations: [{ rel: 'documents', to: 'wiki/engineering/architecture.md' }],
    });

    // Another assistant picks up the work from the page alone.
    const { actions } = await gemini.must('extract_actions', { page_path: POSTMORTEM });
    check.same('The open action items can be picked up from the postmortem', actions.map((a: any) => a.title), ['Take jobs back when their lease ends', 'Alert when nothing was delivered for 5 minutes']);
    await sessions.change(codex, {
      talk: `Omar: take the first action item from the postmortem
Codex: I added src/dispatcher/reaper.ts. It runs every 15 seconds and puts jobs with an old lease back to queued.
Omar: tick it off and explain it in the architecture`,
      asked: 'Tick off the lease fix in the postmortem',
      about: 'postmortem lease ended action items',
      page: POSTMORTEM,
      replace: [['- [ ] Take jobs back when their lease ends', '- [x] Take jobs back when their lease ends']],
      sources: [{ type: 'pr', ref: 'queuebird/api#88' }],
    });
    await sessions.change(codex, {
      talk: '',
      asked: 'Explain the reaper',
      about: 'architecture dispatcher worker',
      page: 'wiki/engineering/architecture.md',
      replace: [['- `src/dispatcher/loop.ts` delivers them', '- `src/dispatcher/loop.ts` delivers them\n- `src/dispatcher/reaper.ts` takes jobs back when a worker dies']],
      add: '## When a worker dies\n\nA worker holds a job for as long as its lease. Every 15 seconds the reaper puts jobs with an old lease back in the queue.',
      sources: [{ type: 'pr', ref: 'queuebird/api#88' }],
    });
    const left = await gemini.must('extract_actions', { page_path: POSTMORTEM });
    check.same('One action item is left', left.actions.map((a: any) => a.title), ['Alert when nothing was delivered for 5 minutes']);

    // Two assistants looked in different places and came back with different numbers.
    const observe = (who: Assistant, value: string, from: string) =>
      who.must('ingest_observation', {
        workspace: 'engineering',
        source_kind: 'ai_agent',
        claims: [{ entity: { canonical_name: 'Dispatcher', entity_type: 'service', external_key: 'svc:dispatcher' }, predicate: 'lease_seconds', value }],
        evidence: [],
        raw_metadata: { from },
        authorization_basis: { mode: 'user_directed', user_intent_summary: 'Record how long a lease is' },
      });
    await observe(codex, '30', 'src/dispatcher/loop.ts');
    await observe(cursor, '60', 'a comment in the example app');
    const { conflicts } = await claudeCode.must('reconcile_claims', { action: 'list_conflicts', workspace: 'engineering', status: 'open' });
    check.same('Codex and Cursor disagree about the lease, and that is noticed', conflicts.length, 1);
    const { claims } = await claudeCode.must('query_knowledge', { mode: 'current_claims', workspace: 'engineering', predicate: 'lease_seconds' });
    const right = claims.find((c: any) => c.value === '30');
    check.that('Both numbers are kept until someone decides', right && claims.length === 2, claims);
    if (right && conflicts[0]) {
      const settled = await sofia.call('POST', `/api/reconciliation/conflicts/${conflicts[0].id}/resolve`, { workspace: 'engineering', action: 'resolve', winning_claim_id: right.id, resolution_summary: 'The code says 30 seconds.' });
      check.same('Sofia settles it', settled.status, 200);
    }

    // A runbook someone tried, and an assistant that wants to improve it.
    await sofia.must('POST', '/api/page/verify', { page_path: RUNBOOK });
    check.same('The runbook Sofia tried is verified', (await gemini.must('read_page', { page_path: RUNBOOK })).verification_status, 'verified');
    const now = await claudeCode.must('read_page', { page_path: RUNBOOK });
    const better = await claudeCode.must('propose_change', {
      operation: 'update',
      page_path: RUNBOOK,
      expected_revision: now.revision,
      content_markdown: now.content_markdown.replace('1. See how many', '0. Check that the reaper runs: `queuebird status reaper`.\n1. See how many'),
      reviewers: ['sofia'],
      ...claudeCode.because('Suggest checking the reaper first'),
    });
    check.that('Sofia is asked to review it', (await sofia.must('GET', '/api/notifications?unread=1')).notifications.some((n: any) => JSON.stringify(n).includes(better.id)));
    check.same('She approves', (await sofia.call('POST', `/api/proposals/${better.id}/resolve`, { action: 'approve' })).status, 200);
    const runbook: string = (await nadia.page(RUNBOOK)).content_markdown;
    check.that('The SQL and shell steps inside the list are untouched', runbook.includes("   WHERE status = 'running' AND lease_until < now();\n   ```") && runbook.includes('status reaper'), runbook);

    await sessions.ask(cursor, 'jobs are waiting and nothing is delivered', 'queuebird jobs release --expired');
    await sessions.ask(gemini, 'which part takes jobs back when a worker dies', 'reaper');
    await sessions.ask(codex, 'how many times is a failed job retried', 'up to 5 times');
    sessions.nothingOverheard();
    await takeStock(world, 'First outage');
  },
};
