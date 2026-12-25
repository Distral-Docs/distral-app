import { Assistant } from '../lib/assistant.js';
import { takeStock, type Chapter } from './company.js';
import { Sessions } from './session.js';

/** Engineering becomes a platform team, and its docs move with it. */
const MOVES: Array<[string, string]> = [
  ['wiki/engineering/architecture.md', 'wiki/platform/architecture.md'],
  ['wiki/engineering/retries.md', 'wiki/platform/dispatcher/retries.md'],
  ['wiki/engineering/decisions/redis.md', 'wiki/platform/decisions/redis.md'],
  ['wiki/engineering/decisions/postgres.md', 'wiki/platform/decisions/postgres.md'],
  ['wiki/engineering/runbooks/stuck-queue.md', 'wiki/platform/runbooks/stuck-queue.md'],
  ['wiki/engineering/incidents/stuck-queue.md', 'wiki/platform/incidents/stuck-queue.md'],
];

export const growingTeam: Chapter = {
  id: 'team',
  title: 'Year 1: the team grows and the docs are reorganised',
  async run(world, check) {
    const { claudeCode, codex, gemini, cursor, claude, server, nadia, jia, addPerson, expectedBrokenLinks } = world;
    const sessions = new Sessions(world, check);

    // Two people build webhooks for finished jobs without knowing of each other.
    const wrote = await Promise.all([
      codex.call('create_page', { page_path: 'wiki/engineering/completion-webhooks.md', title: 'Completion webhooks', page_type: 'spec', content_markdown: 'When a job ends, Queuebird can call `on_done`. The body is the job. It is sent once and never retried.', ...codex.because('Write down how completion webhooks work') }),
      gemini.call('create_page', { page_path: 'wiki/docs/callbacks.md', title: 'Callbacks when a job is done', page_type: 'guide', content_markdown: 'Pass `on_done` with a URL to hear when a job is done.', ...gemini.because('Explain callbacks to customers') }),
    ]);
    check.same('Two pages written at the same moment are both saved', wrote.map((r) => r.ok), [true, true]);
    const { candidates, suggestions, routes } = await claudeCode.must('suggest_route', { topic: 'Callback when a job is done', summary: 'on_done webhook completion' });
    const suggested = JSON.stringify(candidates ?? suggestions ?? routes ?? '');
    check.that('An assistant about to write a third is pointed at the pages that exist', suggested.includes('callbacks') || suggested.includes('completion-webhooks'), suggested);
    await sessions.change(claudeCode, {
      talk: `Nadia: why do we have two pages about on_done
Claude Code: Codex wrote one for engineers and Gemini one for customers, on the same day. I can merge them.
Nadia: keep the customer one, it's the one people link to`,
      asked: 'Merge the two pages about on_done into the customer guide',
      about: 'on_done callback job is done',
      page: 'wiki/docs/callbacks.md',
      add: 'The body is the job. It is sent once and never retried.',
    });
    await sessions.supersede(claudeCode, 'wiki/docs/callbacks.md', 'wiki/engineering/completion-webhooks.md', 'One page about on_done instead of two');

    // The big tidy-up, by an assistant, page by page.
    for (const [from, to] of MOVES) {
      const page = await claudeCode.must('read_page', { page_path: from });
      const res = await claudeCode.call('move_page', { page_path: from, new_path: to, expected_revision: page.revision, ...claudeCode.because('Move the platform docs to the platform team') });
      check.that(`${from} moves to ${to}`, res.ok, res.body);
    }
    const graph = await nadia.must('GET', '/api/graph');
    const edge = (source: string, target: string) => graph.edges.some((e: any) => e.source === source && e.target === target);
    check.that('Every page still points to the others', edge('wiki/platform/architecture.md', 'wiki/platform/decisions/postgres.md') && edge('wiki/platform/runbooks/stuck-queue.md', 'wiki/platform/incidents/stuck-queue.md') && edge('wiki/platform/dispatcher/retries.md', 'wiki/platform/architecture.md'), graph.edges);
    check.same('The old decision still names the one that replaced it', (await codex.must('read_page', { page_path: 'wiki/platform/decisions/redis.md' })).superseded_by, 'wiki/platform/decisions/postgres.md');
    check.same('Nothing links to a page that is gone', graph.unresolved.filter((l: any) => !expectedBrokenLinks.has(l.target)), []);

    // Work goes on. Nobody told Codex that the pages moved.
    await sessions.change(codex, {
      talk: 'Omar: webhook timeout is 60 seconds now, customers with cold starts needed it',
      asked: 'The webhook timeout is now 60 seconds',
      about: 'QUEUEBIRD_WEBHOOK_TIMEOUT setting',
      page: 'wiki/platform/dispatcher/retries.md',
      replace: [['QUEUEBIRD_WEBHOOK_TIMEOUT=30', 'QUEUEBIRD_WEBHOOK_TIMEOUT=60']],
      sources: [{ type: 'pr', ref: 'queuebird/api#140' }],
    });
    await sessions.change(cursor, {
      talk: 'Jia: customers keep asking what running means. add a sentence',
      asked: 'Explain the status values',
      about: 'Jobs API status values',
      page: 'wiki/docs/api/jobs.md',
      replace: [['`queued | running | done | failed`', '`queued | running | done | failed`\n\nA job is `running` while your webhook has not answered yet.']],
    });

    // The way in for new people.
    await sessions.write(claude, {
      talk: `Nadia: we're nine people now and everyone asks me the same questions. make a start here page
Claude: I'll list what a new engineer needs in the order they need it, with a sentence each.`,
      asked: 'Make a start page for new people',
      page_path: 'wiki/handbook/start-here.md',
      title: 'Start here',
      page_type: 'index',
      content_markdown: `# Start here

1. [[wiki/docs/quickstart]] shows what customers do
2. [[wiki/platform/architecture]] shows how it works
3. [[wiki/platform/runbooks/stuck-queue]] is what you need on call

## Words we use

| Word | Meaning |
| --- | --- |
| Job | One webhook call we owe a customer |
| Lease | How long a worker may hold a job |
| Reaper | What takes jobs back from dead workers |`,
    });

    // Ravi does support. He reads the customer docs and the handbook, and writes in support.
    await nadia.must('POST', '/api/admin/users', {
      email: 'ravi@queuebird.example',
      role: 'editor',
      display_name: 'Ravi Menon',
      grants: [
        { workspace: 'support', access: 'write' },
        { workspace: 'docs', access: 'read' },
        { workspace: 'handbook', access: 'read' },
      ],
    });
    const ravi = await addPerson('ravi', 'Ravi Menon');
    const ravis = await Assistant.withSignIn(server.url, 'ChatGPT', ravi.email, 'https://chatgpt.com/connector_platform_oauth_redirect');
    world.joined.push(ravis);
    await sessions.ask(ravis, 'what does the status running mean', 'has not answered yet');
    await sessions.ask(ravis, 'what is a lease', 'How long a worker may hold a job');
    const hidden = await ravis.call('search_knowledge', { query: 'Postgres SKIP LOCKED reaper postmortem', limit: 10 });
    check.same('Ravi’s ChatGPT sees nothing of the platform team’s docs', hidden.body.hits.filter((h: any) => h.page_path.startsWith('wiki/platform/')), []);
    const faq = await sessions.brainstorm(ravis, {
      talk: `Ravi: a customer says our webhook hits them twice sometimes. is that a bug
ChatGPT: The docs say a job is retried when the webhook does not answer in time, so a slow success can arrive twice.
Ravi: so they should ignore ids they have seen. ok save that as an answer we can paste`,
      asked: 'Save the answer about duplicate webhooks',
      topic: 'Why did my webhook run twice?',
      workspace: 'support',
      page_type: 'guide',
      summary: 'A webhook that answers too slowly counts as failed and is sent again, so the same job can arrive twice. Remember the job ids you have handled and ignore repeats.',
      specifics_and_numbers: ['The job id is in the Queuebird-Job-Id header'],
      source_client: 'chatgpt_voice',
    });
    check.that('His answer is filed under support', faq.page_path.startsWith('wiki/support/'), faq);

    // Jia pins the wording of the first line; an assistant may only suggest.
    await jia.edit('wiki/docs/quickstart.md', (md) => md.replace('Send your first job in five minutes.', '<!-- distral:lock -->\nSend your first job in five minutes.\n<!-- /distral:lock -->'));
    const quickstart = await cursor.must('read_page', { page_path: 'wiki/docs/quickstart.md' });
    const reworded = quickstart.content_markdown.replace('in five minutes', 'in seconds');
    const refused = await cursor.call('update_page', { page_path: quickstart.page_path, expected_revision: quickstart.revision, content_markdown: reworded, ...cursor.because('Make the quickstart punchier') });
    check.same('Cursor cannot reword the line Jia locked', refused.code, 'HUMAN_LOCK_VIOLATION');

    await sessions.ask(claudeCode, 'where are jobs stored', 'Postgres', 'stored in Redis');
    await sessions.ask(gemini, 'how many times is a failed job retried', 'up to 5 times');
    await sessions.ask(codex, 'jobs are waiting and nothing is delivered', 'queuebird jobs release --expired');
    sessions.nothingOverheard();
    await takeStock(world, 'Growing team');
  },
};
