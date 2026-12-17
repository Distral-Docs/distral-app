// Seeds the reviewer workspace with sample pages and one open proposal, so every
// reviewer test case has data. Safe to run again: pages that exist are skipped.
// Run from your machine: SEED_BASE_URL=https://cloud.distral.app/w/review SEED_PAT=... node seed.mjs
const base = process.env.SEED_BASE_URL ?? 'http://127.0.0.1:3333';
const pat = process.env.DISTRAL_BOOTSTRAP_PAT ?? process.env.SEED_PAT;
if (!pat) throw new Error('Set SEED_PAT (the DISTRAL_BOOTSTRAP_PAT in the workspace settings)');

const who = { actor: 'distral-seed', client: 'review-seed', authorization_basis: { mode: 'user_directed', user_intent_summary: 'Seed the directory reviewer workspace with sample pages' } };
let id = 0;
async function call(name, args) {
  const res = await fetch(`${base}/mcp`, {
    method: 'POST',
    headers: { authorization: `Bearer ${pat}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'mcp-protocol-version': '2025-06-18' },
    body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method: 'tools/call', params: { name, arguments: { ...who, ...args } } }),
  });
  const body = await res.json();
  if (body.error) throw new Error(`${name}: ${JSON.stringify(body.error)}`);
  const text = body.result?.content?.map((c) => c.text).join('\n') ?? '';
  return { isError: !!body.result?.isError, text };
}

const pages = [
  {
    page_path: 'wiki/default/getting-started.md',
    title: 'Getting started',
    tags: ['onboarding'],
    content_markdown: `# Getting started

Welcome to the Acme Robotics knowledge base. It holds the decisions, runbooks and architecture notes the team relies on.

## Where things are

- **Architecture overview**: how the fleet service, the telemetry pipeline and the operator console fit together.
- **Decision: Authentication**: why the console uses OAuth 2.1 with PKCE and short-lived tokens.
- **Deployment runbook**: how to ship a release and how to roll one back.
- **Onboarding checklist**: what a new engineer does in their first week.

## How to contribute

Ask your AI assistant to record decisions and implementation notes here. Larger edits can go in as proposals, which a teammate reviews before they land. Every change is versioned, so nothing is lost.`,
  },
  {
    page_path: 'wiki/default/onboarding-checklist.md',
    title: 'Onboarding checklist',
    tags: ['onboarding', 'process'],
    content_markdown: `# Onboarding checklist

## Day 1
- Get access to the code repository and the issue tracker.
- Read **Getting started** and the **Architecture overview**.
- Pair with your onboarding buddy on a small bug fix.

## Week 1
- Ship one change through the **Deployment runbook** with a reviewer.
- Join the on-call shadow rotation.
- Write down one thing that confused you, so the next person has an easier start.`,
  },
  {
    page_path: 'wiki/default/architecture-overview.md',
    title: 'Architecture overview',
    tags: ['architecture'],
    content_markdown: `# Architecture overview

Acme Robotics runs three services:

1. **Fleet service**: tracks each robot's state and assigns jobs. Postgres is the system of record.
2. **Telemetry pipeline**: robots stream sensor data over MQTT; a consumer writes one-minute aggregates to a time-series store.
3. **Operator console**: a web app for operators. It signs people in with OAuth 2.1 (see **Decision: Authentication**).

Services talk over gRPC inside the cluster. Only the console is public.`,
  },
  {
    page_path: 'wiki/default/decision-authentication.md',
    title: 'Decision: Authentication',
    tags: ['decision', 'security'],
    content_markdown: `# Decision: Authentication

**Status:** accepted

## Decision
The operator console signs people in with OAuth 2.1 and PKCE through the company identity provider. Access tokens last 15 minutes; refresh tokens rotate on every use.

## Rationale
- Operators already have company accounts, so no new passwords.
- Short-lived tokens limit the damage of a leaked token.
- Rotating refresh tokens let us detect reuse and end the session.

## Alternatives considered
- Session cookies only: simpler, but no good story for the CLI tools.
- Long-lived API keys: rejected; too hard to rotate.`,
  },
  {
    page_path: 'wiki/default/deployment-runbook.md',
    title: 'Deployment runbook',
    tags: ['runbook', 'operations'],
    content_markdown: `# Deployment runbook

## Ship a release
1. Merge to main; CI builds and tests the images.
2. Tag the release. The pipeline deploys to staging.
3. Check the staging dashboard for 15 minutes, then promote to production.

## Roll back a release
1. In the deploy tool, pick the previous release and choose **Promote**.
2. Watch error rates for 10 minutes.
3. If a database migration shipped with the bad release, run its down migration only after the rollback is healthy.
4. Post a short note in the incidents channel and open a follow-up issue.`,
  },
];

for (const p of pages) {
  const r = await call('create_page', { ...p, change_summary: `Seed: ${p.title}` });
  console.log(r.isError ? `skip  ${p.page_path} (already exists)` : `added ${p.page_path}`);
}

const proposals = await call('list_proposals', {});
if (proposals.text.includes('getting-started.md')) {
  console.log('skip  proposal (one is already open)');
} else {
  const page = await call('read_page', { page_path: 'wiki/default/getting-started.md' });
  const revision = /"revision"\s*:\s*"([0-9a-f]{7,})"/.exec(page.text)?.[1];
  const r = await call('propose_change', {
    operation: 'update',
    page_path: 'wiki/default/getting-started.md',
    expected_revision: revision,
    content_markdown: pages[0].content_markdown + `

## Getting help
Ask in the #eng-help channel, or tag your onboarding buddy.`,
    decision_summary: 'Add a "Getting help" section to Getting started',
    rationale: 'New engineers asked where to go with questions.',
    change_summary: 'Add Getting help section',
  });
  console.log(r.isError ? `proposal failed: ${r.text}` : 'added proposal for getting-started.md');
}
