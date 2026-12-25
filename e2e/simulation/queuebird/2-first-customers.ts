import { Assistant } from '../lib/assistant.js';
import { takeStock, type Chapter } from './company.js';
import { Sessions } from './session.js';

const CHANGELOG = 'wiki/docs/changelog.md';
const RELEASES = [
  ['0.2.0', 'Webhooks are signed. Check the `Queuebird-Signature` header.'],
  ['0.3.0', 'Jobs can wait: pass `run_at` with a time in the future.'],
  ['0.3.1', 'Fixed: `run_at` ignored the time zone.'],
  ['0.4.0', 'Jobs survive a restart. They are now kept in Postgres.'],
  ['0.5.0', 'Failed jobs are retried up to 5 times.'],
] as const;

export const firstCustomers: Chapter = {
  id: 'customers',
  title: 'Month 2: the first customers change everyone’s mind',
  async run(world, check) {
    const { claude, claudeCode, codex, gemini, cursor, nadia, jia, server, mintToken } = world;
    const sessions = new Sessions(world, check);

    // A quickstart is mostly code, in several languages, full of things that look like Markdown.
    await sessions.write(gemini, {
      talk: `Jia: write the quickstart. curl, node, python. someone should send a job in under five minutes
Gemini: Should I include checking the signature?
Jia: yes that's the bit everyone gets wrong`,
      asked: 'Write a quickstart with code in three languages',
      page_path: 'wiki/docs/quickstart.md',
      title: 'Quickstart',
      page_type: 'guide',
      content_markdown: `# Quickstart

Send your first job in five minutes.

## 1. Send a job

\`\`\`bash
# Your key is in the settings
if [[ -z "$QUEUEBIRD_KEY" ]]; then echo "Set QUEUEBIRD_KEY"; exit 1; fi
curl https://api.queuebird.example/v1/jobs \\
  -H "Authorization: Bearer $QUEUEBIRD_KEY" \\
  -d '{ "url": "https://example.com/hook", "payload": { "n": 1 } }'
\`\`\`

\`\`\`ts
const res = await fetch(\`https://api.queuebird.example/v1/jobs\`, {
  method: 'POST',
  headers: { authorization: \`Bearer \${process.env.QUEUEBIRD_KEY}\` },
  body: JSON.stringify({ url, payload: { n: 1 } }),
});
const matrix: number[][] = [[1, 2], [3, 4]];
\`\`\`

## 2. Check the signature

\`\`\`python
def handle(request):
    expected = hmac.new(SECRET, request.body, hashlib.sha256).hexdigest()
    if not hmac.compare_digest(expected, request.headers["Queuebird-Signature"]):
        return 401  # not us
\`\`\`

## 3. Templates

A payload may contain \`{{ now }}\` and \`<job-id>\`. They are filled in when the job runs:

\`\`\`yaml
---
payload:
  sent_at: "{{ now }}"
---
\`\`\`

Everything else is in the [[wiki/docs/api/jobs|Jobs API]].`,
      relations: [{ rel: 'documents', to: 'wiki/docs/api/jobs.md' }],
    });
    const graph = await jia.must('GET', '/api/graph');
    check.same('Double brackets in code are not taken for links', graph.unresolved.filter((l: any) => l.source === 'wiki/docs/quickstart.md'), []);

    // A customer lost jobs. The first big decision is reversed.
    await sessions.write(codex, {
      talk: `Omar: redis restarted last night and Fernweh lost 212 jobs. never again
Codex: Append-only files would shrink the window, not close it. Postgres with SKIP LOCKED commits before you answer 202.
Omar: what's the ceiling
Codex: On your current instance, about 2,000 jobs a second in my benchmark.
Omar: we do 3. go. write a new decision, don't edit the old one`,
      asked: 'Record that jobs move to Postgres, and why',
      page_path: 'wiki/engineering/decisions/postgres.md',
      title: 'Keep jobs in Postgres',
      page_type: 'decision',
      content_markdown: `## Decision

Jobs are stored in Postgres. A job is committed before the API answers \`202\`, and workers claim jobs with \`SELECT … FOR UPDATE SKIP LOCKED\`.

## Why

Redis restarted and 212 jobs of one customer were lost. See [[wiki/engineering/decisions/redis|the earlier decision]], which named that risk.

## Limits

About 2,000 jobs a second on the current instance. We run 3.`,
      properties: { decision_status: 'accepted', owner: 'Omar' },
      sources: [{ type: 'pr', ref: 'queuebird/api#41' }],
    });
    await sessions.supersede(codex, 'wiki/engineering/decisions/postgres.md', 'wiki/engineering/decisions/redis.md', 'Jobs are kept in Postgres because Redis lost them');
    await sessions.change(codex, {
      talk: 'Omar: the architecture page still says redis everywhere, fix the picture too',
      asked: 'Bring the architecture up to date with Postgres',
      about: 'where jobs are stored architecture',
      page: 'wiki/engineering/architecture.md',
      replace: [
        ['Store[(Redis)]', 'Store[(Postgres)]'],
        ['Jobs are stored in Redis. See [[wiki/engineering/decisions/redis|Keep jobs in Redis]].', 'Jobs are stored in Postgres. See [[wiki/engineering/decisions/postgres|Keep jobs in Postgres]].'],
      ],
      relations: [{ rel: 'decided_in', to: 'wiki/engineering/decisions/postgres.md' }],
      sources: [{ type: 'pr', ref: 'queuebird/api#41' }],
    });

    // The release job in CI writes the changelog while a person's assistant is editing it.
    const bot = await Assistant.withToken(server.url, 'Release Bot', (await mintToken('Release Bot', { workspaces: ['docs'] })).token);
    world.joined.push(bot);
    await sessions.write(bot, { talk: '', asked: 'Start the changelog', page_path: CHANGELOG, title: 'Changelog', page_type: 'reference', content_markdown: '# Changelog\n\n## 0.1.0\n\nThe first version.' });
    for (const [version, text] of RELEASES) {
      await sessions.change(bot, {
        talk: '',
        asked: `Add release ${version}`,
        about: 'changelog releases',
        page: CHANGELOG,
        replace: [['# Changelog\n', `# Changelog\n\n## ${version}\n\n${text}\n`]],
        meanwhile: version !== '0.4.0' ? undefined : () => sessions.change(cursor, { talk: '', asked: 'Fix a sentence in the changelog', about: 'changelog releases', page: CHANGELOG, replace: [['The first version.', 'The first version, with one endpoint.']] }),
      });
    }
    const changelog: string = (await jia.page(CHANGELOG)).content_markdown;
    check.same('The changelog has every release, newest first', [...changelog.matchAll(/^## (.+)$/gm)].map((m) => m[1]), [...RELEASES.map(([v]) => v).reverse(), '0.1.0']);
    check.that('And the sentence Cursor fixed in the middle of a release', changelog.includes('with one endpoint'), changelog);

    // Customers ask for more retries. One fact, several pages.
    await sessions.change(claudeCode, {
      talk: `Nadia: three customers deploy for longer than 11 minutes and lose jobs. more retries
Claude Code: Five attempts with 1 hour and 6 hours added would cover it. I'll change MAX_RETRIES.
Nadia: yes, and update wherever we say 3`,
      asked: 'Failed jobs are now retried 5 times',
      about: 'failed job retries attempts',
      page: 'wiki/engineering/retries.md',
      replace: [
        ['up to 3 times', 'up to 5 times'],
        ['| 3 | 10 minutes |', '| 3 | 10 minutes |\n| 4 | 1 hour |\n| 5 | 6 hours |'],
        ['QUEUEBIRD_MAX_RETRIES=3', 'QUEUEBIRD_MAX_RETRIES=5'],
      ],
      sources: [{ type: 'pr', ref: 'queuebird/api#57' }],
    });

    // Pricing is talked about twice, days apart, in different apps.
    const pricing = await sessions.brainstorm(claude, {
      talk: `Nadia: pricing. per job. everyone gets that
Claude: What about people who send ten jobs a month?
Nadia: free. up to 10k a month free, then 20 dollars per million... no wait per 100k`,
      asked: 'Save the pricing we settled on',
      topic: 'Pricing',
      workspace: 'product',
      summary: 'Queuebird charges per job. The first 10,000 jobs a month are free.',
      decisions: [{ decision: 'Charge $20 per 100,000 jobs, with 10,000 free each month', rationale: 'Everyone understands a price per job, and small projects cost us nothing.' }],
      source_client: 'claude_mobile',
    });
    const found = await gemini.must('search_knowledge', { query: 'pricing per job', limit: 3 });
    check.same('Gemini finds the pricing before adding to it', found.hits[0]?.page_path, pricing.page_path);
    const again = await sessions.brainstorm(gemini, {
      talk: `Jia: do retries count as jobs? someone asked in chat
Gemini: Counting them would punish customers for outages. I'd leave them out.
Jia: agreed with nadia, retries are free`,
      asked: 'Add to the pricing that retries are free',
      topic: 'Pricing: retries',
      page_path: found.hits[0]?.page_path,
      workspace: 'product',
      summary: 'Pricing per job counts each job once. Retries of a job are free.',
      decisions: [{ decision: 'Retries are not charged', rationale: 'Charging for them would punish customers for an outage.' }],
    });
    check.same('The second talk about pricing goes to the page from the first', again.page_path, pricing.page_path);
    check.same('It waits for someone to agree', again.action_taken, 'proposed');
    if (again.proposal_id) check.same('Nadia agrees', (await nadia.call('POST', `/api/proposals/${again.proposal_id}/resolve`, { action: 'approve' })).status, 200);

    await sessions.ask(claudeCode, 'where are jobs stored', 'Postgres', 'stored in Redis');
    await sessions.ask(gemini, 'how many times is a failed job retried', 'up to 5 times', 'up to 3 times');
    await sessions.ask(codex, 'why did we move away from Redis', '212 jobs');
    await sessions.ask(cursor, 'are retries charged', 'Retries are not charged');
    sessions.nothingOverheard();
    await takeStock(world, 'First customers');
  },
};
