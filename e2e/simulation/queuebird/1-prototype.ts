import { takeStock, type Chapter } from './company.js';
import { Sessions } from './session.js';

export const prototype: Chapter = {
  id: 'prototype',
  title: 'Week 1: three people, five assistants and a prototype',
  async run(world, check) {
    const { claude, claudeCode, codex, gemini, cursor } = world;
    const sessions = new Sessions(world, check);

    // Nadia thinks out loud on a walk.
    const idea = await sessions.brainstorm(claude, {
      talk: `Nadia: every startup I worked at built the same broken job queue. cron, a table, a while loop
Claude: What would you sell them instead?
Nadia: an API. you POST a job, we call your webhook, we retry if you're down. that's IT
Claude: Who is the first customer, and what do they use today?
Nadia: teams of 2 to 20 on serverless, they can't run a worker at all. they use cron and pray
Nadia: and no dashboards in v1 please, stop me if I say dashboard`,
      asked: 'Write down what we are building and for whom',
      topic: 'What Queuebird is',
      workspace: 'product',
      page_type: 'note',
      summary: 'Queuebird runs background jobs for teams that cannot run a worker themselves. You send a job over HTTP, Queuebird calls your webhook and retries when it is down.',
      decisions: [
        { decision: 'Sell to teams of 2 to 20 people on serverless platforms', rationale: 'They cannot keep a worker process running, so cron is all they have.' },
        { decision: 'No dashboard in the first version', rationale: 'It would double the work before anyone has sent a job.' },
      ],
      rejected_alternatives: [{ option: 'An open-source library', reason_rejected: 'The customers we want have nowhere to run it.' }],
      open_questions: ['What do we charge for?'],
      source_client: 'claude_mobile',
    });
    check.that('It starts a page of its own', idea.action_taken === 'created' && idea.page_path.startsWith('wiki/product/'), idea);

    // Omar builds the first version with Codex.
    await sessions.write(codex, {
      talk: `Omar: need somewhere to keep jobs. simplest thing that works
Codex: Redis lists with BRPOPLPUSH give you a queue and an in-flight list in about forty lines.
Omar: do it. what do we lose
Codex: Jobs since the last snapshot, if Redis dies. You can turn on append-only files later.
Omar: fine for a prototype, write the decision down`,
      asked: 'Record why we keep jobs in Redis',
      page_path: 'wiki/engineering/decisions/redis.md',
      title: 'Keep jobs in Redis',
      page_type: 'decision',
      content_markdown: `## Decision

Jobs are stored in Redis lists. A worker moves a job to an in-flight list with \`BRPOPLPUSH\` and removes it when the webhook answers.

## Alternatives

| Option | Why not |
| --- | --- |
| Postgres with \`SKIP LOCKED\` | More to set up for a prototype |
| SQS | Ties us to one cloud |

## Risk

Jobs accepted since the last snapshot are lost if Redis dies.`,
      properties: { decision_status: 'accepted', owner: 'Omar' },
      sources: [{ type: 'pr', ref: 'queuebird/api#3' }],
    });
    await sessions.write(codex, {
      talk: `Omar: now document how the pieces fit together, with a picture
Codex: I'll describe the API, the queue and the dispatcher, and link the Redis decision.`,
      asked: 'Describe how the system fits together',
      page_path: 'wiki/engineering/architecture.md',
      title: 'Architecture',
      page_type: 'architecture',
      content_markdown: `# Architecture

Two processes share one store. The **API** accepts jobs. The **dispatcher** calls webhooks.

\`\`\`mermaid
flowchart LR
  Customer -->|POST /v1/jobs| API
  API --> Store[(Redis)]
  Store --> Dispatcher
  Dispatcher -->|webhook| Customer
\`\`\`

## Where jobs are stored

Jobs are stored in Redis. See [[wiki/engineering/decisions/redis|Keep jobs in Redis]].

## Code

- \`src/api/server.ts\` accepts jobs
- \`src/dispatcher/loop.ts\` delivers them`,
      properties: { system: 'queuebird' },
      relations: [{ rel: 'decided_in', to: 'wiki/engineering/decisions/redis.md' }],
    });

    // Jia works out the API with Gemini, then Cursor writes the reference from the code.
    const shape = await sessions.brainstorm(gemini, {
      talk: `Jia: one endpoint or many? I want people to get it in ten seconds
Gemini: One: POST /v1/jobs with a url and a payload. Everything else can be optional.
Jia: and how do they know it's really us calling their webhook
Gemini: Sign the body with a shared secret, like payment providers do.
Jia: yes. HMAC header. and ids that look like job_ something so support can grep them`,
      asked: 'Save what we decided about the API',
      topic: 'Shape of the public API',
      workspace: 'engineering',
      page_type: 'spec',
      summary: 'The API has one endpoint that matters: create a job with a URL and a payload. Queuebird calls the URL and signs the body.',
      decisions: [
        { decision: 'One endpoint, POST /v1/jobs, with only url and payload required', rationale: 'A new customer should understand it in ten seconds.' },
        { decision: 'Sign every webhook with HMAC-SHA256 in the Queuebird-Signature header', rationale: 'Customers must be able to tell our calls from anyone else’s.' },
      ],
      specifics_and_numbers: ['Job ids start with job_', 'The payload can be up to 256 KB'],
      follow_up_tickets: [{ title: 'Write an example that checks the signature', priority: 'medium', owner: 'Jia', tracker: 'github' }],
    });
    check.that('It is not filed under the architecture page', shape.page_path !== 'wiki/engineering/architecture.md', shape);
    await sessions.write(cursor, {
      talk: `Jia: read src/api/server.ts and write the reference for customers
Cursor: The endpoint returns 202 with the job. It also returns 413 when the payload is too big. Include that?
Jia: yes, table of errors please, and the status values`,
      asked: 'Write the API reference from the code',
      page_path: 'wiki/docs/api/jobs.md',
      title: 'Jobs API',
      page_type: 'reference',
      content_markdown: `# Jobs API

## Create a job

\`POST /v1/jobs\`

\`\`\`json
{ "url": "https://example.com/hooks/resize", "payload": { "image": "cat.png" } }
\`\`\`

Answers \`202 Accepted\`:

\`\`\`json
{ "id": "job_8sK2", "status": "queued", "attempts": 0 }
\`\`\`

## Status values

\`queued | running | done | failed\`

## Errors

| Code | Body | Meaning |
| --- | --- | --- |
| 400 | \`{ "error": "invalid_url" }\` | The URL is not \`https://\` |
| 401 | \`{ "error": "unauthorized" }\` | The API key is wrong |
| 413 | \`{ "error": "payload_too_large" }\` | More than 256 KB |`,
      relations: [{ rel: 'documents', to: shape.page_path }],
    });

    // Nadia adds retries with Claude Code. It has to find where that belongs.
    await sessions.write(claudeCode, {
      talk: `Nadia: if the webhook answers 500 we should try again. 3 times, back off, then give up
Claude Code: I'll add it in src/dispatcher/retry.ts: 10 seconds, 1 minute, 10 minutes.
Nadia: good. settings as env vars so we can tune. document them`,
      asked: 'Document the worker settings and how retries work',
      page_path: 'wiki/engineering/retries.md',
      title: 'Retries',
      page_type: 'reference',
      content_markdown: `# Retries

A failed job is retried up to 3 times. A job fails when the webhook answers with anything but \`2xx\`, or not at all.

| Attempt | Waits |
| --- | --- |
| 1 | 10 seconds |
| 2 | 1 minute |
| 3 | 10 minutes |

## Settings

\`\`\`bash
# How often a failed job is retried
QUEUEBIRD_MAX_RETRIES=3
# How long a webhook may take, in seconds
QUEUEBIRD_WEBHOOK_TIMEOUT=30
\`\`\``,
      relations: [{ rel: 'documents', to: 'wiki/engineering/architecture.md' }],
    });
    await sessions.change(claudeCode, {
      talk: 'Nadia: and mention it in the architecture page, people will look there first',
      asked: 'Mention retries in the architecture',
      about: 'architecture dispatcher webhooks',
      page: 'wiki/engineering/architecture.md',
      add: '## When a webhook fails\n\nThe dispatcher tries again later. See [[wiki/engineering/retries]].',
    });

    await sessions.ask(gemini, 'where are jobs stored', 'Redis');
    await sessions.ask(codex, 'how many times is a failed job retried', 'up to 3 times');
    await sessions.ask(claude, 'how do I create a job over the API', 'POST /v1/jobs');
    sessions.nothingOverheard();
    await takeStock(world, 'Prototype');
  },
};
