import { checkRebuild } from '../lib/invariants.js';
import { ZipFile } from '../lib/zip.js';
import { takeStock, type Chapter } from './company.js';
import { Sessions } from './session.js';

export const versionTwo: Chapter = {
  id: 'v2',
  title: 'Year 2: version 2 replaces half of what was written',
  async run(world, check) {
    const { claude, claudeCode, codex, gemini, cursor, nadia, jia, server } = world;
    const sessions = new Sessions(world, check);

    // The same idea is talked through in two tools before anyone builds it.
    const plan = await sessions.brainstorm(claude, {
      talk: `Nadia: customers want to send 1000 things at once, and queues with their own limits
Claude: That changes the shape of the API. Is it still one endpoint?
Nadia: it's v2. rename job to task while we're at it, "job" means cron to everyone
Claude: Then v1 needs an end date, and a guide for moving.
Nadia: twelve months. we are not monsters`,
      asked: 'Save the plan for version 2',
      topic: 'Version 2 of the API',
      workspace: 'product',
      page_type: 'spec',
      summary: 'Version 2 calls a job a task, takes up to 1,000 of them at once, and gives each queue its own limits.',
      decisions: [
        { decision: 'Rename job to task', rationale: 'Customers hear "job" and think of cron.' },
        { decision: 'Keep v1 running for 12 months', rationale: 'Nobody should have to move in a hurry.' },
      ],
      open_questions: ['Do queues have priorities?'],
      source_client: 'claude_mobile',
    });
    const more = await sessions.brainstorm(gemini, {
      talk: `Jia: priorities for queues in version 2, yes or no
Gemini: Separate queues with their own limits already keep slow work away from urgent work.
Jia: so no. fewer knobs`,
      asked: 'Answer the open question about priorities in the version 2 plan',
      topic: 'Version 2 of the API: queue priorities',
      workspace: 'product',
      summary: 'Version 2 of the API has no queue priorities. Separate queues with their own limits do the same with fewer settings.',
      decisions: [{ decision: 'No priorities', rationale: 'Separate queues already keep slow work away from urgent work.' }],
    });
    check.same('The follow-up in another tool finds the plan', more.page_path, plan.page_path);
    if (more.proposal_id) check.same('Nadia approves it', (await nadia.call('POST', `/api/proposals/${more.proposal_id}/resolve`, { action: 'approve' })).status, 200);

    // Codex reads the plan, builds it and writes the new reference.
    const spec = await codex.must('read_page', { page_path: plan.page_path });
    check.that('Codex can build from the plan: both conversations are in it', ['Rename job to task', 'No priorities', '1,000'].every((s) => spec.content_markdown.includes(s)), spec.content_markdown);
    await sessions.write(codex, {
      talk: `Omar: v2 is merged. write the reference
Codex: The batch endpoint answers per task, so one bad URL does not fail the other 999. I'll show that.`,
      asked: 'Write the reference for version 2',
      page_path: 'wiki/docs/api/tasks.md',
      title: 'Tasks API',
      page_type: 'reference',
      content_markdown: `# Tasks API

Version 2. A task is what version 1 called a job.

## Create tasks

\`POST /v2/tasks\` takes up to 1,000 tasks at once.

\`\`\`json
{ "queue": "images", "tasks": [{ "url": "https://example.com/hook", "payload": {} }] }
\`\`\`

Each task gets its own answer:

\`\`\`json
{ "tasks": [{ "id": "task_9xQ1", "status": "queued" }, { "error": "invalid_url" }] }
\`\`\`

## Queues

| Setting | Default |
| --- | --- |
| \`max_concurrency\` | 10 |
| \`max_retries\` | 8 |`,
      relations: [{ rel: 'documents', to: plan.page_path }],
      sources: [{ type: 'pr', ref: 'queuebird/api#201' }],
    });
    await sessions.supersede(codex, 'wiki/docs/api/tasks.md', 'wiki/docs/api/jobs.md', 'Version 2 replaces the Jobs API');
    await sessions.write(gemini, {
      talk: `Jia: migration guide. what changes, side by side, and the date v1 stops
Gemini: Three things change: the path, the word, and the array around it.`,
      asked: 'Write a guide for moving from version 1 to 2',
      page_path: 'wiki/docs/migrate-to-v2.md',
      title: 'Move from version 1 to version 2',
      page_type: 'guide',
      content_markdown: `# Move from version 1 to version 2

Version 1 keeps working for 12 months.

| Version 1 | Version 2 |
| --- | --- |
| \`POST /v1/jobs\` | \`POST /v2/tasks\` |
| \`job_8sK2\` | \`task_9xQ1\` |
| One job per call | Up to 1,000 tasks per call |

\`\`\`diff
- await post('/v1/jobs', { url, payload })
+ await post('/v2/tasks', { tasks: [{ url, payload }] })
\`\`\``,
      relations: [{ rel: 'documents', to: 'wiki/docs/api/tasks.md' }],
    });
    await sessions.change(cursor, {
      talk: 'Jia: quickstart has to be v2 only, nobody new should learn v1',
      asked: 'Move the quickstart to version 2',
      about: 'quickstart send your first job',
      page: 'wiki/docs/quickstart.md',
      replace: [
        ['curl https://api.queuebird.example/v1/jobs', 'curl https://api.queuebird.example/v2/tasks'],
        [`'{ "url": "https://example.com/hook", "payload": { "n": 1 } }'`, `'{ "tasks": [{ "url": "https://example.com/hook", "payload": { "n": 1 } }] }'`],
        ['fetch(`https://api.queuebird.example/v1/jobs`', 'fetch(`https://api.queuebird.example/v2/tasks`'],
        ['JSON.stringify({ url, payload: { n: 1 } })', 'JSON.stringify({ tasks: [{ url, payload: { n: 1 } }] })'],
        ['[[wiki/docs/api/jobs|Jobs API]]', '[[wiki/docs/api/tasks|Tasks API]]'],
      ],
      relations: [{ rel: 'documents', to: 'wiki/docs/api/tasks.md' }],
    });

    // Growth reverses the big decision once more.
    const options = await sessions.brainstorm(codex, {
      talk: `Omar: the jobs table is 900 million rows. what are my options, don't write code yet
Codex: Delete in small batches, partition by day, or move old rows to object storage.
Omar: batches is what we do now and vacuum loses. object storage means a second system
Codex: Partitioning needs no new system, and dropping a day is instant.
Omar: that one. save the options so nobody asks again, then we build it`,
      asked: 'Save the options for the big table and which one we take',
      topic: 'Options for the 900 million row table',
      workspace: 'platform',
      page_type: 'note',
      summary: 'The table of jobs has 900 million rows and vacuum cannot keep up. We compared three ways to get rid of old rows.',
      decisions: [{ decision: 'Partition the table by day', rationale: 'Dropping a day is instant and needs no new system.' }],
      rejected_alternatives: [
        { option: 'Delete in small batches', reason_rejected: 'It is what we do now, and vacuum loses.' },
        { option: 'Move old rows to object storage', reason_rejected: 'It would be a second system to run.' },
      ],
    });
    check.that('Codex can save a brainstorm with the toolset its README suggests', options.page_path.startsWith('wiki/platform/'), options);
    await sessions.write(codex, {
      talk: `Omar: partitioning is live, record it as a decision. still postgres
Codex: Still Postgres. I'll link the decision it replaces and the options we compared.`,
      asked: 'Record that tasks are now stored in one table per day',
      page_path: 'wiki/platform/decisions/daily-tables.md',
      title: 'Keep tasks in one table per day',
      page_type: 'decision',
      content_markdown: `## Decision

Tasks are stored in Postgres, partitioned into one table per day. A day is dropped after 30 days.

## Why

The single table reached 900 million rows and could not be vacuumed any more. [[wiki/platform/decisions/postgres|Postgres itself]] was the right choice. The other options are in [[${options.page_path.replace(/\.md$/, '')}|the comparison]].`,
      properties: { decision_status: 'accepted', owner: 'Omar' },
      sources: [{ type: 'pr', ref: 'queuebird/api#230' }],
    });
    await sessions.supersede(codex, 'wiki/platform/decisions/daily-tables.md', 'wiki/platform/decisions/postgres.md', 'One table per day instead of one big table');
    await sessions.change(codex, {
      talk: '',
      asked: 'Bring the architecture up to date with version 2',
      about: 'architecture API dispatcher store',
      page: 'wiki/platform/architecture.md',
      replace: [
        ['POST /v1/jobs', 'POST /v2/tasks'],
        ['The **API** accepts jobs.', 'The **API** accepts tasks, which version 1 called jobs.'],
        ['## Where jobs are stored', '## Where tasks are stored'],
        ['Jobs are stored in Postgres.', 'Tasks are stored in Postgres, in one table per day.'],
        ['decisions/postgres|Keep jobs in Postgres', 'decisions/daily-tables|Keep tasks in one table per day'],
      ],
      relations: [{ rel: 'decided_in', to: 'wiki/platform/decisions/daily-tables.md' }],
    });
    await sessions.change(claudeCode, {
      talk: 'Nadia: retries are per queue in v2, eight by default',
      asked: 'Each queue has its own retry limit, 8 by default',
      about: 'failed job retries attempts',
      page: 'wiki/platform/dispatcher/retries.md',
      replace: [
        ['A failed job is retried up to 5 times.', 'A failed task is retried up to 8 times. Each queue can set its own `max_retries`.'],
        ['| 5 | 6 hours |', '| 5 to 8 | 6 hours |'],
        ['QUEUEBIRD_MAX_RETRIES=5', 'QUEUEBIRD_MAX_RETRIES=8'],
      ],
    });

    // What the docs say now, asked in old and new words.
    await sessions.ask(claude, 'where are tasks stored', 'one table per day', 'stored in Redis');
    await sessions.ask(gemini, 'how many times is a failed task retried', 'up to 8 times', 'up to 5 times');
    await sessions.ask(claudeCode, 'create tasks API reference', 'POST /v2/tasks', '/v1/jobs');
    await sessions.ask(cursor, 'move from v1 to v2', 'keeps working for 12 months');

    // And how they got there. An assistant follows the chain from the first decision to the last.
    const chain = ['wiki/platform/decisions/redis.md'];
    for (;;) {
      const { superseded_by } = await claude.must('read_page', { page_path: chain.at(-1)! });
      if (!superseded_by || chain.length > 5) break;
      chain.push(superseded_by);
    }
    check.same('Where jobs live can be followed through all three decisions', chain.map((p) => p.split('/').pop()), ['redis.md', 'postgres.md', 'daily-tables.md']);
    const { revisions } = await nadia.must('GET', '/api/revisions?path=wiki/platform/architecture.md&limit=50');
    const diffs: string[] = [];
    for (const r of revisions) diffs.push(JSON.stringify(await nadia.must('GET', `/api/revisions/${r.commitSha ?? r.commit_sha}`)));
    check.that('The architecture page’s history goes back to Redis, before it was moved', revisions.length >= 7 && diffs.some((d) => d.includes('Store[(Redis)]')), { revisions: revisions.length });
    const clients = new Set(revisions.flatMap((r: any) => r.trailers?.['Distral-Client'] ?? r.trailers?.['distral-client'] ?? []));
    check.that('And shows which assistant made each change', clients.has('codex') && clients.has('claude-code'), revisions[0]);

    // Customers get the docs, and only the docs.
    const { url } = await jia.must('POST', '/api/shares', { page_path: 'wiki/docs/migrate-to-v2.md' });
    const shared = await (await fetch(`${url}/content`)).text();
    check.that('A customer can open the migration guide from a link', shared.includes('/v2/tasks'), shared);
    const zip = ZipFile.read(Buffer.from(await (await nadia.raw('GET', '/api/export/bundle?format=zip&workspace=docs')).arrayBuffer()));
    const exported = Object.keys(zip).filter((f) => f.endsWith('.md') && f.includes('wiki/'));
    check.that('The customer docs can be exported on their own', exported.length === 6 && exported.every((f) => f.includes('wiki/docs/')), exported);
    check.same('Nothing is shown to someone without an account', (await fetch(`${server.url}/api/page?path=wiki/docs/quickstart.md`)).status, 401);

    await checkRebuild(world, check);
    sessions.nothingOverheard();
    await takeStock(world, 'Version 2');
    check.same('The history names every app, never a registration id', [...world.stages.at(-1)!.changes.keys()].filter((c) => c.startsWith('dst_')), []);
  },
};
